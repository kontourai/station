#!/usr/bin/env node
import {
  findMergeGroupVerdict,
  githubRequest,
} from './ci-merge-group-verdict.mjs';
import { classifyGitRange } from './classify-ci-change.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { everHad, fileAt, parentOf } from './main-landing-base.mjs';
import { readMainEvidence } from './main-landing-evidence.mjs';

const repository = 'kontourai/station';
const api = `repos/${repository}`;
const checks = [
  'Source verification policy',
  'Dependency review',
  'Windows PR portable floor',
  'build-ios-verification',
  'PR title policy',
];
const actionsChecks = [
  'Secret Scan / gitleaks',
  'Merge-queue regression',
  'Cold Home first paint',
];

// Only the two reviewed configurations are open. In particular a separate
// update restriction or repair-only requirement is a pause, regardless of
// previously green jobs. Missing workflow jobs never select the queue.
function landingMode(rules) {
  const byType = new Map();
  for (const rule of rules) {
    if (
      rule.ruleset_source !== repository ||
      rule.ruleset_source_type !== 'Repository' ||
      byType.has(rule.type) ||
      !Number.isSafeInteger(rule.ruleset_id)
    )
      throw new Error('Ambiguous main protection');
    byType.set(rule.type, rule);
  }
  const queue = byType.has('merge_queue');
  const types = [
    'required_status_checks',
    'pull_request',
    'non_fast_forward',
    'deletion',
  ];
  if (queue) types.push('merge_queue');
  if (
    byType.size !== types.length ||
    !types.every((type) => byType.has(type)) ||
    (queue && byType.get('merge_queue').parameters?.merge_method !== 'SQUASH')
  ) {
    throw new Error('Main is paused or its protections have changed');
  }
  const required = byType.get('required_status_checks').parameters
    .required_status_checks;
  const actions = queue
    ? actionsChecks
    : [...actionsChecks, 'Landing proof', 'Main is open'];
  if (
    !Array.isArray(required) ||
    required.length !== checks.length + actions.length ||
    ![...checks, ...actions].every((name) =>
      required.some(
        (check) =>
          check.context === name &&
          check.integration_id === (actions.includes(name) ? 15368 : undefined),
      ),
    )
  ) {
    throw new Error('Unexpected required checks on main');
  }
  return queue ? 'queue' : 'verdicts';
}

async function requireOpen(request) {
  const [rules, incidents] = await Promise.all([
    request(`${api}/rules/branches/main`),
    request(`${api}/issues?state=open&labels=plumb%3Aci-incident&per_page=1`),
  ]);
  // Even one open tracking issue blocks publication until Guardian resolves it.
  if (!Array.isArray(incidents) || incidents.length !== 0)
    throw new Error('Guardian incident open or unreadable');
  return landingMode(rules);
}

export async function requireNightlyPublication(
  env,
  request,
  readEvidence = readMainEvidence,
  getParent = parentOf,
) {
  const sha = env.SOURCE_SHA;
  if (
    env.GITHUB_REPOSITORY !== repository ||
    env.GITHUB_REF !== 'refs/heads/main' ||
    !/^[a-f0-9]{40}$/.test(sha ?? '') ||
    sha !== env.GITHUB_SHA
  )
    throw new Error('Expected the exact Nightly event source on main');
  if (!['', 'false'].includes(env.STATION_INTEGRATION_PAUSED))
    throw new Error('Manual integration hold or unknown state');
  const mode = await requireOpen(request);
  const source = { sha, repository, request, parentOf: getParent };
  const provisional = await verifySource(mode, source, readEvidence);
  // Evidence can take several API calls. A hold raised meanwhile wins.
  if ((await requireOpen(request)) !== mode)
    throw new Error('Main protections changed during verification');
  return { mode, sha, provisional };
}

// Restoring the queue does not retroactively put a source through it.
// Record-only commits and direct landings must still qualify as a range.
async function verifySource(mode, source, readEvidence) {
  const { sha } = source;
  if (mode === 'queue') {
    const queue = await findMergeGroupVerdict({
      sha,
      repository,
      request: source.request,
      before: source.parentOf(sha),
    });
    if (
      queue.verified === true &&
      ['planned', 'provisional'].includes(queue.coverage)
    )
      return queue.coverage === 'provisional';
    if (queue.reason !== 'no-merge-group-run')
      throw new Error(`Unusable queue proof for ${sha}: ${queue.reason}`);
  }
  const evidence = await readEvidence({
    ...source,
    fileAt,
    everHad,
    needsChecks: (before, after) =>
      classifyGitRange({ before, after }).heavy !== false,
  });
  if (
    evidence.sha !== sha ||
    evidence.ready !== true ||
    typeof evidence.provisional !== 'boolean'
  ) {
    throw new Error(
      `Missing or incomplete Nightly landing verdicts for ${sha}`,
    );
  }
  return evidence.provisional;
}

if (invokedDirectly(import.meta.url)) {
  const env = process.env;
  if (!env.GH_TOKEN)
    throw new Error('Nightly requires authenticated GitHub reads');
  const result = await requireNightlyPublication(
    env,
    githubRequest({ token: env.GH_TOKEN, apiUrl: env.GITHUB_API_URL }),
  );
  console.log('Nightly publication check', JSON.stringify(result));
  if (result.provisional)
    console.log(
      '::notice::Nightly only. Planned tests deferred to full regression. Insufficient for incident recovery or a stable release.',
    );
}
