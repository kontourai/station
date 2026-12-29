#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { findReusableProof, githubRequest } from './ci-merge-group-verdict.mjs';
import { classifyGitRange } from './classify-ci-change.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  everHad,
  fileAt,
  findLandingBase,
  jobIsIn,
  MAX_UNPROVEN_LANDINGS,
  mainPushRun,
  parentOf,
} from './main-landing-base.mjs';

/**
 * Is exactly this commit of main proven, so that it may be built and
 * published? Reads what GitHub recorded and decides nothing else: whether
 * landings or publications are paused is another question with its own owner.
 *
 * `ready=true` needs all three:
 * - `Main landing verdict` of ci.yml,
 * - `Windows landing verdict` of windows-pr-verification.yml,
 * - the iOS build of build-ios.yml for the newest native or UI input.
 *
 * Only commits that need no check, such as Nightly's record commits, may lie
 * between the newest proven commit and this one, and none of them may have a
 * run that is red, cancelled or unfinished. Nothing falls back to a part of a
 * run: missing, stale, replaced, red and unreadable evidence is not ready.
 *
 * There is no exception for commits from before the verdicts: whoever asks
 * runs from a commit that has them, and a commit that lost them must not pass
 * for an old one.
 *
 *   node scripts/main-landing-evidence.mjs --sha=<40 hex>
 *
 * Exit 0: answered, read `ready`. Exit 1: could not be read, and
 * `ready=false` was written. `provisional=true` means that tests deferred by
 * a plan still belong to the full regression: enough to land, never enough to
 * end a pause or to qualify a release.
 */

const VERDICTS = Object.freeze([
  {
    workflow: 'ci.yml',
    job: 'Main landing verdict',
    marker: 'Mark the landing verdict provisional',
  },
  {
    workflow: 'windows-pr-verification.yml',
    job: 'Windows landing verdict',
  },
]);
const IOS_WORKFLOW = 'build-ios.yml';
const IOS_EXCLUDED_STEP = 'Confirm no native iOS inputs';
const SHA = /^[0-9a-f]{40}$/;
const short = (sha) => sha.slice(0, 12);

const stepSucceeded = (job, name) =>
  job?.steps?.filter((step) => step?.name === name).length === 1 &&
  job.steps.some((step) => step.name === name && step.conclusion === 'success');

async function verdictEvidence({ workflow, job, marker }, options) {
  const { sha, needsChecks } = options;
  const blocked = [];
  const { base, reason, verdict } = await findLandingBase({
    ...options,
    workflow,
    job,
    inclusive: true,
    onUnproven: (commit, run) => {
      // A finished run without the verdict is a gap as well.
      if (run.state !== 'none')
        blocked.push(`${short(commit)} ${run.state} (${run.name})`);
    },
  });
  if (blocked.length) return { ready: false, reason: `${job}: ${blocked[0]}` };
  if (base !== sha && needsChecks(base, sha))
    return {
      ready: false,
      reason: `${job}: nothing newer than ${short(base)} is proven`,
    };
  if (!marker)
    return { ready: true, provisional: false, reason: `${job}: ${reason}` };
  // The step is always listed once and either ran or was skipped. Anything
  // else leaves open what the verdict covered.
  const markers = (verdict?.steps ?? []).filter(
    (step) => step?.name === marker,
  );
  if (
    markers.length !== 1 ||
    !['success', 'skipped'].includes(markers[0].conclusion)
  )
    return {
      ready: false,
      reason: `${job}: does not say whether tests were deferred`,
    };
  return {
    ready: true,
    provisional: markers[0].conclusion === 'success',
    reason: `${job}: ${reason}`,
  };
}

/**
 * The iOS runs answer per push, not per range, so walk back to the newest
 * commit that was built. Every commit above it has to say that it needed no
 * build.
 */
async function iosEvidence({
  sha,
  repository,
  request,
  parentOf,
  needsChecks,
}) {
  let commit = sha;
  for (let count = 0; count < MAX_UNPROVEN_LANDINGS; count += 1) {
    const parent = parentOf(commit);
    const run = await mainPushRun({
      sha: commit,
      repository,
      workflow: IOS_WORKFLOW,
      request,
    });
    if (run.state === 'success') {
      if (run.succeeded('build-ios-verification'))
        return { ready: true, reason: `iOS: built in ${run.name}` };
      if (!stepSucceeded(run.succeeded('classify'), IOS_EXCLUDED_STEP))
        return {
          ready: false,
          reason: `iOS: ${short(commit)} has no verdict (${run.name})`,
        };
      // The queue or the pull request built the native inputs of this tree.
      const proof = await findReusableProof({
        sha: commit,
        before: parent,
        repository,
        request,
      });
      if (proof.verified)
        return { ready: true, reason: `iOS: ${proof.reason}` };
    } else if (run.state !== 'none' || needsChecks(parent, commit))
      return {
        ready: false,
        reason: `iOS: ${short(commit)} ${run.state}${run.name ? ` (${run.name})` : ''}`,
      };
    commit = parent;
  }
  throw new Error('no iOS build within the bound');
}

export async function readMainEvidence(options) {
  const { sha } = options;
  if (!SHA.test(sha ?? '')) throw new Error('invalid commit');
  for (const { workflow, job } of VERDICTS)
    if (!jobIsIn(options.fileAt(sha, `.github/workflows/${workflow}`), job))
      throw new Error(`${short(sha)} has no job "${job}" in ${workflow}`);
  const results = [];
  for (const verdict of VERDICTS)
    results.push(await verdictEvidence(verdict, options));
  results.push(await iosEvidence(options));
  return {
    sha,
    ready: results.every((result) => result.ready),
    provisional: results.some((result) => result.provisional === true),
    reasons: results.map((result) => result.reason),
  };
}

export async function main(
  args = process.argv.slice(2),
  env = process.env,
  fetchImpl = fetch,
) {
  const answer = (evidence) => {
    console.log(JSON.stringify(evidence));
    if (env.GITHUB_OUTPUT)
      appendFileSync(
        env.GITHUB_OUTPUT,
        [
          `ready=${evidence.ready}`,
          `provisional=${evidence.provisional}`,
          `reason=${evidence.reasons.join('; ').replace(/[\r\n]+/g, ' ')}`,
          '',
        ].join('\n'),
      );
  };
  const sha = /^--sha=([0-9a-f]{40})$/.exec(args[0] ?? '')?.[1];
  try {
    if (!sha || args.length !== 1)
      throw new Error(
        'usage: node scripts/main-landing-evidence.mjs --sha=<full commit>',
      );
    answer(
      await readMainEvidence({
        sha,
        repository: env.GITHUB_REPOSITORY,
        request: githubRequest({
          token: env.GH_TOKEN,
          fetchImpl,
          apiUrl: env.GITHUB_API_URL,
        }),
        parentOf,
        fileAt,
        everHad,
        needsChecks: (before, after) =>
          classifyGitRange({ before, after }).heavy !== false,
      }),
    );
    return 0;
  } catch (error) {
    answer({
      sha,
      ready: false,
      provisional: false,
      reasons: [`unreadable: ${error.message}`],
    });
    return 1;
  }
}

if (invokedDirectly(import.meta.url)) process.exitCode = await main();
