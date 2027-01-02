#!/usr/bin/env node
/**
 * Host-agnostic Main: Guardian CI incident collector and lease-issue reconciler.
 *
 * Consumes `@kontourai/plumb/incident` and `@kontourai/plumb/lease` so any
 * worker — local Station plugin, headless CI runner, or human — can discover,
 * claim, and resolve `PR: CI` failures on `push` to `main` via one durable
 * GitHub Issue carrying the bounded `ci-incident/v1` packet.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  collectGitHubCiIncident,
  extractCiIncidentFromText,
  formatCiIncidentMarker,
} from '@kontourai/plumb/incident';
import {
  DEFAULT_GITHUB_INCIDENT_LABEL,
  escalateCiIncident,
  GitHubIssueLeaseStore,
} from '@kontourai/plumb/lease';
import { githubRequest } from './ci-merge-group-verdict.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { findSourceGateReceipt } from './nightly-source-gate-receipt.mjs';
import { FAST_CHECKS_PROVISIONAL_STEP } from './source-verification-policy.mjs';

export const DEFAULT_INCIDENT_LABEL = DEFAULT_GITHUB_INCIDENT_LABEL;
export const DEFAULT_CLASSIFICATION_LABELS = Object.freeze([
  'ci:red',
  'bug',
  'P1',
]);
export const DEFAULT_WORKFLOW_PATH = '.github/workflows/ci.yml';
export const DEFAULT_BRANCH = 'main';
export const DEFAULT_WORKER_ID = 'main-guardian';
const DEFAULT_WORKER_KIND = 'github-actions';
const DEFAULT_API_BASE_URL = 'https://api.github.com';
const DEFAULT_INTAKE_LEASE_TTL_SECONDS = 60;
const MAX_OPEN_ISSUE_PAGES = 10;
const MAX_ERROR_MESSAGE_LENGTH = 512;
const SHA_PATTERN = /^[0-9a-fA-F]{7,64}$/;
const FAST_CHECKS_SHARD_JOB_PATTERN = /^fast-checks shard [1-9][0-9]*$/;

/**
 * Redact the caller's token and bound message length so secrets never reach
 * stderr or workflow logs.
 *
 * @param {unknown} error
 * @param {string | undefined} token
 */
export function sanitizeDiagnostic(error, token) {
  const raw = error instanceof Error ? error.message : String(error);
  let text = raw.replace(/[\r\n]+/g, ' ').trim();
  if (token && token.length >= 4) {
    text = text.replaceAll(token, '[REDACTED]');
  }
  if (text.length > MAX_ERROR_MESSAGE_LENGTH) {
    return `${text.slice(0, MAX_ERROR_MESSAGE_LENGTH)}...`;
  }
  return text;
}

function readOptionValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

function parsePositiveInt(raw, field) {
  const text = String(raw ?? '').trim();
  if (!/^[1-9][0-9]*$/.test(text)) {
    throw new Error(`${field} must be a positive integer`);
  }
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${field} must be a positive integer`);
  }
  return parsed;
}

function parseNextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>;\s*rel="next"/.exec(part);
    if (match?.[1]) return match[1];
  }
  return null;
}

function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'station-main-guardian',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

/**
 * Parse CLI arguments and environment variables for `record-failure` or
 * `record-green`.
 *
 * @param {readonly string[]} argv
 * @param {Record<string, string | undefined>} [env]
 */
export function parseGuardianArgs(argv, env = process.env) {
  const mode = argv[0];
  if (mode !== 'record-failure' && mode !== 'record-green') {
    throw new Error(
      'Usage: node scripts/main-guardian-incident.mjs <record-failure|record-green> [options]',
    );
  }

  /** @type {Record<string, string | boolean | undefined>} */
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-classification-labels') {
      flags.noClassificationLabels = true;
      continue;
    }
    const eqIndex = arg.indexOf('=');
    const key = eqIndex > 0 ? arg.slice(0, eqIndex) : arg;
    const inlineValue = eqIndex > 0 ? arg.slice(eqIndex + 1) : undefined;
    const take = () => {
      if (inlineValue !== undefined) return inlineValue;
      const value = readOptionValue(argv, i, key);
      i += 1;
      return value;
    };

    switch (key) {
      case '--repository':
        flags.repository = take();
        break;
      case '--run-id':
        flags.runId = take();
        break;
      case '--green-sha':
        flags.greenSha = take();
        break;
      case '--workflow-path':
        flags.workflowPath = take();
        break;
      case '--branch':
        flags.branch = take();
        break;
      case '--run-url':
        flags.runUrl = take();
        break;
      case '--label':
        flags.label = take();
        break;
      case '--output':
        flags.outputPath = take();
        break;
      case '--api-base-url':
        flags.apiBaseUrl = take();
        break;
      case '--worker-id':
        flags.workerId = take();
        break;
      case '--max-log-tail-bytes':
        flags.maxLogTailBytes = take();
        break;
      default:
        throw new Error(`Unknown option: ${key}`);
    }
  }

  const repository = String(
    flags.repository ?? env.GITHUB_REPOSITORY ?? '',
  ).trim();
  if (!repository) {
    throw new Error(
      'GITHUB_REPOSITORY (or --repository) is required in owner/repo format',
    );
  }

  const token = String(env.GH_TOKEN ?? env.GITHUB_TOKEN ?? '').trim();
  if (!token) {
    throw new Error('GH_TOKEN (or GITHUB_TOKEN) is required');
  }

  const label =
    String(
      flags.label ?? env.GUARDIAN_INCIDENT_LABEL ?? DEFAULT_INCIDENT_LABEL,
    ).trim() || DEFAULT_INCIDENT_LABEL;
  const apiBaseUrl = String(
    flags.apiBaseUrl ?? env.GITHUB_API_URL ?? DEFAULT_API_BASE_URL,
  )
    .trim()
    .replace(/\/+$/, '');
  const workerId =
    String(
      flags.workerId ?? env.GUARDIAN_WORKER_ID ?? DEFAULT_WORKER_ID,
    ).trim() || DEFAULT_WORKER_ID;

  if (mode === 'record-failure') {
    const runId = parsePositiveInt(
      flags.runId ?? env.FAILED_RUN_ID,
      'FAILED_RUN_ID',
    );
    const outputPath =
      String(flags.outputPath ?? env.INCIDENT_OUTPUT_PATH ?? '').trim() ||
      undefined;
    const maxLogTailBytes =
      flags.maxLogTailBytes !== undefined
        ? parsePositiveInt(flags.maxLogTailBytes, '--max-log-tail-bytes')
        : undefined;
    const extraLabels =
      flags.noClassificationLabels || label !== DEFAULT_INCIDENT_LABEL
        ? []
        : [...DEFAULT_CLASSIFICATION_LABELS];

    return {
      mode,
      repository,
      runId,
      token,
      label,
      extraLabels,
      outputPath,
      apiBaseUrl,
      workerId,
      maxLogTailBytes,
    };
  }

  const greenSha = String(flags.greenSha ?? env.GREEN_SHA ?? '').trim();
  if (!SHA_PATTERN.test(greenSha)) {
    throw new Error('GREEN_SHA (or --green-sha) must be a 7-64 char hex SHA');
  }
  const workflowPath =
    String(
      flags.workflowPath ?? env.WORKFLOW_PATH ?? DEFAULT_WORKFLOW_PATH,
    ).trim() || DEFAULT_WORKFLOW_PATH;
  const branch =
    String(flags.branch ?? env.GUARDIAN_BRANCH ?? DEFAULT_BRANCH).trim() ||
    DEFAULT_BRANCH;
  const runUrl =
    String(flags.runUrl ?? env.GREEN_RUN_URL ?? '').trim() || undefined;

  return {
    mode,
    repository,
    greenSha: greenSha.toLowerCase(),
    workflowPath,
    branch,
    runUrl,
    token,
    label,
    apiBaseUrl,
    workerId,
  };
}

async function applyExtraLabels({
  fetchImpl,
  apiBaseUrl,
  repository,
  issueNumber,
  token,
  labels,
}) {
  if (!labels.length) return;
  const response = await fetchImpl(
    `${apiBaseUrl}/repos/${repository}/issues/${issueNumber}/labels`,
    {
      method: 'POST',
      headers: githubHeaders(token),
      body: JSON.stringify({ labels }),
    },
  );
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(
      `Failed to apply classification labels to issue #${issueNumber} (HTTP ${response.status})`,
    );
  }
  await response.body?.cancel().catch(() => {});
}

async function listOpenIssuesWithLabel({
  fetchImpl,
  apiBaseUrl,
  repository,
  token,
  label,
}) {
  const issues = [];
  let nextUrl = `${apiBaseUrl}/repos/${repository}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`;
  for (let page = 0; page < MAX_OPEN_ISSUE_PAGES && nextUrl; page += 1) {
    const response = await fetchImpl(nextUrl, {
      method: 'GET',
      headers: githubHeaders(token),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(
        `Failed to list open incident issues for ${repository} (HTTP ${response.status})`,
      );
    }
    const batch = await response.json();
    if (!Array.isArray(batch))
      throw new Error('Invalid incident issue listing');
    for (const issue of batch) {
      if (!Number.isSafeInteger(issue?.number) || issue.number <= 0) {
        throw new Error('Invalid incident issue number');
      }
      if (!issue.pull_request) issues.push(issue);
    }
    nextUrl = parseNextLink(response.headers?.get?.('link') ?? null);
    if (nextUrl && new URL(nextUrl).origin !== new URL(apiBaseUrl).origin) {
      throw new Error('Unexpected incident pagination origin');
    }
  }
  if (nextUrl) throw new Error('Incomplete incident issue listing');
  return issues;
}

/**
 * Collect a bounded `ci-incident/v1` packet for a failed `PR: CI` run on `main`
 * and publish/update its durable GitHub Issue lease tracker.
 *
 * @param {{
 *   repository: string;
 *   runId: number;
 *   token: string;
 *   label?: string;
 *   extraLabels?: readonly string[];
 *   outputPath?: string;
 *   apiBaseUrl?: string;
 *   workerId?: string;
 *   maxLogTailBytes?: number;
 *   fetch?: typeof globalThis.fetch;
 *   now?: () => Date;
 *   generateToken?: () => string;
 *   createdAt?: string | Date;
 * }} options
 */
export async function recordFailure(options) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(
    /\/+$/,
    '',
  );
  const label = options.label ?? DEFAULT_INCIDENT_LABEL;
  const extraLabels =
    options.extraLabels ??
    (label === DEFAULT_INCIDENT_LABEL
      ? [...DEFAULT_CLASSIFICATION_LABELS]
      : []);
  const workerId = options.workerId ?? DEFAULT_WORKER_ID;
  const nowFn = options.now ?? (() => new Date());

  // workflow_dispatch supplies an arbitrary ID. Re-read the run even for
  // workflow_run, where a newer attempt can supersede the triggering event.
  const request = githubRequest({
    token: options.token,
    fetchImpl,
    apiUrl: apiBaseUrl,
  });
  const run = await request(
    `repos/${options.repository}/actions/runs/${options.runId}`,
  );
  if (
    run?.id !== options.runId ||
    run.path !== DEFAULT_WORKFLOW_PATH ||
    run.event !== 'push' ||
    run.head_branch !== DEFAULT_BRANCH ||
    run.repository?.full_name !== options.repository ||
    run.head_repository?.full_name !== options.repository ||
    run.status !== 'completed' ||
    !['failure', 'timed_out'].includes(run.conclusion)
  ) {
    throw new Error('Expected a canonical failed or timed-out CI push on main');
  }
  const incident = await collectGitHubCiIncident({
    repository: options.repository,
    runId: options.runId,
    token: options.token,
    fetch: fetchImpl,
    apiBaseUrl,
    ...(options.maxLogTailBytes !== undefined
      ? { maxLogTailBytes: options.maxLogTailBytes }
      : {}),
    ...(options.createdAt !== undefined
      ? { createdAt: options.createdAt }
      : {}),
  });

  if (
    incident.runAttempt !== run.run_attempt ||
    incident.headSha !== run.head_sha ||
    incident.branch !== DEFAULT_BRANCH ||
    incident.workflowPath !== DEFAULT_WORKFLOW_PATH
  ) {
    throw new Error('CI attempt changed during collection');
  }

  // Validate marker serialization fits within Plumb's hard marker budget.
  const marker = formatCiIncidentMarker(incident);

  if (options.outputPath) {
    mkdirSync(dirname(options.outputPath), { recursive: true });
    writeFileSync(
      options.outputPath,
      `${JSON.stringify(incident, null, 2)}\n`,
      'utf8',
    );
  }

  const leaseStore = new GitHubIssueLeaseStore({
    repository: options.repository,
    token: options.token,
    fetch: fetchImpl,
    apiBaseUrl,
    label,
    now: nowFn,
    ...(options.generateToken ? { generateToken: options.generateToken } : {}),
  });

  // A newly created issue can be absent from GitHub's label index for
  // several seconds. Retry reads only, never the creation or release write.
  const escalation = await escalateCiIncident(incident, {
    leaseStore,
    workerId,
    workerKind: DEFAULT_WORKER_KIND,
    ttlSeconds: DEFAULT_INTAKE_LEASE_TTL_SECONDS,
    now: nowFn,
    recordOutcome: false,
  });
  const intake = escalation.lease;
  const readStatus = () => leaseStore.status(incident.episodeKey, nowFn());
  let leaseStatus = await readStatus();
  for (const ms of [250, 500, 1000, 2000, 4000, 8000]) {
    if (leaseStatus.issueNumber !== undefined) break;
    await delay(ms);
    leaseStatus = await readStatus();
  }
  if (leaseStatus.issueNumber === undefined)
    throw new Error('Cannot verify the published incident issue');
  if (intake && leaseStatus.lease?.leaseToken === intake.leaseToken) {
    const result = await leaseStore.release({
      episodeKey: incident.episodeKey,
      leaseToken: intake.leaseToken,
      now: nowFn(),
    });
    if (!result.released)
      throw new Error('Intake lease release was not confirmed');
    leaseStatus = await readStatus();
    if (
      leaseStatus.issueNumber === undefined ||
      leaseStatus.lease?.leaseToken === intake.leaseToken
    )
      throw new Error('Intake lease still visible after release');
  }
  if (extraLabels.length > 0) {
    await applyExtraLabels({
      fetchImpl,
      apiBaseUrl,
      repository: options.repository,
      issueNumber: leaseStatus.issueNumber,
      token: options.token,
      labels: extraLabels,
    });
  }

  return {
    mode: 'record-failure',
    episodeKey: incident.episodeKey,
    incidentId: incident.id,
    runId: incident.runId,
    headSha: incident.headSha,
    lastGreenSha: incident.lastGreenSha,
    failedJobCount: incident.failedJobs.length,
    suspectCommitCount: incident.suspectCommits.length,
    markerBytes: Buffer.byteLength(marker, 'utf8'),
    escalationStatus: escalation.status,
    leaseState: leaseStatus.state,
    ...(leaseStatus.issueNumber !== undefined
      ? { issueNumber: leaseStatus.issueNumber }
      : {}),
    ...(leaseStatus.issueUrl ? { issueUrl: leaseStatus.issueUrl } : {}),
    ...(options.outputPath ? { outputPath: options.outputPath } : {}),
  };
}

/**
 * Close any open `ci-incident/v1` tracking issue for the given workflow/branch
 * as `verified-green` when a `push` to `main` passes.
 *
 * @param {{
 *   repository: string;
 *   greenSha: string;
 *   workflowPath?: string;
 *   branch?: string;
 *   runUrl?: string;
 *   token: string;
 *   label?: string;
 *   apiBaseUrl?: string;
 *   workerId?: string;
 *   fetch?: typeof globalThis.fetch;
 *   now?: () => Date;
 * }} options
 */
export async function recordGreen(options) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(
    /\/+$/,
    '',
  );
  const label = options.label ?? DEFAULT_INCIDENT_LABEL;
  const workflowPath = options.workflowPath ?? DEFAULT_WORKFLOW_PATH;
  const branch = options.branch ?? DEFAULT_BRANCH;
  const workerId = options.workerId ?? DEFAULT_WORKER_ID;
  const nowFn = options.now ?? (() => new Date());
  const greenSha = options.greenSha.toLowerCase();

  const openIssues = await listOpenIssuesWithLabel({
    fetchImpl,
    apiBaseUrl,
    repository: options.repository,
    token: options.token,
    label,
  });

  const matched = [];

  for (const issue of openIssues) {
    const incident = extractCiIncidentFromText(issue.body ?? '');
    if (!incident) continue;
    if (
      incident.repository.toLowerCase() !== options.repository.toLowerCase() ||
      incident.branch !== branch ||
      incident.workflowPath !== workflowPath
    ) {
      continue;
    }

    matched.push({ issue, incident });
  }

  if (matched.length === 0) {
    return {
      mode: 'record-green',
      repository: options.repository,
      branch,
      workflowPath,
      greenSha,
      matchedCount: 0,
      closed: [],
    };
  }

  const leaseStore = new GitHubIssueLeaseStore({
    repository: options.repository,
    token: options.token,
    fetch: fetchImpl,
    apiBaseUrl,
    label,
    now: nowFn,
  });

  const request = githubRequest({
    token: options.token,
    fetchImpl,
    apiUrl: apiBaseUrl,
  });
  const repository = options.repository;
  const held = (reason) => ({
    mode: 'record-green',
    repository,
    branch,
    workflowPath,
    greenSha,
    matchedCount: matched.length,
    closed: [],
    reason,
  });
  if (
    branch !== DEFAULT_BRANCH ||
    workflowPath !== DEFAULT_WORKFLOW_PATH ||
    (await request(`repos/${repository}/commits/main`)).sha !== greenSha
  )
    return held('not-current-main');
  // A queue-verified push commonly skips the heavy lane. Use exactly the
  // same queue or push evidence as Nightly, then require the affected jobs.
  const receipt = await findSourceGateReceipt({
    sha: greenSha,
    repository,
    request,
  });
  if (!receipt.accepted) return held(receipt.reason);
  const attempt = await request(
    `repos/${repository}/actions/runs/${receipt.runId}/attempts/${receipt.runAttempt}/jobs?per_page=100`,
  );
  if (
    !Array.isArray(attempt.jobs) ||
    attempt.total_count !== attempt.jobs.length
  )
    return held('incomplete-jobs');
  const passed = (name) => {
    const jobs = attempt.jobs.filter((job) => job.name === name);
    const [job] = jobs;
    return (
      jobs.length === 1 &&
      job.run_id === receipt.runId &&
      job.run_attempt === receipt.runAttempt &&
      job.head_sha === greenSha &&
      job.status === 'completed' &&
      job.conclusion === 'success'
    );
  };
  const aggregate = attempt.jobs.find((job) => job.name === 'fast-checks');
  if (
    !passed('fast-checks') ||
    !aggregate.steps?.some(
      (step) =>
        step.name === FAST_CHECKS_PROVISIONAL_STEP &&
        step.conclusion === 'skipped',
    )
  )
    return held('unverified-fast-checks');
  // `fast-checks shard <n>` slices scale dynamically with each diff's test
  // plan (1..16), so a green recovery run can have fewer shards than the
  // failed run. Require at least one executed shard and every shard job in
  // this attempt to pass alongside the verified non-provisional `fast-checks`
  // aggregate; non-shard jobs still require an exact job-name pass.
  const shardJobs = attempt.jobs.filter((job) =>
    FAST_CHECKS_SHARD_JOB_PATTERN.test(job.name),
  );
  const shardLanePassed =
    shardJobs.length > 0 && shardJobs.every((job) => passed(job.name));
  const recoveredJob = (name) =>
    FAST_CHECKS_SHARD_JOB_PATTERN.test(name) ? shardLanePassed : passed(name);
  const closed = [];
  for (const { issue, incident } of matched) {
    if (
      incident.recoveryEvidenceIncomplete ||
      !(incident.recoveryJobNames ?? []).every(recoveredJob) ||
      !incident.failedJobs.length ||
      !incident.failedJobs.every((job) => recoveredJob(job.name))
    )
      continue;
    const comparison = await request(
      `repos/${repository}/compare/${incident.headSha}...${greenSha}`,
    );
    if (
      comparison.status !== 'ahead' ||
      comparison.merge_base_commit?.sha !== incident.headSha
    )
      continue;
    // GitHub's label index can lag writes. Never combine a listed packet
    // with another tracker's lease, or approve evidence that has changed.
    const canonical = await leaseStore.status(incident.episodeKey, nowFn());
    if (canonical.issueNumber !== issue.number) continue;
    const current = await request(`repos/${repository}/issues/${issue.number}`);
    if (
      current.number !== issue.number ||
      current.state !== 'open' ||
      current.pull_request ||
      current.body !== issue.body ||
      !current.labels?.some((entry) => entry.name === label) ||
      (await request(`repos/${repository}/commits/main`)).sha !== greenSha
    )
      continue;
    const summaryParts = [
      `Verified green on \`${branch}\` for \`${workflowPath}\` at \`${greenSha.slice(0, 12)}\`.`,
    ];
    summaryParts.push(
      `Proof: https://github.com/${repository}/actions/runs/${receipt.runId}/attempts/${receipt.runAttempt}`,
    );
    const outcome = await leaseStore.recordOutcome({
      episodeKey: incident.episodeKey,
      outcome: {
        kind: 'verified-green',
        summary: summaryParts.join(' '),
        fixSha: greenSha,
        workerId,
      },
      closeIssue: true,
      now: nowFn(),
    });
    closed.push({
      issueNumber: issue.number,
      episodeKey: incident.episodeKey,
      outcomeKind: outcome.kind,
      fixSha: outcome.fixSha,
    });
  }

  return {
    mode: 'record-green',
    repository: options.repository,
    branch,
    workflowPath,
    greenSha,
    matchedCount: matched.length,
    closed,
  };
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const parsed = parseGuardianArgs(argv, env);
  try {
    const result =
      parsed.mode === 'record-failure'
        ? await recordFailure(parsed)
        : await recordGreen(parsed);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(`[main-guardian] ${sanitizeDiagnostic(error, parsed.token)}`);
    process.exitCode = 1;
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(
      `[main-guardian] ${sanitizeDiagnostic(error, process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN)}`,
    );
    process.exitCode = 1;
  }
}
