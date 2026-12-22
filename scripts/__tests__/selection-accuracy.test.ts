import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { FAST_CHECKS_PLAN_KIND } from '../lib/fast-checks-shards.mjs';
import { phaseJobManifest } from '../run-full-regression-phases.mjs';
import { compareSelection, reportSelection } from '../selection-accuracy.mjs';

const temp = trackTempDirs();
const base = 'a'.repeat(40);
const source = 'b'.repeat(40);
const run = {
  head_sha: source,
  id: '24',
  run_attempt: '2',
  conclusion: 'failure',
};
const selected = 'src-ui/a.test.ts';
const omitted = 'scripts/__tests__/b.test.ts';
const plan = {
  schemaVersion: 1,
  kind: FAST_CHECKS_PLAN_KIND,
  headSha: source,
  base,
  mergeBase: base,
  shardCount: 1,
  fileCount: 1,
  groups: [{ resourceGroup: 'ordinary', files: [selected] }],
  deferredLanes: [],
};
const label = 'Ordinary corpus 1-2 of 8';
const jobs = [
  {
    name: `qualification / ${label}`,
    status: 'completed',
    conclusion: 'failure',
    steps: [{ name: 'Run full-regression phases', conclusion: 'failure' }],
  },
];
const phase = 'test-full-ordinary-1-of-8';
const group = {
  group: 'ordinary',
  exitStatus: 1,
  signal: null,
  failedTests: [selected, omitted, omitted].map((file, index) => ({
    file,
    titlePath: [`case ${index}`],
  })),
  failedFiles: [],
  runnerErrors: [],
  counts: {
    reporterFailedTests: 3,
    reporterFailedFiles: 2,
    unhandledErrors: 0,
  },
  explained: true,
};
const manifest = phaseJobManifest(
  [{ id: phase }],
  [{ id: phase, status: 1, error: null }],
  new Map([[phase, { groups: [group], errors: [] }]]),
  {
    jobLabel: label,
    sourceSha: source,
    runId: run.id,
    runAttempt: run.run_attempt,
  },
);
const input = { plan, base, run, manifests: [{ manifest }], jobs };

test('the report reads the downloaded plan and attempt manifests and counts failing files once', async () => {
  const root = temp('selection-accuracy-');
  const env = {
    GITHUB_SHA: source,
    GITHUB_RUN_ID: run.id,
    GITHUB_RUN_ATTEMPT: run.run_attempt,
    PLAN_BASE: base,
    PLAN_RUN: '42',
    RUNNER_TEMP: root,
    GITHUB_STEP_SUMMARY: join(root, 'summary'),
  };
  for (const [dir, name, value] of [
    ['selection-plan', 'fast-checks-plan.json', plan],
    ['selection-manifests', 'job-manifest.json', manifest],
  ] as const) {
    mkdirSync(join(root, dir));
    writeFileSync(join(root, dir, name), JSON.stringify(value));
  }
  await reportSelection(env, async (path: string) => {
    expect(path).toBe('actions/runs/24/attempts/2/jobs');
    return jobs;
  });
  expect(
    JSON.parse(readFileSync(join(root, 'selection-accuracy.json'), 'utf8')),
  ).toMatchObject({
    status: 'compared',
    selected: [selected],
    missed: [omitted],
    deferred: [],
    queueRun: '42',
  });
  expect(readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8')).toContain(omitted);
  writeFileSync(join(root, 'selection-plan', 'fast-checks-plan.json'), '{');
  expect(await reportSelection(env)).toMatchObject({ status: 'inconclusive' });
});

test('provisional coverage and incomplete jobs do not create misses', () => {
  expect(
    compareSelection({
      ...input,
      plan: { ...plan, deferredLanes: [{ id: 'test-full' }] },
    }),
  ).toMatchObject({ missed: [], deferred: [omitted], selected: [selected] });
  expect(
    compareSelection({
      ...input,
      jobs: [
        ...jobs,
        { ...jobs[0], name: 'qualification / Exclusive corpora' },
      ],
    }),
  ).toMatchObject({ status: 'partial', unmatchedJobs: 1 });
  for (const override of [
    { base: source },
    { plan: { ...plan, headSha: base } },
    { plan: { ...plan, mergeBase: source } },
    { plan: { ...plan, fileCount: 0 } },
    { manifests: [] },
    { manifests: [{ manifest }, { manifest }] },
    { jobs: [{ ...jobs[0], conclusion: 'cancelled' }] },
    ...[
      { sourceSha: base },
      { runAttempt: '1' },
      { runId: '33' },
      { complete: false },
      { producer: 'e2e-suite' },
    ].map((change) => ({
      manifests: [{ manifest: { ...manifest, ...change } }],
    })),
  ]) {
    expect(compareSelection({ ...input, ...override })).toMatchObject({
      status: 'inconclusive',
    });
  }
});

test('only failed main qualification invokes the read-only advisory job', () => {
  const workflow = load(
    readFileSync('.github/workflows/main-qualification.yml', 'utf8'),
  ) as {
    jobs: Record<
      string,
      { steps: { run?: string; with?: Record<string, string> }[] }
    >;
  };
  const job = workflow.jobs['selection-accuracy'];
  expect(job).toMatchObject({
    needs: ['qualification'],
    if: `\${{ !cancelled() && needs.qualification.result == 'failure' }}`,
    'continue-on-error': true,
  });
  expect(job.steps.map((s) => s.run).filter(Boolean)).toEqual([
    'node scripts/selection-accuracy.mjs lookup',
    'node scripts/selection-accuracy.mjs report',
  ]);
  expect(job.steps.find((s) => s.with?.['run-id'])?.with).toMatchObject({
    name: `fast-checks-plan-\${{ steps.queue.outputs.run_id }}`,
    'run-id': `\${{ steps.queue.outputs.run_id }}`,
  });
});
