import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import { runtimeEventContentForDisplay } from '@kontourai/station-contracts/runtime-event-content';
import { publishedApprovalDecisionBody } from '@kontourai/station-shared/input-request';
import { CLAUDE_WORKSPACE_RULES_TOOL } from '@kontourai/station-shared/tool-request-preview';
import {
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  type ApprovalAnswerReference,
  readApprovalAnswerState,
  subscribeApprovalAnswers,
} from '../../hooks/orchestration/answerRequest';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { useIsMobile } from '../../hooks/useIsMobile';
import { describeStationFailure } from '../../utils/stationFailure';
import { attentionWord } from '../../views/home/work-status';
import { AutomationChatMarker } from '../AutomationChatMarker';
import { Button } from '../Button';
import {
  useAutomationChatHeld,
  useOptionalConversationConnection,
} from '../conversation/ConversationConnectionContext';
import { Dialog } from '../Dialog';
import { ErrorState, SkeletonBlock } from '../state';
import { useApprovalSheet } from './ApprovalSheetContext';
import ClaudeFileQuestion, { type ClaudeFileArgs } from './ClaudeFileQuestion';
import {
  DecisionActionRow,
  DecisionButtons,
} from './message-bubble/MessageContent';
import {
  RequestSheet,
  RequestSheetTrigger,
  useRequestSheet,
} from './RequestSheet';
import type { ToolCallData } from './ToolCallDisplay';
import type { ApprovalContentGate } from './useApprovalContent';

export type ToolApprovalOutcome = 'answered' | 'already-settled';

export type ToolApprovalHandler = (
  action:
    | 'once'
    | 'trust'
    | 'trust-server'
    | 'trust-rule'
    | 'trust-all'
    | 'deny',
) => undefined | Promise<ToolApprovalOutcome | undefined>;

/**
 * #2316: a decision is not done until Station accepts it. While it is in
 * flight the buttons are disabled (a second click would answer a request the
 * first may already have settled). A confirmed refusal re-enables them; an
 * uncertain delivery stays disabled until inspection confirms the request.
 * After success they stay disabled until the durable
 * `request.resolved` settles the row and unmounts this control.
 */
type ApprovalPhase =
  | 'idle'
  | 'sending'
  | 'sent'
  | 'already-settled'
  | 'unconfirmed';

/**
 * The decision body a gate allows: the full body once the request is loaded
 * (or needed no loading), Deny alone until then. Declining needs no content.
 */
function gatedDecisionBody(
  gate: ApprovalContentGate | undefined,
  allowedDecisions: AllowedApprovalDecision[] | undefined,
) {
  return publishedApprovalDecisionBody(
    allowedDecisions,
    !gate || gate.allowable,
  );
}

/** Loading and failure of an approval's out-of-line content. */
function ApprovalContentStatus({ gate }: { gate?: ApprovalContentGate }) {
  const reason =
    useOptionalConversationConnection()?.record?.answeringDeniedReason;
  if (reason) return <p className="tool-call__approval-loading">{reason}</p>;
  if (!gate || gate.status === 'not-needed' || gate.status === 'ready')
    return null;
  if (gate.status === 'loading')
    return (
      <div className="tool-call__approval-loading">
        {/* Why there is no Allow yet; the skeleton is the wait itself. */}
        <p>Allow is offered once the full request has loaded.</p>
        <SkeletonBlock count={1} label="Loading the full request" />
      </div>
    );
  return (
    <ErrorState
      variant="compact"
      title="Couldn't load the full request"
      description="It cannot be allowed until it has loaded. You can still deny it."
      action={<Button onClick={gate.retry}>Retry</Button>}
    />
  );
}

/** The decision lifecycle above, shared by the inline buttons and the sheet. */
function useApprovalDecision(
  onApprove: ToolApprovalHandler,
  onCheck?: () => Promise<'pending' | 'already-settled'>,
  reference?: ApprovalAnswerReference,
) {
  const target = useOptionalConversationConnection();
  const denied = Boolean(
    target?.record?.readOnly || target?.record?.answeringDeniedReason,
  );
  reference = reference
    ? { ...reference, authorityKey: target?.requestScope?.authorityKey }
    : undefined;
  const admission = useRef(false);
  const checkingRef = useRef(false);
  const [checking, setChecking] = useState(false);
  const [localPhase, setPhase] = useState<ApprovalPhase>('idle');
  const shared = useSyncExternalStore(subscribeApprovalAnswers, () =>
    reference ? readApprovalAnswerState(reference) : null,
  );
  const phase = shared?.phase ?? localPhase;
  const previousShared = useRef(shared);
  useEffect(() => {
    const recovered =
      (previousShared.current?.phase === 'unconfirmed' ||
        previousShared.current?.phase === 'sent') &&
      shared === null;
    previousShared.current = shared;
    if (
      shared?.phase === 'already-settled' &&
      localPhase !== 'already-settled'
    ) {
      admission.current = true;
      setPhase('already-settled');
      setFailure(null);
      setChosen(undefined);
    } else if (
      recovered &&
      (localPhase === 'unconfirmed' || localPhase === 'sent')
    ) {
      admission.current = false;
      setPhase('idle');
      setFailure(null);
      setChosen(undefined);
    }
  }, [shared, localPhase]);

  const [localFailure, setFailure] = useState<{
    summary: string;
    detail?: string;
  } | null>(null);
  const [localChosen, setChosen] = useState<
    'once' | 'trust' | 'trust-server' | 'trust-rule' | 'trust-all' | 'deny'
  >();
  const chosen = shared
    ? shared.decision === 'decline'
      ? 'deny'
      : shared.decision === 'acceptForSession'
        ? shared.sessionGrantScope === 'server'
          ? 'trust-server'
          : shared.sessionGrantScope === 'rule'
            ? 'trust-rule'
            : shared.sessionGrantScope === 'all'
              ? 'trust-all'
              : 'trust'
        : 'once'
    : localChosen;
  const failure =
    localFailure ??
    (shared?.phase === 'unconfirmed'
      ? {
          summary:
            'Station has not confirmed this decision. Check its status before trying again.',
        }
      : null);
  const decide = (
    action:
      | 'once'
      | 'trust'
      | 'trust-server'
      | 'trust-rule'
      | 'trust-all'
      | 'deny',
  ) => {
    if (denied || phase !== 'idle' || admission.current) return;
    admission.current = true;
    setChosen(action);
    setPhase('sending');
    setFailure(null);
    // The handler is called in the click, and the buttons are disabled before
    // it returns, so a second click cannot race it. The request itself may
    // leave a tick later: the answer path is loaded on demand
    // (`useToolApproval`). Only the outcome is awaited here.
    let sent: ReturnType<ToolApprovalHandler>;
    try {
      sent = onApprove(action);
    } catch (error) {
      sent = Promise.reject(error);
    }
    Promise.resolve(sent).then(
      (outcome) =>
        setPhase(outcome === 'already-settled' ? 'already-settled' : 'sent'),
      async (error: unknown) => {
        const unconfirmed =
          error instanceof Error &&
          'code' in error &&
          error.code === 'approval_delivery_unconfirmed';
        setPhase(unconfirmed ? 'unconfirmed' : 'idle');
        admission.current = unconfirmed;
        const translated = describeStationFailure(error, target?.station);
        if (
          unconfirmed &&
          reference &&
          readApprovalAnswerState(reference)?.phase !== 'unconfirmed'
        )
          return;
        setFailure({
          summary: translated.body,
        });
      },
    );
  };
  const runCheck = async (manual: boolean): Promise<'settled' | 'pending'> => {
    if (!onCheck || checkingRef.current) return 'pending';
    checkingRef.current = true;
    if (manual) setChecking(true);
    try {
      const outcome = await onCheck();
      setPhase(outcome === 'pending' ? 'idle' : 'already-settled');
      admission.current = outcome !== 'pending';
      setFailure(null);
      return 'settled';
    } catch (error) {
      if (manual) {
        setFailure({
          summary: describeStationFailure(error, target?.station).body,
        });
      }
      return 'pending';
    } finally {
      checkingRef.current = false;
      if (manual) setChecking(false);
    }
  };
  const backgroundCheck = useBackgroundStatusReconciliation({
    active: Boolean(onCheck) && (phase === 'sent' || phase === 'unconfirmed'),
    resetKey: `${reference?.apiBase ?? ''}:${reference?.authorityKey ?? ''}:${reference?.threadId ?? ''}:${reference?.requestId ?? ''}:${reference?.requestEventId ?? ''}:${phase}`,
    initialDelayMs: phase === 'unconfirmed' ? 2_000 : 2_500,
    intervalsMs: [2_000, 4_000, 8_000],
    check: () => runCheck(false),
  });
  const check = onCheck
    ? async () => {
        await runCheck(true);
      }
    : undefined;
  return {
    phase,
    failure,
    decide,
    chosen,
    checking,
    check,
    showSentCheck: phase === 'sent' && backgroundCheck.exhausted,
    busy: denied || phase !== 'idle',
  };
}

function ApprovalDecisionStatus({
  phase,
  failure,
  check,
  checking,
  showSentCheck,
}: {
  phase: ApprovalPhase;
  failure: { summary: string; detail?: string } | null;
  check?: () => Promise<void>;
  checking?: boolean;
  showSentCheck?: boolean;
}) {
  // The chosen button already reads "Allowing…" / "Denying…" while a
  // decision is in flight, so no sentence or extra row interrupts the normal
  // happy path. Accepted decisions reconcile quietly in the background and
  // offer Check status only if background checks exhaust without settling.
  return (
    <>
      {phase === 'sent' && showSentCheck && check && (
        <p className="tool-call__approve-status">
          <Button pending={checking} onClick={() => void check()}>
            Check status
          </Button>
        </p>
      )}
      {phase === 'already-settled' && (
        <p className="tool-call__approve-status" role="status">
          Already answered.
        </p>
      )}
      {failure && (
        <div className="tool-call__approve-error">
          <ErrorState
            variant="compact"
            title={
              phase === 'unconfirmed'
                ? 'Delivery is not confirmed.'
                : phase === 'sent'
                  ? 'Current status is not confirmed.'
                  : 'Your decision was not delivered.'
            }
            description={failure.summary}
            action={
              phase === 'unconfirmed' && check ? (
                <Button pending={checking} onClick={() => void check()}>
                  Check status
                </Button>
              ) : undefined
            }
          />
          {failure.detail && (
            <details>
              <summary>Details</summary>
              <p>{failure.detail}</p>
            </details>
          )}
        </div>
      )}
    </>
  );
}

interface ToolApprovalControlProps {
  onApprove: ToolApprovalHandler;
  /** Allow is offered only once `contentGate.allowable` (see useApprovalContent). */
  contentGate?: ApprovalContentGate;
  allowedDecisions?: AllowedApprovalDecision[];
  reference?: ApprovalAnswerReference;
  onCheck?: () => Promise<'pending' | 'already-settled'>;
}

export default function ToolApprovalControls({
  summary,
  details,
  request,
  toolCall,
  ...props
}: ToolApprovalControlProps & {
  summary: ReactNode;
  details: ReactNode;
  request: { requestId: string; threadId?: string; requestEventId?: string };
  toolCall: ToolCallData;
}) {
  const isMobile = useIsMobile();
  const approvalSheet = useApprovalSheet();
  const reference =
    approvalSheet?.apiBase !== undefined &&
    request.threadId &&
    request.requestEventId
      ? {
          apiBase: approvalSheet.apiBase,
          threadId: request.threadId,
          requestId: request.requestId,
          requestEventId: request.requestEventId,
        }
      : undefined;
  const check = approvalSheet ? () => approvalSheet.check(request) : undefined;
  // #5869: a held chat's approval says so where it is answered.
  const automationChatHeld = useAutomationChatHeld();
  const marker = <AutomationChatMarker held={automationChatHeld} />;
  // #6861: too much to judge inside a transcript row, so desktop opens it in
  // a dialog of its own, as a phone does in the sheet.
  const inDialog = toolCall.toolName === CLAUDE_WORKSPACE_RULES_TOOL;
  const fileArgs = inDialog
    ? ((props.contentGate?.args ??
        runtimeEventContentForDisplay(toolCall.args ?? toolCall.input) ??
        {}) as ClaudeFileArgs)
    : undefined;
  if (fileArgs)
    details = (
      <ClaudeFileQuestion
        args={fileArgs}
        allowedDecisions={props.allowedDecisions}
      />
    );
  if (!props.allowedDecisions && props.contentGate?.status === 'not-needed')
    return request.threadId ? (
      <a href={`/?chat=${encodeURIComponent(request.threadId)}&dock=open`}>
        Open
      </a>
    ) : null;
  if (approvalSheet?.insideSheet)
    return (
      <ToolApprovalSheet
        {...props}
        reference={reference}
        onCheck={check}
        summary={summary}
        details={null}
        openGrouped={() => false}
        grouped
        // The sheet shows the automation marker once, above its rows.
        marker={inDialog ? details : null}
      />
    );
  const review = approvalSheet?.review;
  if (
    review &&
    !inDialog &&
    request.requestEventId &&
    !review.requiresIndividualApproval(toolCall)
  ) {
    const first = review.first;
    if (
      first?.requestId !== request.requestId ||
      first.threadId !== request.threadId ||
      first.requestEventId !== request.requestEventId
    )
      return <span hidden data-approval-controls="omitted" />;
    return (
      <div className="approval-review-card">
        {marker}
        {review.approvalCount > 1 && (
          <Button
            size="sm"
            variant="ghost"
            tone="link"
            aria-haspopup="dialog"
            onClick={() => approvalSheet.show(request)}
          >
            {`1 of ${review.approvalCount} · Review all`}
          </Button>
        )}
        <ToolApprovalButtons {...props} reference={reference} onCheck={check} />
      </div>
    );
  }
  return (
    <>
      {marker}
      {isMobile || inDialog ? (
        <ToolApprovalSheet
          {...props}
          reference={reference}
          onCheck={check}
          summary={summary}
          details={details}
          marker={marker}
          dialogTitle={inDialog ? 'Let this file skip approvals?' : undefined}
          reviewName={fileArgs?.name ?? 'file'}
          mobile={isMobile}
          openGrouped={() => approvalSheet?.show(request) ?? false}
        />
      ) : (
        <ToolApprovalButtons {...props} reference={reference} onCheck={check} />
      )}
    </>
  );
}

function ToolApprovalSheet({
  allowedDecisions,
  contentGate,
  reference,
  onApprove,
  onCheck,
  summary,
  details,
  openGrouped,
  grouped = false,
  marker,
  dialogTitle,
  reviewName,
  mobile = true,
}: ToolApprovalControlProps & {
  summary: ReactNode;
  details: ReactNode;
  openGrouped: () => boolean;
  grouped?: boolean;
  /** #5869: shown inside the sheet too, where a phone answers it. */
  marker?: ReactNode;
  /** A request with a question of its own, named by this title. */
  dialogTitle?: string;
  /** What its Review button names. */
  reviewName?: string;
  mobile?: boolean;
}) {
  const {
    phase,
    failure,
    decide,
    chosen,
    busy,
    check,
    checking,
    showSentCheck,
  } = useApprovalDecision(onApprove, onCheck, reference);
  const sheet = useRequestSheet(true);
  // Accepted but not yet settled reads as in progress, not as a frozen
  // sheet: the row stays until the durable `request.resolved` removes it.
  const inFlight = phase === 'sending' || phase === 'sent';
  const status = (
    <ApprovalDecisionStatus
      phase={phase}
      failure={failure}
      check={check}
      checking={checking}
      showSentCheck={showSentCheck}
    />
  );
  const actions = (
    <DecisionActionRow
      body={gatedDecisionBody(contentGate, allowedDecisions)}
      busy={busy}
      inFlight={inFlight}
      chosen={chosen}
      onChoose={decide}
    />
  );
  if (grouped)
    return (
      <>
        {marker}
        <ApprovalContentStatus gate={contentGate} />
        {actions}
        {status}
      </>
    );
  const body = (
    <>
      {marker}
      {details ?? <p className="request-sheet__status">{summary}</p>}
      <ApprovalContentStatus gate={contentGate} />
      {status}
    </>
  );
  return (
    <>
      <RequestSheetTrigger
        ref={sheet.triggerRef}
        onClick={() => {
          if (!openGrouped()) sheet.show();
        }}
        compact
        label={dialogTitle && `Review ${reviewName}`}
      />
      {!sheet.open && status}
      {sheet.open &&
        (mobile ? (
          <RequestSheet
            title={dialogTitle ?? attentionWord('approval')}
            subtitle={dialogTitle ? undefined : summary}
            onDismiss={sheet.dismiss}
            returnFocusTarget={sheet.triggerRef.current}
            actions={actions}
          >
            {body}
          </RequestSheet>
        ) : (
          <Dialog
            open
            title={dialogTitle}
            onClose={sheet.dismiss}
            closeLabel="Close and answer later"
            returnFocusTarget={sheet.triggerRef.current}
            footer={actions}
          >
            {body}
          </Dialog>
        ))}
    </>
  );
}

function ToolApprovalButtons({
  allowedDecisions,
  reference,
  onCheck,
  onApprove,
  contentGate,
}: ToolApprovalControlProps) {
  const {
    phase,
    failure,
    decide,
    chosen,
    check,
    checking,
    showSentCheck,
    busy,
  } = useApprovalDecision(onApprove, onCheck, reference);
  // #2915/#2916: undefined where no session grant is offered.
  // #3390: the options come from the approval's decision body. #2316: the
  // session option's label is the same words as the toast and the inbox
  // card for the same grant, and names the REQUEST's tool, never the row's
  // `toolName`, which can be an ACP title — a whole command line.
  return (
    <>
      <ApprovalContentStatus gate={contentGate} />
      <DecisionButtons
        body={gatedDecisionBody(contentGate, allowedDecisions)}
        busy={busy}
        inFlight={phase === 'sending' || phase === 'sent'}
        chosen={chosen}
        onChoose={decide}
      />
      <ApprovalDecisionStatus
        phase={phase}
        failure={failure}
        check={check}
        checking={checking}
        showSentCheck={showSentCheck}
      />
    </>
  );
}
