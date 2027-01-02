import { createHash } from 'node:crypto';
import type {
  ProjectWorkFacts,
  ProjectWorkTask,
  WorkPull,
} from '@kontourai/station-contracts/work-follow-up';

export class WorkFactsChanged extends Error {}

export interface WorkFactsQuery {
  limit: number;
  cursor?: string;
}

export function workFactsQuery(
  query: Record<string, string | undefined>,
): WorkFactsQuery | undefined {
  if (query.limit !== undefined && !/^(?:[1-9]|[1-4]\d|50)$/.test(query.limit))
    return;
  if (
    query.cursor !== undefined &&
    !/^[a-f0-9]{64}\.[1-9]\d{0,8}$/.test(query.cursor)
  )
    return;
  return { limit: Number(query.limit ?? 25), cursor: query.cursor };
}

/** Hash only disclosed facts. A changed page boundary requires a new read. */
export function workFactsPage(
  facts: Omit<
    ProjectWorkFacts,
    'observedAt' | 'revision' | 'coverage' | 'nextCursor' | 'taskDependencies'
  >,
  query: WorkFactsQuery,
  observedAt: string,
): ProjectWorkFacts {
  facts.tasks.sort((a, b) =>
    a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0,
  );
  const revision = createHash('sha256')
    .update(JSON.stringify(facts))
    .digest('hex');
  const offset = query.cursor ? Number(query.cursor.split('.')[1]) : 0;
  if (
    query.cursor &&
    (query.cursor !== `${revision}.${offset}` || offset >= facts.tasks.length)
  )
    throw new WorkFactsChanged();
  const end = offset + query.limit;
  const page: ProjectWorkFacts = {
    ...facts,
    revision,
    observedAt,
    taskDependencies: 'unknown',
    tasks: facts.tasks.slice(offset, end),
    coverage: offset || end < facts.tasks.length ? 'page' : 'complete',
    ...(end < facts.tasks.length ? { nextCursor: `${revision}.${end}` } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(page)) > 1024 * 1024)
    throw new Error('Project facts exceed the page budget');
  return page;
}

/** A watch stores only owner/name#ref and clips that label to 300 characters. */
export function watchedPullIdentity(label: string, pulls: WorkPull[]) {
  if (label.length >= 300) return;
  const matches = pulls.filter(
    ({ repository, ref }) =>
      `${repository.owner}/${repository.name}#${ref}` === label,
  );
  const [match] = matches;
  if (matches.length !== 1 || !match || match.origin === 'branch-derived')
    return;
  const { provider, host, repository, ref } = match;
  return { provider, host, repository, ref };
}

export function projectPullFacts(
  pull: WorkPull,
  waitsAvailable: boolean,
  now: number,
): NonNullable<ProjectWorkTask['pulls']>[number] {
  const { provider, host, repository, ref, origin, snapshot } = pull;
  const at = Date.parse(snapshot?.observedAt ?? '');
  const available = snapshot?.head && Number.isFinite(at) && at <= now;
  const fresh = available && now - at <= 15 * 60_000;
  return {
    provider,
    host,
    repository,
    ref,
    origin,
    observedAt: snapshot?.observedAt,
    head: snapshot?.head,
    availability: fresh ? 'observed' : available ? 'stale' : 'unknown',
    ...(fresh
      ? { state: snapshot?.pullRequestState, checks: snapshot?.checks }
      : {}),
    waits: waitsAvailable ? pull.waits : null,
  };
}
