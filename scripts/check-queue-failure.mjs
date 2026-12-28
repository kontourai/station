import { invokedDirectly } from './lib/module-entry.mjs';

// A single read at a work boundary, with no token and no cancellation
// authority. Stale or unavailable data must never suppress verification.
export async function failedQueueCheck(env, request = fetch) {
  const {
    GITHUB_EVENT_NAME: event,
    GITHUB_RUN_ID: run,
    GITHUB_RUN_ATTEMPT: attempt,
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY: repo,
  } = env;
  if (
    event !== 'merge_group' ||
    repo !== 'kontourai/station' ||
    !/^[1-9]\d*$/.test(run) ||
    !/^[1-9]\d*$/.test(attempt) ||
    !/^[a-f0-9]{40}$/.test(sha)
  )
    return null;
  try {
    const response = await request(
      `https://api.github.com/repos/${repo}/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`,
      { signal: AbortSignal.timeout(5000), redirect: 'error' },
    );
    if (!response.ok) return null;
    const { jobs } = await response.json();
    const failed = jobs.find(
      (job) =>
        job.run_id === Number(run) &&
        job.run_attempt === Number(attempt) &&
        job.head_sha === sha &&
        job.status === 'completed' &&
        job.conclusion === 'failure' &&
        [
          'Cold Home first paint',
          'Repository source scans',
          'diff',
          'fast-checks plan',
          'fast-checks statics',
          'fast-checks journeys',
        ].includes(job.name),
    );
    return failed?.name ?? null;
  } catch (error) {
    console.log(
      'Queue state unavailable, continuing verification',
      error.message,
    );
    return null;
  }
}

if (invokedDirectly(import.meta.url)) {
  const failure = await failedQueueCheck(process.env);
  if (failure) {
    console.error(
      `::error::${failure} already failed on this merge candidate. Stopping before more work. Inspect that job first.`,
    );
    process.exitCode = 1;
  }
}
