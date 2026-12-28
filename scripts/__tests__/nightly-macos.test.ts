import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { expect, it } from 'vitest';
import { inspectStage } from '../nightly-macos.mjs';
import { evaluateIf } from './helpers/github-if.js';

type Job = {
  name: string;
  if: string;
  steps: unknown[];
  needs: string[];
  env?: Record<string, string>;
};
function workflow(path: URL) {
  return (load(readFileSync(path, 'utf8')) as { jobs: Record<string, Job> })
    .jobs;
}
const stage = workflow(
  new URL('../../.github/workflows/nightly-native-stage.yml', import.meta.url),
);
const nightly = workflow(
  new URL('../../.github/workflows/nightly.yml', import.meta.url),
);
const ios = workflow(
  new URL('../../.github/workflows/testflight-delivery.yml', import.meta.url),
);
const run = 52216000907;
const macs = ['stage-macos', 'stage-macos-2', 'stage-macos-3'];
function jobs(results: string[]) {
  const outcomes: Record<string, string> = {
    'check-mac-1': results[0] === 'cancelled' ? 'success' : 'skipped',
    'check-mac-2': results[1] === 'cancelled' ? 'success' : 'skipped',
    'assemble-desktop': results.includes('success') ? 'success' : 'skipped',
  };
  for (const [i, id] of macs.entries()) outcomes[id] = results[i] ?? 'skipped';
  return Object.entries(stage).map(([id, job]) => {
    const conclusion = outcomes[id] ?? 'success';
    const ran = ['success', 'failure'].includes(conclusion);
    return {
      id,
      name:
        nightly['native-stage'].name +
        ' / ' +
        job.name +
        (id === 'stage-ios' ? ` / ${ios.deliver.name}` : ''),
      run_id: run,
      run_attempt: 1,
      status: 'completed',
      conclusion,
      labels: ['macos-15'],
      runner_id: ran ? 123 : 0,
      runner_name: ran ? 'GitHub Actions 123' : '',
      steps: ran ? [{ name: 'Set up job' }] : [],
    };
  });
}

it('uses the identical protected signing steps and waits for positive evidence before each retry', () => {
  for (const [i, id] of macs.entries()) {
    expect(stage[id]).toMatchObject({
      'runs-on': 'macos-15',
      environment: 'native-release',
      'timeout-minutes': 120,
      permissions: {
        contents: 'read',
        'id-token': 'write',
        attestations: 'write',
      },
    });
    expect(stage[id].steps).toBe(stage['stage-macos'].steps);
    if (!i) continue;
    const check = `check-mac-${i}`;
    expect(stage[id].needs).toEqual(['plan-cohort', check]);
    expect(stage[check].needs).toBe(macs[i - 1]);
    expect(stage[check].env?.NUMBER).toBe(String(i));
    expect(JSON.stringify(stage[check].steps)).toContain(
      'node scripts/nightly-macos.mjs',
    );
    const admit = (
      result: string,
      started = '',
      paused = '',
      cancelled = false,
    ) =>
      Function(
        'needs',
        'github',
        'vars',
        'always',
        'cancelled',
        'return (' +
          stage[check].if.replace(/needs\.([\w-]+)/g, 'needs["$1"]') +
          ')',
      )(
        { [macs[i - 1]]: { result, outputs: { started } } },
        { run_attempt: '1' },
        { STATION_RETRY_PAUSED: paused },
        () => true,
        () => cancelled,
      );
    expect(admit('abandoned')).toBe(true);
    expect(admit('cancelled')).toBe(true);
    for (const result of ['failure', 'skipped', 'success', ''])
      expect(admit(result)).toBe(false);
    expect(admit('cancelled', 'true')).toBe(false);
    expect(admit('cancelled', '', 'yes')).toBe(false);
    expect(admit('cancelled', '', '', true)).toBe(false);
    expect(
      evaluateIf(stage[id].if, {
        needs: {
          'plan-cohort': { result: 'success', outputs: { build: 'true' } },
          [check]: { result: 'success', outputs: {} },
        },
      }),
    ).toBe(false);
    for (const result of ['failure', 'success', 'skipped']) {
      expect(
        evaluateIf(stage[id].if, {
          needs: {
            'plan-cohort': { result: 'success', outputs: { build: 'true' } },
            [check]: { result, outputs: { state: 'unassigned' } },
          },
        }),
      ).toBe(result === 'success');
    }
  }
});

it('rejects any evidence of allocation and any ambiguity before signing', () => {
  const rows = jobs(['cancelled', 'cancelled']);
  const first = rows.find((row) => row.id === 'stage-macos')!;
  for (const number of [1, 2]) {
    expect(inspectStage(rows, run, 1, number)).toBe('unassigned');
    for (const patch of [
      { runner_id: 123 },
      { runner_name: 'Mac' },
      { runner_name: undefined },
      { runner_id: undefined },
      { steps: [{}] },
      { steps: undefined },
      { labels: ['macos-26'] },
      { run_id: run + 1 },
      { run_attempt: 2 },
      { status: 'queued' },
      { conclusion: 'failure' },
      { conclusion: 'success' },
    ]) {
      expect(() =>
        inspectStage(
          rows.map((row) => (row === first ? { ...row, ...patch } : row)),
          run,
          1,
          number,
        ),
      ).toThrow();
    }
    expect(() =>
      inspectStage(
        rows.filter((row) => row !== first),
        run,
        1,
        number,
      ),
    ).toThrow();
    expect(() => inspectStage([...rows, first], run, 1, number)).toThrow();
  }
  expect(() =>
    inspectStage(jobs(['cancelled', 'failure']), run, 1, 2),
  ).toThrow();
});

it.each([
  [['success'], 'ready'],
  [['cancelled', 'success'], 'recovered'],
  [['cancelled', 'cancelled', 'success'], 'recovered'],
  [['cancelled', 'failure'], 'mac'],
  [['cancelled', 'cancelled', 'cancelled'], 'no-mac'],
  [['cancelled'], 'incomplete'],
] as const)(
  'carries %j through assembly and admission as %s',
  (results, state) => {
    const rows = jobs([...results]);
    expect(inspectStage(rows, run, 1)).toBe(state);
    const needs = Object.fromEntries(
      rows.map((row) => [
        row.id,
        { result: row.conclusion, outputs: { build: 'true' } },
      ]),
    );
    const ships = ['ready', 'recovered'].includes(state);
    expect(evaluateIf(stage['assemble-desktop'].if, { needs })).toBe(ships);
    expect(evaluateIf(stage['stage-ios'].if, { needs })).toBe(true);
    const gate = {
      'test-gate': {
        result: 'success',
        outputs: { source_sha: 'a'.repeat(40) },
      },
      'native-stage': { result: state === 'ready' ? 'success' : 'abandoned' },
      'native-reservation': {
        result: 'success',
        outputs: { version_code: '123', stage: state },
      },
    };
    expect(evaluateIf(nightly['native-cohort'].if, { needs: gate })).toBe(
      ships,
    );
    expect(
      evaluateIf(nightly['native-cohort'].if, { needs: gate, cancelled: true }),
    ).toBe(false);
    gate['native-reservation'].outputs.version_code = '';
    expect(evaluateIf(nightly['native-cohort'].if, { needs: gate })).toBe(
      false,
    );
  },
);

it('withholds incomplete stages and distinguishes other failures from a Mac shortage', () => {
  for (const last of ['success', 'cancelled']) {
    const rows = jobs(['cancelled', 'cancelled', last]);
    for (const id of [
      'stage-ios',
      'stage-windows',
      'stage-linux',
      'stage-android',
      'check-mac-2',
      'assemble-desktop',
    ]) {
      expect(
        inspectStage(
          rows.filter((row) => row.id !== id),
          run,
          1,
        ),
      ).toBe('incomplete');
    }
    expect(
      inspectStage(
        rows.map((row) =>
          row.id === 'stage-ios' ? { ...row, conclusion: 'failure' } : row,
        ),
        run,
        1,
      ),
    ).toBe('ios');
  }
});
