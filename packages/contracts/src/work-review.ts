import type { ReviewDefaultsV1 } from './agent-plugin.js';
import type { ProjectWorkFacts, ProjectWorkTask } from './work-follow-up.js';

type Order = ReviewDefaultsV1['order'];

/** Attribution and order only. A profile offer carries no work data or authority. */
export interface WorkReviewSelection {
  name: string;
  author: string;
  version: string;
  question: string;
  packageDigest: string;
  order: Order;
}

function waitingChats(task: ProjectWorkTask) {
  const link =
    task.blocker?.kind === 'pull-request-checks'
      ? task.blocker.pullRequest
      : undefined;
  if (!link) return null;
  const matches = task.pulls?.filter(
    (pull) =>
      pull.origin !== 'branch-derived' &&
      pull.host === link.host &&
      pull.provider === link.provider &&
      pull.repository.owner === link.repository.owner &&
      pull.repository.name === link.repository.name &&
      pull.ref === link.ref,
  );
  if (matches?.length !== 1) return null;
  const [pull] = matches;
  if (
    pull.availability !== 'observed' ||
    !pull.head ||
    !pull.observedAt ||
    pull.state !== 'OPEN' ||
    !Array.isArray(pull.waits)
  )
    return null;
  const chats = new Set<string>();
  for (const wait of pull.waits) {
    if (!wait.chat) return null;
    chats.add(wait.chat);
  }
  const { provider, host, repository, ref, head, observedAt } = pull;
  return {
    count: chats.size,
    change: { provider, host, repository, ref, head, observedAt },
  };
}

function candidate(task: ProjectWorkTask, observedAt: number) {
  const { taskId, taskCreatedAt, title, evidence, blocker } = task;
  const since = Date.parse(blocker?.at ?? '');
  return {
    taskId,
    taskCreatedAt,
    title,
    shareId: task.shareId,
    evidence,
    waitSince:
      blocker && since >= Date.parse(taskCreatedAt) && since <= observedAt
        ? blocker.at
        : null,
    linkedPullWaits: waitingChats(task),
  };
}

type Candidate = ReturnType<typeof candidate>;

function rank(rows: Candidate[], order: Order) {
  const ranked = [];
  const deferred = [];
  for (const row of rows) {
    if (order === 'oldest-first') {
      if (row.waitSince) {
        ranked.push({
          ...row,
          priority: -Date.parse(row.waitSince),
          reason: 'recorded-block-time' as const,
        });
      } else {
        deferred.push({ ...row, reason: 'unknown-block-time' as const });
      }
    } else if (row.linkedPullWaits?.count) {
      ranked.push({
        ...row,
        priority: row.linkedPullWaits.count,
        reason: 'readable-chats-waiting-on-blocking-change' as const,
      });
    } else {
      deferred.push({
        ...row,
        reason: row.linkedPullWaits
          ? ('no-observed-waits' as const)
          : ('unknown-impact' as const),
      });
    }
  }
  // Stable input order breaks ties. Never substitute an unselected policy.
  ranked.sort((a, b) => b.priority - a.priority);
  return {
    order,
    proposed: ranked[0]?.taskId ?? null,
    ranked: ranked.map(({ priority: _, ...row }) => row),
    deferred,
  };
}

/** One authorized observation, two explicit comparisons. No writes or new reads.
 * The count describes chats waiting on linked changes, never Task dependencies.
 * Recheck the Project and Task identity at open. Do not persist this private result.
 */
export function compareWorkReview(
  facts: ProjectWorkFacts,
  policy: { packageDigest: string; order: Order },
) {
  if (policy.order !== 'downstream-impact' && policy.order !== 'oldest-first')
    throw new Error('Unsupported review order');
  const observedAt = Date.parse(facts.observedAt);
  const rows = facts.tasks
    .filter((task) => task.status === 'blocked')
    .map((task) => candidate(task, observedAt));
  return {
    projectId: facts.projectId,
    projectSlug: facts.projectSlug,
    audience: facts.audience,
    revision: facts.revision,
    observedAt: facts.observedAt,
    coverage: facts.coverage,
    taskDependencies: facts.taskDependencies,
    packageDigest: policy.packageDigest,
    selected: rank(rows, policy.order),
    alternative: rank(
      rows,
      policy.order === 'oldest-first' ? 'downstream-impact' : 'oldest-first',
    ),
  };
}

/** Private proposals only. No transcript, installed identity, binding or authority. */
export interface WorkReviewDraft {
  order: Order | 'customer-impact' | 'undecided';
  scope: 'all' | 'exclude-tooling' | 'releases';
  trigger: 'manual' | 'weekly' | 'monday' | 'friday';
  coordinator: 'none' | 'coordinate';
  reviewer: 'none' | 'release-review' | 'evidence-review';
  destination: 'chat' | 'plan';
  presentation: 'compact' | 'grouped';
}

export interface WorkReviewDraftState {
  revision: string | null;
  current: WorkReviewDraft | null;
  previous: WorkReviewDraft | null;
}

export interface SaveWorkReviewDraft {
  expectedRevision: string | null;
  draft: WorkReviewDraft;
}
