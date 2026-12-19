import type {
  AttentionRequestInspection,
  AttentionRequestReference,
} from '@kontourai/station-contracts/attention';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { type ReactNode, useId, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { userFacingErrorMessage } from '../../utils/errorText';
import { Button } from '../Button';
import { useApprovalAnswering } from '../conversation/useApprovalAnswering';
import { ArrowDownGlyph } from '../icons/Glyph';
import { describeReadFailure, ErrorState, SkeletonBlock } from '../state';
import { GuardianApprovalReason } from './GuardianApprovalReason';
import {
  AutomationRequestMarker,
  ExactDecisionActions,
  useExactRequestDecision,
} from './RequestInspectionDialog';
import { useAttentionDraft } from './useAttentionDraft';
import './ExactRequestInline.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';

type CapturedAuthority = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;
type OpenInspection = Extract<AttentionRequestInspection, { state: 'open' }>;

/**
 * One line that names the request whatever its size: the tool, the first
 * line of its content, and how many more lines the content has
 * ("Shell · node - <<'EOF'  (+23 lines)"). Reads the host's `preview` when it
 * sends one, else the body.
 */
function exactRequestSummary(result: OpenInspection): string | undefined {
  const tool = result.toolName?.trim();
  const source = result.preview?.trim() ? result.preview : result.body;
  const lines = (source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const first = lines.findIndex((line) => line.trim() !== '');
  let last = lines.length - 1;
  while (last > first && lines[last]?.trim() === '') last -= 1;
  const head = first < 0 ? '' : (lines[first] ?? '').trim();
  const more = first < 0 ? 0 : last - first;
  const text =
    more > 0 ? `${head}  (+${more} line${more === 1 ? '' : 's'})` : head;
  if (tool && text) return `${tool} · ${text}`;
  return tool || text || undefined;
}

/**
 * An approval answered from the inbox row itself. On a conversation row it is
 * one fixed-height line (the request's summary and Review); Review unfolds the
 * body, the full request and the decisions. Elsewhere the decisions sit on the
 * row and the full request is one "Details" away, inline. A decision acts in
 * place: the row stays where it is and offers the way to the chat.
 *
 * It answers through `useExactRequestDecision`, the SAME guarded path the
 * inspection dialog uses — never the generic notification action — so a
 * decision from the tray is still bound to the exact request version this
 * row read, sent at most once, and refused while an earlier attempt is
 * unconfirmed. Every state that is not "open and answerable here" says why,
 * on this row, with the way forward.
 */
export function ExactRequestInline({
  conversationRow = false,
  reference,
  openHref,
  onOpen,
  quiet,
  open,
}: {
  conversationRow?: boolean;
  reference: AttentionRequestReference;
  openHref?: string;
  /** Runs before following `openHref` (the tray closes itself). */
  onOpen?: () => void;
  /** The row's quiet controls (snooze, dismiss), at the bar's left edge. */
  quiet?: ReactNode;
  /** The row's way out (open the chat), just before the decision. */
  open?: ReactNode;
}) {
  const authority = useHostRequestAuthorityScope();
  if (!authority?.isCurrent())
    return conversationRow ? null : (
      <div className="exact-request">
        <p className="exact-request__note" role="status">
          Reconnect to this Station to answer this request.
        </p>
        <div className="exact-request__bar">
          {quiet}
          <div className="exact-request__actions">{open}</div>
        </div>
      </div>
    );
  // A new authority is a new inspection: remount rather than carry a read or
  // an attempt across it.
  return (
    <>
      <AutomationRequestMarker
        threadId={reference.threadId}
        authority={authority}
      />
      <ExactRequestDecisionRow
        // A new authority or a new exact request is a new inspection: remount
        // rather than carry a read or an attempt latch across it.
        key={`${authority.authorityKey}|${reference.threadId}|${reference.requestId}|${reference.requestEventId}`}
        authority={authority}
        conversationRow={conversationRow}
        reference={reference}
        openHref={openHref}
        onOpen={onOpen}
        quiet={quiet}
        open={open}
      />
    </>
  );
}

function ExactRequestDecisionRow({
  conversationRow,
  authority,
  reference,
  openHref,
  onOpen,
  quiet,
  open,
}: {
  conversationRow: boolean;
  authority: CapturedAuthority;
  reference: AttentionRequestReference;
  openHref?: string;
  onOpen?: () => void;
  quiet?: ReactNode;
  open?: ReactNode;
}) {
  // Registered for as long as the row is mounted, folded or not: the
  // decisions are one tap away (over-suspending is the safe side).
  useDecisionSurface('exact-request-decision');
  const answer = useApprovalAnswering(authority.apiBase);
  const decision = useExactRequestDecision(reference, authority, answer);
  // A decision acts in place: the row stays, says it was sent and offers
  // the chat ("Open chat") rather than navigating there itself.
  const { query, response, result } = decision;
  useAttentionDraft(false, response.isPending);
  const responseReconcile = useBackgroundStatusReconciliation({
    active: response.isError && decision.current,
    resetKey: `${authority.authorityKey}:${reference.threadId}:${reference.requestId}:${reference.requestEventId}`,
    check: decision.recheck,
    initialDelayMs: 1_500,
    intervalsMs: [2_500, 5_000],
  });
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const reviewId = useId();
  const openLink = openHref ? (
    <a className="exact-request__link" href={openHref} onClick={onOpen}>
      {result?.state === 'open' && result.allowedDecisions === undefined
        ? 'Open'
        : 'Open chat'}
    </a>
  ) : null;

  let note: ReactNode = null;
  let failure: ReactNode = null;
  if (query.isError) {
    failure = (
      <ErrorState
        variant="compact"
        title="Couldn't load this request"
        description={describeReadFailure(query.error)}
        action={
          <Button size="sm" onClick={() => void query.refetch()}>
            Retry
          </Button>
        }
      />
    );
  } else if (response.isSuccess) {
    note = <>Decision sent. {openLink}</>;
  } else if (response.isError) {
    failure = (
      <ErrorState
        variant="compact"
        title="Couldn't confirm the decision"
        description={`${userFacingErrorMessage(response.error)} It may have gone through; check the chat first.`}
        action={
          <>
            {responseReconcile.exhausted ? (
              <Button
                size="sm"
                disabled={decision.checking}
                onClick={() => void decision.recheck()}
              >
                Check again
              </Button>
            ) : null}
            {openLink}
          </>
        }
      />
    );
  } else if (result && result.state !== 'open') {
    note = (
      <>
        {result.message} {openLink}
      </>
    );
  } else if (result?.state === 'open') {
    if (result.requiresAnswers)
      note = <>Answer the agent's questions in the chat. {openLink}</>;
    else if (!result.canRespond)
      note = <>This chat can’t answer the request right now. {openLink}</>;
    else if (decision.capacityReached)
      note = (
        <>
          Too many decisions are still unconfirmed. Check them in their chats
          first. {openLink}
        </>
      );
    else if (decision.attempted)
      note = (
        <>
          A decision was already tried. Check its outcome in the chat.{' '}
          {openLink}
        </>
      );
  }

  const approvalContent = decision.contentPreview ? (
    <section
      className="request-inspection-full-content"
      aria-label="Full request content"
    >
      <pre>{decision.contentPreview}</pre>
    </section>
  ) : result?.state === 'open' &&
    result.approvalContentDigest &&
    !decision.canApprove ? (
    <p className="exact-request__note" role="status">
      {decision.contentUnavailable
        ? 'Open the chat to load the full request.'
        : 'Loading the full request…'}
    </p>
  ) : null;
  const loading = query.isLoading;
  if (result?.state === 'open' && result.allowedDecisions === undefined)
    return openLink;
  const actions = (
    <div className="exact-request__actions">
      {open}
      <ExactDecisionActions decision={decision} answer={answer} size="sm" />
    </div>
  );
  if (conversationRow) {
    const sent = response.isSuccess;
    if (
      !sent &&
      (result?.state !== 'open' ||
        !result.canRespond ||
        result.requiresAnswers ||
        !decision.current ||
        !answer.answerAllowed ||
        query.isError)
    )
      return null;
    const summary =
      result?.state === 'open' ? exactRequestSummary(result) : undefined;
    if (!summary && !sent) return null;
    return (
      <div
        className="exact-request exact-request--row inbox-row__approval"
        data-expanded={expanded || undefined}
      >
        <div className="exact-request__summary">
          <span className="exact-request__glyph" aria-hidden="true">
            !
          </span>
          <code className="exact-request__preview" title={summary}>
            {summary ?? 'Decision sent.'}
          </code>
          <button
            type="button"
            className="exact-request__review"
            aria-expanded={expanded}
            aria-controls={reviewId}
            onClick={() => setExpanded((value) => !value)}
          >
            Review
            <ArrowDownGlyph className="exact-request__caret" />
          </button>
        </div>
        {expanded ? (
          <div id={reviewId} className="exact-request__review-panel">
            {result?.state === 'open' && result.body?.trim() ? (
              <p className="exact-request__body">{result.body}</p>
            ) : null}
            {approvalContent}
            {failure ??
              (note ? (
                <p className="exact-request__note" role="status">
                  {note}
                </p>
              ) : (
                actions
              ))}
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div className="exact-request" data-testid="exact-request-inline">
      {result?.state === 'open' && (
        <GuardianApprovalReason reason={result.guardianReason} />
      )}
      {expanded && (
        <div id={detailsId} className="exact-request__details">
          {result?.state === 'open' ? (
            <>
              {result.body ? (
                <p className="exact-request__body">{result.body}</p>
              ) : null}
              <p className="exact-request__meta">
                Asked by{' '}
                {engineDisplayLabel(result.provider) ?? result.provider} ·{' '}
                {new Date(result.openedAt).toLocaleString([], {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </p>
            </>
          ) : loading ? (
            <SkeletonBlock label="Loading request" />
          ) : (
            <p className="exact-request__body">
              No request details are available.
            </p>
          )}
        </div>
      )}
      {approvalContent}
      {failure}
      {note ? (
        <p className="exact-request__note" role="status">
          {note}
        </p>
      ) : null}
      <div className="exact-request__bar">
        {quiet}
        <button
          type="button"
          className="exact-request__toggle"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Hide details' : 'Details'}
        </button>
        {actions}
      </div>
    </div>
  );
}
