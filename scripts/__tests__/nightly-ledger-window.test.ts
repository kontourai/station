import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { expect, it, vi } from 'vitest';
import { decideNativeCohort } from '../lib/nightly-cohort-decision.mjs';
import { yieldToFinishingGroup } from '../nightly-ledger-window.mjs';
import { evaluateIf } from './helpers/github-if.js';

const env = { GITHUB_REPOSITORY: 'kontourai/station', GH_TOKEN: 'read' };
const group = {
  id: 10,
  run_attempt: 2,
  head_sha: 'a'.repeat(40),
  head_branch: 'gh-readonly-queue/main/pr-42-base',
  event: 'merge_group',
  status: 'in_progress',
};
const jobs = ['fast-checks', 'Cold Home first paint', 'diff'].map((name) => ({
  name,
  run_id: group.id,
  run_attempt: 2,
  head_sha: group.head_sha,
  conclusion: 'success',
}));

function candidate() {
  return vi
    .fn()
    .mockResolvedValueOnce(Response.json({ workflow_runs: [group] }))
    .mockResolvedValueOnce(Response.json({ jobs }));
}

function ref(branch = group.head_branch, sha = group.head_sha) {
  return Response.json({ ref: `refs/heads/${branch}`, object: { sha } });
}

function clock() {
  let elapsed = 0;
  const wait = vi.fn(async (ms: number) => {
    if (!(ms > 0) || elapsed + ms > 3_600_000) throw new Error('invalid wait');
    elapsed += ms;
  });
  return { wait, now: () => elapsed };
}

it('leaves when the initial group lands even if its queue ref still exists', async () => {
  const request = candidate()
    .mockResolvedValueOnce(ref())
    .mockResolvedValueOnce(ref('main'));
  const { wait, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(request.mock.calls[1][0]).toContain('/runs/10/attempts/2/jobs');
  expect(request.mock.calls[2][0]).toContain(
    `/git/ref/heads/${group.head_branch}`,
  );
  expect(request.mock.calls[3][0]).toContain('/git/ref/heads/main');
  expect(wait.mock.calls).toEqual([[30_000]]);
});

it('follows only the original group when main moves and the group is replaced', async () => {
  const request = candidate()
    .mockResolvedValueOnce(ref())
    .mockResolvedValueOnce(ref('main', 'b'.repeat(40)))
    .mockResolvedValueOnce(ref(group.head_branch, 'c'.repeat(40)));
  const { wait, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(wait.mock.calls).toEqual([[30_000], [30_000]]);
  expect(request).toHaveBeenCalledTimes(5);
  expect(request.mock.calls[4][0]).toBe(request.mock.calls[2][0]);
});

it('waits through an unreadable observation and leaves on deletion', async () => {
  const request = candidate()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const { wait, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(now()).toBe(60_000);
  expect(request).toHaveBeenCalledTimes(4);
});

it('bounds the wait including slow reads when the group never leaves', async () => {
  const { wait, now } = clock();
  const request = candidate().mockImplementation(async (url: string) => {
    await wait(2_000);
    return url.endsWith('/main') ? ref('main', 'b'.repeat(40)) : ref();
  });
  await yieldToFinishingGroup(env, request, wait, now);
  expect(now()).toBe(3_600_000);
  expect(request).toHaveBeenCalledTimes(2 + 119 * 2);
});

type Workflow = {
  jobs: Record<
    string,
    {
      if: string;
      'timeout-minutes': number;
      steps: { id?: string; if?: string; run?: string }[];
    }
  >;
};

it('cancellation during the wait prevents native token and writes and leaves the fence', async () => {
  const workflow = load(
    readFileSync('.github/workflows/nightly-native-cohort.yml', 'utf8'),
  ) as Workflow;
  const record = workflow.jobs['record-native-completion'];
  expect(record['timeout-minutes']).toBe(95);
  const timing = record.steps.findIndex((step) =>
    step.run?.includes('node scripts/nightly-ledger-window.mjs'),
  );
  const verify = record.steps.findIndex(
    (step) => step.id === 'final_attestation',
  );
  expect(verify).toBeGreaterThan(-1);
  expect(timing).toBeGreaterThan(verify);
  const cancel = vi.fn().mockRejectedValue(new Error('cancelled'));
  await expect(yieldToFinishingGroup(env, candidate(), cancel)).rejects.toThrow(
    'cancelled',
  );
  for (const id of ['ledger_token', 'durable_ledger', 'nightly_marker']) {
    const index = record.steps.findIndex((step) => step.id === id);
    expect(index).toBeGreaterThan(timing);
    expect(
      evaluateIf(record.steps[index].if ?? 'success()', {
        cancelled: true,
        priorSuccess: false,
        steps: { durable_ledger: { outputs: {} } },
      }),
    ).toBe(false);
  }
  expect(
    evaluateIf(workflow.jobs['clear-promotion-fence'].if, {
      cancelled: true,
      needs: { 'create-promotion-fence': { result: 'success' } },
    }),
  ).toBe(false);
  const caller = load(
    readFileSync('.github/workflows/nightly.yml', 'utf8'),
  ) as Workflow;
  expect(
    caller.jobs['record-cli-ledger'].steps.some((step) =>
      step.run?.includes('nightly-ledger-window'),
    ),
  ).toBe(false);
});

it('the next plan blocks on a fence and names missing native rows after reconciliation', () => {
  const stage = readFileSync(
    '.github/workflows/nightly-native-stage.yml',
    'utf8',
  );
  const guard = stage.indexOf('assert-promotion-fence-tag-object');
  const decide = stage.indexOf('- id: decide');
  expect(guard).toBeGreaterThan(-1);
  expect(decide).toBeGreaterThan(guard);
  expect(stage.slice(guard, decide)).toMatch(/earlier cohort[^\n]+\n\s+exit 1/);
  const source = { markerSha: group.head_sha, candidateSha: group.head_sha };
  const plan = decideNativeCohort({
    headSha: group.head_sha,
    platforms: { android: source, macos: source },
    ledgerEntries: [],
  });
  expect(plan.build).toBe(true);
  expect(plan.reasons).toEqual(
    expect.arrayContaining([
      expect.stringContaining('no nightly-android entry'),
      expect.stringContaining('no nightly-desktop entry'),
    ]),
  );
});

it.each([
  ['no running group', [], jobs],
  ['wrong branch', [{ ...group, head_branch: 'main' }], jobs],
  ['incomplete', [group], jobs.slice(1)],
  [
    'failed',
    [group],
    [
      ...jobs,
      { ...jobs[0], name: 'Merge-queue regression', conclusion: 'failure' },
    ],
  ],
  [
    'different head',
    [group],
    jobs.map((job) => ({ ...job, head_sha: 'b'.repeat(40) })),
  ],
  ['stale attempt', [group], jobs.map((job) => ({ ...job, run_attempt: 1 }))],
] as const)(
  'records immediately with %s',
  async (_reason, workflow_runs, observed) => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ workflow_runs }))
      .mockResolvedValueOnce(Response.json({ jobs: observed }));
    const wait = vi.fn();
    await yieldToFinishingGroup(env, request, wait);
    expect(wait).not.toHaveBeenCalled();
  },
);

it('never holds release evidence on an unreadable queue', async () => {
  const wait = vi.fn();
  await yieldToFinishingGroup(
    env,
    vi.fn().mockRejectedValue(new Error('unavailable')),
    wait,
  );
  expect(wait).not.toHaveBeenCalled();
});
