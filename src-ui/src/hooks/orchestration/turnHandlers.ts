import { isStationCheckBackTurn } from '@kontourai/station-contracts/agent-schedule';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  ACP_AGENT_PROJECTION_UNAPPLIED_CODE,
  ACP_APPROVAL_TAKEOVER_FAILED_CODE,
  ACP_SESSION_REWOUND_CODE,
  ACP_SESSION_REWOUND_LATE_CODE,
  ACP_SESSION_STARTED_FRESH_CODE,
  APPROVAL_ESCALATION_REQUIRES_RESTART_CODE,
  ENGINE_MEMORY_EXHAUSTED_CODE,
  ENGINE_SESSION_BINDING_DEAD_CODE,
  ENGINE_SIGN_IN_REQUIRED_CODE,
  ENGINE_TURN_FAILED_CODE,
  isApprovalMode,
  isStationMemoryContinuationTurn,
  MUSE_SERVE_UNAVAILABLE_CODE,
} from '@kontourai/station-contracts/provider';
import { runtimeEventContentDisplayText } from '@kontourai/station-contracts/runtime-event-content';
import {
  isDeferredRetriableTurnError,
  isProviderTriggeredTurn,
} from '@kontourai/station-contracts/runtime-events';
import {
  agentMessageInput,
  stationTurnOrigin,
} from '@kontourai/station-shared/agent-message-frame';
import {
  abortReasonForDisplay,
  isStationRestartContinuationTurn,
  isTurnInterruptedContinuationTurn,
} from '@kontourai/station-shared/conversation-message';
import {
  outboundStationIdentity,
  type StationStateScope,
} from '../../connections/station-state';
import {
  type ActiveChatsStore,
  activeChatsStore,
  type ChatUIState,
} from '../../contexts/active-chats-store';
import { toastStore } from '../../contexts/ToastContext';
import {
  engineNamedInRefusal,
  formatChatErrorDisplay,
  signedInAgainTranslation,
  translateChatError,
} from '../../utils/chatErrorTranslation';
import { withDeliveryCheck } from '../../utils/messageDeliveryState';
import {
  acknowledgesModelRequest,
  modelControlOptionsMatch,
  pendingNonModelOptions,
  replaceModelControlOptions,
} from '../../utils/modelCapabilities';
import {
  isChatErrorMarker,
  pruneStaleFailureMarkers,
} from '../../utils/sessionFailure';
import { describeStationFailure } from '../../utils/stationFailure';
import { settlePendingApprovalsOnTurnEnd } from './approvalHandlers';
import { finalizeAssistantTurn } from './assistantTurn';
import { createAssistantStreamingMessage } from './messageParts';
import { drainQueuedMessageOnTurnCompleted } from './queueDrain';
import { withRecordedAttachments } from './recordedAttachments';
import { isReplayThread } from './replay/replay-registry';
import { notifyTurnTerminal } from './turnAttentionNotifications';
import type { OrchestrationEvent } from './types';

function repeatedErrorText(message: string, count: number) {
  return count > 1 ? `${message} (repeated ${count}×)` : message;
}

function repeatCount(content: string, prefix: string) {
  if (!content.startsWith(prefix)) return null;
  const suffix = content.slice(prefix.length);
  if (!suffix) return 1;
  const match = /^ \(repeated (\d+)×\)$/.exec(suffix);
  return match ? Number(match[1]) : null;
}

function reconcileDurableTurn(
  sessionId: string,
  providerTurnId: string,
  station?: StationStateScope,
): void {
  const chatStore = activeChatsStore.forStation(station);
  void import('../../lib/outboundQueue')
    .then(({ outboundDispatch }) =>
      station
        ? outboundDispatch.completeAcceptedTurn(
            sessionId,
            providerTurnId,
            outboundStationIdentity(station),
          )
        : outboundDispatch.completeAcceptedTurn(sessionId, providerTurnId),
    )
    .catch((error) => {
      chatStore.updateChat(sessionId, {
        status: 'error',
        error: `Could not reconcile the durable offline turn: ${describeStationFailure(error).body}`,
      });
    });
}

/**
 * Whether a terminal ends a turn other than the one this chat is streaming.
 * One that names no turn ends whichever is open.
 */
export function endsAnotherTurn(
  chat: Pick<ChatUIState, 'openTurnId'> | undefined,
  event: { turnId?: string },
): boolean {
  return Boolean(
    chat?.openTurnId && event.turnId && chat.openTurnId !== event.turnId,
  );
}

/**
 * A late provider abort revokes a previously committed same-turn answer.
 * Keeping it would leave Add to Task on an answer the lifecycle rejects.
 */
function withoutRevokedAnswer(
  messages: ChatUIState['messages'],
  event: { threadId: string; turnId?: string },
): NonNullable<ChatUIState['messages']> {
  return (messages ?? []).map((message) => {
    if (
      !event.turnId ||
      message.turnId !== event.turnId ||
      // Row-scoped Session identity protects a predecessor answer that
      // happens to reuse the provider's turn id. Untagged legacy rows remain
      // safe only inside this one Session store.
      (message.sessionId !== undefined && message.sessionId !== event.threadId)
    )
      return message;
    const {
      answerEligible: _eligible,
      provenance: _provenance,
      ...rest
    } = message;
    return rest;
  });
}

/**
 * Settles a predecessor Session's terminal that reuses the open turn's id;
 * the server's activity record says which Session the open turn runs in. The
 * chat keys approvals, durable sends and failure cards by turn id alone, so
 * here that id means the open turn, and only the predecessor's own answer
 * may change. Returns false for any other terminal.
 */
export function settleReusedTurnId(
  event: Extract<
    OrchestrationEvent,
    { method: 'turn.completed' | 'turn.aborted' | 'runtime.error' }
  >,
  station?: StationStateScope,
): boolean {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  const openTurn = chat?.conversationActivity?.openTurn;
  if (
    !chat?.openTurnId ||
    !openTurn ||
    chat.openTurnId !== event.turnId ||
    openTurn.turnId !== event.turnId ||
    openTurn.threadId === event.threadId
  )
    return false;
  chatStore.updateChat(event.threadId, {
    orchestrationHistoryRevision: (chat.orchestrationHistoryRevision ?? 0) + 1,
    ...(event.method === 'turn.aborted' && !event.recoveryTerminal
      ? { messages: withoutRevokedAnswer(chat.messages, event) }
      : {}),
  });
  return true;
}

/** Epoch ms of a `turn.started.createdAt`, or undefined when unparseable. */
export function parseTurnStartedAt(
  createdAt: string | undefined,
): number | undefined {
  if (!createdAt) return undefined;
  const ms = Date.parse(createdAt);
  return Number.isNaN(ms) ? undefined : ms;
}

export function handleTurnStartedEvent(
  event: Extract<OrchestrationEvent, { method: 'turn.started' }>,
  store: Pick<
    ActiveChatsStore,
    'getChatForExecutionSession' | 'updateChat'
  > = activeChatsStore,
  station?: StationStateScope,
) {
  if (station) store = activeChatsStore.forStation(station);
  // Durable per-turn confirmation of the actually-applied approval mode
  // (archive#727 3) — clears/updates the pending-apply chip
  // state once the adapter has genuinely resolved this turn's posture.
  const approvalMode = isApprovalMode(event.metadata?.approvalMode)
    ? event.metadata.approvalMode
    : undefined;
  const effectiveModel =
    typeof event.metadata?.effectiveModel === 'string'
      ? event.metadata.effectiveModel
      : undefined;
  const effectiveModelOptions =
    event.metadata?.effectiveModelOptions &&
    typeof event.metadata.effectiveModelOptions === 'object' &&
    !Array.isArray(event.metadata.effectiveModelOptions)
      ? (event.metadata.effectiveModelOptions as Record<string, unknown>)
      : undefined;
  const currentChat = store.getChatForExecutionSession(event.threadId);
  const acceptedExplicitChoice = acknowledgesModelRequest(
    currentChat?.requestedModel,
    currentChat?.defaultModel,
    effectiveModel,
  );
  const acceptedNewChatChoice =
    currentChat?.modelSource === 'session override' &&
    currentChat.model === effectiveModel;
  if (
    effectiveModel &&
    (acceptedExplicitChoice || acceptedNewChatChoice) &&
    currentChat?.agentSlug &&
    currentChat.executionMode !== 'station'
  ) {
    if (!isReplayThread(event.threadId)) {
      void import('../lastChosenModel')
        .then(
          ({
            buildLastChosenModelBindingKeyFromIdentity,
            trackLastChosenModel,
          }) =>
            trackLastChosenModel(
              buildLastChosenModelBindingKeyFromIdentity(
                currentChat.agentSlug as string,
                currentChat.providerId ?? currentChat.agentConnectionId,
              ),
              effectiveModel,
            ),
        )
        .catch(() => undefined);
    }
  }
  if (event.inputKind === 'steer') {
    // A steer is more user input on the OPEN turn. It must not reset
    // `streamingMessage` the way a fresh `turn.started` does — that wipe is
    // how a Claude course-correction used to blank the in-flight answer.
    // #3419: another agent's steer is shown as that agent's words.
    const input = agentMessageInput({
      ...event,
      prompt: runtimeEventContentDisplayText(event.prompt),
    });
    const prompt = input.prompt?.trim();
    const messages = [...(currentChat?.messages ?? [])];
    if (prompt) {
      messages.push({
        role: 'user',
        content: prompt,
        ...(input.sender ? { sender: input.sender } : {}),
        timestamp: Date.parse(event.createdAt) || undefined,
        turnId: event.turnId,
        sessionId: event.threadId,
        steer: true,
        ...(event.steerInterruptedRun ? { steerInterruptedRun: true } : {}),
      });
    }
    store.updateChat(event.threadId, {
      pendingClientTurnId: undefined,
      // #2309: a witnessed turn start closes the optimistic send window.
      sendAwaitingTurnStart: undefined,
      status: 'sending',
      orchestrationTurnOpen: true,
      openTurnId: event.turnId ?? currentChat?.openTurnId,
      orchestrationStatus: 'running',
      ...(prompt ? { messages } : {}),
    });
    return;
  }

  let userMessages = currentChat?.messages;
  // A long prompt stored out of line shows its preview, marked partial
  // (docs/design/event-content-spill.md).
  const promptText = runtimeEventContentDisplayText(event.prompt);
  const turnInput = agentMessageInput({ ...event, prompt: promptText });
  if (
    event.prompt &&
    !userMessages?.some(
      (message) => message.role === 'user' && message.turnId === event.turnId,
    )
  ) {
    userMessages = [...(userMessages ?? [])];
    // Station stamps the send's key on its turn, and this client's bubble
    // carries the same key: an exact match. A keyed turn whose key names no
    // bubble here was sent elsewhere (another device), so it is never pinned
    // on this client's newest message. Only an event from before the key
    // existed falls back to the newest composer row while a send is pending.
    const pending = event.clientTurnId
      ? userMessages.find(
          (message) =>
            message.role === 'user' &&
            message.clientId === event.clientTurnId &&
            !message.turnId,
        )
      : currentChat?.pendingClientTurnId
        ? [...userMessages]
            .reverse()
            .find(
              (message) =>
                message.role === 'user' && message.clientId && !message.turnId,
            )
        : undefined;
    if (pending) {
      const index = userMessages.indexOf(pending);
      userMessages[index] = {
        ...pending,
        ...withRecordedAttachments(pending, event.attachments),
        turnId: event.turnId,
        sourceEventId: event.eventId,
        ...(event.fullAccessRefused
          ? { fullAccessRefused: event.fullAccessRefused }
          : {}),
      };
    } else {
      // Other clients (and replay) have no optimistic composer row. Restore
      // the recorded input at the same canonical seam as the turn state.
      userMessages.push({
        id: `event-input:${event.eventId ?? event.turnId}`,
        clientId: `event-input:${event.eventId ?? event.turnId}`,
        sourceEventId: event.eventId,
        role: 'user',
        content: turnInput.prompt ?? promptText ?? '',
        ...(turnInput.sender ? { sender: turnInput.sender } : {}),
        timestamp: Date.parse(event.createdAt),
        turnId: event.turnId,
        sessionId: event.threadId,
        ...(event.fullAccessRefused
          ? { fullAccessRefused: event.fullAccessRefused }
          : {}),
        ...(isStationCheckBackTurn(event) ? { stationCheckBack: true } : {}),
        ...(isStationMemoryContinuationTurn(event)
          ? { stationMemoryContinuation: true }
          : {}),
        ...(isStationRestartContinuationTurn(event)
          ? { stationRestartContinuation: true }
          : {}),
        ...(isTurnInterruptedContinuationTurn(event)
          ? { turnInterruptedContinuation: true }
          : {}),
        ...(stationTurnOrigin(event)
          ? { stationOrigin: stationTurnOrigin(event) }
          : {}),
      });
    }
  }
  // station#2305: a send that failed client-side (e.g. `transport_timeout`
  // expiring before response headers arrive) may still have landed
  // server-side. When its `turn.started` arrives late, the failure claim is
  // disproved — reconcile the failure artifacts it left behind, and only in
  // the shape that proves this turn IS the failed send: `status === 'error'`
  // means no newer local send intervened, the Retry-action ephemeral is only
  // ever written by the send-failure path, and the held draft still equaling
  // the started turn's prompt ties them together. An edited composer, an
  // unechoed prompt, or another client's turn all fail closed to today's
  // behavior.
  const ephemerals = currentChat?.ephemeralMessages ?? [];
  const reconciledEphemerals = ephemerals.filter(
    (message) => message.action?.label !== 'Retry',
  );
  const lateAfterFailedSend =
    currentChat?.status === 'error' &&
    reconciledEphemerals.length < ephemerals.length &&
    (currentChat?.input ?? '') === event.prompt;
  store.updateChat(event.threadId, {
    ...(event.clientTurnId &&
    currentChat?.messages?.some(
      (message) =>
        message.role === 'user' && message.clientId === event.clientTurnId,
    )
      ? withDeliveryCheck(currentChat, event.clientTurnId, 'started')
      : {}),
    ...(userMessages !== currentChat?.messages
      ? { messages: userMessages }
      : {}),
    ...(lateAfterFailedSend
      ? {
          error: undefined,
          input: '',
          ephemeralMessages: reconciledEphemerals,
        }
      : {}),
    // The dispatch this turn came from has started; the pre-start cancel
    // window it named is over. #2324: a turn the engine opened on its own
    // came from no dispatch — a send this client still has in flight keeps
    // its pre-start window and its optimistic send window.
    ...(isProviderTriggeredTurn(event) ||
    // A keyed turn that is not this client's pending send (another device's)
    // leaves this send's window open.
    (event.clientTurnId !== undefined &&
      currentChat?.pendingClientTurnId !== undefined &&
      event.clientTurnId !== currentChat.pendingClientTurnId)
      ? {}
      : {
          pendingClientTurnId: undefined,
          // #2309: a witnessed turn start closes the optimistic send window,
          // even when the frame's as-of-delivery activity already shows the
          // turn ended.
          sendAwaitingTurnStart: undefined,
        }),
    status: 'sending',
    // A new turn supersedes the previous turn's transient failure. Its
    // failure card remains in the transcript until the durable projection
    // reconciles it, but the current chat status must not inherit the error.
    error: undefined,
    droppedModel: undefined,
    orchestrationTurnOpen: true,
    // archive#1410: the identity of the turn whose text is about to be
    // buffered, so a terminal event for a DIFFERENT turn cannot attach its
    // provenance to this one.
    openTurnId: event.turnId,
    // archive#3352: the shell below is this turn's first and only copy, so it
    // is authoritative again — a reconnect catch-up for the PREVIOUS turn must
    // not leave the projection rendering this one alongside it.
    openTurnShellSuperseded: false,
    // #2304: the turn's clock reads the server's start, not this client's
    // first render of the streaming row. Unparseable → undefined, and the
    // row shows no working duration until a parseable start arrives.
    openTurnStartedAt: parseTurnStartedAt(event.createdAt),
    isProcessingStep: false,
    // Optimistic: the turn has started, so the session is running. Without
    // this, a stale `orchestrationStatus: 'idle'` from the previous turn
    // suppresses the streaming indicator until the provider's
    // session.state-changed round-trips (the "chat looks idle while the
    // agent thinks" bug). The server event remains authoritative and will
    // confirm or correct this value.
    orchestrationStatus: 'running',
    // A fresh turn must not inherit the previous turn's activity hint.
    activityHint: undefined,
    streamingMessage: {
      role: 'assistant',
      content: '',
      contentParts: [],
      ...(isProviderTriggeredTurn(event)
        ? {
            sender: {
              kind: 'provider' as const,
              sessionId: event.threadId,
              engine: event.provider,
            },
          }
        : {}),
    },
    ...(approvalMode
      ? {
          lastAppliedApprovalMode: approvalMode,
          // #2436: the server applies the recorded posture at every turn
          // start, so a refused full access is refused again each turn; the
          // chip says it needs a restart rather than "next turn".
          approvalEscalationRejected:
            event.metadata?.approvalEscalationRejected === true,
        }
      : {}),
    // #3290: each turn says whether it could take the recorded posture; a
    // turn that ran on the engine's own settings reports no mode at all.
    approvalTakeoverFailed: event.metadata?.approvalTakeoverFailed === true,
    ...(event.metadata?.approvalTakeoverFailed === true && !approvalMode
      ? { lastAppliedApprovalMode: undefined }
      : {}),
    ...(effectiveModel
      ? { model: effectiveModel, orchestrationModel: effectiveModel }
      : {}),
    ...(acceptedExplicitChoice
      ? {
          requestedModel: undefined,
          requestedModelSource: undefined,
          ...(modelControlOptionsMatch(
            currentChat?.requestedProviderOptions,
            effectiveModelOptions,
          )
            ? {
                requestedProviderOptions: pendingNonModelOptions(
                  currentChat?.requestedProviderOptions,
                ),
              }
            : {}),
          ...(currentChat?.requestedModel !== null
            ? { modelSource: currentChat?.requestedModelSource }
            : {}),
        }
      : {}),
    ...(effectiveModel
      ? {
          providerOptions: replaceModelControlOptions(
            currentChat?.providerOptions ?? {},
            effectiveModelOptions,
          ),
        }
      : {}),
  });
}

/** Revalidate a busy open snapshot. Callers first match the ended turn. */
function conversationRefreshPatch(
  chat: ChatUIState | undefined,
  threadId: string,
) {
  return chat?.conversationId &&
    chat.currentSessionId === threadId &&
    chat.conversationOpenState?.status === 'resolved' &&
    !chat.conversationOpenState.canContinue
    ? { conversationOpenPending: true, conversationOpenFailed: false }
    : {};
}

export function handleTurnCompletedEvent(
  apiBase: string,
  event: Extract<OrchestrationEvent, { method: 'turn.completed' }>,
  /** archive#1410: envelope carried beside this frame, when the server sent one. */
  provenance?: unknown,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  // archive#1410: commit the streaming shell only when this terminal event
  // closes the turn whose text is actually buffered.
  //
  // Adapters emit a terminal for an EARLIER turn after the next one has
  // started streaming. Committing then would cut turn B's answer in two, and
  // stamping it would publish B's text under turn A's envelope. A's own
  // settlement below still happens, and a reload agrees: the projection
  // applies the same guard.
  //
  // No known open id means the turn's `turn.started` fell outside this
  // connection's window; the terminal is then the only identity available
  // and adopting it is correct. This mirrors `adoptTerminalIdentity` in
  // `runtime-event-projection.ts` exactly.
  const currentChat = chatStore.getChatForExecutionSession(event.threadId);
  const openTurnId = currentChat?.openTurnId;
  const historyRevision = currentChat?.orchestrationHistoryRevision ?? 0;
  const closesOpenTurn = !endsAnotherTurn(currentChat, event);

  // A reply stored out of line is not known here; the streamed text stands.
  const outputText =
    typeof event.outputText === 'string' ? event.outputText : undefined;
  if (closesOpenTurn)
    finalizeAssistantTurn(
      event.threadId,
      outputText,
      {
        turnId: event.turnId ?? openTurnId,
        createdAt: event.createdAt,
        provenance,
        answerEligible: event.finishReason !== 'cancelled',
      },
      station,
    );
  chatStore.updateChat(event.threadId, {
    orchestrationHistoryRevision: historyRevision + 1,
    // #3071: a cancelled completion (an engine confirming a stop) settles
    // the requests that name this turn, by the shared rule; an ordinary
    // completion settles none. Read after `finalizeAssistantTurn`'s write.
    ...settlePendingApprovalsOnTurnEnd(
      chatStore.getChatForExecutionSession(event.threadId),
      event,
    ),
    ...(closesOpenTurn &&
      conversationRefreshPatch(currentChat, event.threadId)),
  });
  // Queue settlement is independent of the live streaming shell: provider
  // turn identity is exact evidence even for a delayed terminal event.
  const chatKey =
    chatStore.getChatKeyForExecutionSession(event.threadId) ?? event.threadId;
  reconcileDurableTurn(chatKey, event.turnId, station);
  if (closesOpenTurn) {
    notifyTurnTerminal({
      station,
      threadId: event.threadId,
      turnId: event.turnId,
      provider: event.provider,
      kind: 'completed',
      cancelled: event.finishReason === 'cancelled',
      providerTurn: isProviderTriggeredTurn(event),
      closedWithoutResult: event.metadata?.closedWithoutResult !== undefined,
      text: outputText?.trim()
        ? outputText
        : chatStore
            .getChatForExecutionSession(event.threadId)
            ?.messages?.slice()
            .reverse()
            .find(
              (message) =>
                message.role === 'assistant' && message.turnId === event.turnId,
            )?.content,
    });
  }
  // The queue waits for the open turn's own end.
  if (closesOpenTurn && !isReplayThread(event.threadId)) {
    drainQueuedMessageOnTurnCompleted(
      apiBase,
      chatKey,
      undefined,
      undefined,
      station,
    );
  }
}

export function handleTurnAbortedEvent(
  event: Extract<OrchestrationEvent, { method: 'turn.aborted' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chatKey =
    chatStore.getChatKeyForExecutionSession(event.threadId) ?? event.threadId;
  reconcileDurableTurn(chatKey, event.turnId, station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  const historyRevision = chat?.orchestrationHistoryRevision ?? 0;
  // #2324 delta review M-2: the same turn-identity guard the completion
  // handler applies. A send withdrawn or cancelled while it was still queued
  // behind another turn ends with a bare `turn.aborted` for ITS id while that
  // other turn — often one the engine opened on its own — is open and
  // streaming. That abort must not tear down the open turn's stream or mark
  // the chat idle; it only ends the waiting send.
  //
  // #3071: whichever branch below, the aborted turn's own requests are
  // settled by the shared rule — the same fold a snapshot's `openRequestIds`
  // already reflects — and a request naming no turn, or another turn, stays.
  const settledApprovals = settlePendingApprovalsOnTurnEnd(chat, event);
  if (endsAnotherTurn(chat, event)) {
    chatStore.updateChat(chatKey, {
      orchestrationHistoryRevision: historyRevision + 1,
      ...settledApprovals,
      // Replay drops a recovery abort for a turn that had completed.
      ...(event.recoveryTerminal
        ? {}
        : { messages: withoutRevokedAnswer(chat?.messages, event) }),
      ...(chat?.sendAwaitingTurnStart
        ? { sendAwaitingTurnStart: undefined, pendingClientTurnId: undefined }
        : {}),
    });
    return;
  }
  const reason = abortReasonForDisplay(event.reason);
  chatStore.updateChat(chatKey, {
    ...settledApprovals,
    ...(chat ? { messages: withoutRevokedAnswer(chat.messages, event) } : {}),
    status: 'idle',
    // station#2235: a recovery-synthesized abort is not an engine failure
    // to report — the interrupted-turn banner (the session.state-changed
    // event carrying interruptedTurnBoundary, published right after this
    // abort) owns the user-visible copy. Stamping its reason as the chat's
    // error would leave a permanent error bar under a banner that already
    // says the turn was interrupted.
    ...(event.recoveryTerminal === true ? {} : { error: reason }),
    orchestrationStatus: 'aborted',
    orchestrationTurnOpen: false,
    openTurnId: undefined,
    streamingMessage: undefined,
    isProcessingStep: false,
    activityHint: undefined,
    orchestrationHistoryRevision: historyRevision + 1,
    ...conversationRefreshPatch(chat, event.threadId),
  });
  notifyTurnTerminal({
    station,
    threadId: event.threadId,
    turnId: event.turnId,
    provider: event.provider,
    kind: 'aborted',
    providerTurn: isProviderTriggeredTurn(event),
    reason,
  });
}

export function handleRuntimeErrorEvent(
  event: Extract<OrchestrationEvent, { method: 'runtime.error' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  // Codex may still resolve this turn, so a deferred error does not end it.
  if (isDeferredRetriableTurnError(event)) {
    const chat = chatStore.getChatForExecutionSession(event.threadId);
    if (
      !chat?.orchestrationTurnOpen ||
      (event.turnId && chat.openTurnId && event.turnId !== chat.openTurnId)
    )
      return;
    const detail = /timeout|timed out/i.test(event.message)
      ? 'Response timed out'
      : /rate.limit|429/i.test(event.message)
        ? 'Rate limited'
        : undefined;
    chatStore.updateChat(event.threadId, {
      activityHint: { kind: 'retrying', detail },
    });
    return;
  }
  // archive#3451 (corrected wording, not code):
  // `RuntimeErrorEvent extends CanonicalRuntimeEventBase`, which carries an
  // optional TOP-LEVEL `turnId` — publishers set it there (muse-adapter.ts,
  // bedrock-adapter.ts's `publishTurnFailure`, codex's `'error'`/
  // `turn.status:'failed'` sites all do), never inside `details`. Reading
  // only `event.details?.turnId` meant this reconcile never fired for any of
  // them, so a turn dispatched through the durable offline queue stayed
  // `accepted` forever. `event.details?.turnId` is checked FIRST below — no
  // `src-server` producer ever sets it, so keeping it primary is harmless —
  // and `event.turnId` is the fallback that actually closes the gap for
  // every real producer.
  const terminalTurnId = event.details?.turnId ?? event.turnId;
  if (typeof terminalTurnId === 'string') {
    reconcileDurableTurn(
      chatStore.getChatKeyForExecutionSession(event.threadId) ?? event.threadId,
      terminalTurnId,
      station,
    );
  }
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  const notifyFailure = (reason: string) => {
    notifyTurnTerminal({
      station,
      threadId: event.threadId,
      turnId:
        typeof terminalTurnId === 'string' ? terminalTurnId : chat?.openTurnId,
      provider: event.provider,
      kind: 'error',
      providerTurn: isProviderTriggeredTurn(event),
      reason,
      ...(event.code === MODEL_PROVIDER_AMBIGUOUS_CODE
        ? { failureCode: event.code }
        : {}),
    });
  };
  if (endsAnotherTurn(chat, event)) {
    // The transcript says which turn failed, below the open answer. A card
    // here would read as the open turn's own failure.
    chatStore.updateChat(event.threadId, {
      orchestrationHistoryRevision:
        (chat?.orchestrationHistoryRevision ?? 0) + 1,
    });
    notifyFailure(event.message);
    return;
  }
  // Surface the error inline (mirroring the durable projection, which renders
  // runtime errors as a text part so a failed turn does not
  // render blank and the message survives turn finalization.
  const streamingMessage =
    chat?.streamingMessage || createAssistantStreamingMessage();
  // A repeat is only compacted after this handler closed the current turn.
  // `turn.started` opens it again, so identical errors from a later turn
  // remain distinct and retain their retry marker boundary. Dedup always
  // compares the RAW `event.message` — independent of how it is displayed
  // below — so a terminal-session classification's translated text does not
  // change what counts as "the same failure repeating".
  const repeatsCurrentTurn =
    !chat?.orchestrationTurnOpen && chat?.error === event.message;
  // archive#1827: the streaming bubble is literally "the chat's only
  // content" a dead engine binding used to leave behind (the ticket's
  // reported symptom) — translate it through the same table
  // `ChatDockBody`'s marker rendering already uses, instead of showing the
  // engine's raw prose as if it were an ordinary reply. Every other
  // `runtime.error` without either supported code keeps today's exact raw
  // `event.message` display — unchanged.
  const translation =
    event.code === ENGINE_SESSION_BINDING_DEAD_CODE ||
    event.code === ENGINE_MEMORY_EXHAUSTED_CODE ||
    event.code === ENGINE_SIGN_IN_REQUIRED_CODE ||
    event.code === ENGINE_TURN_FAILED_CODE
      ? translateChatError({
          message: event.message,
          code: event.code,
          engineId: event.provider,
        })
      : undefined;
  // This text stays in the chat's past. The card and the notice at the box
  // say what to do now, and stop saying it once the engine is signed in.
  const recorded = translation?.signIn
    ? signedInAgainTranslation(
        engineNamedInRefusal(event.message) ??
          engineDisplayLabel(event.provider) ??
          undefined,
        true,
      )
    : translation;
  // The hint follows the server's last open-read answer on what this caller
  // may do here, the same rule the error card and reloaded bubble apply. It
  // is baked into the bubble's text at error time; an answer that changes
  // later shows once the chat is reloaded and the part is re-rendered from
  // the projection (MessageContent).
  const errorPartPrefix = recorded
    ? formatChatErrorDisplay(
        recorded,
        chat?.conversationOpenState?.callerAccess,
      )
    : event.message;
  const previousPart = streamingMessage.contentParts?.at(-1);
  const previousPartCount =
    repeatsCurrentTurn && previousPart?.type === 'text'
      ? repeatCount(previousPart.content || '', errorPartPrefix)
      : null;
  const repeatedCount = previousPartCount ? previousPartCount + 1 : 1;
  const nextParts =
    previousPartCount && previousPart
      ? [
          ...(streamingMessage.contentParts || []).slice(0, -1),
          {
            ...previousPart,
            content: repeatedErrorText(errorPartPrefix, repeatedCount),
          },
        ]
      : [
          ...(streamingMessage.contentParts || []),
          {
            type: 'text' as const,
            content: errorPartPrefix,
            // Not something the agent did: the message can still go out as it is.
            ...(translation?.signIn ? { failureText: true } : {}),
          },
        ];
  // archive#1827: the code rides along in the marker (`[CHAT_ERROR:code]`)
  // so `ChatDockBody`'s marker rendering can classify it the same way
  // without re-deriving from prose — see that file's parsing of this exact
  // shape. Absent code keeps the original `[CHAT_ERROR]` shape byte-for-byte.
  const markerPrefix = `[SYSTEM_EVENT] [CHAT_ERROR${
    event.code ? `:${event.code}` : ''
  }] ${event.message}`;
  // the turn this failure is ABOUT. An attributed
  // error names it; an unattributed one ends whichever turn was open when it
  // arrived, which is the honest attribution and the one the transcript's
  // pruning reads. `undefined` (a failure with no turn context at all) leaves
  // the marker unscoped, and unscoped markers are never pruned.
  //
  // The third fallback matters: this handler CLOSES the turn it reports on
  // (`openTurnId: undefined` below), so a second error for that same turn —
  // the repeat-compaction case — arrives with no open turn to inherit. The
  // latest existing card's turn is the one still being talked about.
  const latestMarkerTurnId = [...(chat?.messages ?? [])]
    .reverse()
    .find((message) => isChatErrorMarker(message))?.turnId;
  const failedTurnId = event.turnId ?? chat?.openTurnId ?? latestMarkerTurnId;
  // Markers for EARLIER turns are no longer about this conversation's latest
  // failure: a second failure must replace the first card, not sit beside it.
  const priorMessages = [
    ...pruneStaleFailureMarkers(chat?.messages || [], failedTurnId),
  ];
  const isSameTurnMarker = (message: (typeof priorMessages)[number]) =>
    failedTurnId !== undefined &&
    message.turnId === failedTurnId &&
    isChatErrorMarker(message);
  // Keep content that was already visible when the turn failed. The error
  // card owns the explanation; it must not replace the partial answer/tools.
  if (
    !repeatsCurrentTurn &&
    !priorMessages.some(isSameTurnMarker) &&
    (streamingMessage.content?.trim() ||
      streamingMessage.contentParts?.some(
        (part) =>
          (part.type === 'text' && part.content?.trim()) ||
          part.type === 'tool-invocation',
      ))
  ) {
    priorMessages.push({
      id: `interrupted:${event.threadId}:${failedTurnId ?? event.eventId}`,
      role: 'assistant',
      content: streamingMessage.content ?? '',
      contentParts: streamingMessage.contentParts,
      timestamp: Date.now(),
      sessionId: event.threadId,
      turnId: failedTurnId,
      answerEligible: false,
    });
  }
  const previousMarker = priorMessages.at(-1);
  const previousMarkerCount =
    repeatsCurrentTurn && previousMarker?.role === 'user'
      ? repeatCount(previousMarker.content, markerPrefix)
      : null;
  const messages =
    previousMarkerCount && previousMarker
      ? [
          ...priorMessages.slice(0, -1),
          {
            ...previousMarker,
            content: `${markerPrefix} (repeated ${previousMarkerCount + 1}×)`,
            timestamp: Date.now(),
            ...(failedTurnId ? { turnId: failedTurnId } : {}),
          },
        ]
      : [
          ...priorMessages.filter((message) => !isSameTurnMarker(message)),
          {
            role: 'user' as const,
            content: markerPrefix,
            timestamp: Date.now(),
            ...(failedTurnId ? { turnId: failedTurnId } : {}),
          },
        ];
  chatStore.updateChat(event.threadId, {
    ...((!chat?.openTurnId ||
      !terminalTurnId ||
      chat.openTurnId === terminalTurnId) &&
      conversationRefreshPatch(chat, event.threadId)),
    activityHint: undefined,
    status: 'error',
    error: event.message,
    orchestrationStatus: 'errored',
    // Mirrors the server fold: no adapter emits a terminal turn event on
    // failure, so runtime.error closes the turn (archive#761).
    orchestrationTurnOpen: false,
    openTurnId: undefined,
    streamingMessage: {
      ...streamingMessage,
      contentParts: nextParts,
    },
    // archive#1207: this event is also how a silent stall on the
    // station-agent adapter's inner /chat bridge surfaces (no dedicated
    // `turn.failed` method exists — `runtime.error` IS the terminal-failure
    // signal for this path, see `failTurn` in `station-agent-adapter.ts`).
    // Append the exact `[SYSTEM_EVENT] [CHAT_ERROR]` marker shape the direct
    // `/chat` path persists server-side (`chat-lifecycle.ts`) so
    // `ChatDockBody`'s ALREADY-WORKING "Send again" rendering
    // (`findPrecedingUserTurn`, archive#797) picks it up for free instead of a
    // second bespoke retry mechanism — this module has no access to
    // `sendMessage` (a hook closure), but `ChatDockBody` already does.
    // Client/session-only (not server-persisted like the direct path's
    // marker), so unlike that path it does not survive a reload — disclosed
    // gap, tracked as follow-up.
    messages,
    orchestrationHistoryRevision: (chat?.orchestrationHistoryRevision ?? 0) + 1,
  });
  notifyFailure(errorPartPrefix);
}

/**
 * Warnings that state how the whole session runs, not something that just
 * happened: the engine keeps its own approval posture instead of asking
 * Station. They belong with the conversation they describe. As a floating
 * toast, the four-line Muse notice sat over the person's own first message
 * on a phone; in the transcript it takes its own row and has its own ×.
 */
const SESSION_POSTURE_WARNING_CODES: ReadonlySet<string> = new Set([
  MUSE_SERVE_UNAVAILABLE_CODE,
  ACP_APPROVAL_TAKEOVER_FAILED_CODE,
  // The engine runs its own default agent rather than the one this chat was
  // started with: part of the conversation, not a passing toast.
  ACP_AGENT_PROJECTION_UNAPPLIED_CODE,
  // The engine could not reload this conversation and runs a new session:
  // what it holds differs from the transcript from here on.
  ACP_SESSION_STARTED_FRESH_CODE,
]);

/**
 * Warnings the transcript projection itself draws, from the stored event, as
 * a marker row: an in-place engine rewind (`sessionRewoundMarker`), which
 * also marks the turns it hid. Neither a toast nor a second notice.
 */
const TRANSCRIPT_DRAWN_WARNING_CODES: ReadonlySet<string> = new Set([
  ACP_SESSION_REWOUND_CODE,
  // A rewind applied late: the projection draws its own marker row.
  ACP_SESSION_REWOUND_LATE_CODE,
]);

/**
 * Put a session-posture warning in its chat's transcript, once. Returns false
 * when no open chat owns the session (the dispatcher drops such events today),
 * so the caller would still say it as a toast.
 */
function noteSessionPostureWarning(
  threadId: string,
  message: string,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chatKey = chatStore.getChatKeyForExecutionSession(threadId);
  if (!chatKey) return false;
  const chat = chatStore.getSnapshot()[chatKey];
  const shown = chat?.ephemeralMessages?.some(
    (notice) => notice.role === 'system' && notice.content === message,
  );
  if (!shown)
    chatStore.addEphemeralMessage(chatKey, {
      role: 'system',
      endsWhen: 'dismissed',
      content: message,
    });
  return true;
}

export function handleRuntimeWarningEvent(
  event: Extract<OrchestrationEvent, { method: 'runtime.warning' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  if (
    event.code !== undefined &&
    TRANSCRIPT_DRAWN_WARNING_CODES.has(event.code)
  )
    return;
  if (
    !isReplayThread(event.threadId) &&
    !(
      event.code !== undefined &&
      SESSION_POSTURE_WARNING_CODES.has(event.code) &&
      noteSessionPostureWarning(event.threadId, event.message, station)
    )
  ) {
    toastStore.upsert({
      message: event.message,
      sessionId: event.threadId,
      dedupeKey: `runtime-warning:${event.code}:${event.message}`,
      tone: 'warning',
      duration: 5000,
    });
  }

  // archive#727 item 1b (CRITICAL): a mid-session escalation to 'never'
  // that the adapter rejected (no allowDangerouslySkipPermissions granted
  // at spawn) must not leave the composer chip showing a posture that
  // never actually applied. The adapter reports which mode IS actually in
  // effect.
  // #3290: the engine kept what it ran before; the chip must not show the
  // pick as applied (the same turn's `turn.started` also says so).
  if (event.code === ACP_APPROVAL_TAKEOVER_FAILED_CODE) {
    const kept = event.details?.appliedApprovalMode;
    chatStore.updateChat(event.threadId, {
      approvalTakeoverFailed: true,
      lastAppliedApprovalMode:
        isApprovalMode(kept) && kept !== 'connection-default'
          ? kept
          : undefined,
    });
  }
  if (event.code === APPROVAL_ESCALATION_REQUIRES_RESTART_CODE) {
    // The refusal is the engine's report of what still applies (#2436). The
    // recorded full access stays the conversation's decision — the server
    // will apply it to the next session that spawns — so the chip shows it
    // refused, not reverted.
    const revertTo = event.details?.revertToApprovalMode;
    chatStore.updateChat(event.threadId, {
      approvalEscalationRejected: true,
      ...(isApprovalMode(revertTo) && revertTo !== 'connection-default'
        ? { lastAppliedApprovalMode: revertTo }
        : {}),
    });
  }
}
