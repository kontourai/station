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
 * Each new removal posts a new comment, so the owner is notified, and
 * minimizes this app's earlier reports as outdated. A removal this app has
 * already reported is not reported again. Only the app's own comments count:
 * a marker in anyone else's comment is ignored.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
const RETRY_LIMIT = 2;
const RETRY_MARKER =
  /^<!-- station-ios-requeue ([0-9a-f]{40}) ([\w-]+)(?: ([\dTZ:.-]+))? -->$/;
const PASSING_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);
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
}) {
  const lines = [
    marker(`failure:${removedAt}`),
    ...(retryMarker ? [retryMarker] : []),
    '### Removed from the merge queue: failing checks',
    '',
  ];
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
    mergeQueue { entries(first: 1) { totalCount } }
    pullRequest(number: $number) {
      id state isDraft headRefOid baseRefName headRepository { nameWithOwner }
      mergeQueueEntry { id }
      autoMergeRequest { enabledAt }
      timelineItems(last: 3, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, AUTO_MERGE_DISABLED_EVENT, AUTO_MERGE_ENABLED_EVENT]) {
        nodes {
          __typename
          ... on AddedToMergeQueueEvent { createdAt actor { __typename login } enqueuer { login } }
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

function checkedRetryState(repo, { head, removal, repository, group }) {
  const pr = repo?.pullRequest;
  const queueSize = repo?.mergeQueue?.entries?.totalCount;
  const events = pr?.timelineItems?.nodes;
  const added = events?.at(-2);
  if (
    !pr?.id ||
    !Number.isSafeInteger(queueSize) ||
    queueSize < 0 ||
    pr.state !== 'OPEN' ||
    pr.isDraft !== false ||
    pr.headRefOid !== head ||
    pr.baseRefName !== 'main' ||
    pr.headRepository?.nameWithOwner !== repository ||
    pr.mergeQueueEntry !== null ||
    pr.autoMergeRequest !== null ||
    events?.at(-1)?.id !== removal.id ||
    added?.__typename !== 'AddedToMergeQueueEvent' ||
    !(Date.parse(added.createdAt) <= Date.parse(group.created_at))
  )
    return;
  return {
    pr,
    added,
    previousRemoval: events.at(-3),
    queueSize,
  };
}

async function hasEnqueueIntent(
  { added, previousRemoval },
  attempts,
  head,
  number,
  removal,
  actions,
  env,
) {
  if (added.actor?.__typename === 'Bot') {
    return (
      added.enqueuer?.login === env.COMMENT_AUTHOR &&
      previousRemoval?.__typename === 'RemovedFromMergeQueueEvent' &&
      attempts.some(
        ([, , id, enqueuedAt]) =>
          id === previousRemoval.id && enqueuedAt === added.createdAt,
      )
    );
  }
  const login = added.actor?.login;
  if (
    added.actor?.__typename !== 'User' ||
    !login ||
    added.enqueuer?.login !== login
  )
    return false;
  const since = encodeURIComponent(added.createdAt);
  const listing = await github(
    `actions/workflows/landing-automation.yml/runs?event=pull_request_target&created=%3E%3D${since}&per_page=100`,
    actions,
  );
  const start = Date.parse(added.createdAt);
  const end = Date.parse(removal.createdAt);
  if (
    !Array.isArray(listing.workflow_runs) ||
    listing.total_count !== listing.workflow_runs.length
  )
    return false;
  const prefix = `Enqueued PR ${number} at `;
  const receipts = listing.workflow_runs.filter(
    (run) =>
      run.path === '.github/workflows/landing-automation.yml' &&
      run.event === 'pull_request_target' &&
      run.repository?.full_name === env.GITHUB_REPOSITORY &&
      run.head_repository?.full_name === env.GITHUB_REPOSITORY &&
      run.actor?.type === 'User' &&
      run.actor.login === login &&
      run.display_title?.startsWith(prefix) &&
      Date.parse(run.created_at) >= start &&
      Date.parse(run.created_at) <= end,
  );
  return (
    receipts.length === 1 &&
    receipts[0].head_sha === head &&
    receipts[0].display_title === `${prefix}${head}` &&
    receipts[0].run_attempt === 1 &&
    receipts[0].status === 'completed' &&
    receipts[0].conclusion === 'success'
  );
}

async function onlyIosRequiredCheckFailed(groupSha, ios, checkRuns, actions) {
  const [rules, branch, statuses] = await Promise.all([
    github('rules/branches/main', actions),
    github('branches/main', actions),
    github(`commits/${groupSha}/status?per_page=100`, actions),
  ]);
  if (
    !Array.isArray(rules) ||
    rules.some(({ type }) => type === 'workflows') ||
    branch.protection?.enabled !== false ||
    statuses.sha !== groupSha ||
    !Array.isArray(statuses.statuses) ||
    statuses.total_count !== statuses.statuses.length ||
    statuses.statuses.some(
      ({ state }) => state === 'error' || state === 'failure',
    )
  )
    return false;
  const blockers = rules.filter(
    ({ type }) => type === 'required_status_checks',
  );
  if (
    !blockers.length ||
    blockers.some(
      ({ parameters }) => !Array.isArray(parameters?.required_status_checks),
    )
  )
    return false;
  const required = blockers.flatMap(
    ({ parameters }) => parameters.required_status_checks,
  );
  return (
    required.some(({ context }) => context === IOS_JOB) &&
    required.every(({ context, integration_id: appId }) => {
      const checks = checkRuns.filter(
        (check) =>
          check.name === context && (!appId || check.app?.id === appId),
      );
      const statusesForContext = statuses.statuses.filter(
        (status) => status.context === context,
      );
      if (context === IOS_JOB)
        return (
          statusesForContext.length === 0 &&
          checks.length === 1 &&
          checks[0].id === ios.id
        );
      if (checks.length + statusesForContext.length !== 1) return false;
      const [check] = checks;
      return check
        ? check.head_sha === groupSha &&
            check.status === 'completed' &&
            PASSING_CONCLUSIONS.has(check.conclusion)
        : !appId && statusesForContext[0].state === 'success';
    })
  );
}

async function iosQueueIdle(actions) {
  const states = ['queued', 'pending', 'in_progress', 'requested', 'waiting'];
  const runs = await Promise.all(
    states.map((status) =>
      github(
        `${IOS_RUNS}?event=merge_group&status=${status}&per_page=1`,
        actions,
      ),
    ),
  );
  return runs.every(
    ({ total_count, workflow_runs }) =>
      total_count === 0 &&
      Array.isArray(workflow_runs) &&
      workflow_runs.length === 0,
  );
}

async function requeueIosFailure({
  event,
  number,
  removal,
  group,
  checkRuns,
  checks,
  env,
  report,
}) {
  const head = event.pull_request.head?.sha;
  const repository = env.GITHUB_REPOSITORY;
  if (
    !env.GH_TOKEN ||
    !env.ACTIONS_TOKEN ||
    env.GH_TOKEN === env.ACTIONS_TOKEN ||
    event.reason !== 'failed_checks' ||
    event.sender?.login !== 'github-merge-queue[bot]' ||
    event.sender.type !== 'Bot' ||
    event.number !== number ||
    event.repository?.full_name !== repository ||
    event.pull_request.base?.ref !== 'main' ||
    event.pull_request.head?.repo?.full_name !== repository ||
    !SHA.test(head ?? '') ||
    !group ||
    group.head_sha !== removal.beforeCommit?.oid ||
    !/^[\w-]+$/.test(removal.id ?? '')
  )
    return;

  const ios = checks.find(({ name }) => name === IOS_JOB);
  if (
    !ios?.runnerAcquisitionCancelled ||
    ios.status !== 'completed' ||
    ios.job.labels?.length !== 1 ||
    ios.job.labels[0] !== 'macos-26' ||
    checkRuns.some((check) => FAILED_CONCLUSIONS.has(check.conclusion))
  )
    return;

  const actions = { env: { ...env, GH_TOKEN: env.ACTIONS_TOKEN } };
  const [owner, name] = repository.split('/');
  const stateOptions = { head, removal, repository, group };
  const readState = async () =>
    checkedRetryState(
      (await graphql(RETRY_STATE_QUERY, { owner, name, number }, env))
        .repository,
      stateOptions,
    );
  const state = await readState();
  if (!state) return;

  const earlier = ownReports(
    await listGithub(`issues/${number}/comments`, null, { env }),
    env.COMMENT_AUTHOR,
  );
  const attempts = earlier
    .map(({ body }) => RETRY_MARKER.exec(body.split('\n', 2)[1] ?? ''))
    .filter((match) => match?.[1] === head);
  if (attempts.length >= RETRY_LIMIT)
    return 'Automatic iOS requeue limit reached for this head (2 attempts). Requeue manually to retry verification.';

  const run = await github(`actions/runs/${ios.job.run_id}`, actions);
  if (
    run.id !== ios.job.run_id ||
    run.path !== '.github/workflows/build-ios.yml' ||
    run.event !== 'merge_group' ||
    run.head_sha !== group.head_sha ||
    run.repository?.full_name !== repository ||
    run.head_repository?.full_name !== repository ||
    Number(GROUP_BRANCH.exec(run.head_branch ?? '')?.[1]) !== number ||
    run.status !== 'completed' ||
    !['failure', 'cancelled'].includes(run.conclusion) ||
    run.run_attempt !== ios.job.run_attempt ||
    !(
      Date.parse(state.added.createdAt) <= Date.parse(run.created_at) &&
      Date.parse(run.created_at) <= Date.parse(removal.createdAt)
    )
  )
    return;

  if (
    !(await hasEnqueueIntent(
      state,
      attempts,
      head,
      number,
      removal,
      actions,
      env,
    )) ||
    !(await onlyIosRequiredCheckFailed(group.head_sha, ios, checkRuns, actions))
  )
    return;
  if (state.queueSize !== 0 || !(await iosQueueIdle(actions)))
    return 'Automatic requeue skipped while the merge queue has other work. Requeue manually to retry verification.';

  const attempt = attempts.length + 1;
  const retryMarker = `<!-- station-ios-requeue ${head} ${removal.id} -->`;
  const format = (retryNotice, marker = retryMarker) =>
    renderFailureReport({ ...report, retryMarker: marker, retryNotice });
  // Reserve the attempt before calling GitHub. A lost mutation response still
  // consumes the attempt, and a rerun sees the same removal's report marker.
  const comment = await postReport(
    number,
    format(
      `Automatic iOS requeue attempt ${attempt} of ${RETRY_LIMIT} reserved.`,
    ),
    env,
  );
  if (!comment) return true;
  if (
    !Number.isSafeInteger(comment.id) ||
    comment.id <= 0 ||
    comment.user?.login !== env.COMMENT_AUTHOR
  )
    return true;

  let notice = `Automatic iOS requeue attempt ${attempt} of ${RETRY_LIMIT} could not be confirmed. Check the queue before retrying manually.`;
  let completedMarker = retryMarker;
  try {
    const latest = await readState();
    if (
      latest?.pr.id === state.pr.id &&
      latest.queueSize === 0 &&
      (await iosQueueIdle(actions))
    ) {
      const result = await graphql(
        ENQUEUE_MUTATION,
        { id: state.pr.id, head },
        env,
      );
      const entry = result?.enqueuePullRequest?.mergeQueueEntry;
      if (entry?.id && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(entry.enqueuedAt)) {
        completedMarker = `<!-- station-ios-requeue ${head} ${removal.id} ${entry.enqueuedAt} -->`;
        notice = `Automatically re-queued after GitHub could not acquire a hosted macOS runner. Attempt ${attempt} of ${RETRY_LIMIT} for this PR head.`;
      }
    }
  } catch (error) {
    console.warn(
      `#${number}: automatic iOS requeue was not confirmed: ${error.message}`,
    );
  }
  await github(`issues/comments/${comment.id}`, {
    method: 'PATCH',
    body: { body: format(notice, completedMarker) },
    env,
  });
  return true;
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
  const repository = env.GITHUB_REPOSITORY;
  const [owner, name] = repository.split('/');
  const server = env.GITHUB_SERVER_URL || 'https://github.com';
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
  const removedAt = Date.parse(removal.createdAt);
  if (kind === 'failure') {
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
    const report = {
      removedAt: removal.createdAt,
      group,
      checks,
      server,
      repository,
    };
    let retryNotice;
    try {
      retryNotice = await requeueIosFailure({
        event,
        number,
        removal,
        group,
        checkRuns,
        checks,
        env,
        report,
      });
    } catch (error) {
      console.warn(
        `#${number}: automatic iOS requeue evidence incomplete: ${error.message}`,
      );
    }
    if (retryNotice !== true)
      await postReport(
        number,
        renderFailureReport({ ...report, retryNotice }),
        env,
      );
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
