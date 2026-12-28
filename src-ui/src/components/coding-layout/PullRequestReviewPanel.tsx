import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import type {
  PullRequest,
  PullRequestCheck,
  PullRequestMergeMethod,
  PullRequestMergeResult,
  PullRequestReviewComment,
  PullRequestReviewCommentsObservation,
  PullRequestReviewInput,
  PullRequestReviewOutcome,
  PullRequestReviewSnapshot,
} from '@kontourai/station-contracts/pull-request-provider';
import {
  getPullRequestReview,
  mergeReviewedPullRequest,
  type PullRequestReviewTarget,
  submitPullRequestReview,
} from '@kontourai/station-sdk/pull-request-review';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  activeChatsStore,
  useActiveChatActions,
} from '../../contexts/ActiveChatsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { openExternalLink } from '../../platform/openExternalLink';
import { plural } from '../../utils/plural';
import { describeStationFailure } from '../../utils/stationFailure';
import { PaneHeadSlotsContext } from '../../workspace-panes/PaneHeadSlots';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';
import { Button } from '../Button';
import { IconButton } from '../IconButton';
import {
  ArrowLeftGlyph,
  CheckGlyph,
  ExternalLinkGlyph,
  MessageGlyph,
  RefreshGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { ConfirmModal } from '../modals/ConfirmModal';
import { PageSection } from '../PageSection';
import {
  PullRequestFeedbackStrip,
  usePullRequestFeedbackStrip,
} from '../pull-requests/PullRequestFeedbackStrip';
import { PullRequestHeadReviewSection } from '../pull-requests/PullRequestHeadReviewSection';
import {
  humanise,
  PullRequestChip,
  pullRequestStateChip,
  reviewDecisionChip,
} from '../pull-requests/pull-request-chips';
import {
  pullRequestExternalLabel,
  pullRequestHostName,
} from '../pull-requests/pull-request-external';
import { RelativeTime } from '../pull-requests/RelativeTime';
import { ResponsiveSurfaceActions } from '../ResponsiveDialogSurface';
import { StatusSummary } from '../StatusSummary';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { Tabs, tabElementId, tabPanelElementId } from '../Tabs';
import { useKeptDraft, useKeptText } from './kept-text';
import {
  checkKey,
  checkLabel,
  DisclosureSummary,
  PullRequestChecks,
} from './PullRequestChecks';
import { PullRequestGuide } from './PullRequestGuide';
import './PullRequestReviewPanel.css';

export { pullRequestExternalLabel } from '../pull-requests/pull-request-external';

type Intent =
  | PullRequestReviewInput
  | {
      action: 'merge';
      expectedHeadSha: string;
      method: PullRequestMergeMethod;
      autoMerge: boolean;
    };

const LEGACY_REVIEW_TABS = [
  { key: 'review', label: 'Review' },
  { key: 'guide', label: 'Guide' },
] as const;
const PREVIEW_REVIEW_TABS = [
  { key: 'review', label: 'Conversation' },
  { key: 'files', label: 'Files' },
  { key: 'checks', label: 'Checks' },
  { key: 'guide', label: 'Guide' },
  { key: 'head-review', label: 'Head review' },
] as const;
type ReviewTab = (typeof PREVIEW_REVIEW_TABS)[number]['key'];

const MERGEABILITY_COPY: Record<PullRequest['mergeability'], string> = {
  mergeable: 'Merges cleanly into',
  conflicting: 'Has conflicts with',
  unknown: 'Mergeability not yet reported for',
};

/** The site's own names for its merge methods, as a choice reads them. */
const MERGE_METHOD_LABEL: Partial<Record<PullRequestMergeMethod, string>> = {
  merge: 'Merge commit',
  squash: 'Squash and merge',
  rebase: 'Rebase and merge',
};

/** "GitHub", "GitLab", or a plain noun where the host is neither. */
const hostWord = (url: string | undefined) =>
  (url && pullRequestHostName(url)) || 'the site';

function readiness(data: PullRequestReviewSnapshot) {
  const { checks, landing, pullRequest: pr } = data;
  if (!['OPEN', 'OPENED'].includes(pr.state.toUpperCase()))
    return pr.state.toUpperCase() === 'MERGED' ? 'Merged' : 'Closed';
  if (landing?.state === 'removed')
    return (
      'Removed from merge queue' +
      (landing.reason ? ` · ${landing.reason}` : '')
    );
  if (pr.mergeability === 'conflicting')
    return `Resolve conflicts with ${pr.targetBranch}`;
  const jobs =
    checks?.state === 'available'
      ? checks.checks.filter((c) => !c.superseded)
      : [];
  const failure =
    jobs.find(
      (c) =>
        c.state === 'failure' &&
        c.required &&
        !c.approvalRequired &&
        !c.blockedBy?.length,
    ) ??
    jobs.find(
      (c) =>
        c.state === 'failure' && !c.approvalRequired && !c.blockedBy?.length,
    );
  if (failure)
    return (
      <span className="pull-request-review__readiness-alert">
        <WarningGlyph />
        {`Failed · ${failure.name}`}
      </span>
    );
  if (jobs.some((c) => c.approvalRequired)) return 'Checks need approval';
  if (landing?.state === 'queued')
    return (
      'In merge queue' +
      (landing.position !== undefined
        ? ` · Position ${landing.position}`
        : '') +
      ' · Checks below cover the PR head'
    );
  if (pr.reviewDecision === 'changes_requested') return 'Changes requested';
  if (jobs.some((c) => c.blockedBy?.length)) return 'Checks blocked';
  if (jobs.some((c) => c.state === 'pending')) return 'Waiting on checks';
  if (jobs.some((c) => c.state === 'cancelled')) return 'Checks canceled';
  if (pr.draft) return 'Draft';
  if (pr.reviewDecision === 'review_required') return 'Review required';
  if (!checks || checks.state === 'unavailable') return 'Checks unavailable';
  if (checks.partial) return 'Some checks unavailable';
  if (!jobs.length) return 'No current checks reported';
  return landing?.state === 'armed'
    ? 'Auto-merge enabled'
    : jobs.every((c) => c.state === 'success')
      ? 'Checks passed'
      : 'Checks finished';
}

/**
 * Inline comments the diff cannot place: outdated, on a file it omits, or on
 * a line outside the hunks it shows.
 */
function UnplacedReviewComments({
  comments,
  placed,
  siteName,
}: {
  comments: PullRequestReviewCommentsObservation | undefined;
  placed: PlacedLines;
  siteName: string;
}) {
  if (!comments) return null;
  if (comments.state === 'unavailable')
    return (
      <>
        <h3>Inline comments</h3>
        <p className="pull-request-review__muted">{comments.reason}</p>
      </>
    );
  const unplaced = comments.comments.filter(
    (comment) =>
      comment.line === null ||
      !placed.get(comment.path)?.[comment.side].has(comment.line),
  );
  if (unplaced.length === 0 && !comments.partial) return null;
  return (
    <>
      <h3>Inline comments</h3>
      {comments.partial && (
        <p className="pull-request-review__muted">
          Some inline comments not shown — see {siteName}
        </p>
      )}
      {unplaced.length > 0 && (
        <details className="pull-request-review__unplaced">
          <DisclosureSummary>
            {plural(unplaced.length, 'comment')} not on the current diff
          </DisclosureSummary>
          <ol className="pull-request-review__forge-comments">
            {unplaced.map((comment) => (
              <li key={comment.id}>
                <ForgeComment comment={comment} siteName={siteName} />
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}

/**
 * One review comment the diff could not place, as a named article so it
 * reads apart from a local Station comment. A file-level comment is a
 * comment on the file; only a line comment the site no longer maps is
 * "outdated".
 */
function ForgeComment({
  comment,
  siteName,
}: {
  comment: PullRequestReviewComment;
  siteName: string;
}) {
  const where =
    comment.subject === 'file'
      ? 'the file'
      : comment.line === null
        ? 'an outdated line'
        : `line ${comment.line}`;
  return (
    <article
      className="pull-request-review__forge-comment"
      aria-label={`Comment by ${comment.author} on ${where} of ${comment.path}`}
    >
      <div className="pull-request-review__forge-comment-meta">
        <strong>{comment.author}</strong>
        <span className="pull-request-review__muted">
          on {where} of <code>{comment.path}</code>
        </span>
        {comment.url ? (
          <IconButton
            className="pull-request-review__icon"
            aria-label={`Open on ${siteName}`}
            title={`Open on ${siteName}`}
            onClick={() => void openExternalLink(comment.url!)}
          >
            <ExternalLinkGlyph />
          </IconButton>
        ) : null}
      </div>
      <div className="pull-request-review__body">{comment.body}</div>
    </article>
  );
}

/** The lines of each file a unified patch shows, per diff side. */
type PlacedLines = ReadonlyMap<
  string,
  {
    readonly additions: ReadonlySet<number>;
    readonly deletions: ReadonlySet<number>;
  }
>;
const NO_PLACED_LINES: PlacedLines = new Map();

/**
 * Which (path, side, line) the diff surface can anchor a comment to: the
 * lines inside the patch's hunks, numbered as each side numbers them. A
 * comment on a changed file but outside every hunk is as unplaceable as one
 * on a file the patch omits, and must be listed rather than lost.
 *
 * A deleted file (`+++ /dev/null`) keeps its old name from `--- a/x`, so a
 * comment on its deletions side still places. File headers are read only
 * between hunks: inside one, `+++ x` is an added line whose text starts
 * with `++ `, and the hunk's own line counts say where it ends.
 */
function placedLines(patch: string): PlacedLines {
  const files = new Map<
    string,
    { additions: Set<number>; deletions: Set<number> }
  >();
  const open = (path: string) => {
    const lines = files.get(path) ?? {
      additions: new Set<number>(),
      deletions: new Set<number>(),
    };
    files.set(path, lines);
    return lines;
  };
  let current: { additions: Set<number>; deletions: Set<number> } | undefined;
  let oldPath: string | undefined;
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of patch.split('\n')) {
    // CRLF patches: the `\r` would otherwise end up in every path.
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    // A new file section ends any open hunk, even one whose counts never
    // ran out (a malformed patch must not lend one file's lines to the next).
    if (line.startsWith('diff --git ')) {
      oldLeft = 0;
      newLeft = 0;
      current = undefined;
      oldPath = undefined;
      continue;
    }
    const inHunk = oldLeft > 0 || newLeft > 0;
    if (!inHunk) {
      const old = /^--- (?:a\/)?(.+)$/.exec(line);
      if (old) {
        oldPath = old[1] === '/dev/null' ? undefined : old[1];
        continue;
      }
      const header = /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
      if (header) {
        const path = header[1] === '/dev/null' ? oldPath : header[1];
        current = path ? open(path) : undefined;
        oldPath = undefined;
        continue;
      }
    }
    // A hunk's content lines start with ' ', '+', '-' or '\', so `@@` is
    // unambiguous wherever it appears.
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLine = Number(hunk[3]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      continue;
    }
    if (!current || !inHunk || line.startsWith('\\')) continue;
    if (line.startsWith('+')) {
      current.additions.add(newLine);
      newLine += 1;
      newLeft -= 1;
    } else if (line.startsWith('-')) {
      current.deletions.add(oldLine);
      oldLine += 1;
      oldLeft -= 1;
    } else {
      // Context carries both numbers; an empty line is blank context.
      current.additions.add(newLine);
      current.deletions.add(oldLine);
      newLine += 1;
      oldLine += 1;
      newLeft -= 1;
      oldLeft -= 1;
    }
  }
  return files;
}

/**
 * Keep the state and branches together. The quieter author and commit
 * line includes the age of the observation, updated while the pane is open.
 */
function ReviewHeader({
  pullRequest,
  headSha,
  observedAt,
}: {
  pullRequest: PullRequest;
  headSha: string;
  observedAt: string;
}) {
  const state = pullRequestStateChip(
    ['OPEN', 'OPENED'].includes(pullRequest.state.toUpperCase()) &&
      pullRequest.draft
      ? 'DRAFT'
      : pullRequest.state,
  );
  const decision = reviewDecisionChip(
    pullRequest.reviewDecision ?? pullRequest.reviewStatus,
  );
  const now = useCoarseNow();
  return (
    <div className="pull-request-review__head">
      <div className="pull-request-review__meta">
        <PullRequestChip {...state} />
        {decision && <PullRequestChip {...decision} />}
        <span className="pull-request-review__branches">
          <code>{pullRequest.sourceBranch}</code>
          <span aria-hidden="true"> → </span>
          <span className="sr-only"> into </span>
          <code>{pullRequest.targetBranch}</code>
        </span>
      </div>
      <div className="pull-request-review__meta pull-request-review__meta--secondary">
        <span>{pullRequest.author.login}</span>
        {pullRequest.commits > 0 && (
          <span>{plural(pullRequest.commits, 'commit')}</span>
        )}
        <code title={`Head ${headSha}`}>{headSha.slice(0, 7)}</code>
        <RelativeTime iso={observedAt} now={now} />
      </div>
    </div>
  );
}

const loadDiff = () =>
  import('./DiffPanel').then((module) => ({
    default: module.ObservedDiffPanel,
  }));

/**
 * One pull request's review surface.
 *
 * `onBack` is the Diff pane's list: this panel is reached from
 * `PullRequestsPanel`, and Back returns to it. It is OPTIONAL because #2049
 * places the same panel as a dock tab of its own, where there is no list to
 * go back to — a "Back to pull requests" button there would name a
 * destination the placement does not have. Without it the button is not
 * rendered; Refresh, and the tab's own close, are what that placement offers.
 */
export function PullRequestReviewPanel({
  target,
  onBack,
  focusTitleOnOpen = false,
  linkedGroups,
  selectionGuard,
  initialChecks,
  stackContext,
}: {
  target: PullRequestReviewTarget;
  onBack?: () => void;
  /**
   * Move focus to the title once the review has loaded: for a review that
   * replaced what the reader was on (the Diff view's branch line), so focus
   * does not fall to <body> when that line unmounts.
   */
  focusTitleOnOpen?: boolean;
  linkedGroups?: readonly string[];
  selectionGuard?: RefObject<((next: () => void) => void) | null>;
  initialChecks?: boolean;
  stackContext?: React.ReactNode;
}) {
  const scope = useHostRequestAuthorityScope();
  const identity = JSON.stringify([
    scope?.apiBase,
    scope?.authorityKey,
    target,
  ]);
  // Remount the draft owner when its authority/target changes, so one host's
  // in-flight outcome can never reappear as another host's successful review.
  return (
    <ReviewOwner
      key={identity}
      target={target}
      onBack={onBack}
      focusTitleOnOpen={focusTitleOnOpen}
      linkedGroups={linkedGroups}
      selectionGuard={selectionGuard}
      initialChecks={initialChecks}
      stackContext={stackContext}
      scope={scope}
      identity={identity}
    />
  );
}
const lostAcknowledgement = (siteName: string) =>
  `The acknowledgement was lost. Refresh and check the discussion on ${siteName} before submitting again.`;

function ReviewOwner({
  target,
  onBack,
  focusTitleOnOpen,
  linkedGroups,
  selectionGuard,
  initialChecks,
  stackContext,
  scope,
  identity,
}: {
  target: PullRequestReviewTarget;
  onBack?: () => void;
  focusTitleOnOpen: boolean;
  linkedGroups?: readonly string[];
  selectionGuard?: RefObject<((next: () => void) => void) | null>;
  initialChecks?: boolean;
  stackContext?: React.ReactNode;
  scope: ReturnType<typeof useHostRequestAuthorityScope>;
  identity: string;
}) {
  const activeChat = useNavigation((state) => state.activeChat);
  const { getDraft, setDraft, updateChat } = useActiveChatActions();
  // A GitLab target is merge request `!42`; every label names it that way.
  const wording = pullRequestWording(target);
  const reference = `${target.owner}/${target.repository} ${wording.reference}`;
  const {
    text: body,
    write: setBody,
    discardOnLeaving,
  } = useKeptDraft(`review:${identity}`);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const [intent, setIntent] = useState<Intent | null>(null);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  // When a comment went out and nobody knows yet whether it arrived. Its text
  // stays when the panel is drawn anew, so this has to stay too: else it could
  // be posted twice.
  const [sentAt, setSentAt] = useKeptText(`sent:${identity}`);
  const [outcome, setOutcome] = useState<
    PullRequestReviewOutcome | PullRequestMergeResult | null
  >(
    sentAt
      ? {
          status: 'indeterminate',
          reason: lostAcknowledgement(hostWord(`https://${target.host}`)),
        }
      : null,
  );
  useEffect(() => {
    if (outcome) outcomeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [outcome]);
  const [uncertain, setUncertain] = useState<Intent['action'] | null>(
    sentAt ? 'comment' : null,
  );
  const [uncertainReadAt, setUncertainReadAt] = useState(Number(sentAt));
  // The handoff's live region is always mounted and usually empty; a message
  // stays ~4s, and the icon that was pressed shows a check for ~2s so the
  // feedback sits next to the press.
  const [handoffStatus, setHandoffStatus] = useState('');
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const handoffTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(
    () => () => {
      for (const timer of handoffTimers.current) clearTimeout(timer);
    },
    [],
  );
  const announce = (message: string, added: string | null) => {
    for (const timer of handoffTimers.current) clearTimeout(timer);
    setHandoffStatus(message);
    setJustAdded(added);
    handoffTimers.current = [
      setTimeout(() => setJustAdded(null), 2_000),
      setTimeout(() => setHandoffStatus(''), 4_000),
    ];
  };
  const titleRef = useRef<HTMLHeadingElement>(null);
  const redesigned = useSurfaceVisibilityFlags().has('pull-request-workspace');
  const [selectedTab, setReviewTab] = useState<ReviewTab>(
    redesigned && initialChecks ? 'checks' : 'review',
  );
  const panel = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(true);
  const scroll = useRef(new Map<ReviewTab, number>());
  useEffect(() => {
    if (
      !redesigned ||
      !panel.current ||
      typeof IntersectionObserver === 'undefined'
    )
      return;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(!!entry?.isIntersecting),
    );
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, [redesigned]);
  const [method, setMethod] = useState<PullRequestMergeMethod>('merge');
  const { guard, DiscardModal } = useUnsavedGuard(
    Boolean(body) || pending,
    discardOnLeaving,
  );
  useLayoutEffect(() => {
    if (!selectionGuard) return;
    selectionGuard.current = (next) => {
      if (!pending) guard(next);
    };
    return () => {
      selectionGuard.current = null;
    };
  }, [selectionGuard, guard, pending]);
  const activeChatKey = activeChat
    ? activeChatsStore.getChatKeyForExecutionSession(activeChat)
    : undefined;
  const feedback = usePullRequestFeedbackStrip(
    {
      provider: target.provider,
      host: target.host,
      repository: { owner: target.owner, name: target.repository },
      ref: target.ref,
    },
    activeChat
      ? (activeChatKey &&
          activeChatsStore.getSnapshot()[activeChatKey]?.conversationId) ||
          activeChat
      : undefined,
  );
  const sentChecks = feedback.byPullRequest.data?.sentChecks;
  // Head review is a tab only where Station's head review is offered: with
  // agent feedback or its head review off, the tab could only say so.
  const tabs = !redesigned
    ? LEGACY_REVIEW_TABS
    : feedback.chat.headReview
      ? PREVIEW_REVIEW_TABS
      : PREVIEW_REVIEW_TABS.filter((tab) => tab.key !== 'head-review');
  const reviewTab = tabs.some((tab) => tab.key === selectedTab)
    ? selectedTab
    : 'review';
  const review = useQuery({
    queryKey: ['pull-request-review', identity, redesigned ? 'checks' : 'full'],
    queryFn: ({ signal }) =>
      getPullRequestReview(
        scope!.apiBase,
        target,
        { signal, requestScope: scope! },
        redesigned ? 'checks' : undefined,
      ),
    enabled: !!scope?.isCurrent() && (!redesigned || visible),
    refetchOnWindowFocus: !redesigned || visible,
    retry: false,
    staleTime: redesigned ? 15_000 : 0,
    gcTime: redesigned ? 120_000 : 0,
    refetchOnMount: redesigned ? true : 'always',
    refetchIntervalInBackground: false,
    refetchInterval: (query) => {
      const value = query.state.data?.data;
      if (
        !redesigned ||
        !visible ||
        !scope?.isCurrent() ||
        value?.part !== 'checks' ||
        !['OPEN', 'OPENED'].includes(value.pullRequest.state.toUpperCase())
      )
        return false;
      return value.checks?.state === 'available' &&
        value.checks.checks.some((c) => c.state === 'pending')
        ? 30_000
        : 90_000;
    },
  });
  const summary = review.data?.available ? review.data.data : undefined;
  const section =
    reviewTab === 'files'
      ? 'files'
      : reviewTab === 'review'
        ? 'conversation'
        : undefined;
  const loadSection = redesigned && summary?.part === 'checks' && !!section;
  const detail = useQuery({
    queryKey: [
      'pull-request-review',
      identity,
      section,
      summary?.headSha,
      summary?.baseSha,
    ],
    queryFn: ({ signal }) =>
      getPullRequestReview(
        scope!.apiBase,
        target,
        { signal, requestScope: scope! },
        section,
      ),
    enabled: !!scope?.isCurrent() && loadSection && visible,
    refetchOnWindowFocus: false,
    staleTime: section === 'files' ? 60_000 : 20_000,
    gcTime: 120_000,
    retry: false,
  });
  const extra =
    loadSection && detail.data?.available ? detail.data.data : undefined;
  const matches =
    extra &&
    extra.headSha === summary?.headSha &&
    extra.baseSha === summary?.baseSha;
  const data =
    summary && matches
      ? {
          ...summary,
          diff: extra.diff,
          reviewComments: extra.reviewComments,
          discussion: extra.discussion,
          discussionPartial: extra.discussionPartial,
          pullRequest: { ...summary.pullRequest, body: extra.pullRequest.body },
        }
      : summary;
  const refused = outcome?.status === 'refused';
  const refresh = async () => {
    if (loadSection) void detail.refetch();
    const result = await review.refetch();
    // A refusal can mean the head or permissions changed. A new observation
    // lets the reviewer check them without resubmitting the previous action.
    if (
      refused &&
      result.isSuccess &&
      result.data.available &&
      result.data.data &&
      scope?.isCurrent()
    ) {
      setOutcome(null);
      titleRef.current?.focus();
    }
  };
  const selectTab = (tab: ReviewTab) => {
    if (panel.current) scroll.current.set(reviewTab, panel.current.scrollTop);
    setReviewTab(tab);
  };
  const sectionReady = !loadSection || !!matches;
  useLayoutEffect(() => {
    if (redesigned && panel.current && sectionReady)
      panel.current.scrollTop = scroll.current.get(reviewTab) ?? 0;
  }, [redesigned, reviewTab, sectionReady]);
  const caps = review.data?.effectiveCapabilities;
  const writable =
    !!scope?.isCurrent() &&
    !!data &&
    !review.isFetching &&
    sectionReady &&
    (!loadSection || (!detail.isFetching && !detail.error)) &&
    !review.error &&
    !pending &&
    !refused &&
    !uncertain;
  const methods = review.data?.effectiveMergeMethods ?? [];
  const selectedMethod = methods.includes(method) ? method : methods[0];
  const open = ['OPEN', 'OPENED'].includes(
    data?.pullRequest.state.toUpperCase() ?? '',
  );
  const siteName = hostWord(data?.pullRequest.url);
  // Placement is a function of the patch alone; the comment box re-renders
  // this owner on every keystroke and must not re-parse the diff each time.
  const patch = data?.diff.state === 'available' ? data.diff.patch : undefined;
  const placed = useMemo(
    () => (patch === undefined ? NO_PLACED_LINES : placedLines(patch)),
    [patch],
  );
  const queryClient = useQueryClient();
  const submit = async () => {
    if (!intent || !scope?.isCurrent() || submitting.current) return;
    submitting.current = true;
    if (intent.action === 'comment') setSentAt(String(Date.now()));
    setPending(true);
    try {
      const result =
        intent.action === 'merge'
          ? await mergeReviewedPullRequest(
              scope.apiBase,
              target,
              {
                method: intent.method,
                autoMerge: intent.autoMerge,
                expectedHeadSha: intent.expectedHeadSha,
              },
              { requestScope: scope },
            )
          : await submitPullRequestReview(scope.apiBase, target, intent, {
              requestScope: scope,
            });
      if (!scope.isCurrent()) return;
      const received =
        result.available && result.data
          ? result.data
          : {
              status: 'refused' as const,
              reason: result.reason ?? 'This review was not accepted.',
            };
      setOutcome(received);
      setUncertain(received.status === 'indeterminate' ? intent.action : null);
      if (received.status !== 'indeterminate') setSentAt('');
      if (received.status === 'indeterminate') setUncertainReadAt(Date.now());
      if (
        ['confirmed', 'merged', 'queued-auto-merge'].includes(received.status)
      ) {
        if (intent.action === 'comment') setBody('');
        void queryClient.invalidateQueries({
          queryKey: ['pull-request-review', identity],
        });
        void queryClient.invalidateQueries({
          queryKey: ['checkout-pull-requests'],
        });
        void queryClient.invalidateQueries({
          queryKey: ['checkout-pull-request-page', target.project],
        });
      }
    } catch {
      if (scope.isCurrent()) {
        setUncertain(intent.action);
        setUncertainReadAt(Date.now());
        setOutcome({
          status: 'indeterminate',
          reason: lostAcknowledgement(siteName),
        });
      }
    } finally {
      submitting.current = false;
      setPending(false);
      setIntent(null);
    }
  };
  /**
   * Append `text` to the open chat's draft without sending it.
   *
   * The navigation's `activeChat` is the chat's conversation or thread id;
   * the chats store keys its entries by SESSION id, which for a chat opened
   * from a conversation is a different string. A direct snapshot lookup by
   * the navigation id therefore missed the very chat open beside this pane
   * and answered "no longer available" (design audit D2). The store's own
   * resolver maps any of a chat's ids to its key — the same seam
   * `updateChat` uses — so the draft lands where the composer reads it.
   */
  const addToChat = (text: string, added: string) => {
    if (!activeChat || !data) {
      announce('Open a chat first', null);
      return;
    }
    const key = activeChatsStore.getChatKeyForExecutionSession(activeChat);
    const exact = key ? activeChatsStore.getSnapshot()[key] : undefined;
    if (!key || !exact) {
      announce('That chat is gone', null);
      return;
    }
    const existing = exact.input ?? getDraft(key);
    const next = existing ? `${existing}\n\n${text}` : text;
    setDraft(key, next);
    updateChat(key, { input: getDraft(key) });
    announce('Added to draft', added);
  };
  const addReviewContextToChat = () =>
    data &&
    addToChat(
      `Review ${reference} at ${data.headSha}: ${data.pullRequest.url}`,
      'review',
    );
  const addCheckToChat = (check: PullRequestCheck) =>
    addToChat(
      `Check "${check.name}" ${checkLabel(check).toLowerCase()} on ${reference}${check.url ? `: ${check.url}` : ''}`,
      checkKey(check),
    );
  // Focus the title once the review is on screen, when asked (see the prop).
  const titleFocused = useRef(false);
  useEffect(() => {
    if (!focusTitleOnOpen || !data || titleFocused.current) return;
    titleFocused.current = true;
    titleRef.current?.focus();
  }, [focusTitleOnOpen, data]);
  // The merge menu: the method as a choice, then the two ways to merge. Each
  // command that cannot run yet says why in its row rather than vanishing.
  const mergeBlocked = !writable
    ? pending
      ? 'Waiting for the last submission'
      : uncertain || refused
        ? 'Refresh first'
        : 'Reading the review'
    : !open
      ? 'Not open'
      : data?.diff.state !== 'available'
        ? 'Diff unavailable'
        : !selectedMethod
          ? 'No merge method allowed'
          : null;
  const mergeActions: OverflowAction[] = data
    ? [
        ...methods.map(
          (value): OverflowAction => ({
            key: `method:${value}`,
            label: MERGE_METHOD_LABEL[value] ?? humanise(value),
            checked: value === selectedMethod,
            exclusive: true,
            glyph: value === selectedMethod ? <CheckGlyph /> : undefined,
            onSelect: () => setMethod(value),
          }),
        ),
        ...(review.data?.mergeMethodsSource === 'provider-default'
          ? [
              {
                key: 'defaults',
                label: 'Default methods',
                disabled: true,
                disabledReason: 'Repository settings could not be read',
                onSelect: () => {},
              } satisfies OverflowAction,
            ]
          : []),
        {
          key: 'merge',
          label: 'Merge now',
          separatorBefore: true,
          disabled: !!mergeBlocked || !caps?.merge,
          disabledReason: !caps?.merge
            ? 'Merging is not permitted here'
            : (mergeBlocked ?? undefined),
          onSelect: () =>
            setIntent({
              action: 'merge',
              expectedHeadSha: data.headSha,
              method: selectedMethod!,
              autoMerge: false,
            }),
        },
        {
          key: 'auto-merge',
          label: 'Enable auto-merge',
          disabled: !!mergeBlocked || !caps?.autoMerge,
          disabledReason: !caps?.autoMerge
            ? 'Auto-merge is not permitted here'
            : (mergeBlocked ?? undefined),
          onSelect: () =>
            setIntent({
              action: 'merge',
              expectedHeadSha: data.headSha,
              method: selectedMethod!,
              autoMerge: true,
            }),
        },
      ]
    : [];
  const decisions = data && (
    <>
      <ResponsiveSurfaceActions className="pull-request-review__actions pull-request-review__decision">
        {open && (caps?.merge || caps?.autoMerge) && (
          <ActionOverflowMenu
            actions={mergeActions}
            label="Merge options"
            triggerText="Merge"
            triggerClassName=""
            reserveGlyphColumn
          />
        )}
        <Button
          variant="primary"
          disabled={
            !writable ||
            !open ||
            !caps?.approve ||
            data.diff.state !== 'available'
          }
          onClick={() =>
            setIntent({
              action: 'approve',
              expectedHeadSha: data.headSha,
            })
          }
        >
          Approve
        </Button>
      </ResponsiveSurfaceActions>
      {open && !caps?.merge && !caps?.autoMerge && (
        <p className="pull-request-review__muted">
          Merging is not permitted here.
        </p>
      )}
    </>
  );
  return (
    <section
      ref={panel}
      className={`pull-request-review${redesigned ? ' pull-request-review--preview' : ''}`}
      aria-label={`${wording.headingNoun} review`}
    >
      <fieldset
        className="pull-request-review__bar"
        aria-label="Pull request tools"
      >
        {onBack && (
          <IconButton
            className="pull-request-review__icon"
            aria-label="Back to pull requests"
            title="Back to pull requests"
            onClick={() => guard(onBack)}
          >
            <ArrowLeftGlyph />
          </IconButton>
        )}
        <span className="pull-request-review__crumb" title={target.host}>
          {target.owner}/<wbr />
          {target.repository} {wording.reference}
        </span>
        <div className="pull-request-review__bar-actions">
          {data && (
            // Acts on the whole review; each check row has its own.
            <IconButton
              className="pull-request-review__icon"
              aria-label="Add to chat"
              title={
                justAdded === 'review'
                  ? 'Added'
                  : 'Add this review to the open chat'
              }
              data-added={justAdded === 'review' ? 'true' : undefined}
              onClick={addReviewContextToChat}
              disabled={!activeChat}
            >
              {justAdded === 'review' ? <CheckGlyph /> : <MessageGlyph />}
            </IconButton>
          )}
          <IconButton
            className="pull-request-review__icon"
            aria-label="Refresh"
            title="Refresh"
            disabled={review.isFetching || pending || !scope?.isCurrent()}
            onClick={refresh}
          >
            <RefreshGlyph />
          </IconButton>
          {data?.pullRequest.url ? (
            // The way to the site stays on the bar. In the Station app the
            // host opens what its policy admits (#2480), and any refusal shows
            // the link with a Copy action rather than nothing.
            <IconButton
              className="pull-request-review__icon"
              aria-label={pullRequestExternalLabel(data.pullRequest.url)}
              title={pullRequestExternalLabel(data.pullRequest.url)}
              onClick={() => void openExternalLink(data.pullRequest.url)}
            >
              <ExternalLinkGlyph />
            </IconButton>
          ) : null}
        </div>
      </fieldset>
      <h2 ref={titleRef} tabIndex={-1} className="pull-request-review__title">
        {data?.pullRequest.title ?? wording.reference}
      </h2>
      {!scope?.isCurrent() ? (
        <ErrorState
          variant="compact"
          title="Station access changed"
          description={`Reconnect to inspect this ${wording.noun}.`}
        />
      ) : review.isPending ? (
        <SkeletonBlock label={`Reading ${wording.noun} review`} />
      ) : review.error && (!redesigned || !data) ? (
        <ErrorState
          variant="compact"
          title="Review unavailable"
          description={describeStationFailure(review.error).body}
        />
      ) : !data ? (
        <ErrorState
          variant="compact"
          title="Review unavailable"
          description={review.data?.reason ?? 'No current review was supplied.'}
        />
      ) : (
        <>
          {review.error && (
            <ErrorState
              variant="compact"
              title="Refresh failed"
              description="Showing the last observation."
              action={<Button onClick={refresh}>Retry</Button>}
            />
          )}
          <ReviewHeader
            pullRequest={data.pullRequest}
            headSha={data.headSha}
            observedAt={data.observedAt}
          />
          {redesigned && (
            <div className="pull-request-review__readiness">
              {stackContext && (
                <p className="pull-request-review__muted">{stackContext}</p>
              )}
              <StatusSummary title={readiness(data)} />
              {reviewTab !== 'checks' && (
                <Button onClick={() => selectTab('checks')}>View checks</Button>
              )}
            </div>
          )}
          <PullRequestFeedbackStrip strip={feedback} reference={reference} />
          {redesigned && linkedGroups && linkedGroups.length > 0 && (
            <div className="pull-request-review__meta">
              {linkedGroups.map((group) => (
                <PullRequestChip key={group} label={group} tone="neutral" />
              ))}
            </div>
          )}
          {redesigned ? (
            !data.part || reviewTab === 'files' ? (
              decisions
            ) : null
          ) : (
            <PullRequestHeadReviewSection strip={feedback} />
          )}
          <p
            className="pull-request-review__status pull-request-review__status--live"
            role="status"
            aria-live="polite"
          >
            {handoffStatus}
          </p>
          <Tabs
            id="pull-request-review-views"
            aria-label={`${wording.headingNoun} views`}
            items={tabs}
            activeKey={reviewTab}
            activation="automatic"
            onSelect={(key) => {
              const tab = tabs.find((item) => item.key === key);
              if (tab) selectTab(tab.key);
            }}
          />
          <div
            role="tabpanel"
            className="content-stack content-stack--sections"
            id={tabPanelElementId('pull-request-review-views', reviewTab)}
            aria-labelledby={tabElementId(
              'pull-request-review-views',
              reviewTab,
            )}
          >
            {loadSection &&
            (detail.error || (!detail.isPending && !matches)) ? (
              <div className="content-stack">
                <ErrorState
                  variant="compact"
                  title={
                    extra
                      ? `${wording.headingNoun} changed`
                      : 'Section unavailable'
                  }
                  description={
                    extra
                      ? 'Refresh to review the new revision.'
                      : (detail.data?.reason ?? 'Refresh to try again.')
                  }
                />
                <Button onClick={refresh}>Retry</Button>
              </div>
            ) : !sectionReady ? (
              <SkeletonBlock label="Reading review section" />
            ) : reviewTab === 'guide' ? (
              <PullRequestGuide target={target} headSha={data.headSha} />
            ) : reviewTab === 'head-review' ? (
              <PullRequestHeadReviewSection
                strip={feedback}
                empty={
                  <Empty variant="compact" label="Head review unavailable" />
                }
              />
            ) : (
              <>
                {(!redesigned || reviewTab === 'checks') && (
                  <PageSection
                    className="page-section--embedded"
                    headingAs="h3"
                    title="Status"
                    region
                    bodyClassName="content-stack"
                  >
                    <p
                      className="pull-request-review__mergeability"
                      data-mergeability={data.pullRequest.mergeability}
                    >
                      {MERGEABILITY_COPY[data.pullRequest.mergeability]}{' '}
                      <code>{data.pullRequest.targetBranch}</code>.
                    </p>
                    <PullRequestChecks
                      key={data.headSha}
                      source={
                        redesigned
                          ? { target, headSha: data.headSha }
                          : undefined
                      }
                      checks={data.checks}
                      siteName={siteName}
                      onAddToChat={activeChat ? addCheckToChat : undefined}
                      justAdded={justAdded}
                      sent={
                        sentChecks?.headSha === data.headSha
                          ? sentChecks
                          : undefined
                      }
                    />
                  </PageSection>
                )}
                {(!redesigned || reviewTab === 'review') &&
                data.pullRequest.body?.trim() ? (
                  <PageSection
                    className="page-section--embedded"
                    headingAs="h3"
                    title="Description"
                    region
                    bodyClassName="content-stack"
                  >
                    <div className="pull-request-review__body">
                      {data.pullRequest.body}
                    </div>
                  </PageSection>
                ) : null}
                {(!redesigned || reviewTab === 'files') && (
                  <PageSection
                    className="page-section--embedded"
                    headingAs="h3"
                    title="Changed files"
                    region
                    bodyClassName="content-stack"
                  >
                    {data.diff.state === 'available' ? (
                      <div
                        className="pull-request-review__diff"
                        style={{
                          height: Math.min(
                            480,
                            Math.max(
                              160,
                              data.diff.patch.trimEnd().split('\n').length *
                                22 +
                                32,
                            ),
                          ),
                        }}
                      >
                        {/* The review's changed files are a diff inside the pane, not
                  the pane: fenced from a host's head slots so the side
                  panel's head keeps the Diff pane's own counts and tools, and
                  this diff draws its own row. */}
                        <PaneHeadSlotsContext.Provider value={null}>
                          <LazyBoundary
                            load={loadDiff}
                            componentProps={{
                              diff: data.diff.patch,
                              observationKey: identity,
                              ...(data.reviewComments?.state === 'available'
                                ? {
                                    providerComments:
                                      data.reviewComments.comments,
                                  }
                                : {}),
                            }}
                            pending={
                              <SkeletonBlock label="Preparing changed files" />
                            }
                          />
                        </PaneHeadSlotsContext.Provider>
                      </div>
                    ) : (
                      <ErrorState
                        variant="compact"
                        title="Diff unavailable"
                        description={data.diff.reason}
                      />
                    )}
                    <UnplacedReviewComments
                      comments={data.reviewComments}
                      placed={placed}
                      siteName={siteName}
                    />
                  </PageSection>
                )}
                {(!redesigned || reviewTab === 'review') && (
                  <PageSection
                    className="page-section--embedded"
                    headingAs="h3"
                    title="Discussion"
                    region
                    bodyClassName="content-stack"
                  >
                    {data.discussionPartial && (
                      <p className="pull-request-review__muted">
                        Older comments on {siteName}
                      </p>
                    )}
                    <ol className="pull-request-review__discussion">
                      {data.discussion.map((item) => (
                        <li key={`${item.kind}:${item.id}`}>
                          <strong>{item.author}</strong>{' '}
                          <span className="pull-request-review__muted">
                            {item.state
                              ? (reviewDecisionChip(item.state)?.label ??
                                humanise(item.state))
                              : item.kind}
                          </span>
                          <div className="pull-request-review__body">
                            {item.body}
                          </div>
                        </li>
                      ))}
                    </ol>
                    <label className="pull-request-review__comment">
                      Comment
                      <textarea
                        className="editor-textarea"
                        value={body}
                        maxLength={16_384}
                        disabled={pending}
                        onChange={(event) => setBody(event.target.value)}
                      />
                    </label>
                    {!caps?.comment && (
                      <p className="pull-request-review__muted">
                        Comments are not permitted here.
                      </p>
                    )}
                    {!caps?.approve && (
                      <p className="pull-request-review__muted">
                        Approvals are not permitted here.
                      </p>
                    )}
                    {/* Post comment is the comment field's own submit. */}
                    <ResponsiveSurfaceActions className="pull-request-review__actions">
                      <Button
                        disabled={!writable || !caps?.comment || !body.trim()}
                        onClick={() =>
                          setIntent({
                            action: 'comment',
                            expectedHeadSha: data.headSha,
                            body,
                          })
                        }
                      >
                        Post comment
                      </Button>
                    </ResponsiveSurfaceActions>
                  </PageSection>
                )}
                {!redesigned && decisions}
              </>
            )}
          </div>
          {refused ? (
            <div ref={outcomeRef}>
              <ErrorState
                variant="compact"
                title="Change refused"
                description={outcome.reason}
                action={
                  <Button disabled={review.isFetching} onClick={refresh}>
                    Refresh review
                  </Button>
                }
              />
            </div>
          ) : (
            outcome && (
              <div
                ref={outcomeRef}
                className="pull-request-review__status"
                role="status"
              >
                {outcome.status === 'confirmed'
                  ? `Confirmed by ${outcome.actor}${outcome.headSha ? ` for ${outcome.headSha}` : ''}.`
                  : outcome.status === 'merged'
                    ? 'Merged.'
                    : outcome.status === 'queued-auto-merge'
                      ? 'Auto-merge enabled.'
                      : outcome.reason}
              </div>
            )
          )}
          {uncertain && (
            <Button
              disabled={
                review.isFetching ||
                !!review.error ||
                review.dataUpdatedAt <= uncertainReadAt ||
                (uncertain === 'comment' &&
                  summary?.part === 'checks' &&
                  (section !== 'conversation' ||
                    !matches ||
                    !!detail.error ||
                    detail.isFetching ||
                    detail.dataUpdatedAt <= uncertainReadAt ||
                    data.discussionPartial))
              }
              onClick={() => {
                setUncertain(null);
                setSentAt('');
                setOutcome(null);
              }}
            >
              Review again
            </Button>
          )}
        </>
      )}
      <ConfirmModal
        isOpen={!!intent}
        overlayClassName="pull-request-review-confirmation"
        details={
          intent && (
            <div className="pull-request-review__revision">
              <span>Review commit</span>
              <code>{intent.expectedHeadSha}</code>
            </div>
          )
        }
        title={
          intent?.action === 'merge'
            ? intent.autoMerge
              ? 'Enable auto-merge'
              : `Merge ${wording.noun}`
            : intent?.action === 'approve'
              ? `Approve ${wording.noun}`
              : 'Post review comment'
        }
        message={`${
          intent?.action === 'merge'
            ? intent.autoMerge
              ? 'Auto-merge'
              : 'Merge'
            : intent?.action === 'approve'
              ? 'Approve'
              : 'Comment on'
        } ${reference} at ${intent?.expectedHeadSha.slice(0, 7) ?? ''}${intent?.action === 'merge' ? ` with ${(MERGE_METHOD_LABEL[intent.method] ?? humanise(intent.method)).toLowerCase()}` : ''}, as the account signed in to ${siteName}?`}
        confirmLabel={
          intent?.action === 'merge'
            ? intent.autoMerge
              ? 'Enable auto-merge'
              : 'Merge'
            : intent?.action === 'approve'
              ? 'Approve'
              : 'Post comment'
        }
        onConfirm={() => void submit()}
        onCancel={() => {
          if (!pending) setIntent(null);
        }}
        pending={pending}
      />
      <DiscardModal />
    </section>
  );
}
