#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { rootLifecycleDrift } from './lib/pnpm-lockfile.mjs';
import { checkPrMergeability } from './pr-mergeability-admission.mjs';
import { github } from './qualification-evidence.mjs';

const SHA = /^[0-9a-f]{40}$/;
const POSITIVE = /^[1-9][0-9]*$/;
const ATTEMPTS = 5;
const RETRY_MS = 6_000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The pull request of a same-repository `pull_request_target` event on main. */
function trustedPullRequest(env) {
  const pr = JSON.parse(
    readFileSync(env.GITHUB_EVENT_PATH, 'utf8'),
  ).pull_request;
  const trusted =
    env.GITHUB_EVENT_NAME === 'pull_request_target' &&
    env.GITHUB_REF === 'refs/heads/main' &&
    POSITIVE.test(String(pr?.number ?? '')) &&
    SHA.test(pr?.head?.sha ?? '') &&
    pr?.base?.ref === 'main' &&
    pr?.base?.repo?.full_name === env.GITHUB_REPOSITORY &&
    pr?.head?.repo?.full_name === env.GITHUB_REPOSITORY;
  if (!trusted) throw new Error('untrusted PR admission event');
  return pr;
}

// Only bot dependency updates warrant extra requests. Read immutable
// candidate data with trusted base code. An unavailable or unfamiliar file
// leaves the ordinary mandatory install checks in charge.
async function dependabotDrift(pr, env) {
  if (pr.user?.login !== 'dependabot[bot]') return false;
  async function read(path) {
    const file = await github(`contents/${path}?ref=${pr.head.sha}`, {
      env,
    });
    if (file.type !== 'file' || file.encoding !== 'base64')
      throw new Error('no file');
    return Buffer.from(file.content, 'base64').toString('utf8');
  }
  try {
    const [lock, policy] = await Promise.all([
      read('pnpm-lock.yaml'),
      read('config/dependency-lifecycle-allowlist.json'),
    ]);
    return rootLifecycleDrift(lock, JSON.parse(policy).entries).length > 0;
  } catch {
    return false;
  }
}

/** Defer only confirmed lifecycle drift or two consecutive conflicts.
 * Uncertain API evidence never prevents normal source checks.
 */
export async function admitPullRequest({
  env,
  check = checkPrMergeability,
  sleep = wait,
  attempts = ATTEMPTS,
  retryMs = RETRY_MS,
}) {
  const pr = trustedPullRequest(env);
  if (await dependabotDrift(pr, env))
    return { admitted: false, reason: 'lifecycle-version-drift' };
  let last = { reason: 'unobserved' };
  let conflicts = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      last = await check({
        number: pr.number,
        head: pr.head.sha,
        repository: env.GITHUB_REPOSITORY,
        env,
      });
    } catch (error) {
      last = { eligible: false, reason: `api-unavailable: ${error.message}` };
    }
    if (last.eligible) return { admitted: true, reason: last.reason };
    conflicts = last.reason === 'conflict' ? conflicts + 1 : 0;
    if (conflicts >= 2)
      return { admitted: false, reason: 'conflict', base: last.base };
    if (attempt < attempts) await sleep(retryMs);
  }
  return { admitted: true, reason: `inconclusive: ${last.reason}` };
}

async function main() {
  let result;
  try {
    result = await admitPullRequest({ env: process.env });
  } catch (error) {
    // Nothing is published, and the workflow gate defers only on an explicit
    // `admitted=false`, so an unreadable event cannot block a candidate.
    console.log(`::warning::PR admission unavailable: ${error.message}`);
    return;
  }
  console.log(JSON.stringify(result));
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `admitted=${result.admitted}\nreason=${result.reason}\n`,
    );
  if (result.reason === 'lifecycle-version-drift') {
    console.log(
      '::error::A locked root dependency differs from its lifecycle approval. Review the changed hooks and update config/dependency-lifecycle-allowlist.json with the dependency, or revert the bump.',
    );
    process.exitCode = 1;
  } else if (!result.admitted) {
    console.log(
      `::error::This pull request conflicts with main (${result.base}); no source checks ran. Merge or rebase main, or re-run the failed jobs once the conflict is gone.`,
    );
    process.exitCode = 1;
  }
}

if (invokedDirectly(import.meta.url)) await main();
