import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { expect, it, vi } from 'vitest';
import { decideNativeCohort } from '../lib/nightly-cohort-decision.mjs';
import { yieldToFinishingGroup } from '../nightly-ledger-window.mjs';
import { evaluateIf } from './helpers/github-if.js';

const env = { GITHUB_REPOSITORY: 'kontourai/station', GH_TOKEN: 'read' };
const base = 'b'.repeat(40);
const group = {
  path: '.github/workflows/ci.yml',
  id: 10,
  run_attempt: 2,
  head_sha: 'a'.repeat(40),
  head_branch: `gh-readonly-queue/main/pr-42-${base}`,
  event: 'merge_group',
  status: 'in_progress',
};
const live = {
  ref: `refs/heads/${group.head_branch}`,
  object: { sha: group.head_sha },
};
const jobs = ['fast-checks', 'Cold Home first paint', 'diff'].map((name) => ({
  name,
  run_id: group.id,
  run_attempt: 2,
  head_sha: group.head_sha,
  conclusion: 'success',
}));
function front(refs = [live]) {
  return vi
    .fn()
    .mockResolvedValueOnce(ref('main', base))
    .mockResolvedValueOnce(Response.json(refs))
    .mockResolvedValueOnce(
      Response.json([
        {
          type: 'required_status_checks',
          parameters: {
            required_status_checks: [
              ...jobs.map(({ name }) => ({ context: name })),
              { context: 'build-ios-verification' },
            ],
          },
        },
      ]),
    );
}
function candidate() {
  return front()
    .mockResolvedValueOnce(Response.json({ workflow_runs: [group] }))
    .mockResolvedValueOnce(Response.json({ jobs }));
}

function ref(branch = group.head_branch, sha = group.head_sha) {
  return Response.json({ ref: `refs/heads/${branch}`, object: { sha } });
}

function clock() {
  let elapsed = 0;
  const delays: number[] = [];
  function wait<T = void>(ms?: number, value?: T): Promise<T>;
  async function wait(ms = 0, value?: unknown) {
    if (!(ms > 0) || elapsed + ms > 3_600_000) throw new Error('invalid wait');
    delays.push(ms);
    elapsed += ms;
    return value;
  }
  return { wait, delays, now: () => elapsed };
}

it('leaves when the initial group lands even if its queue ref still exists', async () => {
  const request = candidate()
    .mockResolvedValueOnce(ref())
    .mockResolvedValueOnce(ref('main'));
  const { wait, delays, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(request.mock.calls[4][0]).toContain('/runs/10/attempts/2/jobs');
  expect(request.mock.calls[5][0]).toContain(
    `/git/ref/heads/${group.head_branch}`,
  );
  expect(request.mock.calls[6][0]).toContain('/git/ref/heads/main');
  expect(delays).toEqual([60_000]);
});

it('follows only the original group when main moves and the group is replaced', async () => {
  const request = candidate()
    .mockResolvedValueOnce(ref())
    .mockResolvedValueOnce(ref('main', 'c'.repeat(40)))
    .mockResolvedValueOnce(Response.json({ workflow_runs: [] }))
    .mockResolvedValueOnce(ref(group.head_branch, 'c'.repeat(40)));
  const { wait, delays, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(delays).toEqual([60_000, 60_000]);
  expect(request).toHaveBeenCalledTimes(9);
  expect(request.mock.calls[8][0]).toBe(request.mock.calls[5][0]);
});

it('waits through an unreadable observation and leaves on deletion', async () => {
  const request = candidate()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const { wait, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(now()).toBe(120_000);
  expect(request).toHaveBeenCalledTimes(7);
});

it('bounds the wait including slow reads when the group never leaves', async () => {
  const { wait, now } = clock();
  const request = candidate().mockImplementation(async (url: string) => {
    await wait(2_000);
    if (url.includes('/actions/runs?'))
      return Response.json({ workflow_runs: [] });
    return url.endsWith('/main') ? ref('main', 'b'.repeat(40)) : ref();
  });
  await yieldToFinishingGroup(env, request, wait, now);
  expect(now()).toBe(3_600_000);
  expect(request).toHaveBeenCalledTimes(5 + 59 * 3);
});

type Workflow = {
  jobs: Record<
    string,
    {
      if: string;
      needs?: string[];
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
  expect(caller.jobs['record-cli-ledger'].needs).toContain('native-cohort');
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

it('waits after CI finishes at 23:15:20 until the iOS build finishes at 23:43 (#7110)', async () => {
  const later = {
    ref: `refs/heads/gh-readonly-queue/main/pr-1-${group.head_sha}`,
    object: { sha: 'c'.repeat(40) },
  };
  const request = front([later, live]).mockImplementation(
    async (url: string) => {
      if (url.includes('/actions/runs?')) {
        return Response.json({
          workflow_runs: [
            { ...group, status: 'completed', conclusion: 'success' },
            { ...group, id: 11, path: '.github/workflows/build-ios.yml' },
          ],
        });
      }
      if (url.endsWith('/heads/main')) return ref('main', base);

      return now() >= 1_660_000 ? new Response(null, { status: 404 }) : ref();
    },
  );
  const { wait, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(request.mock.calls[1][0]).toContain(
    '/git/matching-refs/heads/gh-readonly-queue/main/',
  );
  expect(request.mock.calls[3][0]).toContain(`head_sha=${group.head_sha}`);
  expect(request.mock.calls[4][0]).toContain(group.head_branch);
  expect(now()).toBe(1_680_000);
});
it('waits at 20:22 with only diff green and first paint still pending (#7103)', async () => {
  const request = front()
    .mockResolvedValueOnce(Response.json({ workflow_runs: [group] }))
    .mockResolvedValueOnce(
      Response.json({
        jobs: jobs.map((job) =>
          job.name === 'diff' ? job : { ...job, conclusion: null },
        ),
      }),
    )
    .mockResolvedValueOnce(ref())
    .mockResolvedValueOnce(ref('main', base))
    .mockResolvedValueOnce(Response.json({ workflow_runs: [group] }))
    .mockResolvedValueOnce(Response.json({ jobs }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const { wait, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(now()).toBe(120_000);
});
it.each([
  ['absent', []],
  ['wrong branch', [{ ...live, ref: 'refs/heads/main' }]],
  ['ambiguous', [live, live]],
  ['old base', [{ ...live, ref: live.ref.replace(base, 'f'.repeat(40)) }]],
] as const)('records now when the front is %s', async (_, refs) => {
  const wait = vi.fn();
  await yieldToFinishingGroup(env, front([...refs]), wait);
  expect(wait).not.toHaveBeenCalled();
});
it('leaves on a required failure observed during the wait', async () => {
  const request = candidate()
    .mockResolvedValueOnce(ref())
    .mockResolvedValueOnce(ref('main', base))
    .mockResolvedValueOnce(Response.json({ workflow_runs: [group] }))
    .mockResolvedValueOnce(
      Response.json({ jobs: [{ ...jobs[0], conclusion: 'failure' }] }),
    );
  const { wait, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(now()).toBe(60_000);
});
it.each(['success', 'failure'])(
  'uses the iOS verdict %s even if the first Mac was lost',
  async (conclusion) => {
    const ios = {
      ...group,
      path: '.github/workflows/build-ios.yml',
      status: 'completed',
      conclusion: 'failure',
    };
    const verdict = { ...jobs[0], name: 'build-ios-verification', conclusion };
    const request = front()
      .mockResolvedValueOnce(Response.json({ workflow_runs: [ios] }))
      .mockResolvedValueOnce(
        Response.json({
          jobs: [
            {
              ...verdict,
              name: 'iOS build attempt 1',
              conclusion: 'cancelled',
            },
            { ...verdict, run_attempt: 1, conclusion: 'failure' },
            { ...verdict, head_sha: base, conclusion: 'failure' },
            verdict,
          ],
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const { wait, now } = clock();
    await yieldToFinishingGroup(env, request, wait, now);
    expect(now()).toBe(conclusion === 'success' ? 60_000 : 0);
  },
);
it('a queue ref can precede all workflow runs', async () => {
  const request = front()
    .mockResolvedValueOnce(Response.json({ workflow_runs: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const { wait, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(now()).toBe(60_000);
});

it('a denied rules read cannot discard an observed queue ref', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(ref('main', base))
    .mockResolvedValueOnce(Response.json([live]))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const { wait, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(now()).toBe(60_000);
});

it('ignores failed runs of a previous attempt or another queue ref', async () => {
  const failed = { ...group, status: 'completed', conclusion: 'failure' };
  const request = front()
    .mockResolvedValueOnce(
      Response.json({
        workflow_runs: [
          { ...failed, run_attempt: 1 },
          { ...group, status: 'completed', conclusion: 'success' },
          { ...failed, id: 11, head_branch: 'main' },
          { ...failed, id: 12, head_sha: base },
        ],
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const { wait, now } = clock();
  await yieldToFinishingGroup(env, request, wait, now);
  expect(request.mock.calls[4][0]).toContain(group.head_branch);
  expect(now()).toBe(60_000);
});

it('never holds release evidence on an unreadable queue', async () => {
  const wait = vi.fn();
  await yieldToFinishingGroup(
    env,
    vi.fn().mockRejectedValue(new Error('unavailable')),
    wait,
  );
  expect(wait).not.toHaveBeenCalled();
});
