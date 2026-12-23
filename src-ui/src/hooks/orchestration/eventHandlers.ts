import type { OrchestrationConversationStreamBinding } from '@kontourai/station-contracts/orchestration';
import { isEngineApprovalReviewer } from '@kontourai/station-contracts/provider';
import {
  type CanonicalRuntimeEvent,
  isDeferredRetriableTurnError,
} from '@kontourai/station-contracts/runtime-events';
import {
  type StationStateScope,
  stationPartitionKey,
} from '../../connections/station-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { backgroundTasksStore } from '../../contexts/background-tasks-store';
import { childWorkGlobalStore } from '../../contexts/child-work-global-store';
import { toastStore } from '../../contexts/ToastContext';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import {
  handleRequestDeliveryEvent,
  handleRequestOpenedEvent,
  handleRequestResolvedEvent,
} from './approvalHandlers';
import {
  handleChildWorkUpdatedEvent,
  observeChildWorkLifecycle,
} from './childWorkHandlers';
import { handleEngineMcpStatusEvent } from './engineMcpHandlers';
import { handleExtensionNotificationEvent } from './extensionHandlers';
import {
  handleFlowGateVerdictEvent,
  handleFlowRunAttachedEvent,
} from './flowHandlers';
import {
  handleConversationForkedEvent,
  handlePlatformMutationEvent,
  handlePolicyHooksAttachedEvent,
  handlePolicyStopVerdictEvent,
  handleWorkflowStateChangedEvent,
} from './governanceHandlers';
import { handlePlanUpdatedEvent } from './planHandlers';
import {
  drainQueuedMessageOnTurnCompleted,
  resumePendingSendNowOnTurnTerminal,
} from './queueDrain';
import { recordReplayRuntime } from './replay/capture-tap';
import { isReplayThread } from './replay/replay-registry';
import { recordSequencedLiveEvent } from './sequencedLiveEvents';
import {
  handleApprovalModeSetEvent,
  handleSessionEngineModeObservedEvent,
  handleSessionExitedEvent,
  handleSessionLifecycleEvent,
  handleSessionStateChangedEvent,
  handleSessionStopSettledEvent,
} from './sessionHandlers';
import {
  handleHostImagesEvent,
  handleReasoningDeltaEvent,
  handleTextDeltaEvent,
  handleToolCompletedEvent,
  handleToolProgressEvent,
  handleToolStartedEvent,
} from './streamHandlers';
import { recordEventPosition } from './streamPosition';
import {
  endsAnotherTurn,
  handleRuntimeErrorEvent,
  handleRuntimeWarningEvent,
  handleTurnAbortedEvent,
  handleTurnCompletedEvent,
  handleTurnStartedEvent,
  settleReusedTurnId,
} from './turnHandlers';
import type { OrchestrationEvent } from './types';
import { handleTokenUsageUpdatedEvent } from './usageHandlers';

let semanticDelivery:
  | import('./semanticDeliveryBuffer').SemanticDeliveryBuffer
  | undefined;
let semanticDeliveryLoading = false;
function bufferedDeliveryEnabled() {
  return deviceSettingsStore.get('featureSettings').bufferedDelivery;
}

function loadSemanticDelivery(): void {
  if (!bufferedDeliveryEnabled() || semanticDelivery || semanticDeliveryLoading)
    return;
  semanticDeliveryLoading = true;
  void import('./semanticDeliveryBuffer').then(
    ({ createDeviceSemanticDeliveryBuffer }) => {
      semanticDeliveryLoading = false;
      if (!bufferedDeliveryEnabled() || semanticDelivery) return;
      semanticDelivery = createDeviceSemanticDeliveryBuffer(
        (apiBase, event, provenance, station) =>
          dispatchProjectedOrchestrationEvent(
            apiBase,
            event,
            provenance,
            station,
          ),
      );
    },
    () => (semanticDeliveryLoading = false),
  );
}

/** Flush device-local presentation state before a stream replacement/stop. */
export function settleSemanticDeliveryBuffer(
  apiBase: string,
  terminal?: boolean,
): void {
  if (terminal === undefined) semanticDelivery?.flushApiBase(apiBase);
  else semanticDelivery?.interruptApiBase(apiBase, terminal);
}

export function handleOrchestrationEvent(
  apiBase: string,
  event: OrchestrationEvent,
  /**
   * archive#1410: the turn provenance envelope the server attached beside a
   * `turn.completed` frame, exactly as it arrived. Deliberately `unknown` —
   * only the card narrows it, so an envelope from another Station version
   * degrades honestly instead of being partly believed here.
   */
  provenance?: unknown,
  conversation?: OrchestrationConversationStreamBinding,
  /**
   * The server's global sequence for this frame (the SSE id). A recorded
   * approval-posture decision is folded by it, never by arrival (#2436).
   */
  position?: number,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  if (station) {
    if (!station.isCurrent()) return;
  }
  recordEventPosition(event, position);
  recordSequencedLiveEvent(apiBase, event as CanonicalRuntimeEvent, position);
  if (
    conversation?.currentSessionId === event.threadId &&
    (event.method === 'session.started' ||
      event.method === 'session.configured') &&
    !isReplayThread(event.threadId)
  ) {
    const key = chatStore.getChatKeyForExecutionSession(
      conversation.conversationId,
    );
    if (
      key &&
      !isReplayThread(key) &&
      chatStore.getSnapshot()[key]?.currentSessionId !== event.threadId
    )
      chatStore.updateChat(key, {
        currentSessionId: event.threadId,
        conversationId: conversation.conversationId,
        conversationOpenPending: true,
        conversationOpenFailed: false,
      });
  }
  // #2309: the binding's activity is the conversation's record AS OF
  // DELIVERY, so it is applied on arrival, before the event itself is
  // dispatched (possibly later, through the semantic delivery buffer). Replay
  // frames never feed it: a recorded record would land on the live chat of
  // the same conversation.
  if (conversation?.activity && !isReplayThread(event.threadId)) {
    chatStore.applyConversationActivity(conversation.activity);
  }
  if (!station || station.binding.affinity.kind === 'host')
    recordReplayRuntime(apiBase, event, provenance);
  // archive#1301: ingest BEFORE the `if (!chat) return` guard below —
  // a delegate session's events arrive on the delegate's own threadId, which
  // is never opened as a chat, so the guard would otherwise drop every event
  // the background-tasks registry needs from it (the plan's "precise missing
  // projection", archive#1301 §1.3). `ingest` is a cheap method-switch that exits
  // immediately for the high-frequency content.*-delta cases and returns the
  // identical state reference (no store notify) for every other no-op, so
  // this costs nothing for chats that never touch background tasks.
  const replayThread = isReplayThread(event.threadId);
  if (!replayThread) {
    const taskSource = station ?? apiBase;
    backgroundTasksStore.ingest(event, taskSource);
    // Classify the transition before deciding which reporter aliases to retain.
    childWorkGlobalStore.ingest(stationPartitionKey(taskSource), event);
    if (
      event.method === 'child-work.updated' ||
      event.method === 'extension.notification'
    ) {
      const chatKey = chatStore.getChatKeyForExecutionSession(event.threadId);
      if (chatKey)
        backgroundTasksStore.bindProviderReporter(
          taskSource,
          event.threadId,
          chatKey,
        );
    }
    observeChildWorkLifecycle(event, taskSource);
    // A settled request's approval toast goes whether or not any chat still
    // routes this thread: the toast (and the header "Approval needed" count
    // built from it) is global, and the chat that raised it may be closed
    // or rebound. `handleRequestResolvedEvent` does the chat's own
    // bookkeeping when there is one.
    if (event.method === 'request.resolved')
      toastStore.dismissApprovalRequest(
        chatStore.getChatKeyForExecutionSession(event.threadId) ??
          (station
            ? JSON.stringify([station.runtimeKey, event.threadId])
            : event.threadId),
        event.requestId,
      );
  }

  if (replayThread) {
    dispatchProjectedOrchestrationEvent(apiBase, event, provenance, station);
    return;
  }
  drainUnroutedConversationTurnEnd(apiBase, event, conversation, station);
  if (bufferedDeliveryEnabled()) {
    if (semanticDelivery)
      return semanticDelivery.offer(event, apiBase, provenance, station);
    loadSemanticDelivery();
  }
  dispatchProjectedOrchestrationEvent(apiBase, event, provenance, station);
}

/**
 * #2309: a queued follow-up waits for its conversation's turn to END, and
 * the terminal event is the only trigger (so a Stop, `turn.aborted`, never
 * auto-sends: archive#3451). After a reload the chat can still name the root
 * session while the conversation's CURRENT lineage child runs the turn; that
 * child's terminal then routes to no chat and the queue was stranded. The
 * frame's binding names the conversation it belongs to, resolved at delivery,
 * so the terminal of the current child drains that conversation's chat,
 * through the Station this frame came from. A chat the event already routes
 * to is drained by its own handler, exactly as before.
 */
/**
 * #3157: a usage-limit stop ends its turn but is no cue for the queue. The
 * provider would refuse the follow-up, and a newer turn retires the resume
 * Station holds for the reset. Recorded on the chat, where the one drain
 * decision (`drainQueuedMessageOnTurnCompleted`) reads it; a snapshot records
 * the server's same verdict. The queue waits for the resumed turn's end, or
 * for the user (Send now).
 */
function markUsageLimitStop(
  chatKey: string,
  event: OrchestrationEvent,
  station?: StationStateScope,
): void {
  const chatStore = activeChatsStore.forStation(station);
  const stopped =
    event.method === 'runtime.error' &&
    (event.details as { usageLimit?: unknown } | undefined)?.usageLimit ===
      true;
  if (Boolean(chatStore.getSnapshot()[chatKey]?.usageLimitStopped) !== stopped)
    chatStore.updateChat(chatKey, {
      usageLimitStopped: stopped ? true : undefined,
    });
}

function drainUnroutedConversationTurnEnd(
  apiBase: string,
  event: OrchestrationEvent,
  conversation: OrchestrationConversationStreamBinding | undefined,
  station?: StationStateScope,
): void {
  const chatStore = activeChatsStore.forStation(station);
  if (!conversation || conversation.currentSessionId !== event.threadId) return;
  const endsTurn =
    event.method === 'turn.completed' ||
    (event.method === 'runtime.error' && !isDeferredRetriableTurnError(event));
  if (!endsTurn) return;
  if (chatStore.getChatKeyForExecutionSession(event.threadId)) return;
  const chatKey = chatStore.getChatKeyForExecutionSession(
    conversation.conversationId,
  );
  if (!chatKey || isReplayThread(chatKey)) return;
  // This chat never streamed the child's turns, so the server's record says
  // which one is open. An earlier turn's late end is no cue for the queue.
  const openTurnId =
    chatStore.getSnapshot()[chatKey]?.conversationActivity?.openTurn?.turnId;
  if (endsAnotherTurn({ openTurnId }, event)) return;
  markUsageLimitStop(chatKey, event, station);
  drainQueuedMessageOnTurnCompleted(
    apiBase,
    chatKey,
    undefined,
    undefined,
    station,
  );
}

function dispatchProjectedOrchestrationEvent(
  apiBase: string,
  event: OrchestrationEvent,
  provenance?: unknown,
  station?: StationStateScope,
) {
  if (station && !station.isCurrent()) return;
  const chatStore = activeChatsStore.forStation(station);
  if (event.method === 'request.resolved') {
    handleRequestResolvedEvent(event, station);
    return;
  }
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat) return;
  if (
    (event.method === 'turn.completed' ||
      event.method === 'turn.aborted' ||
      event.method === 'runtime.error') &&
    settleReusedTurnId(event, station)
  )
    return;

  switch (event.method) {
    case 'session.started':
    case 'session.configured':
      handleSessionLifecycleEvent(event, station);
      return;
    case 'session.engine-mode-observed':
      handleSessionEngineModeObservedEvent(event, station);
      return;
    case 'session.approval-reviewer-observed':
      if (
        event.provider === 'codex' &&
        isEngineApprovalReviewer(event.reviewer)
      )
        chatStore.updateChat(event.threadId, {
          reportedApprovalReviewer: event.reviewer,
        });
      return;
    case 'session.state-changed':
      handleSessionStateChangedEvent(event, undefined, station ?? apiBase);
      return;
    case 'session.exited':
      handleSessionExitedEvent(event, undefined, station ?? apiBase);
      return;
    case 'session.cancellation-requested':
      // Intent is not a terminal outcome; settlement owns completion and queue handling.
      return;
    case 'turn.started':
      if (chat.usageLimitStopped)
        chatStore.updateChat(
          chatStore.getChatKeyForExecutionSession(event.threadId) ??
            event.threadId,
          { usageLimitStopped: undefined },
        );
      handleTurnStartedEvent(event, undefined, station);
      return;
    case 'content.text-delta':
      handleTextDeltaEvent(event, station);
      return;
    case 'content.reasoning-delta':
      handleReasoningDeltaEvent(event, station);
      return;
    case 'tool.started':
      handleToolStartedEvent(event, station);
      return;
    case 'tool.progress':
      handleToolProgressEvent(event, station);
      return;
    case 'tool.completed':
      handleToolCompletedEvent(event, station);
      return;
    case 'request.opened':
      handleRequestOpenedEvent(apiBase, event, station);
      return;
    case 'request.delivery':
      handleRequestDeliveryEvent(event, station);
      return;
    case 'turn.completed':
      handleTurnCompletedEvent(apiBase, event, provenance, station);
      resumePendingSendNowOnTurnTerminal(
        apiBase,
        event.threadId,
        event.turnId,
        station,
      );
      return;
    case 'turn.aborted':
      handleTurnAbortedEvent(event, station);
      resumePendingSendNowOnTurnTerminal(
        apiBase,
        event.threadId,
        event.turnId,
        station,
      );
      return;
    case 'runtime.error':
      handleRuntimeErrorEvent(event, station);
      // archive#3451: a message queued while the turn that failed
      // was running had no trigger to ever send — this listener was only
      // wired to `turn.completed`, so B sat in the queue forever once A
      // failed instead of completing. `turn.aborted` (an explicit user Stop)
      // is deliberately NOT given the same treatment here: auto-firing a
      // queued follow-up immediately after the user asked the turn to STOP
      // is a UX call this fix does not make unilaterally — disclosed as a
      // separate, undecided gap.
      //
      // archive#3451 (moved to packages/contracts in
      // this is the LITERAL same function every server-side consumer
      // uses, not a mirrored copy): a codex deferred-retriable runtime.error
      // may resolve this turn without a new `turn.started`, so draining now
      // would fire a queued message while the "failed" turn is actually
      // still silently retrying.
      if (
        !isDeferredRetriableTurnError(event) &&
        !isReplayThread(event.threadId)
      ) {
        // `chat` was read before the handler closed the open turn. An earlier
        // turn's failure neither holds the queue nor releases it.
        const closesOpenTurn = !endsAnotherTurn(chat, event);
        if (closesOpenTurn)
          markUsageLimitStop(
            chatStore.getChatKeyForExecutionSession(event.threadId) ??
              event.threadId,
            event,
            station,
          );
        const terminalTurnId = event.details?.turnId ?? event.turnId;
        if (typeof terminalTurnId === 'string')
          resumePendingSendNowOnTurnTerminal(
            apiBase,
            event.threadId,
            terminalTurnId,
            station,
          );
        if (closesOpenTurn)
          drainQueuedMessageOnTurnCompleted(
            apiBase,
            chatStore.getChatKeyForExecutionSession(event.threadId) ??
              event.threadId,
            undefined,
            undefined,
            station,
          );
      }
      return;
    case 'runtime.warning':
      handleRuntimeWarningEvent(event, station);
      return;
    case 'flow.run-attached':
      handleFlowRunAttachedEvent(event, station);
      return;
    case 'flow.gate-verdict':
      handleFlowGateVerdictEvent(event, station);
      return;
    case 'plan.updated':
      handlePlanUpdatedEvent(event, station);
      return;
    case 'extension.notification':
      handleExtensionNotificationEvent(event, station ?? apiBase);
      return;
    case 'child-work.updated':
      handleChildWorkUpdatedEvent(event, station ?? apiBase);
      return;
    case 'token-usage.updated':
      handleTokenUsageUpdatedEvent(event, station);
      return;
    case 'session.stop-settled':
      handleSessionStopSettledEvent(event, station);
      return;
    case 'session.approval-mode-set':
      handleApprovalModeSetEvent(event, station);
      return;
    case 'policy.hooks-attached':
      handlePolicyHooksAttachedEvent(event);
      return;
    case 'policy.stop-verdict':
      handlePolicyStopVerdictEvent(event, station);
      return;
    case 'platform.mutation':
      handlePlatformMutationEvent(event, station);
      return;
    case 'workflow.state-changed':
      handleWorkflowStateChangedEvent(event, station);
      return;
    case 'conversation.forked':
      handleConversationForkedEvent(event);
      return;
    case 'content.host-images':
      handleHostImagesEvent(event, station);
      return;
    case 'engine-mcp.status':
      handleEngineMcpStatusEvent(event, station);
      return;
    // The transcript projection renders a reroute as a marker line from the
    // durable event (`modelReroutedMarkerText`), like `transcript.marker`
    // tuples; a live row here would show it twice.
    case 'model.rerouted':
      return;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}
