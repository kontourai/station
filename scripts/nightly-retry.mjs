#!/usr/bin/env node
/**
 * Decides whether a Nightly gets its one retry: only when GitHub never gave
 * some of its jobs a runner and nothing else went wrong.
 *
 *     node scripts/nightly-retry.mjs <jobs.json>
 *
 * `<jobs.json>` is this run attempt's job list as `gh api --paginate --slurp
 * repos/<repo>/actions/runs/<id>/attempts/<n>/jobs` writes it. The answer is
 * `retry=true|false` in `$GITHUB_OUTPUT` and one line in the run's summary.
 * On `true`, `main-health.yml` asks GitHub to rerun the lost jobs once the run
 * has ended; GitHub reruns them and every job that depends on them.
 *
 * The caller must not run this for a cancelled run: a person's cancel leaves
 * waiting jobs in the same shape as jobs GitHub never started.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  jobsFromPages,
  neverStarted,
} from './nightly-finalize-runner-loss.mjs';
import { macAllocationJob } from './nightly-macos.mjs';

/** The job that runs this script; its own row is still in progress. */
export const RETRY_JOB_NAME = '5 · Decide on a retry';

const STAGE = '2 · Stage native builds / ';
// The server waits for the native stage, so a rerun of the stage repeats it.
const SERVER_ARCHIVE =
  /^3 · Portable server Nightly [^/]*\/ Build [^/]+ \/ Build and smoke /;
const fine = new Set(['success', 'skipped', 'neutral']);

const names = (jobs) =>
  jobs.map((job) => job.name.replace(/^\d · /, '')).join(', ');

/**
 * @param {{ jobs: any[], attempt: number, paused: boolean }} input
 * @returns {{ retry: boolean, reason: string }}
 */
export function decideNightlyRetry({ jobs, attempt, paused }) {
  if (!Number.isSafeInteger(attempt) || attempt < 1)
    throw new Error('the run attempt must be a positive number');
  const others = jobs.filter((job) => job.name !== RETRY_JOB_NAME);
  if (others.length !== jobs.length - 1)
    throw new Error(`expected exactly one "${RETRY_JOB_NAME}" job`);
  const running = others.filter((job) => job.status !== 'completed');
  if (running.length > 0) throw new Error(`still running: ${names(running)}`);

  const bad = others.filter((job) => !fine.has(job.conclusion));
  const lost = bad.filter(neverStarted);
  const failed = bad.filter((job) => !lost.includes(job));
  const no = (reason) => ({ retry: false, reason });

  if (attempt > 1) {
    if (bad.length === 0) return no(`Attempt ${attempt} passed.`);
    return no(
      failed.length > 0
        ? `Attempt ${attempt} failed: ${names(failed)}. Not retried again.`
        : `GitHub again never started: ${names(lost)}. Not retried again.`,
    );
  }
  if (failed.length > 0) return no(`Not retried: ${names(failed)} failed.`);
  if (lost.length === 0) return no('Not retried: no job was lost.');
  if (!lost.some((job) => job.name.startsWith(STAGE)))
    return no(
      `Not retried: GitHub never started ${names(lost)}, and only lost native builds are retried.`,
    );
  const outside = lost.filter(
    (job) => !job.name.startsWith(STAGE) && !SERVER_ARCHIVE.test(job.name),
  );
  if (outside.length > 0)
    return no(
      `Not retried: GitHub never started ${names(outside)}, which is not retried automatically.`,
    );
  if (paused)
    return no(
      `Not retried: retries are paused. GitHub never started ${names(lost)}.`,
    );
  // Repeating failed jobs would also replay the signing chain after a
  // later attempt got a machine. Only staging itself retries Mac allocation.
  if (lost.some((job) => macAllocationJob(job.name)))
    return no('Not retried: macOS allocation is handled during staging.');
  if (
    lost.some(
      ({ name }) =>
        name.startsWith(STAGE + 'Build iOS') ||
        name === STAGE + 'Check iOS allocation' ||
        (name.startsWith('3 · Portable server Nightly ') &&
          name.includes('darwin-')),
    )
  )
    return no(
      'Not retried: Apple build allocation is handled in this attempt.',
    );
  return {
    retry: true,
    reason: `Retrying once: GitHub never started ${names(lost)}.`,
  };
}

function main(argv = process.argv.slice(2), env = process.env) {
  if (argv.length !== 1)
    throw new Error('usage: nightly-retry.mjs <jobs.json>');
  const { retry, reason } = decideNightlyRetry({
    jobs: jobsFromPages(JSON.parse(readFileSync(argv[0], 'utf8'))),
    attempt: Number(env.GITHUB_RUN_ATTEMPT),
    paused: Boolean(env.RETRY_PAUSED),
  });
  if (!env.GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is required');
  appendFileSync(env.GITHUB_OUTPUT, `retry=${retry}\n`);
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${reason}\n`);
  process.stdout.write(`${reason}\n`);
}

if (invokedDirectly(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`::error::${error.message}\n`);
    process.exitCode = 1;
  }
}
