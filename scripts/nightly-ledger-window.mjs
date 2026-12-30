import { setTimeout as sleep } from 'node:timers/promises';
import { invokedDirectly } from './lib/module-entry.mjs';

const windowMs = 60 * 60_000;
const intervalMs = 60_000;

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
  // A speculative successor is based on a queue commit, not current main.
  // The refs API returns names in lexical order, not landing order.
  const queue = 'refs/heads/gh-readonly-queue/main/';
  let group;
  let required;
  const hasFailure = async (signal) => {
    const { workflow_runs } = await read(
      `actions/runs?event=merge_group&head_sha=${group.sha}&per_page=100`,
      signal,
    );
    const latest = new Map();
    for (const run of workflow_runs) {
      if (
        run.event !== 'merge_group' ||
        run.head_sha !== group.sha ||
        run.head_branch !== group.branch ||
        typeof run.path !== 'string' ||
        !Number.isSafeInteger(run.id) ||
        run.id < 1 ||
        !Number.isSafeInteger(run.run_attempt) ||
        run.run_attempt < 1
      )
        continue;
      const prior = latest.get(run.path);
      if (
        !prior ||
        run.id > prior.id ||
        (run.id === prior.id && run.run_attempt > prior.run_attempt)
      )
        latest.set(run.path, run);
    }
    // A lost Mac can leave a failed workflow even after a successful retry.
    // Only a required job from the current attempt can end the wait early.
    for (const run of latest.values()) {
      if (
        !['failure', 'timed_out', 'cancelled', 'action_required'].includes(
          run.conclusion,
        ) &&
        !(
          run.status === 'in_progress' &&
          run.path === '.github/workflows/ci.yml'
        )
      )
        continue;
      const { jobs } = await read(
        `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
        signal,
      );
      if (
        jobs.some(
          (job) =>
            required.has(job.name) &&
            job.run_id === run.id &&
            job.run_attempt === run.run_attempt &&
            job.head_sha === group.sha &&
            [
              'failure',
              'cancelled',
              'timed_out',
              'action_required',
              'startup_failure',
            ].includes(job.conclusion),
        )
      )
        return true;
    }
    return false;
  };
  try {
    const main = await read('git/ref/heads/main');
    if (
      main.ref !== 'refs/heads/main' ||
      !/^[a-f0-9]{40}$/.test(main.object?.sha)
    )
      throw new Error('Invalid main ref');
    const refs = await read('git/matching-refs/heads/gh-readonly-queue/main/');
    const candidates = refs.filter(
      (row) =>
        row.ref?.startsWith(queue) &&
        /^pr-[1-9][0-9]*-[a-f0-9]{40}$/.test(row.ref.slice(queue.length)) &&
        row.ref.endsWith(`-${main.object.sha}`) &&
        /^[a-f0-9]{40}$/.test(row.object?.sha) &&
        row.object.sha !== main.object.sha,
    );
    if (!candidates.length) return;
    if (candidates.length !== 1) throw new Error('Ambiguous queue front');
    group = {
      branch: candidates[0].ref.slice('refs/heads/'.length),
      sha: candidates[0].object.sha,
    };
  } catch (error) {
    console.log(
      `::warning::Queue timing unavailable. Recording Nightly now. ${error.message}`,
    );
    return;
  }
  // A live queue ref is sufficient reason to wait. Missing check metadata
  // must not turn an already selected group into an empty queue.
  let warned = false;
  try {
    const rules = await read('rules/branches/main');
    required = new Set(
      rules
        .filter((rule) => rule.type === 'required_status_checks')
        .flatMap((rule) =>
          rule.parameters.required_status_checks.map((check) => check.context),
        ),
    );
    if (await hasFailure(initial)) return;
  } catch {
    console.log(
      '::warning::Cannot read required checks. Following the original queue ref.',
    );
    warned = true;
  }

  console.log(
    `Waiting up to 60 minutes for merge group ${group.sha}. The promotion fence stays in place through the ledger write.`,
  );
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
      const ref = await read(`git/ref/heads/${group.branch}`, signal, true);
      if (ref === undefined) return;
      if (
        ref.ref !== `refs/heads/${group.branch}` ||
        !/^[a-f0-9]{40}$/.test(ref.object?.sha)
      )
        throw new Error('Invalid queue ref');
      if (ref.object.sha !== group.sha) return;
      const main = await read('git/ref/heads/main', signal);
      if (main.ref === 'refs/heads/main' && main.object?.sha === group.sha)
        return;
      if (required && (await hasFailure(signal))) return;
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
