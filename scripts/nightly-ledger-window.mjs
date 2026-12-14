import { setTimeout as sleep } from 'node:timers/promises';
import { invokedDirectly } from './lib/module-entry.mjs';

// One bounded observation before the batched Nightly write. Never wait for
// a busy queue to drain, and never change what gets recorded or retried.
export async function yieldToFinishingGroup(
  env,
  request = fetch,
  wait = sleep,
) {
  const repo = env.GITHUB_REPOSITORY;
  if (repo !== 'kontourai/station' || !env.GH_TOKEN) return;
  const signal = AbortSignal.timeout(8000);
  const read = async (path) => {
    const response = await request(
      `https://api.github.com/repos/${repo}/actions/${path}`,
      {
        signal,
        redirect: 'error',
        headers: { Authorization: `Bearer ${env.GH_TOKEN}` },
      },
    );
    if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
    return response.json();
  };
  try {
    const { workflow_runs } = await read(
      'workflows/ci.yml/runs?event=merge_group&status=in_progress&per_page=10',
    );
    const active = workflow_runs.filter(
      (run) =>
        run.event === 'merge_group' &&
        run.status === 'in_progress' &&
        /^gh-readonly-queue\/main\/pr-/.test(run.head_branch) &&
        /^[a-f0-9]{40}$/.test(run.head_sha) &&
        Number.isSafeInteger(run.id) &&
        Number.isSafeInteger(run.run_attempt),
    );
    // Runs arrive newest first. The earliest group is first in line to land.
    const group = active.at(-1);
    if (!group) return;
    const { jobs } = await read(
      `runs/${group.id}/attempts/${group.run_attempt}/jobs?per_page=100`,
    );
    const current = jobs.filter(
      (job) =>
        job.head_sha === group.head_sha &&
        job.run_id === group.id &&
        job.run_attempt === group.run_attempt,
    );
    if (
      current.some((job) =>
        ['failure', 'timed_out', 'cancelled'].includes(job.conclusion),
      )
    )
      return;
    if (
      !['fast-checks', 'Cold Home first paint', 'diff'].every((name) =>
        current.some(
          (job) => job.name === name && job.conclusion === 'success',
        ),
      )
    )
      return;
    console.log(
      `Merge group ${group.head_sha} passed source, first paint and diff. Allowing 90s to land before recording Nightly.`,
    );
    await wait(90_000);
  } catch (error) {
    console.log(
      `::warning::Queue timing unavailable. Recording Nightly now. ${error.message}`,
    );
  }
}

if (invokedDirectly(import.meta.url)) await yieldToFinishingGroup(process.env);
