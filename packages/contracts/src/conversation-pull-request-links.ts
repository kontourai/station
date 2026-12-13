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

export interface ConversationPullRequestLink extends PullRequestLinkIdentity {
  source: ConversationPullRequestLinkSource;
  linkedAt?: string;
  linkedBy?: string;
}

export interface LinkedPullRequestSnapshot {
  title: string;
  pullRequestState: string;
  head?: string;
  url?: string;
  observedAt?: string;
  isDraft?: boolean;
  checks?: 'passing' | 'failing' | 'pending' | 'awaiting-approval';
  reviewDecision?: 'approved' | 'changes_requested' | 'review_required';
  /** The forge explicitly reports that its merge requirements are satisfied. */
  reviewGateSatisfied?: true;
  mergeability?: 'mergeable' | 'conflicting' | 'unknown';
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

/**
 * A query that names one pull request: `5593`, `#5593`, `owner/repo#5593`,
 * `!12` (GitLab), or a GitHub `/pull/N` or GitLab `/-/merge_requests/N` URL.
 * Anything else is free text, matched against linked pull request titles.
 */
export interface PullRequestReferenceQuery {
  ref: string;
  host?: string;
  owner?: string;
  name?: string;
}

const NUMBER = /^[#!]?([1-9]\d{0,9})$/;
const QUALIFIED = /^([\w.-]+(?:\/[\w.-]+)*)\/([\w.-]+)[#!]([1-9]\d{0,9})$/;
// GitHub `/owner/repo/pull/N`; GitLab `/group/sub/repo/-/merge_requests/N`.
const URL_PATH =
  /^\/(.+)\/([^/]+)\/(?:pull|pulls|-\/merge_requests)\/([1-9]\d{0,9})(?:\/.*)?$/;

export function parsePullRequestQuery(
  query: string,
): PullRequestReferenceQuery | null {
  const text = query.trim();
  const number = NUMBER.exec(text);
  if (number) return { ref: number[1]! };
  const qualified = QUALIFIED.exec(text);
  if (qualified)
    return { owner: qualified[1]!, name: qualified[2]!, ref: qualified[3]! };
  if (!/^https?:\/\//i.test(text)) return null;
  try {
    const url = new URL(text);
    const path = URL_PATH.exec(url.pathname);
    if (!path) return null;
    return {
      host: url.host,
      owner: decodeURIComponent(path[1]!),
      name: decodeURIComponent(path[2]!),
      ref: path[3]!,
    };
  } catch {
    // A pasted URL may contain an incomplete percent escape.
    return null;
  }
}

const same = (left: string, right: string) =>
  left.toLowerCase() === right.toLowerCase();

/**
 * The linked pull requests a query names, in link order. A reference query
 * matches by identity (number, and repository or host when given); free text
 * matches when every word appears in an observed title. Links whose status is
 * unavailable carry no title, so only a reference query can find them.
 */
export function matchLinkedPullRequests(
  query: string,
  links: readonly ConversationPullRequestLinkObservation[] | undefined,
): ConversationPullRequestLinkObservation[] {
  if (!links?.length) return [];
  const reference = parsePullRequestQuery(query);
  if (reference)
    return links.filter(
      (link) =>
        link.ref === reference.ref &&
        (!reference.host || same(link.host, reference.host)) &&
        (!reference.owner || same(link.repository.owner, reference.owner)) &&
        (!reference.name || same(link.repository.name, reference.name)),
    );
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (!words.length || words.join(' ').length < 2) return [];
  return links.filter((link) => {
    if (link.status.state !== 'current') return false;
    const title = link.status.title.toLowerCase();
    return words.every((word) => title.includes(word));
  });
}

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
