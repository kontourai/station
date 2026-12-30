import { appendFileSync, readFileSync } from 'node:fs';
import { invokedDirectly } from './module-entry.mjs';

export const FIRST_PAINT_APPROVAL_LABEL = 'first-paint-approved';
const queueRef =
  /^refs\/heads\/gh-readonly-queue\/main\/pr-([1-9]\d*)-([a-f0-9]{40})$/;
const commit = /^[a-f0-9]{40}$/;

export function firstPaintApprovalSource(event, head, commitCount) {
  const group = event.merge_group;
  const ref =
    typeof group?.head_ref === 'string' && group.head_ref.match(queueRef);
  if (
    event.action !== 'checks_requested' ||
    !ref ||
    group.base_ref !== 'refs/heads/main' ||
    !commit.test(head) ||
    group.head_sha !== head ||
    group.base_sha !== ref[2] ||
    commitCount(group.base_sha, head) !== 1
  )
    return null;
  const number = Number(ref[1]);
  return Number.isSafeInteger(number) ? number : null;
}

export function firstPaintLabelApproved(events, maintainers) {
  const lastChange = events.findLast(
    ({ event, label: changed }) =>
      (event === 'labeled' || event === 'unlabeled') &&
      changed?.name === FIRST_PAINT_APPROVAL_LABEL,
  );
  return (
    lastChange?.event === 'labeled' &&
    maintainers.has(lastChange.actor?.login?.toLowerCase())
  );
}

async function github(url, env, body) {
  if (url.protocol !== 'https:' || !env.GITHUB_TOKEN)
    throw new Error(
      'First-paint approval requires an authenticated HTTPS GitHub API',
    );
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    body,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok)
    throw new Error(
      `Cannot read GitHub first-paint approval (HTTP ${response.status})`,
    );
  return {
    data: await response.json(),
    hasMore: /; rel="next"/.test(response.headers.get('link') ?? ''),
  };
}

function githubRest(path, env) {
  return github(
    new URL(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/${path}`),
    env,
  );
}

async function isQueuedHead(number, pullHead, group, env) {
  const [owner, name] = env.GITHUB_REPOSITORY.split('/');
  const { data: result } = await github(
    new URL(env.GITHUB_GRAPHQL_URL),
    env,
    JSON.stringify({
      query: `query ($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) {
            number headRefOid
            mergeQueueEntry { state headCommit { oid } baseCommit { oid } }
          }
        }
      }`,
      variables: { owner, name, number },
    }),
  );
  if (result.errors?.length)
    throw new Error('Cannot verify GitHub merge queue head');
  const pull = result.data?.repository?.pullRequest;
  const entry = pull?.mergeQueueEntry;
  return (
    pull?.number === number &&
    pull.headRefOid === pullHead &&
    entry?.headCommit?.oid === group.head_sha &&
    entry?.baseCommit?.oid === group.base_sha &&
    ['QUEUED', 'AWAITING_CHECKS', 'MERGEABLE', 'LOCKED'].includes(entry.state)
  );
}

async function allGitHubRecords(path, env) {
  const records = [];
  for (let page = 1; page <= 10; page++) {
    const { data, hasMore } = await githubRest(
      `${path}?per_page=100&page=${page}`,
      env,
    );
    records.push(...data);
    if (!hasMore) return records;
  }
  throw new Error(`Could not read the complete GitHub history for ${path}`);
}

function approvedHead(reviews, maintainers, pullHead) {
  const latest = new Map();
  for (const review of reviews) {
    const login = review.user?.login?.toLowerCase();
    if (maintainers.has(login)) latest.set(login, review);
  }
  return Array.from(latest.values()).some(
    (review) => review.state === 'APPROVED' && review.commit_id === pullHead,
  );
}

/**
 * A designated maintainer's comment `first-paint-approved <head SHA>` approves
 * that exact head. It stands in for an approving review, which GitHub refuses
 * a pull request's own author, so a sole maintainer can approve their own
 * change. Naming the full SHA keeps the approval bound to one head: a later
 * push needs a fresh comment.
 */
const APPROVAL_COMMENT = /^\s*first-paint-approved\s+([a-f0-9]{40})\s*$/i;

export function commentApprovedHead(comments, maintainers, pullHead) {
  return comments.some((comment) => {
    const login = comment.user?.login?.toLowerCase();
    const head = comment.body?.match(APPROVAL_COMMENT)?.[1]?.toLowerCase();
    return maintainers.has(login) && head === pullHead;
  });
}

/** Whether a designated maintainer approved growth for exactly this head. */
export function firstPaintHeadApproved({
  reviews,
  comments,
  maintainers,
  head,
}) {
  return (
    approvedHead(reviews, maintainers, head) ||
    commentApprovedHead(comments, maintainers, head)
  );
}

function eligiblePull(pull, number, repository) {
  return (
    pull.number === number &&
    pull.state === 'open' &&
    pull.base?.ref === 'main' &&
    pull.base?.repo?.full_name === repository &&
    commit.test(pull.head?.sha ?? '') &&
    pull.labels?.some(({ name }) => name === FIRST_PAINT_APPROVAL_LABEL)
  );
}

export async function readFirstPaintApproval(env, git) {
  const pr = env.GITHUB_EVENT_NAME === 'pull_request_target';
  if (!pr && env.GITHUB_EVENT_NAME !== 'merge_group') return false;
  const maintainers = new Set(
    (env.STATION_FIRST_PAINT_APPROVERS ?? '')
      .toLowerCase()
      .split(/[,\s]+/)
      .filter(Boolean),
  );
  if (!maintainers.size) return false;

  // Merge-group payloads identify the candidate but contain no PR labels.
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const queueHead = env.GITHUB_SHA;
  const number = pr
    ? event.pull_request?.number
    : firstPaintApprovalSource(event, queueHead, (base, head) =>
        Number(git(['rev-list', '--count', `${base}..${head}`])),
      );
  if (!Number.isSafeInteger(number) || number < 1) return false;

  const { data: pull } = await githubRest(`pulls/${number}`, env);
  const pullHead = pull.head?.sha;
  if (!eligiblePull(pull, number, env.GITHUB_REPOSITORY)) return false;
  if (pr && event.pull_request.head?.sha !== pullHead) return false;

  const events = await allGitHubRecords(`issues/${number}/events`, env);
  if (!firstPaintLabelApproved(events, maintainers)) return false;

  // GitHub returns pull reviews in chronological order.
  const reviews = await allGitHubRecords(`pulls/${number}/reviews`, env);
  if (
    !approvedHead(reviews, maintainers, pullHead) &&
    !commentApprovedHead(
      await allGitHubRecords(`issues/${number}/comments`, env),
      maintainers,
      pullHead,
    )
  )
    return false;

  return pr || isQueuedHead(number, pullHead, event.merge_group, env);
}

// Only the trusted admission job provides the token and approver list on PRs.
// A missing or unreadable approval can never excuse a measured regression.
if (
  invokedDirectly(import.meta.url) &&
  process.env.GITHUB_EVENT_NAME === 'pull_request_target'
) {
  try {
    if (await readFirstPaintApproval(process.env))
      appendFileSync(process.env.GITHUB_OUTPUT, 'approved=true\n');
  } catch (error) {
    console.log(
      `::warning::Cannot confirm first-paint approval. ${error.message}`,
    );
  }
}
