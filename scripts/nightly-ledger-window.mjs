import { setTimeout as sleep } from 'node:timers/promises';
import { invokedDirectly } from './lib/module-entry.mjs';

const windowMs = 60 * 60_000;
const intervalMs = 30_000;

// The CI run can finish before a required sibling. Follow the original
// queue ref, never a successor or the lifetime of the CI run itself.
export async function yieldToFinishingGroup(
  env,
  request = fetch,
  wait = sleep,
  now = () => performance.now(),
) {
  const repo = env.GITHUB_REPOSITORY;
  if (repo !== 'kontourai/station' || !env.GH_TOKEN) return;
  const deadline = now() + windowMs;
  const initial = AbortSignal.timeout(8000);
  const read = async (path, signal = initial, allowMissing = false) => {
    const response = await request(
      `https://api.github.com/repos/${repo}/${path}`,
      {
        signal,
        redirect: 'error',
        headers: { Authorization: `Bearer ${env.GH_TOKEN}` },
      },
    );
    if (allowMissing && response.status === 404) return undefined;
    if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
    return response.json();
  };
  let group;
  try {
    const { workflow_runs } = await read(
      'actions/workflows/ci.yml/runs?event=merge_group&status=in_progress&per_page=10',
    );
    const active = workflow_runs.filter(
      (run) =>
        run.event === 'merge_group' &&
        run.status === 'in_progress' &&
        /^gh-readonly-queue\/main\/pr-\d+-[a-zA-Z0-9-]+$/.test(
          run.head_branch,
        ) &&
        /^[a-f0-9]{40}$/.test(run.head_sha) &&
        Number.isSafeInteger(run.id) &&
        Number.isSafeInteger(run.run_attempt),
    );
    // Runs arrive newest first. The earliest group is first in line to land.
    group = active.at(-1);
    if (!group) return;
    const { jobs } = await read(
      `actions/runs/${group.id}/attempts/${group.run_attempt}/jobs?per_page=100`,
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
  } catch (error) {
    console.log(
      `::warning::Queue timing unavailable. Recording Nightly now. ${error.message}`,
    );
    return;
  }

  console.log(
    `Waiting up to 60 minutes for merge group ${group.head_sha}. The promotion fence stays in place through the ledger write.`,
  );
  let warned = false;
  let next = now();
  while (now() < deadline) {
    // Cancellation must end this step before token creation. Never fold a
    // rejected wait into the handling of a transient GitHub read error.
    next = Math.min(next + intervalMs, deadline);
    await wait(Math.max(0, next - now()));
    const remaining = Math.floor(deadline - now());
    if (remaining <= 0) break;
    const signal = AbortSignal.timeout(Math.min(8000, remaining));
    try {
      const ref = await read(
        `git/ref/heads/${group.head_branch}`,
        signal,
        true,
      );
      if (ref === undefined) return;
      if (
        ref.ref !== `refs/heads/${group.head_branch}` ||
        !/^[a-f0-9]{40}$/.test(ref.object?.sha)
      )
        throw new Error('Invalid queue ref');
      if (ref.object.sha !== group.head_sha) return;
      const main = await read('git/ref/heads/main', signal);
      if (main.ref === 'refs/heads/main' && main.object?.sha === group.head_sha)
        return;
    } catch {
      if (!warned)
        console.log(
          '::warning::Cannot confirm the merge group left. Keeping the original deadline.',
        );
      warned = true;
    }
  }
  console.log('Nightly ledger wait expired. Recording against current main.');
}

if (invokedDirectly(import.meta.url)) await yieldToFinishingGroup(process.env);
