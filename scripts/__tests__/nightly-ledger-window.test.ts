import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { expect, it, vi } from 'vitest';
import { yieldToFinishingGroup } from '../nightly-ledger-window.mjs';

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

it('yields once only to a finishing candidate, before minting the app token', async () => {
  const workflow = load(
    readFileSync('.github/workflows/nightly-native-cohort.yml', 'utf8'),
  ) as { jobs: Record<string, { steps: { id?: string; run?: string }[] }> };
  const steps = workflow.jobs['record-native-completion'].steps;
  const timing = steps.findIndex((step) =>
    step.run?.startsWith('node scripts/nightly-ledger-window.mjs'),
  );
  expect(timing).toBeGreaterThan(
    steps.findIndex((step) => step.id === 'final_attestation'),
  );
  expect(timing).toBeLessThan(
    steps.findIndex((step) => step.id === 'ledger_token'),
  );
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ workflow_runs: [group] }))
    .mockResolvedValueOnce(Response.json({ jobs }));
  const wait = vi.fn();
  await yieldToFinishingGroup(env, request, wait);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][0]).toContain('/runs/10/attempts/2/jobs');
  expect(wait.mock.calls).toEqual([[90000]]);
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
