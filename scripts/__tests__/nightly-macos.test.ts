import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { expect, it } from 'vitest';
import { REVIEWED_RUNNERS, runnerSwitch } from '../lib/ci-runners.mjs';
import { allocation } from '../nightly-build-allocation.mjs';
import { inspectStage as inspect } from '../nightly-macos.mjs';
import { createCohortPlan } from '../release-cohort.mjs';
import { evaluateIf } from './helpers/github-if.js';

type Job = {
  permissions?: Record<string, string>;
  with?: Record<string, string>;
  strategy?: unknown;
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
const sha = 'a'.repeat(40);
const code = '254801';
const inspectStage = (
  rows: object[],
  id: number,
  attempt: number,
  confirm = 0,
) => inspect(rows, id, attempt, confirm, { sha, code });
const macs = ['stage-macos', 'stage-macos-2', 'stage-macos-3'];
function jobs(results: string[]) {
  const outcomes: Record<string, string> = {
    'check-ios': 'skipped',
    'stage-ios-2': 'skipped',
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
        job.name.replace(/\$\{\{.*\}\}/, code) +
        (id.startsWith('stage-ios') ? ` / ${ios.deliver.name}` : ''),
      head_sha: sha,
      run_id: run,
      run_attempt: 1,
      status: 'completed',
      conclusion,
      labels: [id.startsWith('stage-ios') ? 'xcode-27' : 'macos-15'],
      runner_id: ran ? 123 : 0,
      runner_name: ran ? 'GitHub Actions 123' : '',
      steps: ran ? [{ name: 'Record build start', conclusion: 'success' }] : [],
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

const plan = createCohortPlan({
  channel: 'nightly',
  sourceSha: sha,
  workflowRunId: String(run),
  versionIdentities: {
    android: {
      packageName: 'io.kontourai.station.nightly',
      versionCode: Number(code),
      versionName: '0.2.0-nightly.20261223.1',
    },
    desktop: {
      bundleVersion: code,
      releaseTag: 'nightly-desktop',
      version: '0.2.0-nightly.20261223.1',
    },
  },
  availabilityPolicy: {
    releaseMode: 'per-platform',
    requiredReceipt: 'provider-backed',
    externalEvidenceAuthority: 'github-artifact-attestation',
  },
  requiredPlatforms: ['android', 'linux', 'macos', 'windows'],
});
const env = {
  GITHUB_RUN_ID: String(run),
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_SHA: sha,
  MODE: 'ios',
  VERSION_CODE: code,
  MARKETING_VERSION: '0.2.0',
  RESERVATION_TAG: 'nightly-version-code/' + code,
  WEB_VERSION: plan.versionIdentities.desktop.version,
  STARTED: '',
};
const missed = {
  conclusion: 'cancelled',
  runner_id: 0,
  runner_name: '',
  steps: [],
};
const planResult = {
  result: 'success',
  outputs: {
    build: 'true',
    reserved: 'true',
    version: '0.2.0-nightly.2026122301',
  },
};
const portable = workflow(
  new URL(
    '../../.github/workflows/portable-nightly-publish.yml',
    import.meta.url,
  ),
);
const archive = workflow(
  new URL(
    '../../.github/workflows/portable-server-archives.yml',
    import.meta.url,
  ),
);
function allows(
  job: Job,
  needs: Record<string, object>,
  { pause = '', cancel = false, attempt = '1', replace = '' } = {},
) {
  return Function(
    'github',
    'needs',
    'vars',
    'inputs',
    'always',
    'cancelled',
    'return (' +
      job.if
        .trim()
        .replace(/^\$\{\{|\}\}$/g, '')
        .replace(/needs\.([\w-]+)/g, 'needs["$1"]') +
      ')',
  )(
    {
      sha,
      ref: 'refs/heads/main',
      run_attempt: attempt,
      workflow_ref:
        'kontourai/station/.github/workflows/nightly.yml@refs/heads/main',
    },
    needs,
    { STATION_RETRY_PAUSED: pause },
    {
      source_sha: sha,
      ref: sha,
      version: planResult.outputs.version,
      ring: 'nightly',
      replace,
    },
    () => true,
    () => cancel,
  );
}
const denied = [{ cancel: true }, { pause: 'yes' }, { attempt: '2' }];
it('reuses only the protected build call and the existing reservation for an unstarted IPA', () => {
  const check = stage['check-ios'];
  const next = stage['stage-ios-2'];
  expect(check.needs).toEqual(['plan-cohort', 'stage-ios']);
  expect(check.env?.MODE).toBe('ios');
  expect(nightly['native-reservation'].steps).toContainEqual(
    expect.objectContaining({
      id: 'stage',
      env: expect.objectContaining({
        VERSION_CODE: '${{ steps.version.outputs.version_code }}',
      }),
    }),
  );
  expect(next.needs).toEqual(['plan-cohort', 'check-ios']);
  expect(next).toMatchObject({
    uses: './.github/workflows/testflight-delivery.yml',
    secrets: 'inherit',
    with: { channel: 'nightly', delivery: 'build' },
  });
  expect(next.with).toBe(stage['stage-ios'].with);
  expect(next.permissions).toEqual(stage['stage-ios'].permissions);
  expect(ios.deliver.steps[0]).toMatchObject({
    name: 'Record build start',
    run: expect.stringContaining('started=true'),
  });
  expect(check.env?.STARTED).toBe('${{ needs.stage-ios.outputs.started }}');
  const initial = {
    'plan-cohort': planResult,
    'stage-ios': { result: 'abandoned', outputs: { started: '' } },
  };
  const rows = jobs(['success']);
  const first = rows.find((row) => row.id === 'stage-ios')!;
  const original = { ...first, ...missed };
  expect(allows(check, initial)).toBe(true);
  const targets = allocation([original], plan, env);
  const proven = {
    'plan-cohort': planResult,
    'check-ios': { result: 'success', outputs: { targets } },
  };
  expect(allows(next, proven)).toBe(true);
  for (const options of denied) {
    expect(allows(check, initial, options)).toBe(false);
    expect(allows(next, proven, options)).toBe(false);
  }
  for (const result of ['skipped', 'success', 'failure', 'timed_out'])
    expect(
      allows(check, {
        ...initial,
        'stage-ios': { result, outputs: { started: '' } },
      }),
    ).toBe(false);
  initial['stage-ios'].outputs.started = 'true';
  expect(allows(check, initial)).toBe(false);
  for (const patch of [
    { STARTED: 'true' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_RUN_ID: '1' },
    { GITHUB_SHA: 'b'.repeat(40) },
    { VERSION_CODE: '1' },
    { MARKETING_VERSION: '1.0.0' },
    { WEB_VERSION: 'old' },
    { RESERVATION_TAG: 'different' },
  ])
    expect(() => allocation([original], plan, { ...env, ...patch })).toThrow();
  for (const patch of [
    { runner_id: 1 },
    { runner_name: 'mac' },
    { runner_name: undefined },
    { steps: first.steps },
    { labels: ['macos-15'] },
    { name: original.name + ' 2' },
    { run_id: 3 },
    { run_attempt: 2 },
    { head_sha: 'b'.repeat(40) },
    { status: 'queued' },
    { conclusion: 'success' },
  ])
    expect(() => allocation([{ ...original, ...patch }], plan, env)).toThrow();
  expect(() => allocation([original, original], plan, env)).toThrow();
  const replacement = {
    ...first,
    name: rows.find((row) => row.id === 'stage-ios-2')!.name,
  };
  expect(() => allocation([original, replacement], plan, env)).toThrow();
  for (const [patch, expected] of [
    [{}, true],
    [missed, false],
    [{ conclusion: 'failure' }, false],
    [{ steps: [] }, false],
    [{ head_sha: 'b'.repeat(40) }, false],
    [{ labels: ['macos-15'] }, false],
  ] as const) {
    const after = rows.map((row) =>
      row.id === 'stage-ios'
        ? original
        : row.id === 'stage-ios-2'
          ? { ...replacement, ...patch }
          : row.id === 'check-ios'
            ? { ...row, conclusion: 'success' }
            : row,
    );
    const state = inspectStage(after, run, 1);
    const needs = {
      'test-gate': { result: 'success', outputs: { source_sha: sha } },
      'native-stage': { result: 'abandoned' },
      'native-reservation': {
        result: 'success',
        outputs: { version_code: code, stage: state },
      },
    };
    expect(evaluateIf(nightly['native-cohort'].if, { needs })).toBe(expected);
  }
});

const targets = [
  'linux-x64',
  'linux-arm64',
  'win32-x64',
  'darwin-arm64',
  'darwin-x64',
];
const version = planResult.outputs.version;
const portableEnv = {
  ...env,
  MODE: 'archives',
  VERSION: version,
  SILICON_RUNNER: 'macos-15',
};
function archiveRow(target: string, replacement = false) {
  const caller = portable[replacement ? 'replace-archives' : 'archives'];
  const job =
    archive[replacement ? 'replace-' + target.split('-')[1] : 'archive'];
  return {
    ...jobs(['success'])[0],
    name: [
      nightly['portable-nightly'].name,
      caller.name.replace(/\$\{\{.*\}\}/, version),
      job.name.replace(/\$\{\{.*\}\}/, target),
    ].join(' / '),
    labels: [target === 'darwin-x64' ? 'macos-15-intel' : 'macos-15'],
  };
}
it('matches the runner switch in both archive checks and both builds', () => {
  const expected = runnerSwitch('macos-15');
  for (const job of [archive.archive, archive['replace-arm64']]) {
    expect(job.strategy).toMatchObject({
      matrix: {
        include: expect.arrayContaining([
          { target: 'darwin-arm64', runner: expected, format: 'tar.gz' },
        ]),
      },
    });
  }
  for (const id of ['check-archives', 'verify-archives']) {
    expect(portable[id].steps.at(-1)).toMatchObject({
      env: { SILICON_RUNNER: expected },
    });
  }
});

it.each(Object.values(REVIEWED_RUNNERS['macos-15']))(
  'requires the selected %s label on both the lost archive and its replacement',
  (runner) => {
    const env = { ...portableEnv, SILICON_RUNNER: runner };
    const rows = targets.map((target) => ({
      ...archiveRow(target),
      ...(target === 'darwin-arm64' ? { ...missed, labels: [runner] } : {}),
    }));
    expect(allocation(rows, plan, env)).toBe('darwin-arm64');
    const replacement = {
      ...archiveRow('darwin-arm64', true),
      labels: [runner],
    };
    const verify = { ...env, MODE: 'verify' };
    expect(allocation([...rows, replacement], plan, verify)).toBe(
      'darwin-arm64',
    );
    expect(() => allocation(rows, plan, portableEnv)).toThrow();
    expect(() =>
      allocation([...rows, archiveRow('darwin-arm64', true)], plan, verify),
    ).toThrow();
    for (const label of ['', 'macos-15-intel', 'unknown']) {
      expect(() =>
        allocation(rows, plan, { ...env, SILICON_RUNNER: label }),
      ).toThrow('Missing or unreviewed Apple silicon runner');
    }
  },
);

it.each([['darwin-x64'], ['darwin-arm64'], ['darwin-arm64,darwin-x64']])(
  'requests only %s and requires fresh smoke evidence before assembly',
  (missing) => {
    const rows = targets.map((target) => ({
      ...archiveRow(target),
      ...(missing.includes(target) ? missed : {}),
    }));
    const initial = { plan: planResult, archives: { result: 'abandoned' } };
    const check = portable['check-archives'];
    expect(allows(check, initial)).toBe(true);
    expect(check.env?.MODE).toBe('archives');
    expect(portable['verify-archives'].env?.MODE).toBe('verify');
    expect(portable['verify-archives'].steps).toBe(check.steps);
    const replace = allocation(rows, plan, portableEnv);
    expect(replace).toBe(missing);
    const proven = {
      ...initial,
      'check-archives': { result: 'success', outputs: { targets: replace } },
    };
    const call = portable['replace-archives'];
    expect(call.with).toEqual({
      ...portable.archives.with,
      replace: '${{ needs.check-archives.outputs.targets }}',
    });
    expect(allows(call, proven)).toBe(true);
    expect(allows(archive.archive, {}, { replace })).toBe(false);
    const selected = targets.slice(3).filter((target) => {
      const job = archive['replace-' + target.split('-')[1]];
      expect(job.steps).toBe(archive.archive.steps);
      expect(job.strategy).toMatchObject({ matrix: { include: [{ target }] } });
      return allows(job, {}, { replace });
    });
    expect(selected).toEqual(missing.split(','));
    for (const options of denied) {
      expect(allows(check, initial, options)).toBe(false);
      expect(allows(call, proven, options)).toBe(false);
    }
    const after = [
      ...rows,
      ...selected.map((target) => archiveRow(target, true)),
    ];
    const verifyEnv = { ...portableEnv, MODE: 'verify' };
    const verified = allocation(after, plan, verifyEnv);
    const final = {
      ...proven,
      'replace-archives': { result: 'success' },
      'verify-archives': { result: 'success', outputs: { targets: verified } },
    };
    expect(allows(portable['verify-archives'], final)).toBe(true);
    expect(allows(portable.assemble, final)).toBe(true);
    expect(allows(portable.assemble, final, { cancel: true })).toBe(false);
    final['verify-archives'].outputs.targets = '';
    expect(allows(portable.assemble, final)).toBe(false);
    expect(() => allocation(after, plan, portableEnv)).toThrow();
    for (const patch of [
      missed,
      { conclusion: 'failure' },
      { steps: [] },
      { run_attempt: 2 },
      { name: 'wrong' },
      { labels: ['linux'] },
    ])
      expect(() =>
        allocation(
          [...after.slice(0, -1), { ...after.at(-1), ...patch }],
          plan,
          verifyEnv,
        ),
      ).toThrow();
    expect(() =>
      allocation(rows, plan, { ...portableEnv, VERSION: version + '2' }),
    ).toThrow();
    const index = targets.indexOf(selected[0]);
    for (const patch of [
      { runner_id: 42 },
      { runner_name: 'mac' },
      { steps: [{ name: 'Record build start' }] },
      { labels: ['xcode-27'] },
      { head_sha: 'b'.repeat(40) },
      { run_id: 42 },
      { conclusion: 'failure' },
    ])
      expect(() =>
        allocation(
          rows.map((row, i) => (i === index ? { ...row, ...patch } : row)),
          plan,
          portableEnv,
        ),
      ).toThrow();
    expect(() => allocation(rows.slice(1), plan, portableEnv)).toThrow();
    expect(() =>
      allocation(
        [{ ...rows[0], ...missed }, ...rows.slice(1)],
        plan,
        portableEnv,
      ),
    ).toThrow();
  },
);

it('uses the complete attempt and the run-scoped plan, and leaves a clean matrix alone', () => {
  for (const job of [
    stage['check-ios'],
    portable['check-archives'],
    portable['verify-archives'],
  ]) {
    expect(job.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(job.steps).toContainEqual(
      expect.objectContaining({
        with: {
          name: 'nightly-cohort-plan-${{ github.run_id }}',
          path: 'native-plan',
        },
      }),
    );
    expect(job.steps.at(-1)).toMatchObject({
      id: 'allocation',
      run: expect.stringContaining(
        'gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT/jobs?per_page=100"',
      ),
    });
    expect(job.steps.at(-1)).toMatchObject({
      run: expect.stringContaining(
        'node scripts/nightly-build-allocation.mjs "$RUNNER_TEMP/jobs.json" native-plan/cohort-plan.json',
      ),
    });
  }
  const clean = { plan: planResult, archives: { result: 'success' } };
  expect(allows(portable['check-archives'], clean)).toBe(false);
  expect(allows(portable.assemble, clean)).toBe(true);
  expect(allows(archive.archive, {})).toBe(true);
  expect(allows(archive['replace-arm64'], {})).toBe(false);
  expect(allows(archive['replace-x64'], {})).toBe(false);
  const rows = targets.map((target) => archiveRow(target));
  expect(allocation(rows, plan, portableEnv)).toBe('none');
  expect(() =>
    allocation([...rows, archiveRow('darwin-x64', true)], plan, portableEnv),
  ).toThrow();
});
