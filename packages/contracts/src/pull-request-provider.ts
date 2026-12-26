import type {
  LinkedPullRequestSnapshot,
  PullRequestLinkIdentity,
} from './conversation-pull-request-links.js';
import type {
  PullRequestFeedbackObservationResult,
  PullRequestsByHeadResult,
} from './pull-request-feedback.js';

/** Provider-neutral pull-request contract. Native ids and URLs stay opaque. */
export type PullRequestCapability =
  | 'list'
  | 'detail'
  | 'open'
  | 'comment'
  | 'approve'
  | 'merge'
  | 'autoMerge';
export type PullRequestMergeMethod = 'merge' | 'squash' | 'rebase';
export type PullRequestMergeMethodsSource = 'provider-default' | 'repository';
export interface PullRequestCapabilities {
  list: boolean;
  detail: boolean;
  open: boolean;
  comment: boolean;
  approve: boolean;
  merge: boolean;
  autoMerge: boolean;
}
export function narrowToOffered(
  offered: PullRequestCapabilities,
  effective: PullRequestCapabilities,
): PullRequestCapabilities {
  return {
    list: offered.list && effective.list,
    detail: offered.detail && effective.detail,
    open: offered.open && effective.open,
    comment: offered.comment && effective.comment,
    approve: offered.approve && effective.approve,
    merge: offered.merge && effective.merge,
    autoMerge: offered.autoMerge && effective.autoMerge,
  };
}
export function narrowMergeMethods(
  offered: PullRequestMergeMethod[],
  effective: PullRequestMergeMethod[],
): PullRequestMergeMethod[] {
  return effective.filter((method) => offered.includes(method));
}
export interface PullRequestRepositoryContext {
  repository: { owner: string; name: string; remote: string };
  workingDirectory: string;
  /**
   * The checkout's branch and the base a new pull request targets. Present
   * only when the checkout is on a branch pushed to its upstream — what
   * opening a pull request from it requires. A read of an existing pull
   * request resolves without them (#2474).
   */
  branch?: string;
  baseRef?: string;
  /** Owner of the current branch's configured push target, when known. */
  pushTargetOwner?: string;
  /**
   * Where a new pull request opens FROM, as the forge names it: the
   * branch the checkout's branch is pushed to (its upstream, which may be
   * named differently from the local branch), and, when that upstream lives
   * in another repository (a fork), that repository's owner and name.
   * Absent: the local branch, on the context's own repository.
   */
  head?: { branch: string; owner?: string; repository?: string };
}
/**
 * Portable exact repository identity for a point detail read. It deliberately
 * carries no checkout path, branch, or base: those are server-private runtime
 * details, not durable/provider identity.
 */
export interface PullRequestRepositoryIdentityContext {
  /** An authorized status surface is showing this repository's queue state. */
  includeMergeQueue?: true;
  host: string;
  repository: { owner: string; name: string };
}
export interface PullRequestAvailability {
  available: boolean;
  reason?: string;
  effectiveCapabilities: PullRequestCapabilities;
  effectiveMergeMethods: PullRequestMergeMethod[];
  mergeMethodsSource: PullRequestMergeMethodsSource;
}
/**
 * Machine-readable cause behind an unavailable pull-request context (#1536 G5).
 *
 * `reason` is a sentence for a reader; a surface deciding HOW to present the
 * state cannot classify by prose. `no-remote` is the ordinary local repository
 * — nothing is broken and nothing is missing that the operator asked for — and
 * the panel rendered it as a warning-triangle error card, indistinguishable
 * from a forge that refused. `unsupported-forge` means the repository has a
 * recognized remote whose PR integration is not implemented. Absent means "no cause was reported", never
 * "some other cause".
 */
export type PullRequestUnavailableCause = 'no-remote' | 'unsupported-forge';

export type PullRequestClientContext =
  | {
      available: true;
      provider: string;
      providerLabel?: string;
      /** Actual operations supplied by this host's registered forge adapter. */
      automation?: { feedback: boolean; taskBranchDiscovery: boolean };
      host: string;
      repository: { owner: string; name: string };
      /**
       * Branch observed from this request's recorded checkout/session
       * worktree; absent when it is detached or not pushed to its upstream.
       */
      branch?: string;
      /** Owner of the local branch's configured push target, when known. */
      pushTargetOwner?: string;
      /** First page when the client asks for a list with the checkout context. */
      pullRequests?: PullRequestResult<PullRequest[]> & { nextCursor?: string };
    }
  | {
      available: false;
      reason: string;
      cause?: PullRequestUnavailableCause;
    };
export interface PullRequest {
  provider: string;
  /**
   * Literal authority token from the repository remote. SSH aliases are
   * distinct host identities; v1 deliberately does not resolve ssh config.
   */
  host: string;
  ref: string;
  url: string;
  repository: { owner: string; name: string };
  title: string;
  body: string | null;
  state: string;
  author: { login: string; url?: string };
  sourceBranch: string;
  targetBranch: string;
  /** Exact provider-observed revisions when the forge reports them. */
  headSha?: string;
  baseSha?: string;
  commits: number;
  reviewStatus: string;
  comments: number;
  nativeId: string;
  mergeability: 'mergeable' | 'conflicting' | 'unknown';
  /** The forge's draft flag. Absent: the provider did not report it. */
  draft?: boolean;
  /**
   * The forge's aggregate review requirement (GitHub `reviewDecision`;
   * GitLab `not_approved`). Absent: not reported, or no review is required.
   */
  reviewDecision?: 'approved' | 'changes_requested' | 'review_required';
  /**
   * Whether the forge would merge this now, in its own words mapped to one
   * vocabulary (GitHub `mergeStateStatus`, GitLab `detailed_merge_status`).
   * `checks-not-passing` means some checks are failing or still pending
   * (GitHub `UNSTABLE`); it does not say they are required. A failing
   * required check reads `blocked`. Absent: the provider did not report it.
   */
  mergeReadiness?: PullRequestMergeReadiness;
  /**
   * Whether the forge will merge this open pull request by itself (#5064):
   * `auto-merge` (armed, waiting on its checks), `merge-queue` (in the merge
   * queue), or `not-queued` (neither). Absent: not observed. Only the
   * status read observes it, and only for an open pull request.
   */
  landing?: PullRequestLanding;
  snapshot?: Pick<
    LinkedPullRequestSnapshot,
    | 'checks'
    | 'updatedAt'
    | 'createdAt'
    | 'mergedAt'
    | 'closedAt'
    | 'additions'
    | 'deletions'
    | 'changedFiles'
  >;
}
export type PullRequestLanding = 'auto-merge' | 'merge-queue' | 'not-queued';
export type PullRequestMergeReadiness =
  | 'clean'
  | 'blocked'
  | 'checks-not-passing'
  | 'conflicting'
  | 'behind'
  | 'draft'
  | 'unknown';
/**
 * One open pull request's source branch and whether it merges cleanly: what
 * a conflict indicator needs, and nothing a review needs (#2937). A provider
 * answers it with a narrow forge read, never the full pull-request list.
 */
export interface PullRequestBranchMergeability {
  ref: string;
  sourceBranch: string;
  /** Forge-observed head repository owner; absent when not reported. */
  sourceOwner?: string;
  mergeability: PullRequest['mergeability'];
}
/**
 * A pull request as a composer `#` menu lists it: its exact identity, so a
 * choice can be linked to a conversation, plus what a person picks it by.
 * Nothing a review needs (no body, commits, checks or comments).
 */
export interface PullRequestReference extends PullRequestLinkIdentity {
  title: string;
  /** The forge's state, normalized like `PullRequest.state` (`OPEN`, `MERGED`, `CLOSED`). */
  state: string;
  /** The forge's web page for the pull request; always `http(s)`. */
  url: string;
  draft?: boolean;
  author?: string;
}
/**
 * `GET /api/pull-requests/references`: the recent pull requests of the
 * repository a chat's checkout resolves to, a search, or one exact number.
 * `available: false` says why none can be listed (no repository, no
 * provider, a refused forge read); it is never an empty list standing in
 * for "unavailable".
 */
export type PullRequestReferences =
  | {
      available: true;
      provider: string;
      providerLabel: string;
      host: string;
      repository: { owner: string; name: string };
      /**
       * Recent pull requests (no query), search results (`q`), or the one
       * exact match (`ref`, empty when the forge has no such number).
       */
      pullRequests: PullRequestReference[];
      /** The provider cannot search, so `q` was answered with the recent list. */
      searchUnsupported?: true;
    }
  | {
      available: false;
      reason: string;
      cause?: PullRequestUnavailableCause | 'no-provider';
    };
export interface PullRequestListQuery {
  state?: string;
  limit?: number;
}
export interface PullRequestPage {
  items: PullRequest[];
  nextCursor?: string;
}
export interface PullRequestOpenInput {
  title: string;
  body?: string;
  base?: string;
  head?: string;
}
export interface PullRequestCommentInput {
  body: string;
}
export interface PullRequestApproveInput {
  body?: string;
}
export interface PullRequestMergeInput {
  method: PullRequestMergeMethod;
  autoMerge?: boolean;
  expectedHeadSha?: string;
}
export type PullRequestMergeResult =
  | { status: 'merged' }
  | { status: 'queued-auto-merge' }
  | { status: 'indeterminate'; reason: string; observed: unknown }
  | { status: 'refused'; reason: string };
export interface PullRequestResult<T> {
  available: boolean;
  data?: T;
  reason?: string;
  effectiveCapabilities: PullRequestCapabilities;
  effectiveMergeMethods: PullRequestMergeMethod[];
  mergeMethodsSource: PullRequestMergeMethodsSource;
}
export const PULL_REQUEST_REVIEW_PARTS = [
  'checks',
  'conversation',
  'files',
] as const;
export type PullRequestReviewPart = (typeof PULL_REQUEST_REVIEW_PARTS)[number];
/** A bounded provider observation, not a local checkout diff or gate verdict. */
export interface PullRequestReviewSnapshot {
  /** Absent on a complete legacy read. Only the requested section is populated. */
  part?: PullRequestReviewPart;
  landing?: LinkedPullRequestSnapshot['landing'];
  pullRequest: PullRequest;
  headSha: string;
  baseSha: string;
  observedAt: string;
  diff:
    | { state: 'available'; patch: string; completeness: 'provider-output' }
    | { state: 'unavailable'; reason: string };
  discussion: Array<{
    id: string;
    author: string;
    body: string;
    createdAt: string;
    kind: 'comment' | 'review';
    state?: string;
    headSha?: string;
  }>;
  discussionPartial: boolean;
  /**
   * The provider's CI checks for the observed head. Absent: this server did
   * not observe checks (an older server), which is not "no checks".
   */
  checks?: PullRequestChecksObservation;
  /**
   * Inline review comments anchored to lines of the provider diff. Absent:
   * not observed, which is not "no comments".
   */
  reviewComments?: PullRequestReviewCommentsObservation;
}
export type PullRequestCheckState =
  | 'success'
  | 'failure'
  | 'pending'
  | 'neutral'
  | 'skipped'
  | 'cancelled';
export interface PullRequestCheck {
  /** Available for an Actions check whose job the server can verify. */
  jobId?: string;
  required?: boolean;
  approvalRequired?: boolean;
  excerpt?: string;
  /** Direct job dependencies explicitly reported by the provider. */
  blockedBy?: string[];
  superseded?: boolean;
  name: string;
  state: PullRequestCheckState;
  /** The provider's own label for the run (workflow, pipeline). */
  group?: string;
  url?: string;
}
export interface PullRequestCheckQuery {
  jobId: string;
  headSha: string;
  /** Zero starts at the end of the log. */
  page: number;
}
export interface PullRequestCheckDetails extends PullRequestCheckQuery {
  log?: string;
  earlier: boolean;
  failedSteps: string[];
  /** Static, direct dependencies from the workflow definition at the run revision. */
  needs?: string[];
}
export type PullRequestChecksObservation =
  | { state: 'available'; checks: PullRequestCheck[]; partial: boolean }
  | { state: 'unavailable'; reason: string };
/** One inline comment; `line` is null when it no longer maps onto the diff. */
export interface PullRequestReviewComment {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  path: string;
  /** `additions`: a line of the new file; `deletions`: of the old file. */
  side: 'additions' | 'deletions';
  /**
   * `line`: made on a line, `line` null once the forge no longer maps it
   * onto the diff. `file`: made on the file as a whole; `line` is null and
   * that is not "outdated".
   */
  subject: 'line' | 'file';
  line: number | null;
  inReplyTo?: string;
  url?: string;
}
export type PullRequestReviewCommentsObservation =
  | {
      state: 'available';
      comments: PullRequestReviewComment[];
      partial: boolean;
    }
  | { state: 'unavailable'; reason: string };
export interface PullRequestReviewInput {
  action: 'comment' | 'approve';
  expectedHeadSha: string;
  body?: string;
}
export type PullRequestReviewOutcome =
  | { status: 'confirmed'; nativeId: string; actor: string; headSha?: string }
  | { status: 'refused' | 'indeterminate'; reason: string };
/** Server-owned current authority check; never supplied in an HTTP input. */
export interface PullRequestWriteAdmission {
  isCurrent: () => boolean;
}
export interface IPullRequestProvider {
  readonly id: string;
  readonly displayName: string;
  getCheckDetails?(
    context: PullRequestRepositoryContext,
    ref: string,
    query: PullRequestCheckQuery,
  ): Promise<PullRequestResult<PullRequestCheckDetails>>;
  getReviewSnapshot?(
    context: PullRequestRepositoryContext,
    ref: string,
    part?: PullRequestReviewPart,
  ): Promise<PullRequestResult<PullRequestReviewSnapshot>>;
  submitReview?(
    context: PullRequestRepositoryContext,
    ref: string,
    input: PullRequestReviewInput,
    admission?: PullRequestWriteAdmission,
  ): Promise<PullRequestResult<PullRequestReviewOutcome>>;
  readonly offeredCapabilities: PullRequestCapabilities;
  readonly offeredMergeMethods: PullRequestMergeMethod[];
  canServeHost(host: string): boolean;
  getHost(context: PullRequestRepositoryContext): string;
  getAvailability(
    context: PullRequestRepositoryContext,
  ): Promise<PullRequestAvailability>;
  listPullRequests(
    context: PullRequestRepositoryContext,
    query: PullRequestListQuery,
  ): Promise<PullRequestResult<PullRequest[]>>;
  listPullRequestPage?(
    context: PullRequestRepositoryContext,
    query: PullRequestListQuery & { cursor?: string },
  ): Promise<PullRequestResult<PullRequestPage>>;
  getPullRequest(
    context: PullRequestRepositoryContext,
    ref: string,
  ): Promise<PullRequestResult<PullRequest>>;
  /**
   * A narrow read for a reference menu: pull requests in any state, newest
   * first, at most `limit`, matching `search` (title or body) when given.
   * Only identity, title, state, draft, author and URL need be populated.
   * Optional: without it the recent list falls back to `listPullRequests`
   * and a search answers with that recent list.
   */
  listPullRequestReferences?(
    context: PullRequestRepositoryContext,
    query: { search?: string; limit: number },
  ): Promise<PullRequestResult<PullRequest[]>>;
  /** The repository's open pull requests, narrowed to branch mergeability. */
  listOpenPullRequestMergeability?(
    context: PullRequestRepositoryContext,
  ): Promise<PullRequestResult<PullRequestBranchMergeability[]>>;
  /**
   * Exact, read-only observation for an opted-in Task. Only an unsupported
   * host can fall back to a detail read. An unavailable answer is final.
   */
  observeMergeByIdentity?(
    context: PullRequestRepositoryIdentityContext,
    ref: string,
  ): Promise<
    | {
        state: 'merged';
        identity: Pick<
          PullRequest,
          'provider' | 'host' | 'repository' | 'ref' | 'nativeId'
        >;
      }
    | { state: 'open' | 'closed-without-merge' | 'unavailable' | 'unsupported' }
  >;
  /** Exact owner read for declared outputs; avoids branch/base derivation. */
  getPullRequestByIdentity?(
    context: PullRequestRepositoryIdentityContext,
    ref: string,
  ): Promise<PullRequestResult<PullRequest>>;
  /**
   * One read of a pull request's checks, review threads and mergeability,
   * for agent feedback (`pull-request-feedback.ts`). Optional: a provider
   * without it reads as `unsupported`.
   */
  getFeedbackObservation?(
    context: PullRequestRepositoryIdentityContext,
    ref: string,
    signal?: AbortSignal,
  ): Promise<PullRequestFeedbackObservationResult>;
  /**
   * The repository's open pull requests whose head branch is named
   * `branch` (at most 5), for agent feedback's Task-branch discovery.
   * Optional: a provider without it never discovers one.
   */
  findOpenPullRequestsByHead?(
    context: PullRequestRepositoryIdentityContext,
    branch: string,
    signal?: AbortSignal,
  ): Promise<PullRequestsByHeadResult>;
  /**
   * The same exact read, narrowed to what a status surface (the Task board)
   * reads: state, title, branches, mergeability, draft, review decision and
   * readiness. These are placeholders, not observations: `body` null,
   * `commits` and `comments` 0, `author.login` '' and `reviewStatus` 'NONE'.
   * Concurrent reads of one pull request share one forge call, and an answer
   * may be served from a short cache that a write to the repository clears;
   * `observedAt` is when the forge was actually read, so a cached answer
   * says how old it is.
   */
  getPullRequestStatusByIdentity?(
    context: PullRequestRepositoryIdentityContext,
    ref: string,
  ): Promise<PullRequestResult<PullRequest> & { observedAt?: string }>;
  openPullRequest(
    context: PullRequestRepositoryContext,
    input: PullRequestOpenInput,
  ): Promise<PullRequestResult<PullRequest>>;
  createComment(
    context: PullRequestRepositoryContext,
    ref: string,
    input: PullRequestCommentInput,
  ): Promise<PullRequestResult<PullRequest>>;
  approvePullRequest(
    context: PullRequestRepositoryContext,
    ref: string,
    input?: PullRequestApproveInput,
  ): Promise<PullRequestResult<PullRequest>>;
  mergePullRequest(
    context: PullRequestRepositoryContext,
    ref: string,
    input: PullRequestMergeInput,
    admission?: PullRequestWriteAdmission,
  ): Promise<PullRequestResult<PullRequestMergeResult>>;
}
