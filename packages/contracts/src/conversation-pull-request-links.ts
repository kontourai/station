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
  /** The noun to start a heading or sentence with. */
  headingNoun: 'Merge request' | 'Pull request';
  abbreviation: 'MR' | 'PR';
}

const isMergeRequest = (link: Pick<PullRequestLinkIdentity, 'provider'>) =>
  link.provider.toLowerCase() === 'gitlab';

export function pullRequestWording(
  link: Pick<PullRequestLinkIdentity, 'provider' | 'ref'>,
): PullRequestWording {
  return isMergeRequest(link)
    ? {
        reference: `!${link.ref}`,
        noun: 'merge request',
        headingNoun: 'Merge request',
        abbreviation: 'MR',
      }
    : {
        reference: `#${link.ref}`,
        noun: 'pull request',
        headingNoun: 'Pull request',
        abbreviation: 'PR',
      };
}

/** What a list of change requests is called, as a heading and mid-sentence. */
export interface PullRequestListWording {
  heading: 'Pull requests' | 'Merge requests' | 'Pull and merge requests';
  plural: 'pull requests' | 'merge requests' | 'pull and merge requests';
  /** Any one of the list, mid-sentence: "Open a Task pull or merge request". */
  noun: 'pull request' | 'merge request' | 'pull or merge request';
  /** To start a heading that names the kind, as in "Pull request navigation". */
  headingNoun: 'Pull request' | 'Merge request' | 'Pull and merge request';
  /** For a count: "3 PRs", "3 MRs", "3 PRs and MRs". */
  abbreviation: 'PRs' | 'MRs' | 'PRs and MRs';
}

/**
 * The name for a list of change requests, from the providers it holds: only
 * GitLab merge requests read "Merge requests", only pull requests (GitHub or
 * any other provider, which `pullRequestWording` also calls pull requests)
 * read "Pull requests", and both kinds together read "Pull and merge
 * requests". An empty list — nothing read yet, a failed read, or a list
 * whose provider is not known — keeps "Pull requests", the name Station used
 * before it named GitLab's own (#4834). Pass the links the list shows, or
 * the one repository it lists, so a GitLab checkout's empty list still reads
 * "Merge requests".
 */
export function pullRequestListWording(
  links: readonly Pick<PullRequestLinkIdentity, 'provider'>[],
): PullRequestListWording {
  const merge = links.some(isMergeRequest);
  const pull = links.some((link) => !isMergeRequest(link));
  if (merge && pull)
    return {
      heading: 'Pull and merge requests',
      plural: 'pull and merge requests',
      noun: 'pull or merge request',
      headingNoun: 'Pull and merge request',
      abbreviation: 'PRs and MRs',
    };
  return merge
    ? {
        heading: 'Merge requests',
        plural: 'merge requests',
        noun: 'merge request',
        headingNoun: 'Merge request',
        abbreviation: 'MRs',
      }
    : {
        heading: 'Pull requests',
        plural: 'pull requests',
        noun: 'pull request',
        headingNoun: 'Pull request',
        abbreviation: 'PRs',
      };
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

/**
 * One spoken/tooltip line: "#5593 Pin actions · owner/repo · Open, checks
 * failing" (a GitLab merge request starts "!5593").
 */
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
    [pullRequestWording(link).reference, status?.title]
      .filter(Boolean)
      .join(' '),
    `${link.repository.owner}/${link.repository.name}`,
    state,
  ].join(' · ');
}
