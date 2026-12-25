import { proposedChangeInstance } from '@kontourai/station-contracts/attention-request-instance';
import {
  useBulkRejectProposedChangesMutation,
  useProposedChangesQuery,
  useReviewEvidenceQuery,
  useSurveyFlowReviewsQuery,
} from '@kontourai/station-sdk';
import { useEffect, useMemo, useState } from 'react';
import {
  publishInboxDecision,
  useRecordInboxDecision,
} from '../../hooks/useRecordInboxDecision';
import { Button } from '../Button';
import { IconButton } from '../IconButton';
import { CheckGlyph, CloseGlyph, InfoGlyph } from '../icons/Glyph';
import { ConfirmModal } from '../modals/ConfirmModal';
import { SplitPaneLayout } from '../SplitPaneLayout';
import { ErrorState } from '../state';
import { IndependentReviewReceiptDetail } from './IndependentReviewReceiptDetail';
import { IndependentReviewRunModal } from './IndependentReviewRunModal';
import { CHANGE_WORDS, ProposedChangeDetail } from './ProposedChangeDetail';
import {
  type ProposedChangeDecision,
  useProposedChangeDecision,
} from './proposedChangeDecision';
import {
  isReviewEvidenceIncomplete,
  REVIEW_UNAVAILABLE_REASON_COPY,
  SURVEY_UNAVAILABLE_REASON_COPY,
} from './reviewEvidenceCopy';
import { SurveyFlowReviewDetail } from './SurveyFlowReviewDetail';
import './review-detail.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import {
  describeFailedAction,
  describeStationFailure,
} from '../../utils/stationFailure';

/** The exact changes a bulk confirmation was opened for. */
interface BulkIntent {
  ids: string[];
  /** How many of them the search was hiding. */
  hidden: number;
}

/** A write that did not answer with success. It may still have landed. */
interface UnconfirmedDecision {
  action: ProposedChangeDecision;
  ids: string[];
  label: string;
  error: unknown;
}

const PROPOSED_CHANGES_SECTION = 'Proposed changes';

/** Longer than a double press, shorter than anybody reads a change. */
const OPENED_PAUSE_MS = 700;

function changeCount(count: number) {
  return `${count} proposed change${count === 1 ? '' : 's'}`;
}

/** Namespaced so a survey ref or receipt id can never collide with a change id. */
const SURVEY_PREFIX = 'survey:';
const REVIEW_EVIDENCE_PREFIX = 'evidence:';

/** The surface name recorded on a decision made here. See `proposedChangeDecision`. */
const REVIEW_LAYOUT_SURFACE = 'review layout';

function reviewEvidenceItemId(receiptId: string): string {
  return `${REVIEW_EVIDENCE_PREFIX}${encodeURIComponent(receiptId)}`;
}

/**
 * Which item the URL names, if any. The three params are the three deep links
 * the retired `/review-queue` accepted, re-pointed at this layout by
 * `getLegacyPathRedirect` and emitted directly by the inbox and starter-work
 * producers.
 *
 * Returns the list item id, or `null` when the params name nothing. It never
 * falls back to a different item: a stale link renders the notice below rather
 * than opening someone else's change.
 */
function deepLinkSelection(search: string): string | null {
  const params = new URLSearchParams(search);
  const receiptId = params.get('receipt');
  if (receiptId) return reviewEvidenceItemId(receiptId);
  const changeId = params.get('change');
  if (changeId) return changeId;
  const reviewSessionRef = params.get('review');
  return reviewSessionRef ? `${SURVEY_PREFIX}${reviewSessionRef}` : null;
}

/**
 * #2065 (D4): Review is a layout kind a project places, backed by the Survey
 * review workbench. It is scoped to ONE project — the layout's owner — which
 * is the difference that matters against the global queue it replaces: a bulk
 * decision here applies to this project's pending changes, never to every
 * project's at once.
 *
 * The attention inbox carries the decision rows (proposed changes and paused
 * gates) and links in here for the detail a decision needs: the before/after
 * snapshots, and a gate session's candidate sets.
 */
export function ReviewLayout(props: ReviewLayoutProps) {
  // The host reuses this element across Projects. The key drops the previous
  // Project's confirmation, selection and failures.
  return <ProjectReview key={props.projectSlug} {...props} />;
}

const LINK_GONE = 'That review is no longer waiting.';

interface ReviewLayoutProps {
  projectSlug: string;
  projectName?: string;
  layoutSlug: string;
  config: Record<string, unknown>;
}

function ProjectReview({ projectSlug, projectName }: ReviewLayoutProps) {
  const [search, setSearch] = useState('');
  const [deepLink, setDeepLink] = useState(() =>
    deepLinkSelection(window.location.search),
  );
  const [selectedId, setSelectedId] = useState<string | null>(deepLink);
  /** The linked item while its absence would still be news to the person. */
  const [unseenLink, setUnseenLink] = useState(deepLink);
  const [bulkIntent, setBulkIntent] = useState<BulkIntent | null>(null);
  /**
   * The change Station opened after a decision. Its own buttons stand where
   * the last ones were, so for a moment they take no press: a double press
   * must not decide a change nobody has seen.
   */
  const [justOpened, setJustOpened] = useState<string | null>(null);
  useEffect(() => {
    if (justOpened === null) return;
    const settled = setTimeout(() => setJustOpened(null), OPENED_PAUSE_MS);
    return () => clearTimeout(settled);
  }, [justOpened]);
  const [unconfirmed, setUnconfirmed] = useState<UnconfirmedDecision | null>(
    null,
  );
  const [reviewRunOpen, setReviewRunOpen] = useState(false);
  useEffect(() => {
    const sync = () => {
      const target = deepLinkSelection(window.location.search);
      setDeepLink(target);
      // Back out of a dialog keeps the address, and the reader's own place.
      if (target && target !== deepLink) {
        setSelectedId(target);
        setUnseenLink(target);
      }
    };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, [deepLink]);

  const {
    data: allChanges = [],
    isLoading,
    isError: changesError,
    fetchStatus: changesFetchStatus,
    refetch: refetchChanges,
  } = useProposedChangesQuery({ status: ['pending'] });
  const {
    data: surveyFlowReviews,
    isLoading: surveyLoading,
    isError: surveyError,
  } = useSurveyFlowReviewsQuery();
  const {
    data: reviewEvidence,
    isLoading: reviewEvidenceLoading,
    isError: reviewEvidenceError,
  } = useReviewEvidenceQuery();

  // Every source Station has is a cross-project aggregate. This layout is
  // owned by one project, so each is narrowed to its owner here rather than
  // rendering another project's work under this project's name.
  const changes = useMemo(
    () => allChanges.filter((change) => change.projectId === projectSlug),
    [allChanges, projectSlug],
  );
  const surveyReviews = (surveyFlowReviews?.items ?? []).filter(
    (review) => review.projectSlug === projectSlug,
  );
  const unavailableSurveyProjects = (
    surveyFlowReviews?.unavailableProjects ?? []
  ).filter((project) => project.projectSlug === projectSlug);
  const reviewReceipts = (reviewEvidence?.receipts ?? []).filter(
    (receipt) => receipt.target.projectSlug === projectSlug,
  );
  const unavailableReviewProjects = (
    reviewEvidence?.unavailableProjects ?? []
  ).filter((project) => project.projectSlug === projectSlug);

  // A failed source must never read as an empty queue: `data = []` on error
  // would render "Nothing to review" — absence-as-success on the one surface
  // whose job is making pending decisions visible. Scoped per source so one
  // failing fetch does not paint the others as broken.
  const failedSources = [
    changesError ? 'proposed changes' : null,
    surveyError ? 'flow reviews' : null,
    reviewEvidenceError ? 'independent review evidence' : null,
  ].filter((source): source is string => source !== null);
  // A partial result is not a failed source — the source DID load — so it gets
  // its own copy naming the reason, because the remedy differs.
  const partialNotices = [
    !surveyError && unavailableSurveyProjects.length > 0
      ? `Flow reviews are unavailable for ${projectName ?? projectSlug} (${unavailableSurveyProjects.map((project) => SURVEY_UNAVAILABLE_REASON_COPY[project.reason]).join(', ')}).`
      : null,
    !reviewEvidenceError && unavailableReviewProjects.length > 0
      ? `Independent review evidence is unavailable for ${projectName ?? projectSlug} (${unavailableReviewProjects.map((project) => REVIEW_UNAVAILABLE_REASON_COPY[project.reason]).join(', ')}).`
      : null,
  ];
  const sourceNotices = [
    failedSources.length > 0
      ? `Couldn't load: ${failedSources.join(', ')}. Items may be pending that are not shown.`
      : null,
    ...partialNotices,
  ].filter((notice): notice is string => notice !== null);

  const recordDecision = useRecordInboxDecision();
  const changeDecision = useProposedChangeDecision(REVIEW_LAYOUT_SURFACE);
  const bulkRejectMutation = useBulkRejectProposedChangesMutation();

  const query = search.trim().toLowerCase();

  const items = useMemo(() => {
    const keepDeepLinked = (id: string) => id === deepLink;
    const matches = (fields: readonly string[]) =>
      !query || fields.join(' ').toLowerCase().includes(query);
    return [
      ...changes
        .filter(
          (change) =>
            keepDeepLinked(change.id) ||
            matches([change.path, change.sessionId, change.sourceRuntime]),
        )
        .map((change) => ({
          id: change.id,
          name: change.path,
          subtitle: `${CHANGE_WORDS[change.changeType]} by ${change.sourceRuntime}`,
          section: PROPOSED_CHANGES_SECTION,
        })),
      ...surveyReviews
        .filter(
          (review) =>
            keepDeepLinked(`${SURVEY_PREFIX}${review.reviewSessionRef}`) ||
            matches([review.sessionName, review.workflowSubjectRef]),
        )
        .map((review) => ({
          id: `${SURVEY_PREFIX}${review.reviewSessionRef}`,
          name: review.sessionName,
          subtitle: `${review.pendingDecisions} awaiting a decision · ${review.workflowSubjectRef}`,
          section: 'Flow reviews',
        })),
      ...reviewReceipts
        .filter(
          (receipt) =>
            keepDeepLinked(reviewEvidenceItemId(receipt.receiptId)) ||
            matches([
              receipt.receiptId,
              receipt.mode,
              ...receipt.findings.map((finding) => finding.summary),
            ]),
        )
        .map((receipt) => ({
          id: reviewEvidenceItemId(receipt.receiptId),
          // A count alone reads as a clean result when reviewers never finished.
          name: `${isReviewEvidenceIncomplete(receipt.executions) ? 'Unfinished review, ' : ''}${receipt.findings.length} independent finding${receipt.findings.length === 1 ? '' : 's'}`,
          subtitle: `${receipt.mode} · ${receipt.target.baseSha.slice(0, 8)}..${receipt.target.headSha.slice(0, 8)}`,
          section: 'Independent reviews',
        })),
    ];
  }, [changes, deepLink, query, reviewReceipts, surveyReviews]);

  const selectedChange = changes.find((change) => change.id === selectedId);
  const selectedSurveyReview = selectedId?.startsWith(SURVEY_PREFIX)
    ? surveyReviews.find(
        (review) => `${SURVEY_PREFIX}${review.reviewSessionRef}` === selectedId,
      )
    : undefined;
  const selectedReceipt = selectedId?.startsWith(REVIEW_EVIDENCE_PREFIX)
    ? reviewReceipts.find(
        (receipt) => reviewEvidenceItemId(receipt.receiptId) === selectedId,
      )
    : undefined;

  const loading = isLoading || surveyLoading || reviewEvidenceLoading;
  /**
   * Whether the deep-linked item is still in its SOURCE — the unfiltered
   * project-scoped lists, never the search-narrowed `items`. Keying the notice
   * on the narrowed list would make typing in the search box announce that a
   * still-pending change had been decided.
   *
   * Gated on the link's own source having been read: a failed fetch defaults
   * its list to `[]`, and a partial read omits this Project's items, so without
   * the gate this announced "no longer pending" for an item that is pending
   * and simply could not be read.
   */
  const deepLinkUnreadable = deepLink?.startsWith(SURVEY_PREFIX)
    ? surveyError || unavailableSurveyProjects.length > 0
    : deepLink?.startsWith(REVIEW_EVIDENCE_PREFIX)
      ? reviewEvidenceError || unavailableReviewProjects.length > 0
      : changesError;
  const hasDetail = Boolean(
    selectedChange || selectedSurveyReview || selectedReceipt,
  );
  // Once shown, an item that leaves is no news: the person saw it, or decided it.
  if (hasDetail && unseenLink !== null && selectedId === unseenLink)
    setUnseenLink(null);
  const deepLinkMissing =
    unseenLink !== null &&
    unseenLink === deepLink &&
    !loading &&
    !deepLinkUnreadable &&
    !hasDetail &&
    selectedId === deepLink;

  const nothingToReview =
    changes.length === 0 &&
    surveyReviews.length === 0 &&
    reviewReceipts.length === 0;
  // An empty list says it in its own row, unless some of it could not be read.
  const emptyRowSaysIt =
    deepLinkMissing && nothingToReview && sourceNotices.length === 0;

  const pendingIds = changes.map((change) => change.id);
  useDecisionSurface('proposed-change', pendingIds.length > 0);
  // Not idle also covers a read waiting for the connection to return.
  const changesRefreshing = changesFetchStatus !== 'idle';
  // A decision needs a settled, successful read: after any write the rows on
  // screen are out of date until the list has been read again.
  const decisionsDisabled =
    bulkRejectMutation.isPending ||
    changeDecision.pending ||
    changesRefreshing ||
    changesError;

  const pendingIdSet = new Set(pendingIds);
  const intendedIds = bulkIntent?.ids ?? [];
  let bulkBlocked: string | null = null;
  if (changesRefreshing)
    bulkBlocked = 'The pending changes are refreshing. Confirm once they load.';
  else if (changesError)
    bulkBlocked = "Couldn't refresh proposed changes. Cancel, then retry.";
  else if (
    intendedIds.length !== pendingIdSet.size ||
    !intendedIds.every((id) => pendingIdSet.has(id))
  )
    bulkBlocked = 'The pending changes are different now. Cancel to review.';
  const bulkMessage =
    `Apply this decision to ${changeCount(intendedIds.length)} pending in ${projectName ?? projectSlug}?` +
    (bulkIntent?.hidden
      ? ` This includes ${bulkIntent.hidden} hidden by your search.`
      : '');

  function describeUnconfirmed({ ids, label, error }: UnconfirmedDecision) {
    if (changesRefreshing || changesError)
      return `May still be pending: ${label}.`;
    const remaining = ids.filter((id) => pendingIdSet.has(id)).length;
    if (remaining === 0) return `No longer pending: ${label}.`;
    return describeFailedAction(
      `Still pending: ${remaining < ids.length ? `${remaining} of ` : ''}${label}.`,
      describeStationFailure(error, undefined, undefined, undefined, {
        kind: 'write',
      }),
    );
  }

  function watchDecision(
    request: Promise<unknown>,
    attempt: Omit<UnconfirmedDecision, 'error'>,
  ) {
    setUnconfirmed(null);
    request.catch((error: unknown) => {
      setUnconfirmed({ ...attempt, error });
      void refetchChanges();
    });
  }

  function decideSelected(action: ProposedChangeDecision) {
    if (!selectedChange || decisionsDisabled) return;
    const { id, path } = selectedChange;
    if (id === justOpened) return;
    const waiting = items
      .filter((item) => item.section === PROPOSED_CHANGES_SECTION)
      .map((item) => item.id);
    const others = waiting.filter((other) => other !== id);
    const next = waiting[waiting.indexOf(id) + 1] ?? others[0] ?? null;
    const request = changeDecision.decide(id, action);
    watchDecision(request, { action, ids: [id], label: path });
    publishInboxDecision(request, () => {
      // Only from the change that was decided: the reader may have moved on.
      setSelectedId((current) => (current === id ? next : current));
      setJustOpened(next);
    });
  }

  function openBulk() {
    const shown = items.filter(
      (item) => item.section === PROPOSED_CHANGES_SECTION,
    ).length;
    setBulkIntent({
      ids: pendingIds,
      hidden: pendingIds.length - shown,
    });
  }

  function confirmBulk() {
    if (!bulkIntent || bulkBlocked || decisionsDisabled) return;
    const { ids } = bulkIntent;
    const pending = new Map(
      ids.map((id) => [
        id,
        recordDecision(proposedChangeInstance(id), 'Rejected.'),
      ]),
    );
    const request = bulkRejectMutation.mutateAsync({
      ids,
      reason: `Bulk rejected from the ${projectSlug} review layout`,
    });
    publishInboxDecision(request, (results) => {
      for (const result of results) {
        if (result.status !== 'pending') pending.get(result.id)?.();
      }
      setSelectedId((id) => (id && ids.includes(id) ? null : id));
    });
    watchDecision(request, {
      action: 'reject',
      ids,
      label: changeCount(ids.length),
    });
    setBulkIntent(null);
  }

  return (
    <div className="pane-host review-layout">
      {/* Above the split pane: a phone's open detail covers the list. */}
      {changesError && changes.length > 0 && (
        <ErrorState
          variant="compact"
          title="Couldn't refresh proposed changes"
          description="Decisions are paused until this loads."
          onRetry={() => void refetchChanges()}
          retrying={changesRefreshing}
        />
      )}
      {unconfirmed && (
        <ErrorState
          variant="compact"
          title={
            unconfirmed.action === 'approve'
              ? 'Approval not confirmed'
              : 'Rejection not confirmed'
          }
          description={describeUnconfirmed(unconfirmed)}
        />
      )}
      <SplitPaneLayout
        label="review"
        title="Review"
        items={items}
        loading={loading}
        selectedId={loading || hasDetail ? selectedId : null}
        onSelect={setSelectedId}
        onDeselect={() => setSelectedId(null)}
        onSearch={(value) => {
          setSearch(value);
          setUnseenLink(null);
        }}
        // Drawn with the list itself, so nothing on the page moves for it.
        listIntro={
          deepLinkMissing && !emptyRowSaysIt ? (
            <div className="review-queue__gone" role="status">
              <InfoGlyph />
              <span>{LINK_GONE}</span>
              <IconButton
                aria-label="Close"
                onClick={(event) => {
                  event.currentTarget
                    .closest<HTMLElement>('.split-pane__list')
                    ?.focus();
                  setUnseenLink(null);
                }}
              >
                <CloseGlyph />
              </IconButton>
            </div>
          ) : undefined
        }
        searchValue={search}
        listFilteredEmptyNoun="review items"
        // The three sources are each independently empty; the collection as a
        // whole is empty only when ALL of them are, which is exactly when a
        // typed search should not be blamed for the empty list.
        collectionEmpty={nothingToReview}
        searchPlaceholder="Search reviews…"
        listEmptyTitle={
          sourceNotices.length > 0
            ? "Couldn't load some reviews"
            : emptyRowSaysIt
              ? LINK_GONE
              : 'Nothing to review'
        }
        listEmptyDescription={
          sourceNotices.length > 0
            ? sourceNotices.join(' ')
            : emptyRowSaysIt
              ? 'Nothing else to review.'
              : undefined
        }
        emptyIcon={<CheckGlyph />}
        emptyTitle="Select an item"
        emptyDescription="Decide a proposed change, read a paused gate review, or open a review result."
        headerActions={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setReviewRunOpen(true)}
          >
            Run independent review
          </Button>
        }
        sidebarActions={
          <>
            {sourceNotices.length > 0 ? (
              // Present with or without items: a partial failure while other
              // sections still render must not be invisible.
              <p className="review-queue__sources-error" role="alert">
                {sourceNotices.join(' ')}
              </p>
            ) : null}
            {changesError && changes.length === 0 ? (
              <Button
                size="sm"
                variant="ghost"
                pending={changesRefreshing}
                onClick={() => void refetchChanges()}
              >
                Retry proposed changes
              </Button>
            ) : null}
            {pendingIds.length > 0 ? (
              <Button
                size="sm"
                variant="danger"
                disabled={decisionsDisabled}
                pending={bulkRejectMutation.isPending}
                onClick={openBulk}
              >
                Reject all
              </Button>
            ) : null}
          </>
        }
      >
        {selectedChange && (
          <ProposedChangeDetail
            change={selectedChange}
            projectName={projectName}
            pending={decisionsDisabled || justOpened === selectedChange.id}
            focused={justOpened === selectedChange.id}
            onApprove={() => decideSelected('approve')}
            onReject={() => decideSelected('reject')}
          />
        )}
        {selectedSurveyReview && (
          <SurveyFlowReviewDetail
            review={selectedSurveyReview}
            projectName={projectName}
          />
        )}
        {selectedReceipt && (
          <IndependentReviewReceiptDetail
            receipt={selectedReceipt}
            projectName={projectName}
            focused={
              reviewEvidenceItemId(selectedReceipt.receiptId) === deepLink
            }
          />
        )}
      </SplitPaneLayout>

      <ConfirmModal
        isOpen={bulkIntent !== null}
        title="Reject pending changes"
        message={bulkMessage}
        confirmLabel="Reject all"
        confirmDisabled={bulkBlocked !== null || decisionsDisabled}
        error={bulkBlocked}
        variant="danger"
        onConfirm={confirmBulk}
        onCancel={() => setBulkIntent(null)}
      />
      <IndependentReviewRunModal
        isOpen={reviewRunOpen}
        onClose={() => setReviewRunOpen(false)}
        projectSlug={projectSlug}
        onCompleted={(receiptId) => {
          setReviewRunOpen(false);
          setSelectedId(reviewEvidenceItemId(receiptId));
        }}
      />
    </div>
  );
}
