import { flowRunDisplayIdentity } from '@kontourai/station-contracts';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  type OrchestrationSessionSummary,
  useAgentsQuery,
  useOrchestrationCommandReceiptsQuery,
} from '@kontourai/station-sdk';
import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { navigationStore } from '../../contexts/navigation-store';
import { openChatsStore } from '../../contexts/open-chats-store';
import {
  getStreamConnectionState,
  subscribeStreamConnectionState,
} from '../../hooks/orchestration/streamConnectionState';
import type { OrchestrationEvent } from '../../hooks/orchestration/types';
import type { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport';
import { useMutableSessionDetailState } from '../../hooks/useMutableSessionDetailState';
import { requestTaskShaping } from '../../lib/task-shaping';
import {
  clientOriginDetail,
  clientOriginSummary,
  clientOriginSurfaceLabel,
} from '../../utils/clientOrigin';
import { modelIdentityLabel } from '../../utils/modelCapabilities';
import { relativeTime } from '../../utils/relativeTime';
import {
  builderRunIdentityLabel,
  builderRunMatchLabel,
  humanizeId,
  linkedFlowStateLabel,
  sessionProjectLabel,
  sidecarWriteProvenance,
} from '../../utils/sessionDisplay';
import { toolNameWords } from '../../utils/tool-name-phrases';
import { Button } from '../Button';
import { DelegationLauncher } from '../chat-dock/DelegationLauncher';
import { ConversationBody } from '../conversation/ConversationBody';
import {
  useAutomationChatHold,
  useOptionalConversationConnection,
} from '../conversation/ConversationConnectionContext';
import { useSessionReaderBinding } from '../conversation/SessionReaderBinding';
import { WorkflowStatusLineList } from '../flow/WorkflowStatusLine';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import { OwnedWorkCleanup } from './OwnedWorkCleanup';
import { ReadOnlyTask } from './PeerTaskHeader';
import { SessionDetailAttention } from './SessionDetailAttention';
import { SessionDetailDiagnostics } from './SessionDetailDiagnostics';
import { SessionDetailErrors } from './SessionDetailErrors';
import { SessionDetailHeader } from './SessionDetailHeader';
import {
  isPeerDelegationRecord,
  sessionAgentLabel,
  sessionChatOpenTarget,
} from './sessionDetailPresentation';
import './SessionDetail.css';

const loadSessionContextSheet = () =>
  import('../chat-dock/SessionContextSheet').then(
    ({ SessionContextSheet }) => ({ default: SessionContextSheet }),
  );

const loadConversationPullRequestLinks = () =>
  import('../pull-requests/ConversationPullRequestLinks').then((module) => ({
    default: module.ConversationPullRequestLinks,
  }));

/**
 * One-shot route intent: land the reader on this session's evidence.
 *
 * `token` is a fresh nonce per ACTIVATION (not per render): the detail honors
 * each token exactly once, so later re-renders — new events streaming in, the
 * receipts query settling — can never scroll the reader away from wherever
 * they have since moved. A fresh activation mints a fresh token and fires
 * again. See `SessionsView`'s `focusHint` consumption for where tokens are
 * minted.
 */
export type SessionEvidenceReveal = {
  threadId: string;
  token: number;
};

/** Activity retains metadata and evidence around the shared record body. */
export function MutableSessionDetail({
  apiBase,
  session,
  onTaskChanged,
  onOwnedWorkRemoved,
  chatFontSize,
  events,
  visualViewport,
  evidenceReveal,
  historyNotices,
  draftScope,
  onOpenConversation,
  conversationSession,
  conversationWritable,
  inChat,
}: {
  inChat?: boolean;
  apiBase: string;
  chatFontSize?: number;
  draftScope?: string;
  onOpenConversation?: () => void;
  session: OrchestrationSessionSummary;
  conversationSession?: OrchestrationSessionSummary;
  conversationWritable?: boolean;
  onTaskChanged: () => void;
  onOwnedWorkRemoved?: () => void;
  events: OrchestrationEvent[];
  connected: boolean;
  visualViewport: ReturnType<typeof useMobileVisualViewport>;
  evidenceReveal?: SessionEvidenceReveal | null;
  /** History-read notices, rendered at the head of the conversation. */
  historyNotices?: ReactNode;
}) {
  const {
    input,
    setInput,
    isDelegated,
    isStreaming,
    isStopped,
    sessionUnanswerableNotice,
    rows,
    viewportIsCompact,
    title,
    diagnosticsLog,
    attentionCheckFailed,
    attentionErrorMessage,
    attentionRefetch,
    visibleAttentionItems,
    hideGenericCompose,
    failureText,
    failureNote,
    acknowledgeFailure,
    acknowledgeFailurePending,
    acknowledgeFailureError,
    copySessionId,
    linkedFlowRun,
    builderRun,
    workflowEntries,
    workflowMoreCount,
  } = useMutableSessionDetailState({
    apiBase,
    draftScope,
    session,
    onTaskChanged,
    events,
    visualViewport,
  });

  const threadId = session.threadId;
  const inheritedConnection = useOptionalConversationConnection();
  const connection = inheritedConnection ?? { apiBase };
  const transcriptScrollRef = useRef<HTMLDivElement | null>(null);
  const livePhase = useSyncExternalStore(
    subscribeStreamConnectionState,
    () => getStreamConnectionState(connection.apiBase).phase,
  );
  const connectionLabel = {
    unknown: 'Connecting…',
    receiving: 'Catching up…',
    'caught-up': 'Live',
    interrupted: 'Reconnecting…',
    closed: 'Connection needs attention',
  }[livePhase];
  const currentTool = session.hasActiveTurn
    ? session.conversationActivity?.runningTools?.at(-1)?.name
    : undefined;
  const importantNotice = Boolean(
    failureText || attentionCheckFailed || visibleAttentionItems.length,
  );
  useEffect(() => {
    if (importantNotice && transcriptScrollRef.current) {
      transcriptScrollRef.current.scrollTop = 0;
    }
  }, [importantNotice]);
  const agentCatalog = useAgentsQuery(
    connection.requestScope
      ? {
          readTarget: {
            targetApiBase: connection.apiBase,
            requestScope: connection.requestScope,
            runtimeKey: connection.station?.runtimeKey,
          },
        }
      : undefined,
  ).data;
  const agents = agentCatalog ?? [];
  const agentLabel = sessionAgentLabel(session, agents);
  // Open in chat goes through the shared open-chat focus (archive#1297), the
  // seam Home and the project page use: the chat dock rehydrates the real
  // conversation. Absent when there is no chat to rehydrate.
  // A receiver conversation never becomes a host tab.
  const isPeerRecord = isPeerDelegationRecord(session);
  const reader = useSessionReaderBinding();
  const registerTaskDetails =
    isPeerRecord && inChat && reader?.sessionId === threadId
      ? reader.registerTaskDetails
      : undefined;
  const inTaskSheet = !!registerTaskDetails;
  const [sheetOpen, setSheetOpen] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!registerTaskDetails) return;
    registerTaskDetails({
      threadId,
      open: sheetOpen,
      show(trigger) {
        anchor.current = trigger;
        setSheetOpen(true);
      },
    });
    return () => registerTaskDetails(null);
  }, [registerTaskDetails, threadId, sheetOpen]);
  const canReply =
    isPeerRecord &&
    conversationSession !== undefined &&
    conversationWritable === true;
  // The sender's task can be complete while the receiver still accepts replies.
  const composeDeniedReason = canReply
    ? undefined
    : (sessionUnanswerableNotice ??
      (conversationWritable === false
        ? 'This conversation is read only for this connection.'
        : undefined));
  const chatTarget = isPeerRecord ? null : sessionChatOpenTarget(session);
  // Without its agent the chat only leads back to this page.
  const agentMissing =
    chatTarget !== null &&
    agentCatalog !== undefined &&
    !agentCatalog.some((agent) => agent.slug === session.assignedAgentSlug);
  const missingEngine = agentMissing
    ? engineDisplayLabel(session.assignedAgentSlug ?? '')
    : undefined;
  const chatOpenTarget = agentMissing ? null : chatTarget;
  const openInChat = chatOpenTarget
    ? (onOpenConversation ?? (() => openChatsStore.focus(chatOpenTarget)))
    : undefined;

  // The evidence region lives inside the collapsed Details disclosure. A
  // reveal therefore OPENS the disclosure first — scrolling to, or focusing,
  // content inside a closed <details> lands on nothing — then scrolls the
  // region's start into view and focuses it. The linked pull requests and the
  // event log sit directly under it in the same disclosure.
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const evidenceRegionRef = useRef<HTMLDListElement | null>(null);
  const revealedEvidenceTokenRef = useRef<number | null>(null);
  const transcriptSettledRef = useRef(false);
  const revealAwaitsTranscriptRef = useRef(false);
  useEffect(() => {
    if (!evidenceReveal || evidenceReveal.threadId !== threadId) return;
    if (revealedEvidenceTokenRef.current === evidenceReveal.token) return;
    if (registerTaskDetails) {
      revealedEvidenceTokenRef.current = evidenceReveal.token;
      setSheetOpen(true);
      return;
    }
    // Consume the token BEFORE acting: an intent whose target is absent is a
    // completed no-op, never a scroll deferred to some surprising later
    // render.
    revealedEvidenceTokenRef.current = evidenceReveal.token;
    const region = evidenceRegionRef.current;
    if (!region) return;
    // Uncontrolled on purpose: React never writes `open`, so opening it here
    // is synchronous and the reader's own later toggles are left alone.
    if (detailsRef.current) detailsRef.current.open = true;
    // A plain positioned scroll — jsdom implements none of it, hence the
    // guard — then focus, so a keyboard or screen-reader user lands IN the region
    // rather than having it painted behind a still-parked focus ring.
    if (typeof region.scrollIntoView === 'function') {
      region.scrollIntoView({ block: 'start' });
    }
    region.focus({ preventScroll: true });
    // The conversation above is usually still being read when a reveal lands
    // on mount. When it arrives the content above grows, and a WebView with
    // no scroll anchoring (WKWebView) pushes the region off-screen. Re-assert
    // the scroll ONCE when that read settles — never the focus again.
    revealAwaitsTranscriptRef.current = !transcriptSettledRef.current;
  }, [evidenceReveal, threadId, registerTaskDetails]);
  const stopFollowingRevealRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopFollowingRevealRef.current?.(), []);
  const onTranscriptSettledChange = useCallback((settled: boolean) => {
    transcriptSettledRef.current = settled;
    if (!settled || !revealAwaitsTranscriptRef.current) return;
    revealAwaitsTranscriptRef.current = false;
    const region = evidenceRegionRef.current;
    if (!region || typeof region.scrollIntoView !== 'function') return;
    region.scrollIntoView({ block: 'start' });
    // Rendered markdown and tool rows load lazily and can grow the
    // conversation again just after it settles. For at most one second, and
    // only until the reader scrolls, drags, touches or types, follow that growth —
    // scroll only, never focus. Bounded on purpose: after that the reader
    // owns the scroll position.
    const transcript = region
      .closest('.sessions-detail__scroll')
      ?.querySelector('[data-testid="session-transcript"]');
    const scroller = region.closest('.sessions-detail__scroll');
    if (!transcript || !scroller || typeof ResizeObserver === 'undefined')
      return;
    stopFollowingRevealRef.current?.();
    const observer = new ResizeObserver(() =>
      region.scrollIntoView({ block: 'start' }),
    );
    // The reader taking over: wheel, touch or a scrollbar drag (pointerdown)
    // on the scroll region, or any key anywhere in the document.
    const scrollerMoves = ['wheel', 'touchstart', 'pointerdown'] as const;
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const type of scrollerMoves)
        scroller.removeEventListener(type, stop);
      document.removeEventListener('keydown', stop, true);
      if (stopFollowingRevealRef.current === stop)
        stopFollowingRevealRef.current = null;
    };
    const timer = setTimeout(stop, 1_000);
    for (const type of scrollerMoves)
      scroller.addEventListener(type, stop, { passive: true });
    document.addEventListener('keydown', stop, true);
    observer.observe(transcript);
    stopFollowingRevealRef.current = stop;
  }, []);

  const [delegating, setDelegating] = useState(false);
  const delegationReturnFocus = useRef<HTMLElement[]>([]);
  function closeDelegation() {
    setDelegating(false);
    restoreReturnFocus(delegationReturnFocus.current);
    delegationReturnFocus.current = [];
  }
  const receipts = useOrchestrationCommandReceiptsQuery(threadId, {
    enabled: threadId.length > 0,
  });
  // #765 D6: the tile reads as the derived summary (actor kind · surface ·
  // when), never the raw device UUID; the exact detail string — UUID and
  // build included — stays reachable as the tile's tooltip.
  const latestOriginReceipt = receipts.data
    ?.slice()
    .reverse()
    .find((receipt) => receipt.clientOrigin !== undefined);
  const latestOrigin = latestOriginReceipt?.clientOrigin;
  const lastUserAction = receipts.isLoading
    ? 'Loading…'
    : receipts.isError
      ? 'unavailable'
      : clientOriginSummary(latestOrigin);
  const lastUserActionAtMs = latestOriginReceipt
    ? Date.parse(latestOriginReceipt.createdAt)
    : Number.NaN;
  const lastUserActionWhen =
    latestOrigin && Number.isFinite(lastUserActionAtMs)
      ? relativeTime(lastUserActionAtMs, Date.now())
      : null;

  // "Started from": the first recorded command origin, surface only. An
  // absent origin leaves the clause out; it is never printed as "unknown".
  const startedFrom = clientOriginSurfaceLabel(
    receipts.data?.find((receipt) => receipt.clientOrigin !== undefined)
      ?.clientOrigin,
  );
  const createdAtMs = Date.parse(session.createdAt);
  const runsModel =
    session.reportedModel ?? session.effectiveModel ?? session.model;
  const meta = [
    agentLabel,
    // `reportedModel ?? effectiveModel ?? model` (archive#1249): the engine's
    // own report first; `model` alone is empty for a session started on an
    // agent's default model.
    runsModel && modelIdentityLabel(runsModel),
    inTaskSheet ? null : sessionProjectLabel(session),
    startedFrom ? `from ${startedFrom}` : null,
    // The compact time, last, where every row keeps it.
    Number.isFinite(createdAtMs) ? relativeTime(createdAtMs, Date.now()) : null,
  ];

  // #5869: a held chat's content stays in it, so its record lists New Task
  // disabled, with the reason.
  const automationChatHeld = useAutomationChatHold(
    session.threadId,
    connection,
  );
  const parentTaskId = session.delegation?.taskId ?? threadId;
  const delegationProjectSlug =
    session.delegation?.projectSlug ?? session.projectSlug;
  const menuActions = [
    ...(chatOpenTarget && automationChatHeld
      ? [
          {
            key: 'turn-into-task',
            label: 'Make this a Task',
            disabled: true,
            disabledReason: automationChatHeld,
            onSelect: () => {},
          },
        ]
      : []),
    ...(chatOpenTarget && !automationChatHeld
      ? [
          {
            key: 'turn-into-task',
            label: 'Make this a Task',
            onSelect: () =>
              requestTaskShaping({
                projectSlug: session.projectSlug,
                source: {
                  sessionId: session.threadId,
                  conversationId: session.conversationId,
                  agentSlug: session.assignedAgentSlug,
                  agentName: agentLabel,
                },
              }),
          },
        ]
      : []),
    { key: 'copy-id', label: 'Copy session ID', onSelect: copySessionId },
    ...(isDelegated && !isPeerRecord
      ? [
          {
            key: 'delegate',
            label: 'Delegate subtask',
            onSelect: () => {
              delegationReturnFocus.current = captureReturnFocus();
              setDelegating(true);
            },
          },
        ]
      : []),
  ];

  const details = (!inTaskSheet || sheetOpen) && (
    <div className="sessions-detail__disclosure-body">
      {isPeerRecord && (
        <p className="sessions-detail__meta-line">
          {meta.filter(Boolean).join(' · ')}
        </p>
      )}
      <p className="sessions-detail__session-id">
        <span>Session ID</span>
        <code title={threadId}>{threadId}</code>
        <Button variant="secondary" onClick={copySessionId}>
          Copy ID
        </Button>
      </p>
      <dl
        className="sessions-detail__context"
        aria-label="Task context"
        ref={evidenceRegionRef}
        tabIndex={-1}
        data-testid="session-evidence-region"
      >
        {(!inTaskSheet || latestOrigin || receipts.isError) && (
          <div className="sessions-detail__context-item">
            <dt>Last user action</dt>
            <dd
              title={
                latestOrigin ? clientOriginDetail(latestOrigin) : undefined
              }
            >
              {lastUserAction}
              {lastUserActionWhen ? ` · ${lastUserActionWhen}` : ''}
            </dd>
          </div>
        )}
        {rows
          .filter((row) => !inTaskSheet || row.label !== 'Environment')
          .map((row) => (
            <div className="sessions-detail__context-item" key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        {linkedFlowRun && (
          <div className="sessions-detail__context-item" key="linked-flow">
            <dt>Linked Flow</dt>
            <dd>
              <strong>
                {flowRunDisplayIdentity(linkedFlowRun.definitionId)}
              </strong>
              <p className="sessions-detail__workflow-hint">
                {linkedFlowStateLabel(linkedFlowRun.run.state)}
                {linkedFlowRun.run.openGates.length > 0
                  ? ` · gates: ${linkedFlowRun.run.openGates.map((gate) => gate.id).join(', ')}`
                  : ''}
              </p>
            </dd>
          </div>
        )}
        {/* archive#189. Its own row, always — never merged into "Linked
                Flow" above and never suppressed by it. They are two different
                runs with independent lifecycles, and a session routinely has
                one and not the other; one combined figure is how a
                permanently stalled delivery run came to read as builder
                progress. No freshness is claimed: `flow_run` carries no
                currency stamp upstream, so the row says where the values came
                from and stops. */}
        {builderRun && (
          <div className="sessions-detail__context-item">
            <dt>Builder run</dt>
            <dd>
              <strong>{builderRun.taskSlug ?? 'Unavailable'}</strong>
              <p className="sessions-detail__workflow-hint">
                {builderRunMatchLabel(builderRun.matchKind)} ·{' '}
                {builderRunIdentityLabel(builderRun.identityStatus)}
              </p>
              {builderRun.flowRun ? (
                <p className="sessions-detail__workflow-hint">
                  {flowRunDisplayIdentity(builderRun.flowRun.definition_id)} ·{' '}
                  {builderRun.flowRun.current_step} ·{' '}
                  {builderRun.flowRun.status}
                  {builderRun.flowRun.open_gate_ids.length > 0
                    ? ` · gates: ${builderRun.flowRun.open_gate_ids.join(', ')}`
                    : ''}
                  {sidecarWriteProvenance(builderRun.sidecarUpdatedAt)}
                </p>
              ) : (
                /* Only for a sidecar that was actually READ. A binding
                       whose sidecar could not be opened is a broken binding,
                       not a run that has yet to publish, and saying otherwise
                       would assert a currency nobody has — directly above the
                       true reason. */
                builderRun.taskSlug &&
                !builderRun.taskSidecarUnreadable && (
                  <p className="sessions-detail__workflow-hint">
                    No run has been published for this task yet.
                  </p>
                )
              )}
              {builderRun.reason && (
                <p className="sessions-detail__workflow-hint">
                  {builderRun.reason}
                </p>
              )}
            </dd>
          </div>
        )}
        {!linkedFlowRun && workflowEntries.length > 0 && (
          <div className="sessions-detail__context-item" key="workflow">
            <dt>Project workflows</dt>
            <dd>
              <p className="sessions-detail__workflow-hint">
                Active in this Project (not linked to this session).
              </p>
              <WorkflowStatusLineList
                entries={workflowEntries}
                moreCount={workflowMoreCount}
              />
            </dd>
          </div>
        )}
      </dl>

      {!isPeerRecord && (
        <LazyBoundary
          load={loadConversationPullRequestLinks}
          // The durable conversation, not this Session's own thread: a
          // successor Session (after a context reset or a handoff) is not
          // a conversation id, and the links belong to the conversation.
          componentProps={{
            conversationId: session.conversationId ?? threadId,
            linkFormCollapsed: true,
          }}
          pending={
            <SkeletonBlock label="Reading linked pull requests" count={1} />
          }
        />
      )}

      {(!inTaskSheet || events.length > 0) && (
        <SessionDetailDiagnostics
          eventCount={events.length}
          entries={diagnosticsLog}
        />
      )}
    </div>
  );
  const headerScrollsWithCleanup = session.ownedWork?.state === 'unknown';
  const detailHeader = (
    <SessionDetailHeader
      session={session}
      agents={agents}
      title={title}
      meta={meta}
      isStopped={isStopped}
      connected={livePhase === 'caught-up'}
      connectionLabel={connectionLabel}
      currentActivity={
        currentTool ? currentToolActivity(currentTool) : undefined
      }
      taskSummary={inTaskSheet}
      canReply={canReply}
      onOpenInChat={openInChat}
      chatBlocked={
        agentMissing
          ? {
              reason: missingEngine
                ? `${missingEngine} isn't set up on this Station.`
                : "This chat's agent isn't on this Station.",
              onSetUp: missingEngine
                ? () => navigationStore.navigate('/customize/engines')
                : undefined,
            }
          : undefined
      }
      menuActions={menuActions}
    />
  );

  return (
    <section
      className={`sessions-detail${inTaskSheet ? ' sessions-detail--chat' : ''}${viewportIsCompact ? ' sessions-detail--viewport-compact' : ''}`}
      data-testid="session-detail"
      style={visualViewport.style}
    >
      {!inTaskSheet && !headerScrollsWithCleanup && detailHeader}
      {inTaskSheet && !canReply && (
        <div className="peer-task-notice">
          <ReadOnlyTask />
        </div>
      )}
      <ConversationBody
        density="record"
        connection={connection}
        session={conversationSession ?? session}
        readOnly={isPeerRecord ? !canReply : conversationWritable === false}
        replyOnly={canReply}
        answeringDeniedReason={sessionUnanswerableNotice ?? undefined}
        reader={{
          fontSize: chatFontSize,
          agentLabel,
          agents,
          isStreaming: conversationSession?.hasActiveTurn ?? isStreaming,
          failureShownAbove: !isPeerRecord && Boolean(failureText),
          notices: historyNotices,
          onSettledChange: onTranscriptSettledChange,
          preserveReading: importantNotice || Boolean(evidenceReveal),
        }}
        scrollContainerRef={transcriptScrollRef}
        onChanged={onTaskChanged}
        composer={
          (isPeerRecord ? !canReply : hideGenericCompose)
            ? undefined
            : {
                input,
                onInputChange: setInput,
                onSent: (submitted) =>
                  setInput((current) => (current === submitted ? '' : current)),
                submitAction: canReply
                  ? {
                      label: 'Send',
                      placeholder: conversationSession?.hasActiveTurn
                        ? 'Draft a reply…'
                        : 'Reply…',
                    }
                  : undefined,
                disabled: composeDeniedReason !== undefined,
                reason: composeDeniedReason,
              }
        }
        beforeTranscript={
          <>
            {!inTaskSheet && headerScrollsWithCleanup && detailHeader}
            <SessionDetailErrors
              failureText={failureText}
              failureCode={
                failureText ? session.terminalAttribution?.code : undefined
              }
              failureNote={failureNote}
              onDismissFailure={acknowledgeFailure}
              dismissFailurePending={acknowledgeFailurePending}
              dismissFailureError={acknowledgeFailureError}
            />

            <OwnedWorkCleanup
              session={session}
              apiBase={apiBase}
              onRemoved={onOwnedWorkRemoved ?? onTaskChanged}
            />

            <SessionDetailAttention
              checkFailed={attentionCheckFailed}
              errorMessage={attentionErrorMessage}
              onRetry={attentionRefetch}
              items={visibleAttentionItems}
              answerHere={!isPeerRecord}
            />
          </>
        }
        afterTranscript={
          inTaskSheet ? undefined : (
            <details
              ref={detailsRef}
              className="sessions-detail__disclosure"
              data-testid="session-details-disclosure"
            >
              <summary>Details</summary>
              {details}
            </details>
          )
        }
      />
      {inTaskSheet && sheetOpen && (
        <LazyBoundary
          load={loadSessionContextSheet}
          pending={<SkeletonBlock label="Opening details" />}
          componentProps={{
            anchorRef: anchor,
            returnFocusTarget: anchor.current,
            onClose: () => setSheetOpen(false),
            task: (
              <section className="peer-task-context" aria-label="Task">
                {detailHeader}
                {details}
              </section>
            ),
          }}
        />
      )}
      {isDelegated && !isPeerRecord && (
        <DelegationLauncher
          isOpen={delegating}
          apiBase={apiBase}
          projectSlug={delegationProjectSlug}
          projectName={
            delegationProjectSlug ? humanizeId(delegationProjectSlug) : null
          }
          currentAgentId={
            session.delegation?.targetId ?? session.assignedAgentSlug
          }
          currentModel={session.model}
          parentTaskId={parentTaskId}
          parentTaskLabel={humanizeId(parentTaskId)}
          onClose={closeDelegation}
          onDelegated={() => {
            closeDelegation();
            onTaskChanged();
          }}
        />
      )}
    </section>
  );
}

/** The running tool in words: its own phrase, else "Using <name>". */
function currentToolActivity(name: string): string {
  const words = toolNameWords(name, 'running');
  return words.phrase ? words.text : `Using ${words.text}`;
}
