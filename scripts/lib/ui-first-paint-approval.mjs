import { readFileSync } from 'node:fs';

export const FIRST_PAINT_APPROVAL_LABEL = 'first-paint-approved';
const queueRef =
  /^refs\/heads\/gh-readonly-queue\/main\/pr-([1-9]\d*)-([a-f0-9]{40})$/;
const commit = /^[a-f0-9]{40}$/;

export function firstPaintApprovalSource(event, head, commitCount) {
  const group = event.merge_group;
  const ref = group?.head_ref?.match(queueRef);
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
  return Number(ref[1]);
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

async function github(path, api, repository) {
  const response = await fetch(`${api}/repos/${repository}/${path}`, {
    headers: { Accept: 'application/vnd.github+json' },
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

export async function readFirstPaintApproval(env, commitCount) {
  if (env.GITHUB_EVENT_NAME !== 'merge_group') return false;
  const maintainers = new Set(
    (env.STATION_FIRST_PAINT_APPROVERS ?? '')
      .toLowerCase()
      .split(/[,\s]+/)
      .filter(Boolean),
  );
  if (!maintainers.size) return false;

  // Merge-group payloads identify the candidate but contain no PR labels.
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const number = firstPaintApprovalSource(event, env.GITHUB_SHA, commitCount);
  if (number === null) return false;

  const repository = env.GITHUB_REPOSITORY;
  const api = env.GITHUB_API_URL;
  const { data: pull } = await github(`pulls/${number}`, api, repository);
  if (
    pull.number !== number ||
    pull.state !== 'open' ||
    pull.base?.ref !== 'main' ||
    pull.base?.repo?.full_name !== repository ||
    !pull.labels?.some(({ name }) => name === FIRST_PAINT_APPROVAL_LABEL)
  )
    return false;

  const events = [];
  for (let page = 1; page <= 10; page++) {
    const { data, hasMore } = await github(
      `issues/${number}/events?per_page=100&page=${page}`,
      api,
      repository,
    );
    events.push(...data);
    if (!hasMore) return firstPaintLabelApproved(events, maintainers);
  }
  throw new Error('Could not read the complete PR label history');
}
