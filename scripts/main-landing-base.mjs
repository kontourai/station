#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import {
  findMergeGroupVerdict,
  githubRequest,
} from './ci-merge-group-verdict.mjs';
import { classifyGitRange } from './classify-ci-change.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

/**
 * From which commit does a push to main still have to be checked?
 *
 * Landing checks on main coalesce: one runs, one waits, and a newer landing
 * replaces the waiting one. The push's own `before` therefore names only the
 * last landing. The range has to start at the newest main commit whose landing
 * verdict was green, so a replaced, cancelled or red landing stays inside the
 * range until a later run has checked it as well.
 *
 * Main's first-parent line is walked backwards from the pushed commit. A
 * commit is proven when its newest push run of the workflow concluded
 * `success` as a whole and holds exactly one verdict job, bound to that run,
 * attempt and commit, that concluded `success`.
 *
 * The bootstrap: a commit whose workflow file never had the verdict job, in
 * its whole history, predates it and landed through the merge queue. Only for such a commit
 * the queue's proof of exactly that commit on exactly its parent counts. A
 * commit without one, such as Nightly's own record commit, which is pushed
 * past the queue, stays in the range. Once the job exists, a queue proof alone never does: it covers one entry, not an
 * unproven landing below it.
 *
 * Everything else blocks: no proven commit within the bound, an unreadable,
 * malformed or truncated answer, a missing object. There is no guessed range,
 * because a verdict over too small a range would hide what it left out.
 */

const SHA = /^[0-9a-f]{40}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW = /^[a-z0-9-]+\.yml$/;
const PAGE_SIZE = 100;
/** Landings pause on a red main, so a longer unproven tail is an incident. */
export const MAX_UNPROVEN_LANDINGS = 100;

async function listed(request, path, field) {
  const answer = await request(path);
  const rows = answer?.[field];
  if (!Array.isArray(rows) || !Number.isInteger(answer.total_count))
    throw new Error(`malformed answer: ${path}`);
  if (answer.total_count !== rows.length)
    throw new Error(`truncated answer: ${path}`);
  return rows;
}

/** The jobs of the newest push run of a main commit, and that run's state. */
export async function mainPushRun({ sha, repository, workflow, request }) {
  const path = `.github/workflows/${workflow}`;
  const runs = await listed(
    request,
    `repos/${repository}/actions/workflows/${workflow}/runs?event=push&branch=main&head_sha=${sha}&per_page=${PAGE_SIZE}`,
    'workflow_runs',
  );
  for (const run of runs)
    if (
      run?.event !== 'push' ||
      run.head_branch !== 'main' ||
      run.head_sha !== sha ||
      run.path !== path ||
      run.repository?.full_name !== repository ||
      run.head_repository?.full_name !== repository ||
      !Number.isSafeInteger(run.id) ||
      !Number.isSafeInteger(run.run_attempt)
    )
      throw new Error(`unexpected run in the listing for ${sha}`);
  const [run] = [...runs].sort((left, right) => right.id - left.id);
  if (!run) return { state: 'none' };
  const name = `run ${run.id}, attempt ${run.run_attempt}`;
  if (run.status !== 'completed') return { state: 'running', name };
  if (run.conclusion !== 'success')
    return { state: String(run.conclusion), name };
  const jobs = await listed(
    request,
    `repos/${repository}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=${PAGE_SIZE}`,
    'jobs',
  );
  return {
    state: 'success',
    name,
    /** The one job of this name, if it succeeded on this commit and attempt. */
    succeeded: (job) => {
      const named = jobs.filter((entry) => entry?.name === job);
      return named.length === 1 &&
        named[0].run_id === run.id &&
        named[0].run_attempt === run.run_attempt &&
        named[0].head_sha === sha &&
        named[0].status === 'completed' &&
        named[0].conclusion === 'success'
        ? named[0]
        : null;
    },
  };
}

export const jobIsIn = (workflowText, job) =>
  workflowText.includes(`\n    name: ${job}\n`);

/**
 * @param {{
 *   sha: string,
 *   repository: string,
 *   workflow: string,
 *   job: string,
 *   request: (path: string) => Promise<any>,
 *   parentOf: (sha: string) => string,
 *   fileAt: (sha: string, path: string) => string,
 *   everHad: (sha: string, path: string, text: string) => boolean,
 *   inclusive?: boolean,
 *   onUnproven?: (sha: string, run: { state: string, name?: string }) => void,
 * }} options
 * @returns {Promise<{ base: string, reason: string, verdict?: any }>}
 */
export async function findLandingBase({
  sha,
  repository,
  workflow,
  job,
  request,
  parentOf,
  fileAt,
  everHad,
  inclusive = false,
  onUnproven,
}) {
  if (!SHA.test(sha ?? '')) throw new Error('invalid pushed commit');
  if (!REPOSITORY.test(repository ?? '')) throw new Error('invalid repository');
  if (!WORKFLOW.test(workflow ?? '') || !job)
    throw new Error('invalid workflow or job');
  let commit = inclusive ? sha : parentOf(sha);
  for (let count = 0; count < MAX_UNPROVEN_LANDINGS; count += 1) {
    const parent = parentOf(commit);
    if (jobIsIn(fileAt(commit, `.github/workflows/${workflow}`), job)) {
      const run = await mainPushRun({
        sha: commit,
        repository,
        workflow,
        request,
      });
      const verdict = run.succeeded?.(job);
      if (verdict)
        return { base: commit, reason: `landing ${run.name}`, verdict };
      onUnproven?.(commit, run);
    } else {
      // Absence proves nothing by itself: a later commit may have lost the
      // job. Only a history that never contained it is older than the job.
      if (everHad(commit, `.github/workflows/${workflow}`, `name: ${job}`))
        throw new Error(`${commit.slice(0, 12)} lost the job "${job}"`);
      const queue = await findMergeGroupVerdict({
        sha: commit,
        before: parent,
        repository,
        request,
      });
      if (queue.verified) return { base: commit, reason: queue.reason };
      // An unreadable answer must not pass for "never queued".
      if (
        !/^(?:no-merge-group-run$|queue-base-|merge-group-run-|required-job-not-success:)/.test(
          queue.reason,
        )
      )
        throw new Error(
          `queue proof of ${commit.slice(0, 12)}: ${queue.reason}`,
        );
    }
    commit = parent;
  }
  throw new Error(
    `none of the ${MAX_UNPROVEN_LANDINGS} landings before ${sha.slice(0, 12)} is proven`,
  );
}

function git(args) {
  const { error, status, stdout, stderr } = spawnSync('git', args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (error) throw error;
  if (status !== 0)
    throw new Error(`git ${args[0]} exited ${status}: ${stderr.trim()}`);
  return stdout;
}

export function parentOf(sha) {
  return git(['rev-parse', '--verify', `${sha}^1^{commit}`]).trim();
}

/** Whether this file ever contained the text up to this commit. */
export function everHad(sha, path, text) {
  if (git(['rev-parse', '--is-shallow-repository']).trim() !== 'false')
    throw new Error('the checkout has no complete history');
  return git(['log', '-1', '--format=%H', `-S${text}`, sha, '--', path]) !== '';
}

export const fileAt = (sha, path) => git(['show', `${sha}:${path}`]);

function parseLandingArgs(args) {
  const options = {};
  for (const argument of args) {
    const match = /^--(workflow|job)=(.+)$/.exec(argument);
    if (!match || match[1] in options)
      throw new Error(
        'usage: node scripts/main-landing-base.mjs --workflow=<file> --job=<name>',
      );
    options[match[1]] = match[2];
  }
  return options;
}

export async function main(
  args = process.argv.slice(2),
  env = process.env,
  fetchImpl = fetch,
) {
  try {
    if (
      env.GITHUB_EVENT_NAME !== 'push' ||
      env.GITHUB_REF !== 'refs/heads/main'
    )
      throw new Error('only a push to main has a landing range');
    const result = await findLandingBase({
      ...parseLandingArgs(args),
      sha: env.GITHUB_SHA,
      repository: env.GITHUB_REPOSITORY,
      request: githubRequest({
        token: env.GH_TOKEN,
        fetchImpl,
        apiUrl: env.GITHUB_API_URL,
      }),
      parentOf,
      fileAt,
      everHad,
    });
    console.log(
      `Landing range starts at ${result.base.slice(0, 12)} (${result.reason})`,
    );
    // Commits between the proven one and this push that need no check, such
    // as Nightly's record commits, do not make a proven push unproven.
    const parent = parentOf(env.GITHUB_SHA);
    const settled =
      result.base === parent ||
      classifyGitRange({ before: result.base, after: parent }).heavy === false;
    if (env.GITHUB_OUTPUT)
      appendFileSync(
        env.GITHUB_OUTPUT,
        `base=${result.base}\nsettled=${settled}\n`,
      );
    return 0;
  } catch (error) {
    console.error(
      `::error::Cannot tell which part of main is unchecked: ${error.message}`,
    );
    return 1;
  }
}

if (invokedDirectly(import.meta.url)) process.exitCode = await main();
