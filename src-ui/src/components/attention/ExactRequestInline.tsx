import type {
  AttentionRequestInspection,
  AttentionRequestReference,
} from '@kontourai/station-contracts/attention';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { InputRequestDecisionBody } from '@kontourai/station-contracts/input-request';
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { userFacingErrorMessage } from '../../utils/errorText';
import { Button } from '../Button';
import { DecisionActionRow } from '../chat/message-bubble/MessageContent';
import { useApprovalAnswering } from '../conversation/useApprovalAnswering';
import { ArrowDownGlyph } from '../icons/Glyph';
import {
  describeReadFailure,
  ErrorState,
  readFailureRetryable,
  SkeletonBlock,
} from '../state';
import { GuardianApprovalReason } from './GuardianApprovalReason';
import { InboxOpenChat } from './InboxOpenChat';
import {
  AutomationRequestMarker,
  type ExactDecisionChoice,
  type ExactRequestDecision,
  exactDecisionReceipt,
  useExactRequestDecision,
} from './RequestInspectionDialog';
import { useWaitsForOthers } from './requests-together';
import { useReadOnceGone, WhileAway } from './station-away';
import { useAttentionDraft } from './useAttentionDraft';
import './ExactRequestInline.css';

type CapturedAuthority = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;
type OpenInspection = Extract<AttentionRequestInspection, { state: 'open' }>;
type ApprovalAction = Parameters<
  Parameters<typeof DecisionActionRow>[0]['onChoose']
>[0];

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

const DENY = {
  id: 'deny',
  label: 'Deny',
  effect: 'deny',
  scope: 'once',
} as const;
const ALLOW_ONCE = {
  id: 'once',
  label: 'Allow once',
  effect: 'allow',
  scope: 'once',
} as const;

export function ExactRequestInline({
  conversationRow = false,
  resting = false,
  reference,
  openHref,
  chatLinked = false,
  asksQuestion = false,
  gone = false,
  onOpen,
  onConfirmed,
  instanceKey,
}: {
  conversationRow?: boolean;
  /** In sight, and takes no press: chats are being chosen around it. */
  resting?: boolean;
  reference: AttentionRequestReference;
  openHref?: string;
  /** The chat's name above it leads there already. */
  chatLinked?: boolean;
  /** Known before it is read: the answer is given in the chat. */
  asksQuestion?: boolean;
  /** Its list says that it no longer waits. */
  gone?: boolean;
  onOpen?: () => void;
  onConfirmed?: (decision: ExactRequestDecision) => void;
  instanceKey?: string;
}) {
  const authority = useHostRequestAuthorityScope();
  if (!authority?.isCurrent())
    return conversationRow ? null : (
      <p className="exact-request__note" role="status">
        Reconnect to this Station to answer this request.
      </p>
    );
  return (
    <>
      <AutomationRequestMarker
        threadId={reference.threadId}
        authority={authority}
      />
      <ExactRequestDecisionRow
        key={JSON.stringify([
          authority.authorityKey,
          reference.threadId,
          reference.requestId,
          reference.requestEventId,
        ])}
        authority={authority}
        conversationRow={conversationRow}
        resting={resting}
        reference={reference}
        openHref={openHref}
        chatLinked={chatLinked}
        asksQuestion={asksQuestion}
        gone={gone}
        onOpen={onOpen}
        onConfirmed={onConfirmed}
        instanceKey={instanceKey}
      />
    </>
  );
}

function ExactRequestDecisionRow({
  conversationRow,
  resting,
  authority,
  reference,
  openHref,
  chatLinked,
  asksQuestion,
  gone,
  onOpen,
  onConfirmed,
  instanceKey,
}: {
  conversationRow: boolean;
  resting: boolean;
  chatLinked: boolean;
  asksQuestion: boolean;
  gone: boolean;
  authority: CapturedAuthority;
  reference: AttentionRequestReference;
  openHref?: string;
  onOpen?: () => void;
  onConfirmed?: (decision: ExactRequestDecision) => void;
  instanceKey?: string;
}) {
  useDecisionSurface('exact-request-decision');
  const rowRef = useRef<HTMLDivElement>(null);
  // A conversation row folds to one fixed-height line; Review unfolds it.
  const [reviewing, setReviewing] = useState(false);
  const reviewId = useId();
  const answer = useApprovalAnswering(authority.apiBase);
  const decision = useExactRequestDecision(
    reference,
    authority,
    answer,
    !conversationRow,
    onConfirmed,
    instanceKey,
  );
  const { query, response, result } = decision;
  useReadOnceGone(gone, query.refetch);
  useAttentionDraft(false, response.isPending);
  const reconcile = useBackgroundStatusReconciliation({
    active: response.isError && !decision.elses && decision.current,
    resetKey: JSON.stringify([
      authority.authorityKey,
      reference.threadId,
      reference.requestId,
      reference.requestEventId,
    ]),
    check: decision.recheck,
    initialDelayMs: 1_500,
    intervalsMs: [2_500, 5_000],
  });
  const answersInChat = result
    ? result.state === 'open' && !!result.requiresAnswers
    : asksQuestion;
  const chatLink = (
    <InboxOpenChat
      href={openHref}
      onOpen={onOpen}
      asButton={answersInChat}
      label={answersInChat ? 'Answer in chat' : undefined}
    />
  );
  const waits = useWaitsForOthers(
    !conversationRow && (query.isLoading || decision.contentLoading),
  );
  // The room it had, kept while it is read again.
  const height = useRef<string>(undefined);
  const shown = result?.state === 'open' && !waits;
  useLayoutEffect(() => {
    // To the fraction, and as laid out: the bell may still be opening.
    if (shown && rowRef.current)
      height.current = getComputedStyle(rowRef.current).height;
  });
  let state: ReactNode;
  if (decision.elses) {
    state = (
      <ErrorState
        variant="compact"
        title="Not approved"
        description={decision.elses}
      />
    );
  } else if (response.isError) {
    state = (
      <ErrorState
        variant="compact"
        title="Couldn't confirm the decision"
        description={`${userFacingErrorMessage(response.error)} Check the chat before answering again.`}
        action={
          reconcile.exhausted ? (
            <Button
              size="sm"
              disabled={decision.checking}
              onClick={() => void decision.recheck()}
            >
              Check again
            </Button>
          ) : undefined
        }
      />
    );
  } else if (query.isError) {
    state = (
      <ErrorState
        variant="compact"
        title="Couldn't load this request"
        description={describeReadFailure(query.error)}
        onRetry={
          readFailureRetryable(query.error)
            ? () => void query.refetch()
            : undefined
        }
      />
    );
  } else if (result && result.state !== 'open') {
    state = (
      <p className="exact-request__note" role="status">
        {result.message}
      </p>
    );
  } else if (result?.state === 'open' && !answersInChat) {
    if (!result.canRespond || !answer.answerAllowed) {
      state = (
        <p className="exact-request__note">
          This chat can’t answer the request right now.
        </p>
      );
    } else if (decision.capacityReached || decision.attempted) {
      state = (
        <p className="exact-request__note" role="status">
          Check the decision's outcome in the chat.
        </p>
      );
    }
  }
  if (conversationRow && !result?.state) return null;
  const openRequest = result?.state === 'open' ? result : undefined;
  // Where the chat is the next step, the request says so and leads there.
  const openLink = chatLinked && !state ? null : chatLink;
  const evidence = conversationRow
    ? openRequest?.body
    : (decision.contentPreview ?? openRequest?.decisionBody);
  const command =
    typeof evidence === 'string' && evidence.trim() ? evidence : undefined;
  const canShowDecision =
    openRequest?.canRespond &&
    !!openRequest.allowedDecisions?.length &&
    !openRequest.requiresAnswers &&
    answer.answerAllowed;
  const confirmed = response.isSuccess && authority.isCurrent();
  const controls = confirmed ? (
    <ExactRequestConfirmation
      decision={response.variables.decision}
      openLink={openLink}
    />
  ) : answersInChat ? (
    <>
      {state}
      <GuardianApprovalReason reason={openRequest?.guardianReason} />
      <div className="exact-request__bar">
        <div className="exact-request__actions">{chatLink}</div>
      </div>
    </>
  ) : openRequest && !waits ? (
    <ExactDecisionControls
      key={command}
      command={command}
      openLink={openLink}
      state={state}
      detail={openRequest}
      canShowDecision={!!canShowDecision}
      decision={decision}
      choiceAllowed={answer.choiceAllowed}
      onDecision={(choice) => {
        rowRef.current?.focus({ preventScroll: true });
        decision.decide(choice);
      }}
    />
  ) : (query.isLoading || waits) && !conversationRow ? (
    // The same box and bar as the request, so its arrival moves nothing.
    <>
      <div className="exact-request__box">
        <SkeletonBlock count={1} label="Loading request" />
      </div>
      <div className="exact-request__bar">
        <div className="exact-request__links">{openLink}</div>
      </div>
    </>
  ) : (
    <>
      {state}
      {chatLink}
    </>
  );
  // On a conversation row the request is one line, whatever it holds: the
  // row keeps its height until the person chooses to Review it. A row with
  // nothing to decide here (read-only, no displayable request) shows nothing
  // but a receipt or a failure; the row itself opens the chat.
  const summary =
    conversationRow && openRequest && !confirmed && canShowDecision && command
      ? exactRequestSummary(openRequest)
      : undefined;
  if (
    conversationRow &&
    !summary &&
    !confirmed &&
    !response.isError &&
    !query.isError
  )
    return null;
  return (
    <div
      className={`exact-request${conversationRow ? ' exact-request--row inbox-row__approval' : ' exact-request--card'}`}
      data-testid="exact-request-inline"
      data-own-link={chatLinked || answersInChat ? undefined : ''}
      data-expanded={(summary && reviewing) || undefined}
      inert={resting}
      tabIndex={-1}
      ref={rowRef}
      style={
        query.isLoading && height.current
          ? { minBlockSize: height.current }
          : undefined
      }
    >
      {summary ? (
        <>
          <div className="exact-request__summary">
            <span className="exact-request__glyph" aria-hidden="true">
              !
            </span>
            <code className="exact-request__preview" title={summary}>
              {summary}
            </code>
            <button
              type="button"
              className="exact-request__review"
              aria-expanded={reviewing}
              aria-controls={reviewId}
              onClick={() => setReviewing((value) => !value)}
            >
              Review
              <ArrowDownGlyph className="exact-request__caret" />
            </button>
          </div>
          {reviewing ? (
            <div id={reviewId} className="exact-request__review-panel">
              {controls}
            </div>
          ) : null}
        </>
      ) : (
        controls
      )}
    </div>
  );
}

function ExactRequestConfirmation({
  decision,
  openLink,
}: {
  decision: ExactRequestDecision;
  openLink: ReactNode;
}) {
  return (
    <p className="exact-request__note" role="status">
      {exactDecisionReceipt(decision)} {openLink}
    </p>
  );
}

function ExactDecisionControls({
  command,
  openLink,
  state,
  detail,
  canShowDecision,
  decision,
  onDecision,
  choiceAllowed,
}: {
  command?: string;
  openLink: ReactNode;
  state: ReactNode;
  detail: Extract<
    NonNullable<ReturnType<typeof useExactRequestDecision>['result']>,
    { state: 'open' }
  >;
  canShowDecision: boolean;
  decision: ReturnType<typeof useExactRequestDecision>;
  onDecision: (choice: ExactDecisionChoice) => void;
  /** Whether this connection may send a choice (a session grant needs trust). */
  choiceAllowed: (choice: ExactDecisionChoice) => boolean;
}) {
  const commandRef = useRef<HTMLPreElement>(null);
  const [expanded, setExpanded] = useState(false);
  // Locked until the text was measured: never drawn as open before that.
  const [clamped, setClamped] = useState(command !== undefined);
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  const commandId = useId();
  useLayoutEffect(() => {
    const node = commandRef.current;
    if (!node || expanded) return;
    const measure = () => setClamped(node.scrollHeight > node.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded]);
  // Deny, Allow once and every session grant this viewer may send (chat-14,
  // `approvalDecisionLayout`): the grants sit in one "Allow for this session"
  // menu. Every allow waits until the whole request has been shown.
  const choices = (detail.allowedDecisions ?? []).filter(
    (choice): choice is ExactDecisionChoice =>
      choice.decision !== 'cancel' &&
      (choice.decision === 'decline' || choiceAllowed(choice)),
  );
  const body: InputRequestDecisionBody = {
    kind: 'decision',
    options: choices.flatMap((choice): InputRequestDecisionBody['options'] => {
      if (choice.decision === 'decline')
        return [{ ...DENY, label: choice.label }];
      if (!command) return [];
      if (choice.decision === 'accept')
        return [{ ...ALLOW_ONCE, label: choice.label }];
      return [
        {
          id: choice.id,
          label: choice.label,
          effect: 'allow',
          scope: 'session',
          ...(choice.sessionGrantScope
            ? { sessionGrantScope: choice.sessionGrantScope }
            : {}),
        },
      ];
    }),
  };
  const lockedReason = !decision.canApprove
    ? decision.contentUnavailable
      ? 'Open the chat to load the full request.'
      : 'Allow requires the full request.'
    : clamped && !expanded
      ? 'Show all first'
      : undefined;
  /** The published choice a row action stands for. */
  const choiceFor = (action: ApprovalAction) =>
    choices.find((choice) =>
      action === 'deny'
        ? choice.decision === 'decline'
        : action === 'once'
          ? choice.decision === 'accept'
          : choice.decision === 'acceptForSession' &&
            choice.sessionGrantScope ===
              (action === 'trust-all'
                ? 'all'
                : action === 'trust-rule'
                  ? 'rule'
                  : action === 'trust-server'
                    ? 'server'
                    : undefined),
    );
  return (
    <>
      {command ? (
        <div className="exact-request__box">
          <pre
            className={`exact-request__command${expanded ? '' : ' exact-request__command--clamped'}`}
            id={commandId}
            ref={commandRef}
          >
            {command}
          </pre>
        </div>
      ) : detail.body ? (
        <p className="exact-request__body">{detail.body}</p>
      ) : null}
      {state}
      <GuardianApprovalReason reason={detail.guardianReason} />
      {details && (
        <div className="exact-request__details" id={detailsId}>
          <p className="exact-request__meta">
            {/* An engine the person connected is named above, by its own name. */}
            {detail.provider === 'acp'
              ? 'Asked'
              : `Asked by ${engineDisplayLabel(detail.provider) ?? detail.provider} ·`}{' '}
            {new Date(detail.openedAt).toLocaleString([], {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </p>
        </div>
      )}
      <div className="exact-request__bar">
        <div className="exact-request__links">
          {openLink}
          <button
            className="exact-request__toggle"
            type="button"
            aria-expanded={details}
            aria-controls={detailsId}
            onClick={() => setDetails(!details)}
          >
            {details ? 'Hide details' : 'Details'}
          </button>
          {(clamped || expanded) && (
            <button
              className="exact-request__toggle"
              type="button"
              aria-controls={commandId}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? 'Show less' : 'Show all'}
            </button>
          )}
        </div>
        {canShowDecision && (!state || decision.elses) && (
          <WhileAway away={decision.away} className="exact-request__actions">
            <DecisionActionRow
              body={body}
              busy={!decision.canDecide}
              inFlight={decision.response.isPending}
              chosen={
                decision.response.variables?.decision === 'decline'
                  ? 'deny'
                  : 'once'
              }
              allowOnceDisabled={lockedReason !== undefined}
              allowLockedReason={lockedReason}
              allowDisabled={!!decision.elses}
              onChoose={(action) => {
                const choice = choiceFor(action);
                if (!choice) return;
                if (choice.decision === 'decline') return onDecision(choice);
                const shown = commandRef.current;
                if (
                  decision.canApprove &&
                  command &&
                  shown &&
                  (expanded || shown.scrollHeight <= shown.clientHeight)
                )
                  onDecision(choice);
              }}
            />
          </WhileAway>
        )}
        {/* Below the buttons, so its words never move them. */}
        {canShowDecision && !state && (
          <p className="exact-request__reason">{lockedReason}</p>
        )}
      </div>
    </>
  );
}
