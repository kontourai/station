import type { AttentionRequestReference } from '@kontourai/station-contracts/attention';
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
  type ExactRequestDecision,
  useExactRequestDecision,
} from './RequestInspectionDialog';
import { useAttentionDraft } from './useAttentionDraft';
import './ExactRequestInline.css';

type CapturedAuthority = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;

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
  reference,
  openHref,
  onOpen,
  onConfirmed,
  instanceKey,
}: {
  conversationRow?: boolean;
  reference: AttentionRequestReference;
  openHref?: string;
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
        reference={reference}
        openHref={openHref}
        onOpen={onOpen}
        onConfirmed={onConfirmed}
        instanceKey={instanceKey}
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
  onConfirmed,
  instanceKey,
}: {
  conversationRow: boolean;
  authority: CapturedAuthority;
  reference: AttentionRequestReference;
  openHref?: string;
  onOpen?: () => void;
  onConfirmed?: (decision: ExactRequestDecision) => void;
  instanceKey?: string;
}) {
  useDecisionSurface('exact-request-decision');
  const rowRef = useRef<HTMLDivElement>(null);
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
  useAttentionDraft(false, response.isPending);
  const reconcile = useBackgroundStatusReconciliation({
    active: response.isError && decision.current,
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
  const openLink = <InboxOpenChat href={openHref} onOpen={onOpen} />;
  let state: ReactNode;
  if (response.isError) {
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
  } else if (query.isLoading) {
    state = <SkeletonBlock label="Loading request" />;
  } else if (result && result.state !== 'open') {
    state = (
      <p className="exact-request__note" role="status">
        {result.message}
      </p>
    );
  } else if (result?.state === 'open') {
    if (result.requiresAnswers) {
      state = (
        <p className="exact-request__note">
          Respond to this request in the chat.
        </p>
      );
    } else if (!result.canRespond || !answer.answerAllowed) {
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
  return (
    <div
      className={`exact-request${conversationRow ? ' inbox-row__approval' : ''}`}
      data-testid="exact-request-inline"
      tabIndex={-1}
      ref={rowRef}
    >
      {response.isSuccess && authority.isCurrent() ? (
        <ExactRequestConfirmation
          decision={response.variables}
          openLink={openLink}
        />
      ) : openRequest ? (
        <ExactDecisionControls
          key={command}
          command={command}
          openLink={openLink}
          state={state}
          detail={openRequest}
          canShowDecision={!!canShowDecision}
          decision={decision}
          onDecision={(answer) => {
            rowRef.current?.focus({ preventScroll: true });
            decision.decide(answer);
          }}
        />
      ) : (
        <>
          {state}
          {openLink}
        </>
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
      {decision === 'accept' ? 'Allowed once.' : 'Denied.'} {openLink}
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
  onDecision: (answer: 'accept' | 'decline') => void;
}) {
  const commandRef = useRef<HTMLPreElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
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
  const body: InputRequestDecisionBody = {
    kind: 'decision',
    options: (detail.allowedDecisions ?? []).flatMap(
      (choice): InputRequestDecisionBody['options'] => {
        if (choice.decision === 'decline')
          return [{ ...DENY, label: choice.label }];
        if (choice.decision === 'accept' && command)
          return [{ ...ALLOW_ONCE, label: choice.label }];
        return [];
      },
    ),
  };
  return (
    <>
      {command ? (
        <pre
          className={`exact-request__command${expanded ? '' : ' exact-request__command--clamped'}`}
          id={commandId}
          ref={commandRef}
        >
          {command}
        </pre>
      ) : detail.body ? (
        <p className="exact-request__body">{detail.body}</p>
      ) : null}
      {state}
      <GuardianApprovalReason reason={detail.guardianReason} />
      {details && (
        <div className="exact-request__details" id={detailsId}>
          <p className="exact-request__meta">
            Asked by {engineDisplayLabel(detail.provider) ?? detail.provider} ·{' '}
            {new Date(detail.openedAt).toLocaleString([], {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </p>
        </div>
      )}
      <div className="exact-request__bar">
        <div className="exact-request__links">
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
          {openLink}
        </div>
        {canShowDecision && !state && (
          <div className="exact-request__actions">
            <DecisionActionRow
              body={body}
              busy={!decision.canDecide}
              inFlight={decision.response.isPending}
              chosen={
                decision.response.variables === 'decline' ? 'deny' : 'once'
              }
              allowOnceDisabled={!decision.canApprove || (clamped && !expanded)}
              onChoose={(choice) => {
                if (choice === 'deny') onDecision('decline');
                const shown = commandRef.current;
                if (
                  choice === 'once' &&
                  decision.canApprove &&
                  command &&
                  shown &&
                  (expanded || shown.scrollHeight <= shown.clientHeight)
                )
                  onDecision('accept');
              }}
            />
          </div>
        )}
      </div>
    </>
  );
}
