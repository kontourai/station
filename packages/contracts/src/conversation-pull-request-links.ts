export type ConversationPullRequestLinkSource =
  | 'explicit'
  | 'branch-derived'
  | 'task-declared';

export interface PullRequestLinkIdentity {
  provider: string;
  host: string;
  repository: { owner: string; name: string };
  ref: string;
}

/**
 * How a forge names and numbers a change request: a GitLab merge request is
 * `!42` ("MR"), a GitHub pull request `#42` ("PR"). Any other provider reads
 * as a pull request. Surfaces take the words from here rather than writing
 * `#` themselves (#4834).
 */
export interface PullRequestWording {
  /** The number as the forge writes it: `!42` or `#42`. */
  reference: string;
  noun: 'merge request' | 'pull request';
  abbreviation: 'MR' | 'PR';
}

export function pullRequestWording(
  link: Pick<PullRequestLinkIdentity, 'provider' | 'ref'>,
): PullRequestWording {
  return link.provider.toLowerCase() === 'gitlab'
    ? { reference: `!${link.ref}`, noun: 'merge request', abbreviation: 'MR' }
    : { reference: `#${link.ref}`, noun: 'pull request', abbreviation: 'PR' };
}

export interface ConversationPullRequestLink extends PullRequestLinkIdentity {
  source: ConversationPullRequestLinkSource;
  linkedAt?: string;
  linkedBy?: string;
}

export interface LinkedPullRequestSnapshot {
  title: string;
  pullRequestState: string;
  head?: string;
  sourceBranch?: string;
  targetBranch?: string;
  url?: string;
  observedAt?: string;
  isDraft?: boolean;
  checks?: 'passing' | 'failing' | 'pending' | 'awaiting-approval';
  reviewDecision?: 'approved' | 'changes_requested' | 'review_required';
  /** The forge explicitly reports that its merge requirements are satisfied. */
  reviewGateSatisfied?: true;
  mergeability?: 'mergeable' | 'conflicting' | 'unknown';
  /** Forge creation time, independent of the time Station linked this PR. */
  createdAt?: string;
  mergedAt?: string;
  closedAt?: string;
  updatedAt?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  landing?:
    | { state: 'armed' | 'merged' | 'not-queued' | 'not-applicable' }
    | { state: 'queued'; position?: number }
    | { state: 'removed'; id: string; at: string; reason?: string };
}

export interface ConversationPullRequestLinkObservation
  extends ConversationPullRequestLink {
  observedAt: string;
  status:
    | ({ state: 'current' } & LinkedPullRequestSnapshot)
    | { state: 'unavailable' | 'unsupported'; reason: string };
}

export interface ConversationPullRequestLinksProjection {
  conversationId: string;
  observedAt: string;
  links: ConversationPullRequestLinkObservation[];
}

export type LinkedPullRequestFilter =
  | 'failing'
  | 'awaiting-review'
  | 'ready'
  | 'merged';

export function linkedPullRequestMatches(
  snapshot: LinkedPullRequestSnapshot,
  filter: LinkedPullRequestFilter,
  now = Date.now(),
): boolean {
  if (filter === 'merged') return snapshot.pullRequestState === 'MERGED';
  if (snapshot.pullRequestState !== 'OPEN') return false;
  if (filter === 'failing') {
    const removalAge =
      snapshot.landing?.state === 'removed'
        ? now - Date.parse(snapshot.landing.at)
        : Number.NaN;
    return (
      snapshot.checks === 'failing' ||
      snapshot.mergeability === 'conflicting' ||
      (snapshot.checks !== 'passing' &&
        removalAge >= 0 &&
        removalAge < 15 * 60_000)
    );
  }
  if (filter === 'awaiting-review')
    return snapshot.reviewDecision === 'review_required';
  return (
    snapshot.isDraft === false &&
    snapshot.checks === 'passing' &&
    (snapshot.reviewDecision === 'approved' ||
      (snapshot.reviewDecision === undefined &&
        snapshot.reviewGateSatisfied === true)) &&
    snapshot.mergeability === 'mergeable' &&
    (snapshot.landing?.state === 'not-queued' ||
      snapshot.landing?.state === 'not-applicable')
  );
}

export {
  matchLinkedPullRequests,
  type PullRequestReferenceQuery,
  parsePullRequestQuery,
} from './linked-pull-request-search.js';

export type LinkedPullRequestVisualState =
  | 'open'
  | 'draft'
  | 'merged'
  | 'closed'
  | 'unknown';

export function linkedPullRequestVisualState(
  link: ConversationPullRequestLinkObservation,
): LinkedPullRequestVisualState {
  if (link.status.state !== 'current') return 'unknown';
  const state = link.status.pullRequestState.toUpperCase();
  if (state === 'MERGED') return 'merged';
  if (state === 'CLOSED') return 'closed';
  if (state === 'OPEN') return link.status.isDraft ? 'draft' : 'open';
  if (link.status.isDraft) return 'draft';
  return 'unknown';
}

export function linkedPullRequestChecks(
  link: ConversationPullRequestLinkObservation,
) {
  return link.status.state === 'current' &&
    link.status.pullRequestState.toUpperCase() === 'OPEN'
    ? link.status.checks
    : undefined;
}

const STATE_LABEL: Record<LinkedPullRequestVisualState, string> = {
  open: 'Open',
  draft: 'Draft',
  merged: 'Merged',
  closed: 'Closed',
  unknown: 'Status unavailable',
};

const CHECKS_LABEL = {
  passing: 'checks passing',
  failing: 'checks failing',
  pending: 'checks pending',
  'awaiting-approval': 'checks need approval',
} as const;

/** One spoken/tooltip line: "#5593 Pin actions · owner/repo · Open, checks failing". */
export function linkedPullRequestDescription(
  link: ConversationPullRequestLinkObservation,
): string {
  const status = link.status.state === 'current' ? link.status : undefined;
  const checks = linkedPullRequestChecks(link);
  const state = [
    STATE_LABEL[linkedPullRequestVisualState(link)],
    checks ? CHECKS_LABEL[checks] : undefined,
  ]
    .filter(Boolean)
    .join(', ');
  return [
    [`#${link.ref}`, status?.title].filter(Boolean).join(' '),
    `${link.repository.owner}/${link.repository.name}`,
    state,
  ].join(' · ');
}
