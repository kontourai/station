import { expect, it, vi } from 'vitest';
import { failedQueueCheck } from '../check-queue-failure.mjs';

const env = {
  GITHUB_EVENT_NAME: 'merge_group',
  GITHUB_REPOSITORY: 'kontourai/station',
  GITHUB_RUN_ID: '291',
  GITHUB_RUN_ATTEMPT: '2',
  GITHUB_SHA: 'a'.repeat(40),
};
const failure = {
  name: 'Cold Home first paint',
  run_id: 291,
  run_attempt: 2,
  head_sha: env.GITHUB_SHA,
  status: 'completed',
  conclusion: 'failure',
};

it('stops expensive work only for a confirmed failure on this candidate and attempt', async () => {
  const request = vi.fn(async () => Response.json({ jobs: [failure] }));
  expect(
    await failedQueueCheck(
      { ...env, GITHUB_EVENT_NAME: 'pull_request_target' },
      request,
    ),
  ).toBeNull();
  expect(request).not.toHaveBeenCalled();
  expect(await failedQueueCheck(env, request)).toBe('Cold Home first paint');
  expect(
    await failedQueueCheck(env, async () =>
      Response.json({
        jobs: [{ ...failure, name: 'Repository source scans' }],
      }),
    ),
  ).toBe('Repository source scans');
  expect(
    await failedQueueCheck(env, async () =>
      Response.json({ jobs: [{ ...failure, name: 'fast-checks journeys' }] }),
    ),
  ).toBe('fast-checks journeys');
  expect(request).toHaveBeenCalledWith(
    'https://api.github.com/repos/kontourai/station/actions/runs/291/attempts/2/jobs?per_page=100',
    expect.anything(),
  );
  for (const override of [
    { run_attempt: 1 },
    { head_sha: 'b'.repeat(40) },
    { run_id: 292 },
    { name: 'PR title status publisher' },
    { status: 'in_progress' },
    { conclusion: 'cancelled' },
    { conclusion: 'success' },
  ]) {
    expect(
      await failedQueueCheck(env, async () =>
        Response.json({ jobs: [{ ...failure, ...override }] }),
      ),
    ).toBeNull();
  }
  expect(
    await failedQueueCheck(
      env,
      async () => new Response(null, { status: 403 }),
    ),
  ).toBeNull();
});
