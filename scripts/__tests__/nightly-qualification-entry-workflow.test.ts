import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { VERIFIED_PNPM_SETUP_ACTION } from '../actionlint-gate.mjs';

type Step = {
  id?: string;
  if?: string;
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
  'continue-on-error'?: boolean;
};
type Job = {
  name?: string;
  needs?: string | string[];
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  secrets?: unknown;
  concurrency?: { group: string; 'cancel-in-progress': boolean };
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  steps?: Step[];
};
type Workflow = {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: { group: string; 'cancel-in-progress': boolean };
  jobs: Record<string, Job>;
};

const workflowsDir = resolve(import.meta.dirname, '../../.github/workflows');
const read = (name: string) =>
  load(readFileSync(join(workflowsDir, name), 'utf8')) as Workflow;
const qualification = read('main-qualification.yml');
const nightly = read('nightly.yml');
const expr = (inner: string) => `\${{ ${inner} }}`;
describe('independent scheduled delivery and full qualification', () => {
  it('does not arm a pnpm cache save when the exact CLI source is already published', () => {
    const steps = nightly.jobs['nightly-cli'].steps ?? [];
    const decision = steps.findIndex((step) => step.id === 'cli_source_decide');
    const cache = steps.findIndex((step) => step.with?.cache === 'pnpm');
    expect(decision).toBeGreaterThanOrEqual(0);
    expect(cache).toBeGreaterThan(decision);
    expect(steps[cache].if).toBe(
      "steps.cli_source_decide.outputs.build == 'true'",
    );
  });
  it('warms the version-bound Chromium cache only inside the admitted main source gate', () => {
    const gate = nightly.jobs['test-gate'];
    expect(gate.if).toBe(
      expr(
        "github.ref == 'refs/heads/main' && needs.delivery-decide.outputs.publish == 'true'",
      ),
    );
    const steps = gate.steps ?? [];
    const cache = steps.findIndex((step) => step.name === 'Cache Chromium');
    const install = steps.findIndex((step) => step.name === 'Install Chromium');
    expect(cache).toBeGreaterThanOrEqual(0);
    expect(steps[cache].uses).toBe(
      'actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9',
    );
    expect(steps[cache]['continue-on-error']).toBe(true);
    expect(steps[cache].with).toEqual({
      path: '~/.cache/ms-playwright',
      key: `station-playwright-v1-\${{ runner.os }}-\${{ runner.arch }}-\${{ hashFiles('pnpm-lock.yaml') }}`,
    });
    expect(install).toBeGreaterThan(cache);
    expect(steps[install].run).toContain('npx playwright install chromium');
  });
  it.each(['test-gate', 'nightly-cli'])(
    '%s selects verified pnpm before Node package caching and managed install',
    (jobId) => {
      const steps = nightly.jobs[jobId].steps ?? [];
      const setup = steps.findIndex(
        (step) => step.name === 'Setup pinned pnpm',
      );
      const node = steps.findIndex((step) =>
        step.uses?.startsWith('actions/setup-node@'),
      );
      const install = steps.findIndex((step) =>
        step.run
          ?.split('\n')
          .some((line) => line.trim() === 'npm run dependencies:ci'),
      );
      expect(setup).toBeGreaterThanOrEqual(0);
      expect(steps[setup].uses).toBe(VERIFIED_PNPM_SETUP_ACTION);
      expect(steps[setup].with).toBeUndefined();
      expect(node).toBeGreaterThan(setup);
      expect(install).toBeGreaterThan(node);
      expect(steps[node].with).toEqual({
        'node-version-file': '.nvmrc',
        cache: 'pnpm',
        'cache-dependency-path': 'pnpm-lock.yaml',
      });
    },
  );

  it('concentrates full qualification every six hours without making Nightly wait', () => {
    expect(Object.keys(qualification.on).sort()).toEqual([
      'schedule',
      'workflow_dispatch',
    ]);
    expect(qualification.on.schedule).toEqual([{ cron: '17 */6 * * *' }]);
    expect(Object.keys(qualification.jobs)).toEqual([
      'qualification',
      'delivery-validation',
      'selection-accuracy',
    ]);
    expect(qualification.jobs['delivery-validation'].needs).toEqual([
      'qualification',
    ]);
    expect(qualification.jobs['delivery-validation'].if).toBe(
      "needs.qualification.result == 'success'",
    );
    expect(qualification.jobs['delivery-validation'].uses).toBe(
      './.github/workflows/delivery-validation.yml',
    );
    expect(qualification.jobs.qualification.with?.source_sha).toBe(
      expr('github.sha'),
    );
    expect(Object.keys(nightly.on).sort()).toEqual([
      'schedule',
      'workflow_dispatch',
    ]);
    expect(nightly.on.schedule).toEqual([{ cron: '47 * * * *' }]);
    expect(nightly.jobs['full-regression']).toBeUndefined();
    expect(nightly.jobs['test-gate'].needs).toEqual(['delivery-decide']);
    expect(nightly.jobs['test-gate'].if).toContain(
      "needs.delivery-decide.outputs.publish == 'true'",
    );
    expect(nightly.concurrency).toEqual({
      group: 'nightly',
      'cancel-in-progress': false,
    });
  });

  it('retains real source usability evidence and decides cadence before expensive work', () => {
    const decide = nightly.jobs['delivery-decide'];
    expect(decide.needs).toBeUndefined();
    const run = decide.steps?.find((step) => step.id === 'decide')?.run;
    expect(run).toContain('--ledger-ref origin/main');
    expect(run).toContain('refs/tags/nightly-version-code/*');
    const commands = nightly.jobs['test-gate'].steps
      ?.map((step) => step.run)
      .join('\n');
    for (const command of [
      'npm run native-platform:ratchet',
      'npm run lint:check',
      'node scripts/typecheck-aggregate.mjs',
      'npm run test:e2e:pr-smoke',
    ])
      expect(commands).toContain(command);
  });
});

it('passes Actions read permission through both publisher callers', () => {
  const cohort = read('nightly-native-cohort.yml');
  expect(nightly.jobs['native-cohort'].permissions?.actions).toBe('read');
  for (const name of ['promote-android', 'promote-macos'])
    expect(cohort.jobs[name].permissions?.actions).toBe('read');
});

it('requests one hosted macOS runner at a time while staging the native cohort', () => {
  const stage = read('nightly-native-stage.yml');
  const needsOf = (job: Job) =>
    Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : [];
  // GitHub schedules a job once every job in its transitive `needs` closure
  // has settled, so the closure is what decides when a build can start.
  const ancestors = (id: string, seen = new Set<string>()): Set<string> => {
    for (const parent of needsOf(stage.jobs[id])) {
      if (seen.has(parent)) continue;
      seen.add(parent);
      ancestors(parent, seen);
    }
    return seen;
  };
  const builds = Object.keys(stage.jobs).filter((id) =>
    id.startsWith('stage-'),
  );
  // Pinned independently, so a renamed or added platform build is noticed.
  expect(builds).toEqual([
    'stage-android',
    'stage-macos',
    'stage-macos-2',
    'stage-macos-3',
    'stage-ios',
    'stage-ios-2',
    'stage-linux',
    'stage-windows',
  ]);
  const guard = expr(
    "github.ref == 'refs/heads/main' && inputs.source_sha == github.sha && needs.plan-cohort.outputs.build == 'true'",
  );
  for (const id of [
    'stage-android',
    'stage-macos',
    'stage-windows',
    'stage-linux',
  ]) {
    expect([...ancestors(id)], id).toEqual(['plan-cohort']);
    expect(stage.jobs[id].if, id).toBe(guard);
  }
  expect([...ancestors('stage-ios')].sort()).toEqual([
    'check-mac-1',
    'check-mac-2',
    'plan-cohort',
    'stage-macos',
    'stage-macos-2',
    'stage-macos-3',
  ]);
  // Treat macOS as a scheduling dependency. The successful plan still owns
  // iOS admission even if the macOS job failed.
  expect(stage.jobs['stage-ios'].if).toBe(
    expr(
      "!cancelled() && needs.plan-cohort.result == 'success' && github.ref == 'refs/heads/main' && inputs.source_sha == github.sha && needs.plan-cohort.outputs.build == 'true'",
    ),
  );
  // The desktop manifest needs all three desktop builds.
  expect(needsOf(stage.jobs['assemble-desktop']).sort()).toEqual([
    'plan-cohort',
    'stage-linux',
    'stage-macos',
    'stage-macos-2',
    'stage-macos-3',
    'stage-windows',
  ]);
});
describe('Nightly publication admission', () => {
  const gatedJobs = [
    'station-weight',
    'fleet-staging',
    'native-cohort',
    'native-reservation',
    'portable-nightly',
    'nightly-cli',
  ];
  const evaluate = (
    condition: string,
    needs: Record<string, unknown>,
    sha: string,
    cancelled = false,
  ) => {
    const expression = condition
      .slice(3, -2)
      .replace(/needs\.([\w-]+)/g, 'needs["$1"]');
    return Function(
      'needs',
      'github',
      'inputs',
      'always',
      'cancelled',
      `return (${expression})`,
    )(
      needs,
      { ref: 'refs/heads/main', sha, event_name: 'schedule' },
      {},
      () => true,
      () => cancelled,
    );
  };
  it.each(gatedJobs)(
    '%s requires a successful source gate and binds its event SHA',
    (id) => {
      const job = nightly.jobs[id];
      const sha = 'a'.repeat(40);
      const needs = {
        'test-gate': { result: 'success', outputs: { source_sha: sha } },
        'native-stage': {
          result: 'success',
          outputs: { build: 'true', bundle_version: '123' },
        },
        'native-reservation': {
          result: 'success',
          outputs: {
            build: 'true',
            version_code: '123',
            published: 'false',
            stage: 'ready',
          },
        },
      };
      expect(evaluate(job.if ?? '', needs, sha)).toBe(true);
      for (const result of ['failure', 'cancelled', 'skipped'])
        expect(
          evaluate(
            job.if ?? '',
            { ...needs, 'test-gate': { result, outputs: { source_sha: sha } } },
            sha,
          ),
        ).toBe(false);
      expect(evaluate(job.if ?? '', needs, 'b'.repeat(40))).toBe(false);
      expect(evaluate(job.if ?? '', needs, sha, true)).toBe(false);
      expect(job.needs).toContain('test-gate');
    },
  );
  it('rejects a requested source other than the event SHA', () => {
    const source = nightly.jobs['test-gate'].steps?.find(
      (step) => step.id === 'source',
    );
    expect(source?.run).toContain('test "$source_sha" = "$GITHUB_SHA"');
    expect(source?.run).toContain(
      '[ "$REQUESTED_SOURCE_SHA" != "$GITHUB_SHA" ]',
    );
  });
});
