import {
  type LinkedPullRequestSnapshot,
  linkedPullRequestMatches,
  type PullRequestLinkIdentity,
} from './conversation-pull-request-links.js';
import type { TaskIdentity, TaskStatus } from './task-graph.js';

export type WorkGrouping =
  | 'status'
  | 'tracker'
  | 'task'
  | 'agent'
  | 'repository'
  | 'stack'
  | 'project'
  | 'knowledge'
  | 'chat';
export interface WorkSource {
  task?: TaskIdentity;
  sessionId?: string;
  turnId?: string;
  messageId?: string;
  pull?: PullRequestLinkIdentity;
}
export interface FollowUpFields {
  next: string;
  owner: string;
  resume: string;
  due?: string;
  tracker?: string;
}
export interface FollowUpVersion extends FollowUpFields {
  at: string;
  complete: boolean;
}
export interface WorkCommitment {
  id: string;
  source: WorkSource;
  history: FollowUpVersion[];
}
export type WorkEdit =
  | { kind: 'create'; id: string; source: WorkSource; fields: FollowUpFields }
  | {
      kind: 'update';
      id: string;
      revision: number;
      fields: FollowUpFields;
      complete: boolean;
    }
  | {
      kind: 'settings';
      revision: number;
      digestHour: number | null;
      alerts: boolean;
    };
export type WorkSettings = {
  revision: number;
  digestHour: number | null;
  alerts: boolean;
};
export interface WorkChat {
  id: string;
  title?: string;
  project?: string;
  sessionId: string;
  agent?: string;
  at?: string;
  state: 'settled' | 'hidden' | 'active' | 'idle' | 'ended';
  turnId?: string;
}
export interface WorkPull extends PullRequestLinkIdentity {
  snapshot?: LinkedPullRequestSnapshot;
  linkedAt?: string;
  origin: 'explicit' | 'task-declared' | 'branch-derived';
  waits: { chat: string; until: string; since: string }[];
  feedback?: {
    chat: string;
    state: 'watching' | 'paused' | 'unavailable';
    since: string;
  };
}
export interface WorkTask extends TaskIdentity {
  status: TaskStatus;
  title: string;
  updatedAt: string;
  endedAt?: string;
  tracker?: string;
  provider?: string;
  verifiedTracker?: boolean;
  agent?: string;
  parent?: TaskIdentity;
  references: { kind: string; id: string; label: string; at: string }[];
}
export interface WorkItem {
  key: string;
  project?: string;
  projectId?: string;
  task?: WorkTask;
  chats: WorkChat[];
  pulls: WorkPull[];
  commitments: WorkCommitment[];
  missingSource?: boolean;
}
export interface WorkSnapshot {
  items: WorkItem[];
  settings: WorkSettings;
  feedbackEnabled: boolean;
  asOf: string;
}
export type WorkState = 'attention' | 'watching' | 'working' | 'done';
export interface WorkSignal {
  state: WorkState;
  reason: string;
  urgent?: boolean;
}
export function pullSignal(pull: WorkPull, now: number): WorkSignal {
  const p = pull.snapshot;
  const attention = (reason: string, urgent = false): WorkSignal => ({
    state: 'attention',
    reason,
    urgent,
  });
  if (p?.pullRequestState === 'MERGED')
    return { state: 'done', reason: 'Merged' };
  if (p?.pullRequestState === 'CLOSED')
    return attention('Closed without merging');
  if (pull.feedback?.state === 'paused') return attention('Agent paused', true);
  if (pull.feedback?.state === 'unavailable')
    return attention('Feedback unavailable', true);
  if (
    !p?.observedAt ||
    !Number.isFinite(Date.parse(p.observedAt)) ||
    Date.parse(p.observedAt) > now ||
    now - Date.parse(p.observedAt) > 15 * 60_000
  )
    return attention(p ? 'Check status again' : 'Status unavailable');
  if (p.mergeability === 'conflicting')
    return attention('Merge conflict', true);
  if (p.landing?.state === 'removed')
    return attention('Left merge queue', true);
  if (p.checks === 'failing') return attention('Checks failed', true);
  if (p.checks === 'awaiting-approval')
    return attention('Checks need approval', true);
  if (p.reviewDecision === 'changes_requested')
    return attention('Changes requested', true);
  if (linkedPullRequestMatches(p, 'ready', now))
    return attention('Ready · not queued');
  if (pull.waits.length || pull.feedback?.state === 'watching')
    return {
      state: 'watching',
      reason:
        p.landing?.state === 'queued'
          ? 'In merge queue'
          : p.reviewDecision === 'review_required'
            ? 'Awaiting review'
            : 'Watching',
    };
  return attention('No active watch');
}
/** An open follow-up whose time has come: the one rule for "due". */
export function isFollowUpDue(
  version: FollowUpVersion | undefined,
  now: number,
): boolean {
  return Boolean(
    version &&
      !version.complete &&
      version.due &&
      Date.parse(version.due) <= now,
  );
}
export function workSignal(item: WorkItem, now: number): WorkSignal {
  const open = item.commitments.flatMap((c) => {
    const v = c.history[c.history.length - 1];
    return v && !v.complete ? [v] : [];
  });
  if (open.some((c) => isFollowUpDue(c, now)))
    return { state: 'attention', reason: 'Follow-up due', urgent: true };
  if (item.missingSource && open.length)
    return { state: 'attention', reason: 'Source unavailable' };
  const pulls = item.pulls.map((p) => pullSignal(p, now));
  const urgent = pulls.find((p) => p.urgent);
  if (urgent) return urgent;
  if (item.task?.status === 'blocked')
    return { state: 'attention', reason: 'Task blocked', urgent: true };
  const merged = pulls.length > 0 && pulls.every((p) => p.state === 'done');
  const ended =
    item.task?.status === 'done' || item.task?.status === 'canceled';
  if (open.length && (merged || ended))
    return {
      state: 'attention',
      reason: merged
        ? 'Merged · follow-up open'
        : 'Task ended · follow-up open',
    };
  const unattended =
    item.chats.length > 0 &&
    item.chats.every(
      (c) =>
        c.state === 'settled' || c.state === 'hidden' || c.state === 'ended',
    );
  if (
    unattended &&
    (open.length || pulls.some((p) => p.state !== 'done')) &&
    !pulls.some((p) => p.state === 'watching')
  )
    return { state: 'attention', reason: 'Chat ended · work open' };
  const gap = pulls.find((p) => p.state === 'attention');
  if (
    gap &&
    !(
      ended &&
      !open.length &&
      pulls.every(
        (p) => p.reason === 'Closed without merging' || p.state === 'done',
      )
    )
  )
    return gap;
  if (merged && item.task && !ended)
    return { state: 'attention', reason: 'Merged · confirm Task' };
  if (pulls.some((p) => p.state === 'watching'))
    return { state: 'watching', reason: 'Watching' };
  if (open.length) return { state: 'attention', reason: 'Follow-up open' };
  if (ended || !item.task)
    return { state: 'done', reason: merged ? 'Merged' : 'Complete' };
  if (unattended)
    return { state: 'attention', reason: 'Chat ended · Task open' };
  return {
    state: 'working',
    reason: item.task.status === 'ready' ? 'Ready to start' : 'Task open',
  };
}

/** A page of observed Tasks. No field constitutes permission to start work. */
export interface ProjectWorkFacts {
  audience: 'private' | 'room';
  projectId: string;
  projectSlug: string;
  revision: string;
  observedAt: string;
  /** Coverage of the named audience's Task inventory only. */
  coverage: 'complete' | 'page';
  nextCursor?: string;
  tasks: ProjectWorkTask[];
  /** Active Session claims. Null when this audience cannot inspect them. */
  claims:
    | Pick<
        import('./work-claims.js').WorkClaimView,
        'claimId' | 'sessionId' | 'taskId' | 'renewedAt' | 'expiresAt'
      >[]
    | null;
  /** Coordinator slots only, never compute or budget availability. */
  coordinatorSlots: number | null;
  /** Task hierarchy and PR watches do not assert Task dependencies. */
  taskDependencies: 'unknown';
}

export interface ProjectWorkTask extends TaskIdentity {
  title: string;
  status: TaskStatus;
  updatedAt?: string;
  endedAt?: string;
  shareId?: string;
  /** Recorded at the Task's transition to blocked. Never a live forge check. */
  blocker?:
    | {
        kind: 'repair';
        reason: import('./isolated-repair.js').IsolatedRepairStop['reason'];
        at: string;
      }
    | {
        kind: 'pull-request-checks';
        at: string;
        /** Unique, non-derived match to the Task's recorded watch label. */
        pullRequest?: PullRequestLinkIdentity;
      };
  /** Relative GET of the authoritative Task or its shared publication. */
  evidence: string;
  /** Last recorded supervision decision. Missing or stale is unknown. */
  supervision?: Pick<
    import('./project-supervision.js').ProjectSupervisionIntent,
    'generation' | 'state' | 'hold' | 'attention'
  > & {
    observation?: Pick<
      import('./project-supervision.js').ProjectSupervisionObservation,
      | 'observedAt'
      | 'wait'
      | 'checkpointRevision'
      | 'uncertainEffect'
      | 'nextEligibleAt'
    >;
  };
  /** Locally observed links only. No linked snapshot means unknown PR state. */
  pulls?: Array<
    PullRequestLinkIdentity & {
      origin: WorkPull['origin'];
      observedAt?: string;
      head?: string;
      availability: 'unknown' | 'stale' | 'observed';
      state?: string;
      checks?: LinkedPullRequestSnapshot['checks'];
      /** Explicit PR waits from readable chats in this Project. */
      waits: WorkPull['waits'] | null;
    }
  >;
}
