#!/usr/bin/env node
/**
 * Explains a merge-queue removal on the pull request itself (#3101 C and E).
 *
 * Landing automation runs this from trusted base policy on
 * `pull_request_target: dequeued`. It never executes candidate code: it reads
 * the Checks and Actions APIs, and for a conflict runs `git merge-tree` over
 * fetched objects.
 *
 * - failed_checks: a comment naming the merge group's failing checks, their
 *   error annotations (fast-checks shards annotate each failed test) and the
 *   failing runs' artifacts.
 * - merge_conflict with conflicting files against current main: a comment
 *   listing them. That is a real conflict and wakes the owner.
 * - merge_conflict that merges cleanly with current main: the conflict was with
 *   an entry ahead in the queue. A `station-autoland` PR is re-armed once per
 *   head, pinned to the head merge-tree checked; anything else gets a comment.
 *
 * A removal caused only by GitHub never starting the iOS build is requeued, at
 * most twice per head. While another merge-group iOS build is active it waits
 * instead: the report says so, and every later `dequeued` event, which also
 * fires when a pull request merges, repeats every check and requeues, keeps
 * waiting, or gives up with one line on the pull request.
 *
 * Each new removal posts a new comment, so the owner is notified, and
 * minimizes this app's earlier reports as outdated. A removal this app has
 * already reported is not reported again. Only the app's own comments count:
 * a marker in anyone else's comment is ignored.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { REVIEWED_RUNNERS } from './lib/ci-runners.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { github, listGithub } from './qualification-evidence.mjs';

const REPORT_MARKER = '<!-- station-merge-queue-dequeue';
// Reasons measured on this repository's RemovedFromMergeQueueEvent timeline.
const REASONS = new Map([
  ['failed_checks', 'failure'],
  ['merge_conflict', 'conflict'],
]);
const FAILED_CONCLUSIONS = new Set([
  'failure',
  'timed_out',
  'action_required',
  'startup_failure',
]);
const GROUP_BRANCH = /^gh-readonly-queue\/main\/pr-([1-9][0-9]*)-[0-9a-f]{40}$/;
const IOS_JOB = 'build-ios-verification';
const IOS_RUNS = 'actions/workflows/build-ios.yml/runs';
// Shared across the pre-reservation and final checks. This bounds the
// serialized dequeue worker even if another classifier starts mid-retry.
const IOS_CLASSIFICATION_DELAYS_MS = [30_000, 60_000, 90_000];
const RETRY_LIMIT = 2;
const MERGE_QUEUE_BOT = 'github-merge-queue[bot]';
const DEQUEUE_DISPATCH_WINDOW_MS = 60_000;
const ENQUEUE_TIMESTAMP_WINDOW_MS = 30_000;
const RETRY_MARKER =
  /^<!-- station-ios-requeue ([0-9a-f]{40}) ([\w-]+)(?: ([\dTZ:.-]+))? -->$/;
const WAIT_MARKER = /^<!-- station-ios-wait ([0-9a-f]{40}) ([\w-]+) -->$/;
const WAIT_NOTICE = 'Waiting to requeue automatically.';
// Two hours covers a lost runner and a full build ahead of it.
const WAIT_LIMIT_MS = 2 * 60 * 60_000;
// A quiet night can pass before the event that ends an expired wait.
const WAIT_LOOKBACK_MS = 24 * 60 * 60_000;
/** Raised only after the removal, intent and iOS run have been verified. */
const WAIT_REASONS = new Set([
  'app-retry-queued',
  'ios-busy',
  'ios-classification-pending',
  'paused',
]);
/** The pull request moved on, or its owner opted out: nobody needs telling. */
const QUIET_REASONS = new Set([
  'pr-closed',
  'pr-draft',
  'head-moved',
  'already-queued',
  'already-armed',
  'timeline-advanced',
]);
const PASSING_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);
const UNFINISHED_STATUSES = [
  'queued',
  'pending',
  'in_progress',
  'requested',
  'waiting',
];
const GENERIC_ANNOTATION = /^Process completed with exit code \d+\.?$/;
const SHA = /^[0-9a-f]{40}$/;
const LIMITS = Object.freeze({
  checks: 10,
  annotations: 8,
  annotationChars: 800,
  artifacts: 12,
  files: 50,
  lineChars: 300,
  // GitHub refuses comment bodies over 65,536 characters.
  bodyChars: 60_000,
});
const TRUNCATED = 'Truncated to fit the comment size limit; read the job log.';

/** The removal's lower-case reason, mapped to what this script explains. */
function classifyRemoval(reason) {
  return REASONS.get(String(reason ?? '').toLowerCase()) ?? null;
}

/** The newest merge-group run whose branch names this PR, before `removedAt`. */
function groupRunFor(runs, number, removedAt) {
  return (
    runs
      .filter((run) => {
        const match = GROUP_BRANCH.exec(run.head_branch ?? '');
        return (
          match &&
          Number(match[1]) === number &&
          SHA.test(run.head_sha ?? '') &&
          Date.parse(run.created_at) <= removedAt
        );
      })
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] ??
    null
  );
}

function failingCheckRuns(checkRuns) {
  return checkRuns.filter((check) => FAILED_CONCLUSIONS.has(check.conclusion));
}

function usefulAnnotations(annotations) {
  return annotations.filter(
    (annotation) =>
      annotation.annotation_level === 'failure' &&
      !GENERIC_ANNOTATION.test(String(annotation.message ?? '').trim()),
  );
}

/**
 * The PR has already been dequeued for a conflict at this head: a second
 * conflict removal after the head commit means re-arming did not help.
 */
function repeatedConflict(removals, headCommittedAt) {
  const since = Date.parse(headCommittedAt);
  return (
    removals.filter(
      (removal) =>
        classifyRemoval(removal.reason) === 'conflict' &&
        Date.parse(removal.createdAt) >= since,
    ).length > 1
  );
}

function rearmEligible(pr, repository) {
  return (
    pr.state === 'open' &&
    !pr.draft &&
    pr.base?.ref === 'main' &&
    pr.head?.repo?.full_name === repository &&
    pr.labels?.some((label) => label.name === 'station-autoland') === true &&
    !pr.auto_merge
  );
}

/** Untrusted text (check names, test names, messages) as a literal block. */
function codeBlock(text) {
  const longest = Math.max(
    2,
    ...[...String(text).matchAll(/`+/g)].map((run) => run[0].length),
  );
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}
function inlineLiteral(text) {
  const flat = String(text).replace(/\s+/g, ' ').trim().slice(0, 200);
  const longest = Math.max(
    0,
    ...[...flat.matchAll(/`+/g)].map((run) => run[0].length),
  );
  const fence = '`'.repeat(longest + 1);
  return `${fence} ${flat} ${fence}`;
}
function trustedLink(url, server) {
  return typeof url === 'string' && url.startsWith(`${server}/`) ? url : null;
}
function marker(key) {
  return `${REPORT_MARKER} ${key} -->`;
}

function renderFailureReport({
  removedAt,
  group,
  checks,
  server,
  repository,
  retryMarker,
  retryNotice,
  retryDecline,
}) {
  const lines = [
    marker(`failure:${removedAt}`),
    ...(retryMarker ? [retryMarker] : []),
    '### Removed from the merge queue: failing checks',
    '',
  ];
  if (retryDecline) lines.push(retryDecline, '');
  if (!group) {
    lines.push(
      'No merge-group run for this pull request was found, so the failing check cannot be named. Read the PR timeline and the Actions tab.',
    );
    return lines.join('\n');
  }
  lines.push(
    `Merge group \`${group.head_sha.slice(0, 12)}\` ([run](${server}/${repository}/actions/runs/${group.id})).`,
    '',
  );
  if (checks.length === 0)
    lines.push(
      'No completed failing check run was recorded on the merge group. A required check may have timed out waiting to start.',
    );
  const shown = checks.slice(0, LIMITS.checks);
  // Each check gets an equal share of the body, so one noisy check cannot
  // push the others out or the comment over GitHub's limit.
  const budget = Math.floor(LIMITS.bodyChars / Math.max(1, shown.length)) - 200;
  for (const check of shown)
    lines.push(...checkSection(check, { server, repository, budget }), '');
  if (checks.length > LIMITS.checks)
    lines.push(
      `${checks.length - LIMITS.checks} more failing check(s) omitted.`,
    );
  lines.push(
    '',
    retryNotice ??
      (checks.length > 0 &&
      checks.every((check) => check.runnerAcquisitionCancelled)
        ? 'Requeue the pull request to retry verification.'
        : 'Fix the failure and push; the merge queue verifies the next candidate.'),
  );
  return lines.join('\n');
}

function annotationText(annotations) {
  return annotations
    .map((annotation) =>
      [
        annotation.path && annotation.path !== '.github'
          ? `${annotation.path}${annotation.title ? ` :: ${annotation.title}` : ''}`.slice(
              0,
              LIMITS.lineChars,
            )
          : String(annotation.title || '').slice(0, LIMITS.lineChars),
        String(annotation.message ?? '').slice(0, LIMITS.annotationChars),
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
}

function checkSection(check, { server, repository, budget }) {
  const link = trustedLink(check.html_url, server);
  const head = [
    `#### ${inlineLiteral(check.name)} — ${check.conclusion}${link ? ` ([job](${link}))` : ''}`,
    '',
  ];
  const tail = [];
  const annotations = check.annotations.slice(0, LIMITS.annotations);
  if (check.annotations.length > annotations.length)
    tail.push(
      '',
      `${check.annotations.length - annotations.length} more annotation(s) omitted.`,
    );
  if (check.artifacts.length) {
    tail.push('', 'Artifacts:');
    for (const artifact of check.artifacts.slice(0, LIMITS.artifacts))
      tail.push(
        `- [${inlineLiteral(artifact.name)}](${server}/${repository}/actions/runs/${artifact.runId}/artifacts/${artifact.id}) (${artifact.size_in_bytes} bytes)`,
      );
  }
  if (check.runnerAcquisitionCancelled)
    head.push(
      'GitHub cancelled this job before it acquired a runner. No steps ran.',
      '',
    );
  if (!annotations.length && check.runnerAcquisitionCancelled)
    return [...head, ...tail];
  if (!annotations.length)
    return [
      ...head,
      'No error annotation beyond the exit status; read the job log.',
      ...tail,
    ];
  let text = annotationText(annotations);
  const fixed = [...head, ...tail].join('\n').length + 40;
  if (fixed + text.length > budget) {
    text = text.slice(0, Math.max(0, budget - fixed - TRUNCATED.length));
    tail.unshift('', TRUNCATED);
  }
  return [...head, codeBlock(text), ...tail];
}

function renderConflictReport({ removedAt, files, headSha, mainSha, outcome }) {
  const lines = [
    marker(`conflict:${removedAt}`),
    '### Removed from the merge queue: merge conflict',
    '',
  ];
  if (files.length) {
    lines.push(
      `Head \`${headSha.slice(0, 12)}\` conflicts with main \`${mainSha.slice(0, 12)}\` in ${files.length} file(s):`,
      '',
      codeBlock(
        files
          .slice(0, LIMITS.files)
          .map((file) => file.slice(0, LIMITS.lineChars))
          .join('\n'),
      ),
    );
    if (files.length > LIMITS.files)
      lines.push('', `${files.length - LIMITS.files} more file(s) omitted.`);
    lines.push(
      '',
      'Merge `origin/main`, resolve, re-run any generator that owns a conflicted file, and push. Automation does not resolve conflicts.',
    );
  } else {
    lines.push(
      `Head \`${headSha.slice(0, 12)}\` merges cleanly with main \`${mainSha.slice(0, 12)}\`; the conflict was with a pull request ahead of it in the queue.`,
      '',
      outcome === 'repeated'
        ? 'Automation re-arms a head at most once and did not re-arm it this time. Merge `origin/main` once the PR ahead lands, then re-arm.'
        : 'Re-arm auto-merge to re-enter the queue, or add `station-autoland` to let automation do it once per head.',
    );
  }
  return lines.join('\n');
}

/** This app's own earlier reports; a marker in anyone else's comment is not one. */
function ownReports(comments, author) {
  return comments.filter(
    (comment) =>
      comment.user?.login === author &&
      String(comment.body ?? '').startsWith(REPORT_MARKER),
  );
}

async function graphql(query, variables, env) {
  const base =
    env.GITHUB_GRAPHQL_URL ||
    `${env.GITHUB_API_URL || 'https://api.github.com'}/graphql`;
  const url = new URL(base);
  if (
    url.protocol !== 'https:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    throw new Error('GitHub GraphQL must use HTTPS');
  const response = await fetch(base, {
    method: 'POST',
    headers: {
      ...(env.GH_TOKEN ? { Authorization: `Bearer ${env.GH_TOKEN}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`GitHub GraphQL: HTTP ${response.status}`);
  const data = await response.json();
  if (data.errors?.length)
    throw new Error(`GitHub GraphQL: ${data.errors[0].message}`);
  return data.data;
}

const TIMELINE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 1) { nodes { commit { oid committedDate } } }
      timelineItems(last: 50, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) {
        nodes { ... on RemovedFromMergeQueueEvent { id createdAt reason beforeCommit { oid } } }
      }
    }
  }
}`;

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
  }).trim();
}

/** Exact conflicting paths of head against current main, from Git itself. */
function conflictingFiles(cwd, headSha) {
  if (!SHA.test(headSha)) throw new Error('head SHA must be 40 hex digits');
  git(['fetch', '--no-tags', '--quiet', 'origin', 'main', headSha], cwd);
  const mainSha = git(['rev-parse', 'refs/remotes/origin/main'], cwd);
  const result = spawnSync(
    'git',
    [
      'merge-tree',
      '--write-tree',
      '--name-only',
      '--no-messages',
      mainSha,
      headSha,
    ],
    { cwd, encoding: 'utf8', timeout: 120_000, windowsHide: true },
  );
  if (result.status === 0) return { mainSha, files: [] };
  if (result.status !== 1)
    throw new Error(
      `git merge-tree failed (${result.status ?? result.signal}): ${result.stderr}`,
    );
  const [, ...files] = result.stdout.split('\n').filter(Boolean);
  return { mainSha, files };
}

async function runnerAcquisitionFailure(check, groupSha, actions) {
  if (check.conclusion !== 'cancelled' || check.app?.slug !== 'github-actions')
    return;
  const jobLink = /\/actions\/runs\/([0-9]+)\/job\/([0-9]+)$/.exec(
    check.details_url ?? '',
  );
  if (!jobLink || Number(jobLink[2]) !== check.id) return;
  try {
    const job = await github(`actions/jobs/${check.id}`, actions);
    if (
      !(
        job.id === check.id &&
        job.run_id === Number(jobLink[1]) &&
        job.head_sha === groupSha &&
        job.name === check.name &&
        job.conclusion === 'cancelled' &&
        job.runner_id === 0 &&
        job.runner_name === '' &&
        Array.isArray(job.steps) &&
        job.steps.length === 0
      )
    )
      return;
    const annotations = usefulAnnotations(
      await listGithub(`check-runs/${check.id}/annotations`, null, actions),
    );
    if (
      annotations.some(({ message }) =>
        /^The job was not acquired by Runner of type hosted\b/.test(message),
      )
    )
      return { annotations, job };
  } catch (error) {
    console.warn(
      `Unable to inspect cancelled Actions job ${check.id}: ${error.message}`,
    );
  }
}

async function failureChecks(groupSha, env) {
  const actions = { env: { ...env, GH_TOKEN: env.ACTIONS_TOKEN } };
  // Paginated: a merge group can carry more than one page of check runs, and
  // a failing one past the first hundred would otherwise go unreported.
  const checkRuns = await listGithub(
    `commits/${groupSha}/check-runs`,
    'check_runs',
    actions,
  );
  const checks = [];
  const artifactsByRun = new Map();
  const failures = failingCheckRuns(checkRuns);
  const cancellations = await Promise.all(
    checkRuns.map(async (check) => {
      const failure = await runnerAcquisitionFailure(check, groupSha, actions);
      if (failure)
        return { ...check, ...failure, runnerAcquisitionCancelled: true };
    }),
  );
  const reportable = [...cancellations.filter(Boolean), ...failures];
  for (const check of reportable.slice(0, LIMITS.checks)) {
    const annotations =
      check.annotations ??
      usefulAnnotations(
        await github(`check-runs/${check.id}/annotations?per_page=50`, actions),
      );
    const runId = /\/actions\/runs\/([0-9]+)\//.exec(
      check.details_url ?? '',
    )?.[1];
    if (runId && !artifactsByRun.has(runId))
      artifactsByRun.set(
        runId,
        (
          await github(`actions/runs/${runId}/artifacts?per_page=100`, actions)
        ).artifacts
          .filter((artifact) => !artifact.expired)
          .map((artifact) => ({ ...artifact, runId })),
      );
    checks.push({
      ...check,
      annotations,
      artifacts: runId ? artifactsByRun.get(runId) : [],
    });
  }
  return {
    checkRuns,
    checks: checks.concat(
      reportable
        .slice(LIMITS.checks)
        .map((check) => ({ ...check, annotations: [], artifacts: [] })),
    ),
  };
}

const MINIMIZE_MUTATION = `mutation($id: ID!) {
  minimizeComment(input: { subjectId: $id, classifier: OUTDATED }) {
    minimizedComment { isMinimized }
  }
}`;

/**
 * Posts a new comment so the owner is notified (an edit is silent), then
 * minimizes this app's earlier reports. A removal already reported is skipped.
 */
async function postReport(number, report, env) {
  const author = env.COMMENT_AUTHOR;
  if (!author) throw new Error('COMMENT_AUTHOR is required');
  // Backstop: the per-check budget keeps the body far below GitHub's limit.
  const body =
    report.length > LIMITS.bodyChars + 4_000
      ? `${report.slice(0, LIMITS.bodyChars)}\n\n${TRUNCATED}`
      : report;
  const earlier = ownReports(
    await listGithub(`issues/${number}/comments`, null, { env }),
    author,
  );
  const key = body.split('\n', 1)[0];
  if (earlier.some((comment) => comment.body.split('\n', 1)[0] === key)) {
    console.log(`#${number}: this removal is already reported`);
    return;
  }
  const posted = await github(`issues/${number}/comments`, {
    method: 'POST',
    body: { body },
    env,
  });
  console.log(`#${number}: posted the removal report`);
  for (const comment of earlier)
    try {
      await graphql(MINIMIZE_MUTATION, { id: comment.node_id }, env);
    } catch (error) {
      // The new report is already posted; a stale one left visible is cosmetic.
      console.log(
        `::warning::#${number}: could not minimize report ${comment.id}: ${error.message}`,
      );
    }
  return posted;
}

const RETRY_STATE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    mergeQueue(branch: "main") {
      entries(first: 100) { totalCount pageInfo { hasNextPage } nodes { enqueuer { __typename login } } }
    }
    pullRequest(number: $number) {
      id state isDraft headRefOid baseRefName headRepository { nameWithOwner }
      mergeQueueEntry { id }
      autoMergeRequest { enabledAt }
      timelineItems(last: 3, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, AUTO_MERGE_DISABLED_EVENT, AUTO_MERGE_ENABLED_EVENT]) {
        nodes {
          __typename
          ... on AddedToMergeQueueEvent { id createdAt actor { __typename login } enqueuer { login } }
          ... on RemovedFromMergeQueueEvent { id }
        }
      }
    }
  }
}`;

const ENQUEUE_MUTATION = `mutation($id: ID!, $head: GitObjectID!) {
  enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) {
    mergeQueueEntry { id enqueuedAt }
  }
}`;

const RETRY_DECLINES = {
  'token-unavailable':
    'The app token and the evidence token must be available separately.',
  'event-sender': 'The event is not from GitHub’s merge queue.',
  'event-pr-number': 'The event does not identify this pull request.',
  'event-repository': 'The event belongs to a different repository.',
  'event-head':
    'The event does not identify a same-repository head targeting main.',
  'candidate-mismatch':
    'The exact removed merge candidate could not be identified.',
  'starvation-unproven':
    'GitHub did not confirm an unassigned iOS build with zero steps.',
  'runner-label':
    'The cancelled job did not target the reviewed macOS 26 runner.',
  'other-check-failed': 'Another check recorded a failure.',
  'pr-unavailable': 'The current pull request could not be verified.',
  'pr-closed': 'The pull request is no longer open.',
  'pr-draft': 'The pull request is a draft.',
  'head-moved': 'The pull request head changed.',
  'pr-repository':
    'The pull request no longer has the expected repository and base.',
  'already-queued': 'The pull request is already in the merge queue.',
  'already-armed': 'Auto-merge is already armed.',
  'timeline-advanced': 'The pull request timeline advanced after this removal.',
  'enqueue-unverified':
    'The timeline does not identify an enqueue for this candidate.',
  'dequeue-run-mismatch':
    'The workflow run could not be tied to this removal and head.',
  'attempt-limit':
    'The limit of two automatic attempts was reached for this head.',
  'no-human-intent':
    'The enqueue was neither human initiated nor linked to a prior automatic retry.',
  'ios-workflow-mismatch':
    'The cancelled job could not be tied to this iOS merge-group run.',
  'required-check-evidence':
    'The required checks or their identities could not be verified.',
  'required-check-origin':
    'A required check did not come from its ruleset integration.',
  'required-check-cancelled-early':
    'A required check was cancelled before the removal or has no cancellation timestamp.',
  'ios-busy': 'Another merge-group iOS build is active.',
  'ios-classification-pending':
    'GitHub has not published a verdict for another candidate’s iOS build.',
  paused: 'Automatic requeues are paused for the whole repository.',
  'wait-expired': 'The way was not clear within two hours.',
  'app-retry-queued':
    'The automation app already has an entry in the merge queue.',
  'already-reported': 'The removal already has an app-authored report.',
  'reservation-unverified': 'The attempt reservation could not be verified.',
  'enqueue-unconfirmed':
    'GitHub did not confirm the enqueue. Check the queue before retrying manually.',
  'enqueue-api-error':
    'The enqueue request did not return a reliable result. Check the queue before retrying manually.',
  'evidence-api-error': 'An API error prevented verification.',
};

class RetryDeclined extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

function requireRetry(condition, reason) {
  if (!condition) throw new RetryDeclined(reason);
}

function explainRetryDecline(number, error, fallback = 'evidence-api-error') {
  const reason = declineReason(error, fallback);
  console.log(`#${number}: requeue declined: ${reason}`);
  if (!(error instanceof RetryDeclined)) console.warn(error.message);
  return `Automatic iOS retry skipped (${reason}). ${RETRY_DECLINES[reason]}`;
}

function checkedRetryState(repo, { head, removal, repository, group }) {
  const pr = repo?.pullRequest;
  requireRetry(pr?.id, 'pr-unavailable');
  requireRetry(pr.state === 'OPEN', 'pr-closed');
  requireRetry(pr.isDraft === false, 'pr-draft');
  requireRetry(pr.headRefOid === head, 'head-moved');
  requireRetry(
    pr.baseRefName === 'main' &&
      pr.headRepository?.nameWithOwner === repository,
    'pr-repository',
  );
  requireRetry(pr.mergeQueueEntry === null, 'already-queued');
  requireRetry(pr.autoMergeRequest === null, 'already-armed');
  const events = pr.timelineItems?.nodes;
  requireRetry(events?.at(-1)?.id === removal.id, 'timeline-advanced');
  const added = events.at(-2);
  requireRetry(
    added?.__typename === 'AddedToMergeQueueEvent' &&
      added.id &&
      Date.parse(added.createdAt) <= Date.parse(group.created_at),
    'enqueue-unverified',
  );
  return { pr, added, previousRemoval: events.at(-3) };
}

function verifyNoAppQueueEntry(queue, author) {
  const entries = queue?.entries;
  requireRetry(
    Array.isArray(entries?.nodes) &&
      entries.totalCount === entries.nodes.length &&
      entries.pageInfo?.hasNextPage === false &&
      entries.nodes.every(({ enqueuer }) => enqueuer?.login),
    'evidence-api-error',
  );
  requireRetry(
    !entries.nodes.some(
      ({ enqueuer }) =>
        enqueuer.login === author ||
        (enqueuer.__typename === 'Bot' &&
          enqueuer.login === author.replace(/\[bot\]$/, '')),
    ),
    'app-retry-queued',
  );
}

function hasEnqueueIntent({ added, previousRemoval }, attempts, author) {
  if (added.actor?.__typename === 'User')
    return (
      Boolean(added.actor.login) && added.enqueuer?.login === added.actor.login
    );

  // The app's enqueue must immediately follow the exact removal recorded in
  // its own completed attempt. GitHub's two timestamps can differ slightly.
  return (
    added.actor?.__typename === 'Bot' &&
    added.enqueuer?.login === author &&
    added.actor.login === author?.replace(/\[bot\]$/, '') &&
    previousRemoval?.__typename === 'RemovedFromMergeQueueEvent' &&
    attempts.some(
      ([, , id, enqueuedAt]) =>
        id === previousRemoval.id &&
        Math.abs(Date.parse(added.createdAt) - Date.parse(enqueuedAt)) <=
          ENQUEUE_TIMESTAMP_WINDOW_MS,
    )
  );
}

async function verifyDequeueRun({ env, actions, head, removal, removals }) {
  const runId = env.GITHUB_RUN_ID;
  requireRetry(/^[1-9]\d*$/.test(runId ?? ''), 'dequeue-run-mismatch');
  const run = await github(`actions/runs/${runId}`, actions);
  const dispatchedAt = Date.parse(run.created_at);
  const matching = removals.filter(({ createdAt }) => {
    const age = dispatchedAt - Date.parse(createdAt);
    return age >= 0 && age <= DEQUEUE_DISPATCH_WINDOW_MS;
  });
  requireRetry(
    run.id === Number(runId) &&
      run.path === '.github/workflows/landing-automation.yml' &&
      run.event === 'pull_request_target' &&
      run.head_sha === head &&
      run.repository?.full_name === env.GITHUB_REPOSITORY &&
      run.head_repository?.full_name === env.GITHUB_REPOSITORY &&
      run.actor?.login === MERGE_QUEUE_BOT &&
      run.actor.type === 'Bot' &&
      matching.length === 1 &&
      matching[0].id === removal.id,
    'dequeue-run-mismatch',
  );
}

function checkSibling(check, removedAt) {
  requireRetry(!FAILED_CONCLUSIONS.has(check.conclusion), 'other-check-failed');
  if (check.status !== 'completed') {
    requireRetry(
      UNFINISHED_STATUSES.includes(check.status) && check.conclusion === null,
      'required-check-evidence',
    );
    return;
  }
  if (check.conclusion === 'cancelled') {
    requireRetry(
      Date.parse(check.completed_at) >= removedAt,
      'required-check-cancelled-early',
    );
    return;
  }
  requireRetry(
    PASSING_CONCLUSIONS.has(check.conclusion),
    'required-check-evidence',
  );
}

async function verifyRequiredChecks(
  groupSha,
  ios,
  checkRuns,
  removedAt,
  actions,
) {
  const [rules, branch, statuses] = await Promise.all([
    github('rules/branches/main', actions),
    github('branches/main', actions),
    github(`commits/${groupSha}/status?per_page=100`, actions),
  ]);
  requireRetry(
    Array.isArray(rules) &&
      !rules.some(({ type }) => type === 'workflows') &&
      branch.protection?.enabled === false &&
      statuses.sha === groupSha &&
      Array.isArray(statuses.statuses) &&
      statuses.total_count === statuses.statuses.length,
    'required-check-evidence',
  );
  requireRetry(
    !statuses.statuses.some(
      ({ state }) => state === 'error' || state === 'failure',
    ),
    'other-check-failed',
  );
  const blockers = rules.filter(
    ({ type }) => type === 'required_status_checks',
  );
  requireRetry(
    blockers.length > 0 &&
      blockers.every(({ parameters }) =>
        Array.isArray(parameters?.required_status_checks),
      ),
    'required-check-evidence',
  );
  const required = blockers.flatMap(
    ({ parameters }) => parameters.required_status_checks,
  );
  requireRetry(
    required.some(({ context }) => context === IOS_JOB),
    'required-check-evidence',
  );
  for (const { context, integration_id: appId } of required) {
    const checks = checkRuns.filter((check) => check.name === context);
    const status = statuses.statuses.filter((item) => item.context === context);
    // GitHub creates a summary check only once the jobs it waits for are done,
    // so a Mac lost early is dropped before that check exists. It cannot have
    // failed, and the new merge group must still pass every required check.
    if (context !== IOS_JOB && checks.length + status.length === 0) continue;
    requireRetry(
      checks.length + status.length === 1,
      'required-check-evidence',
    );
    const [check] = checks;
    requireRetry(!appId || check?.app?.id === appId, 'required-check-origin');
    if (context === IOS_JOB)
      requireRetry(check?.id === ios.id, 'required-check-evidence');
    else if (check) {
      requireRetry(check.head_sha === groupSha, 'required-check-evidence');
      checkSibling(check, removedAt);
    } else {
      requireRetry(
        ['success', 'pending'].includes(status[0].state),
        'required-check-evidence',
      );
    }
  }
}

async function activeIosRuns(actions) {
  const byStatus = await Promise.all(
    UNFINISHED_STATUSES.map(async (status) => {
      const { total_count, workflow_runs } = await github(
        `${IOS_RUNS}?event=merge_group&status=${status}&per_page=100`,
        actions,
      );
      requireRetry(
        Array.isArray(workflow_runs) && total_count === workflow_runs.length,
        'evidence-api-error',
      );
      return workflow_runs.map(({ id }) => id);
    }),
  );
  return [...new Set(byStatus.flat())];
}

async function iosBuildState(runId, actions) {
  requireRetry(Number.isSafeInteger(runId) && runId > 0, 'evidence-api-error');
  const { total_count, jobs } = await github(
    `actions/runs/${runId}/jobs?filter=latest&per_page=100`,
    actions,
  );
  requireRetry(
    Array.isArray(jobs) && total_count === jobs.length,
    'evidence-api-error',
  );
  const [build, ...duplicates] = jobs.filter(({ name }) => name === IOS_JOB);
  requireRetry(duplicates.length === 0, 'evidence-api-error');
  if (build?.status === 'completed' && build.conclusion) return 'idle';
  const classified = jobs.some(
    ({ name, status }) => name === 'classify' && status === 'completed',
  );
  if (
    build?.conclusion === null &&
    UNFINISHED_STATUSES.includes(build.status) &&
    (classified || build.status === 'in_progress')
  )
    return 'busy';
  return 'classifying';
}

async function iosQueueState(actions) {
  const ids = await activeIosRuns(actions);
  const states = await Promise.all(ids.map((id) => iosBuildState(id, actions)));
  if (states.includes('busy')) return 'busy';
  if (states.includes('classifying')) return 'classifying';
  return 'idle';
}

function iosQueueGuard(actions, number, delaysMs) {
  const delays = delaysMs.values();
  return async () => {
    let state = await iosQueueState(actions);
    let didWait = false;
    while (state === 'classifying') {
      const delay = delays.next();
      if (delay.done) break;
      didWait = true;
      console.log(
        `#${number}: waiting ${delay.value / 1000}s for another candidate’s iOS classification`,
      );
      await sleep(delay.value);
      state = await iosQueueState(actions);
    }
    requireRetry(state !== 'classifying', 'ios-classification-pending');
    requireRetry(state === 'idle', 'ios-busy');
    return didWait;
  };
}

async function verifyIosWorkflow(
  ios,
  group,
  added,
  removal,
  number,
  repository,
  actions,
) {
  const run = await github(`actions/runs/${ios.job.run_id}`, actions);
  requireRetry(
    run.id === ios.job.run_id &&
      run.path === '.github/workflows/build-ios.yml' &&
      run.event === 'merge_group' &&
      run.head_sha === group.head_sha &&
      run.repository?.full_name === repository &&
      run.head_repository?.full_name === repository &&
      Number(GROUP_BRANCH.exec(run.head_branch ?? '')?.[1]) === number &&
      run.status === 'completed' &&
      ['failure', 'cancelled'].includes(run.conclusion) &&
      Number.isSafeInteger(run.run_attempt) &&
      run.run_attempt > 0 &&
      run.run_attempt === ios.job.run_attempt &&
      Date.parse(added.createdAt) <= Date.parse(run.created_at) &&
      Date.parse(run.created_at) <= Date.parse(removal.createdAt),
    'ios-workflow-mismatch',
  );
}

function verifyTokens(env) {
  requireRetry(
    env.GH_TOKEN &&
      env.ACTIONS_TOKEN &&
      env.GH_TOKEN !== env.ACTIONS_TOKEN &&
      env.COMMENT_AUTHOR,
    'token-unavailable',
  );
}

function verifyDequeueEvent({ event, number, env }) {
  const head = event.pull_request.head?.sha;
  const repository = env.GITHUB_REPOSITORY;
  requireRetry(
    event.sender?.login === MERGE_QUEUE_BOT && event.sender.type === 'Bot',
    'event-sender',
  );
  requireRetry(event.number === number, 'event-pr-number');
  requireRetry(event.repository?.full_name === repository, 'event-repository');
  requireRetry(
    event.pull_request.base?.ref === 'main' &&
      event.pull_request.head?.repo?.full_name === repository &&
      SHA.test(head ?? ''),
    'event-head',
  );
}

function verifyIosCandidate({ removal, group, checks }) {
  requireRetry(
    group &&
      group.head_sha === removal.beforeCommit?.oid &&
      /^[\w-]+$/.test(removal.id ?? ''),
    'candidate-mismatch',
  );

  const ios = checks.find(({ name }) => name === IOS_JOB);
  requireRetry(
    ios?.runnerAcquisitionCancelled && ios.status === 'completed',
    'starvation-unproven',
  );
  return ios;
}

/** The report while a requeue waits, naming what it first waited for. */
function waitingReport(report, head, removal, reason) {
  const until = new Date(Date.parse(removal.createdAt) + WAIT_LIMIT_MS)
    .toISOString()
    .slice(0, 16)
    .replace('T', ' ');
  return renderFailureReport({
    ...report,
    retryMarker: `<!-- station-ios-wait ${head} ${removal.id} -->`,
    retryNotice: `${WAIT_NOTICE} ${RETRY_DECLINES[reason]} It tries again until ${until} UTC. Nothing is needed from you; to stop it, make this pull request a draft. If this still says waiting after that time, requeue it yourself.`,
  });
}

/**
 * Requeues one verified iOS runner loss. `waiting` is this app's own report
 * from an earlier delivery that had verified the removal and then waited; it
 * replaces the dequeue-run receipt, and every other check runs again.
 * Resolves to `requeued`, `waiting`, or the reason a reserved attempt ended.
 */
async function requeueIosFailure({
  head,
  number,
  removal,
  removals,
  group,
  checkRuns,
  ios,
  env,
  report,
  waiting,
}) {
  const repository = env.GITHUB_REPOSITORY;
  requireRetry(
    ios.job.labels?.length === 1 &&
      ['macos-26', ...Object.values(REVIEWED_RUNNERS['macos-26'])].includes(
        ios.job.labels[0],
      ),
    'runner-label',
  );
  requireRetry(
    !checkRuns.some((check) => FAILED_CONCLUSIONS.has(check.conclusion)),
    'other-check-failed',
  );

  const actions = { env: { ...env, GH_TOKEN: env.ACTIONS_TOKEN } };
  // A resumed requeue looks once: a later event looks again, and any sleep
  // here would come out of this event's own report and the job's time limit.
  const verifyIosQueueIdle = iosQueueGuard(
    actions,
    number,
    waiting ? [] : IOS_CLASSIFICATION_DELAYS_MS,
  );
  const [owner, name] = repository.split('/');
  const readState = async () => {
    const { repository: repo } = await graphql(
      RETRY_STATE_QUERY,
      { owner, name, number },
      env,
    );
    return {
      ...checkedRetryState(repo, { head, removal, repository, group }),
      mergeQueue: repo.mergeQueue,
    };
  };
  const state = await readState();
  if (!waiting)
    await verifyDequeueRun({ env, actions, head, removal, removals });

  const earlier = ownReports(
    await listGithub(`issues/${number}/comments`, null, { env }),
    env.COMMENT_AUTHOR,
  );
  const reported = earlier.find(
    ({ body }) =>
      body.split('\n', 1)[0] === marker(`failure:${removal.createdAt}`),
  );
  requireRetry(
    waiting
      ? reported?.id === waiting.id && waitOf(reported)
      : reported === undefined,
    'already-reported',
  );
  const attempts = earlier
    .map(({ body }) => RETRY_MARKER.exec(body.split('\n', 2)[1] ?? ''))
    .filter((match) => match?.[1] === head);
  requireRetry(attempts.length < RETRY_LIMIT, 'attempt-limit');
  requireRetry(
    hasEnqueueIntent(state, attempts, env.COMMENT_AUTHOR),
    'no-human-intent',
  );

  await verifyIosWorkflow(
    ios,
    group,
    state.added,
    removal,
    number,
    repository,
    actions,
  );
  // Any value pauses, so a typo cannot let a requeue through.
  requireRetry(!env.REQUEUE_PAUSED, 'paused');
  verifyNoAppQueueEntry(state.mergeQueue, env.COMMENT_AUTHOR);
  const verifyChecks = async (refresh) => {
    const currentChecks = refresh
      ? await listGithub(
          `commits/${group.head_sha}/check-runs`,
          'check_runs',
          actions,
        )
      : checkRuns;
    requireRetry(
      !currentChecks.some(({ conclusion }) =>
        FAILED_CONCLUSIONS.has(conclusion),
      ),
      'other-check-failed',
    );
    await verifyRequiredChecks(
      group.head_sha,
      ios,
      currentChecks,
      Date.parse(removal.createdAt),
      actions,
    );
  };
  await verifyChecks(await verifyIosQueueIdle());

  const attempt = attempts.length + 1;
  const retryMarker = `<!-- station-ios-requeue ${head} ${removal.id} -->`;
  const format = (options, committedMarker = retryMarker) =>
    renderFailureReport({
      ...report,
      retryMarker: committedMarker,
      ...options,
    });
  // Reserve the attempt before calling GitHub. A lost response still consumes
  // the attempt, and a repeated delivery sees the same removal's report.
  const reservation = format({
    retryNotice: `Automatic iOS requeue attempt ${attempt} of ${RETRY_LIMIT} reserved.`,
  });
  const comment = waiting
    ? await editComment(waiting.id, reservation, env)
    : await postReport(number, reservation, env);
  requireRetry(comment, 'already-reported');
  requireRetry(
    Number.isSafeInteger(comment.id) &&
      comment.id > 0 &&
      comment.user?.login === env.COMMENT_AUTHOR,
    'reservation-unverified',
  );

  let completedMarker = retryMarker;
  let reportBody;
  let outcome;
  let enqueueRequested = false;
  let enqueued = false;
  try {
    if (await verifyIosQueueIdle()) await verifyChecks(true);
    const latest = await readState();
    verifyNoAppQueueEntry(latest.mergeQueue, env.COMMENT_AUTHOR);
    requireRetry(latest.pr.id === state.pr.id, 'pr-unavailable');
    requireRetry(latest.added.id === state.added.id, 'timeline-advanced');
    enqueueRequested = true;
    const result = await graphql(
      ENQUEUE_MUTATION,
      { id: state.pr.id, head },
      env,
    );
    const entry = result?.enqueuePullRequest?.mergeQueueEntry;
    requireRetry(
      entry?.id && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(entry.enqueuedAt),
      'enqueue-unconfirmed',
    );
    enqueued = true;
    outcome = 'requeued';
    completedMarker = `<!-- station-ios-requeue ${head} ${removal.id} ${entry.enqueuedAt} -->`;
    reportBody = format(
      {
        retryNotice: `Automatically re-queued after GitHub could not acquire a hosted macOS runner. Attempt ${attempt} of ${RETRY_LIMIT} for this PR head.`,
      },
      completedMarker,
    );
  } catch (error) {
    const fallback = enqueueRequested
      ? 'enqueue-api-error'
      : 'evidence-api-error';
    const retryDecline = explainRetryDecline(number, error, fallback);
    outcome = declineReason(error, fallback);
    // Nothing was enqueued, so the attempt is given back while it waits.
    if (!enqueueRequested && keepsWaiting(outcome, waiting)) {
      reportBody = waitingReport(report, head, removal, outcome);
      outcome = 'waiting';
    } else reportBody = format({ retryDecline });
  }
  try {
    await editComment(comment.id, reportBody, env);
  } catch (error) {
    console.warn(
      `#${number}: requeue report update failed: comment ${comment.id}, enqueue ${enqueued ? 'confirmed' : 'unconfirmed'}: ${error.message}`,
    );
  }
  return outcome;
}

/** The failing merge group behind a removal, as `renderFailureReport` needs it. */
async function readFailure({ number, removal, env }) {
  const removedAt = Date.parse(removal.createdAt);
  const since = new Date(removedAt - 6 * 60 * 60_000).toISOString();
  const sha = removal.beforeCommit?.oid;
  const exact = SHA.test(sha ?? '') ? `&head_sha=${sha}` : '';
  const { workflow_runs: runs } = await github(
    `actions/runs?event=merge_group&per_page=100&created=%3E%3D${since}${exact}`,
    { env: { ...env, GH_TOKEN: env.ACTIONS_TOKEN } },
  ).catch((error) => {
    console.warn(
      `#${number}: could not read merge-group runs: ${error.message}`,
    );
    return {};
  });
  const group = groupRunFor(
    (runs ?? []).filter((run) => !exact || run.head_sha === sha),
    number,
    removedAt,
  );
  const { checks, checkRuns } = group
    ? await failureChecks(group.head_sha, env).catch((error) => {
        console.warn(
          `#${number}: could not read merge-group checks: ${error.message}`,
        );
        return { checks: [], checkRuns: [] };
      })
    : { checks: [], checkRuns: [] };
  return {
    group,
    checks,
    checkRuns,
    report: {
      removedAt: removal.createdAt,
      group,
      checks,
      server: env.GITHUB_SERVER_URL || 'https://github.com',
      repository: env.GITHUB_REPOSITORY,
    },
  };
}

/** The head and removal a report waits for, or null when it is not waiting. */
function waitOf({ body }) {
  const match = WAIT_MARKER.exec(String(body ?? '').split('\n', 2)[1] ?? '');
  return match ? { head: match[1], removalId: match[2] } : null;
}

function declineReason(error, fallback = 'evidence-api-error') {
  return error instanceof RetryDeclined ? error.reason : fallback;
}

/** A resumed requeue also waits out an API error, which says nothing about it. */
function keepsWaiting(reason, waiting) {
  return (
    WAIT_REASONS.has(reason) ||
    (Boolean(waiting) && reason === 'evidence-api-error')
  );
}

function editComment(id, body, env) {
  return github(`issues/comments/${id}`, {
    method: 'PATCH',
    body: { body },
    env,
  });
}

/** Ends a wait: one line the owner is notified of, then the report itself. */
async function giveUp({ number, comment, removalId, reason, env }) {
  console.log(`#${number}: stopped waiting: ${reason}`);
  const key = marker(`gave-up:${removalId}`);
  if (!QUIET_REASONS.has(reason)) {
    const earlier = ownReports(
      await listGithub(`issues/${number}/comments`, null, { env }),
      env.COMMENT_AUTHOR,
    );
    if (!earlier.some(({ body }) => body.split('\n', 1)[0] === key))
      await github(`issues/${number}/comments`, {
        method: 'POST',
        body: {
          body: `${key}\nNot put back in the merge queue: ${RETRY_DECLINES[reason]} Requeue it yourself when ready.`,
        },
        env,
      });
  }
  // An attempt that ended after its reservation has already rewritten this.
  const current = await github(`issues/comments/${comment.id}`, { env });
  if (!waitOf(current)) return;
  const [first, , ...rest] = current.body.split('\n');
  await editComment(
    comment.id,
    [
      first,
      ...rest.map((line) =>
        line.startsWith(WAIT_NOTICE)
          ? `No longer waiting. ${RETRY_DECLINES[reason]}`
          : line,
      ),
    ].join('\n'),
    env,
  );
}

async function resumeOne({ number, comment, env, now }) {
  const { head, removalId } = waitOf(comment);
  const [owner, name] = env.GITHUB_REPOSITORY.split('/');
  let reason;
  try {
    const { repository } = await graphql(
      TIMELINE_QUERY,
      { owner, name, number },
      env,
    );
    const removals = repository.pullRequest.timelineItems.nodes;
    const removal = removals.at(-1);
    requireRetry(removal?.id === removalId, 'timeline-advanced');
    requireRetry(
      now() - Date.parse(removal.createdAt) <= WAIT_LIMIT_MS,
      'wait-expired',
    );
    const evidence = await readFailure({ number, removal, env });
    // An unreadable merge group is an API error here: it was read before.
    requireRetry(evidence.checks.length > 0, 'evidence-api-error');
    reason = await requeueIosFailure({
      head,
      number,
      removal,
      removals,
      ...evidence,
      ios: verifyIosCandidate({ removal, ...evidence }),
      env,
      waiting: comment,
    });
  } catch (error) {
    explainRetryDecline(number, error);
    reason = declineReason(error);
    if (keepsWaiting(reason, comment)) reason = 'waiting';
  }
  if (!['requeued', 'waiting'].includes(reason))
    await giveUp({ number, comment, removalId, reason, env });
  return reason;
}

/**
 * Tries every waiting requeue, oldest first. One repository-wide listing finds
 * them; once one is requeued, this app's queue entry keeps the others waiting.
 */
async function resumeWaiting({ env, now }) {
  verifyTokens(env);
  const since = new Date(now() - WAIT_LOOKBACK_MS).toISOString();
  const waiting = ownReports(
    await listGithub(`issues/comments?since=${since}`, null, { env }),
    env.COMMENT_AUTHOR,
  )
    .filter(waitOf)
    .map((comment) => ({
      comment,
      number: Number(
        /\/issues\/([1-9]\d*)$/.exec(comment.issue_url ?? '')?.[1],
      ),
    }))
    .filter(({ number }) => Number.isSafeInteger(number))
    .sort((a, b) => a.comment.id - b.comment.id);
  const outcomes = [];
  for (const { comment, number } of waiting)
    try {
      outcomes.push(
        `#${number} ${await resumeOne({ number, comment, env, now })}`,
      );
    } catch (error) {
      console.warn(`#${number}: could not resume: ${error.message}`);
      outcomes.push(`#${number} error`);
    }
  console.log(`resumed ${outcomes.join(', ') || 'nothing'}`);
}

async function explainDequeue({
  env = process.env,
  cwd = process.cwd(),
  now = Date.now,
} = {}) {
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const number = Number(event.pull_request?.number);
  if (event.action !== 'dequeued' || !Number.isInteger(number))
    return 'ignored';
  // A waiting requeue must not cost this event's own report.
  await resumeWaiting({ env, now }).catch((error) =>
    console.warn(`could not resume waiting requeues: ${error.message}`),
  );
  const repository = env.GITHUB_REPOSITORY;
  const [owner, name] = repository.split('/');
  const timeline = (await graphql(TIMELINE_QUERY, { owner, name, number }, env))
    .repository.pullRequest;
  const removals = timeline.timelineItems.nodes;
  const removal = removals.at(-1);
  // A removal older than this event's window belongs to an earlier dequeue.
  if (!removal || now() - Date.parse(removal.createdAt) > 30 * 60_000) {
    console.log(`#${number}: no recent merge-queue removal on the timeline`);
    return 'ignored';
  }
  const kind = classifyRemoval(removal.reason);
  if (!kind) {
    console.log(`#${number}: removal reason ${removal.reason} needs no report`);
    return 'ignored';
  }
  if (kind === 'failure') {
    const evidence = await readFailure({ number, removal, env });
    const { report } = evidence;
    const head = event.pull_request.head?.sha;
    let ios;
    try {
      verifyTokens(env);
      verifyDequeueEvent({ event, number, env });
      ios = verifyIosCandidate({ removal, ...evidence });
      await requeueIosFailure({
        head,
        number,
        removal,
        removals,
        ...evidence,
        ios,
        env,
      });
    } catch (error) {
      const decline = explainRetryDecline(number, error);
      if (error.reason !== 'already-reported')
        await postReport(
          number,
          WAIT_REASONS.has(error.reason)
            ? waitingReport(report, head, removal, error.reason)
            : renderFailureReport({
                ...report,
                retryDecline: ios ? decline : undefined,
              }),
          env,
        );
    }
    return 'reported-failure';
  }
  const pr = await github(`pulls/${number}`, { env });
  const { mainSha, files } = conflictingFiles(cwd, pr.head.sha);
  let outcome = 'conflict';
  if (files.length === 0) {
    const head = timeline.commits.nodes.at(-1)?.commit;
    if (!rearmEligible(pr, repository)) outcome = 'clean';
    // A head the timeline does not show yet is treated as already re-armed.
    else if (
      head?.oid !== pr.head.sha ||
      repeatedConflict(removals, head.committedDate)
    )
      outcome = 'repeated';
    else {
      // Consent is the station-autoland label; GitHub owns the queue and its
      // checks. Once per head: a second conflict removal stops here.
      execFileSync(
        'gh',
        [
          'pr',
          'merge',
          String(number),
          '--repo',
          repository,
          '--auto',
          // Arm only the head merge-tree checked; a later push is refused.
          '--match-head-commit',
          pr.head.sha,
        ],
        { env, stdio: 'inherit', timeout: 30_000, windowsHide: true },
      );
      console.log(`#${number}: merges cleanly with main; re-armed once`);
      return 'rearmed';
    }
  }
  await postReport(
    number,
    renderConflictReport({
      removedAt: removal.createdAt,
      files,
      headSha: pr.head.sha,
      mainSha,
      outcome,
    }),
    env,
  );
  return `reported-${outcome}`;
}

if (invokedDirectly(import.meta.url))
  explainDequeue()
    .then((outcome) => console.log(`dequeue: ${outcome}`))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
