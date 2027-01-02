import {
  isApprovalMode,
  isEngineApprovalReviewer,
} from '@kontourai/station-contracts/provider';
import type {
  StationStateScope,
  StationStateSource,
} from '../../connections/station-state';
import type { ChatUIState } from '../../contexts/active-chats-state';
import {
  type ActiveChatsStore,
  activeChatsStore,
} from '../../contexts/active-chats-store';
import { toastStore } from '../../contexts/ToastContext';
import { foldApprovalPosture } from '../../utils/approvalMode';
import { serverTurnLive } from '../../utils/conversation-activity';
import {
  acknowledgesModelRequest,
  modelControlOptionsMatch,
  pendingNonModelOptions,
  replaceModelControlOptions,
  updateModelRuntimeOption,
} from '../../utils/modelCapabilities';
import { finalizeAssistantTurn } from './assistantTurn';
import { backgroundTasksAfterSessionEnds } from './childWorkHandlers';
import { eventStreamPosition } from './streamPosition';
import { observeStopSettled } from './turnAttentionNotifications';
import type { OrchestrationEvent } from './types';

export function handleSessionEngineModeObservedEvent(
  event: Extract<
    OrchestrationEvent,
    { method: 'session.engine-mode-observed' }
  >,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (chat && typeof event.modeId === 'string' && event.modeId.length > 0)
    chatStore.updateChat(
      event.threadId,
      observedEngineModeUpdates(event.modeId, chat),
    );
}

export function observedEngineModeUpdates(
  modeId: string,
  chat: Pick<ChatUIState, 'requestedProviderOptions'> | undefined,
): Partial<ChatUIState> {
  const requested = chat?.requestedProviderOptions;
  const remaining =
    requested?.mode === modeId
      ? updateModelRuntimeOption(requested, 'mode', undefined)
      : undefined;
  return {
    currentModeId: modeId,
    ...(remaining
      ? {
          requestedProviderOptions:
            Object.keys(remaining).length > 0 ? remaining : undefined,
        }
      : {}),
  };
}

export function handleSessionLifecycleEvent(
  event: Extract<
    OrchestrationEvent,
    { method: 'session.started' | 'session.configured' }
  >,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  // Only session.configured carries a resolved approvalMode (archive#727) —
  // session.started fires first and has none, so this
  // must not overwrite an existing lastAppliedApprovalMode with undefined.
  const approvalMode =
    event.method === 'session.configured' &&
    isApprovalMode(event.metadata?.approvalMode)
      ? event.metadata.approvalMode
      : undefined;
  const effectiveModel =
    event.method === 'session.configured' &&
    typeof event.metadata?.effectiveModel === 'string'
      ? event.metadata.effectiveModel
      : undefined;
  const effectiveModelOptions =
    event.method === 'session.configured' &&
    event.metadata?.effectiveModelOptions &&
    typeof event.metadata.effectiveModelOptions === 'object' &&
    !Array.isArray(event.metadata.effectiveModelOptions)
      ? (event.metadata.effectiveModelOptions as Record<string, unknown>)
      : undefined;
  const currentChat = chatStore.getChatForExecutionSession(event.threadId);
  const reportedMode =
    event.method === 'session.configured' &&
    typeof event.metadata?.acpSessionMode === 'string'
      ? event.metadata.acpSessionMode
      : undefined;
  const observedMode = reportedMode
    ? observedEngineModeUpdates(reportedMode, currentChat)
    : {};
  const remainingAfterMode = Object.hasOwn(
    observedMode,
    'requestedProviderOptions',
  )
    ? observedMode.requestedProviderOptions
    : currentChat?.requestedProviderOptions;
  // #4162: a Session's engine connection is fixed when it starts, and the
  // server stamps it on that Session's own `session.started`. Without this a
  // successor Session on another connection kept its predecessor's id.
  // Station's own engine runs on no connection.
  const startedConnection: Partial<ChatUIState> =
    event.method !== 'session.started'
      ? {}
      : typeof event.metadata?.connectionId === 'string'
        ? {
            agentConnectionId: event.metadata.connectionId,
            agentConnectionObservedFor: event.threadId,
          }
        : event.provider === 'station-agent'
          ? {
              agentConnectionId: undefined,
              agentConnectionObservedFor: event.threadId,
            }
          : {};
  chatStore.updateChat(event.threadId, {
    provider: event.provider,
    orchestrationProvider: event.provider,
    ...(currentChat?.orchestrationProvider !== event.provider
      ? { orchestrationDurability: undefined }
      : {}),
    orchestrationSessionStarted: true,
    ...startedConnection,
    ...(event.method === 'session.started'
      ? {
          reportedApprovalReviewer:
            event.provider === 'codex' &&
            isEngineApprovalReviewer(event.metadata?.reportedApprovalReviewer)
              ? event.metadata.reportedApprovalReviewer
              : undefined,
        }
      : {}),
    ...(approvalMode ? { lastAppliedApprovalMode: approvalMode } : {}),
    ...observedMode,
    ...(effectiveModel
      ? { model: effectiveModel, orchestrationModel: effectiveModel }
      : {}),
    ...(acknowledgesModelRequest(
      currentChat?.requestedModel,
      currentChat?.defaultModel,
      effectiveModel,
    )
      ? {
          requestedModel: undefined,
          requestedModelSource: undefined,
          ...(modelControlOptionsMatch(
            currentChat?.requestedProviderOptions,
            effectiveModelOptions,
          )
            ? {
                requestedProviderOptions:
                  pendingNonModelOptions(remainingAfterMode),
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

// A session that reaches one of these states is dead or permanently
// settled — it can never itself clear a live "still working" affordance
// (a background task registry entry, a thinking/compacting hint), so the
// client must clear them here or the banner/"Thinking…" indicator is
// stuck forever. Mirrors the activityHint: undefined idiom already used by
// turnHandlers' turn.aborted/runtime.error handling for the equivalent
// per-turn case.
const TERMINAL_SESSION_STATES = new Set([
  'completed',
  'aborted',
  'errored',
  'exited',
]);
type SessionActivityStore = Pick<
  ActiveChatsStore,
  'getSnapshot' | 'updateChat'
> &
  Partial<Pick<ActiveChatsStore, 'getChatForExecutionSession'>>;

export function handleSessionStateChangedEvent(
  event: Extract<OrchestrationEvent, { method: 'session.state-changed' }>,
  store: SessionActivityStore = activeChatsStore,
  station?: StationStateSource,
) {
  if (typeof station === 'object') store = activeChatsStore.forStation(station);
  // archive#1076: `to` is the provider's coarse PROCESS status — 'running' means
  // the runtime attached, not that a turn is open. Mirror the archive#1034 snapshot
  // guard using the client's turn fold (orchestrationTurnOpen — set by
  // turn.started, cleared by terminal turn events, reseeded from the
  // snapshot's hasActiveTurn). `status === 'sending'` alone is NOT a valid
  // fold: an in-turn approval drops status to 'idle', and the post-approval
  // 'running' state-change must re-engage the shell. The
  // optimistic local send still counts — it covers the window before the
  // server's first turn event, which the fold cannot yet know about. For
  // state-first adapters a non-initiating client may see a brief idle blip
  // between state-changed('running') and turn.started; that self-corrects
  // on the very next event and is strictly better than trusting process
  // status (the bug this closes).
  const chat =
    store.getChatForExecutionSession?.(event.threadId) ??
    store.getSnapshot()[event.threadId];
  // #2309: the server's record answers first; the legacy fold is the
  // older-server path.
  const turnActive =
    serverTurnLive(chat) ??
    (chat?.orchestrationTurnOpen === true || chat?.status === 'sending');
  // station#2235: the boot-time interrupted-turn recovery stamps
  // needs_input on a turn whose owner died. That turn will never produce a
  // terminal event of its own (unless the recovery's own turn.aborted,
  // published just before this banner, arrives first), so a live client
  // must converge its shell here: the streaming row, the pending grants,
  // and their toasts all name a turn that can never settle them. Gated on
  // the provenance field, never on the state vocabulary — any future
  // producer of a bare needs_input must not inherit this.
  const interruptedTurn =
    event.interruptedTurnBoundary?.boundaryId !== undefined;
  // Lost observation retires the streaming shell, but only boot interruption
  // establishes that the request registry died. Keep pending grants separate.
  const observationLost = event.turnObservationLost;
  if (
    observationLost &&
    ((chat?.currentSessionId && chat.currentSessionId !== event.threadId) ||
      (chat?.openTurnId && chat.openTurnId !== observationLost.providerTurnId))
  )
    return;
  if (interruptedTurn) {
    // The approval registry died with the owning process: no
    // `request.resolved` will ever arrive for these, so leaving them would
    // strand the grants UI alongside the dead shell.
    for (const toastId of (chat?.approvalToasts ?? new Map()).values()) {
      toastStore.dismiss(toastId);
    }
  }
  store.updateChat(event.threadId, {
    status: event.to === 'running' && turnActive ? 'sending' : 'idle',
    provider: event.provider,
    orchestrationProvider: event.provider,
    ...(chat?.orchestrationProvider !== event.provider
      ? { orchestrationDurability: undefined }
      : {}),
    orchestrationStatus:
      event.to === 'running' && !turnActive ? 'idle' : event.to,
    orchestrationSessionStarted: true,
    ...(interruptedTurn || observationLost
      ? {
          orchestrationTurnOpen: false,
          openTurnId: undefined,
          streamingMessage: undefined,
          isProcessingStep: false,
          activityHint: undefined,
        }
      : {}),
    ...(interruptedTurn
      ? {
          pendingApprovals: [],
          answeredApprovals: [],
          pendingApprovalTurnIds: {},
          approvalToasts: new Map(),
        }
      : {}),
    ...(TERMINAL_SESSION_STATES.has(event.to)
      ? {
          activityHint: undefined,
          // #2456: this session's children end with it; a sibling session of
          // the same chat keeps its own (R1).
          backgroundTasks: backgroundTasksAfterSessionEnds(
            event.threadId,
            station,
          ),
        }
      : {}),
  });
}

export function handleSessionExitedEvent(
  event: Extract<OrchestrationEvent, { method: 'session.exited' }>,
  store: SessionActivityStore = activeChatsStore,
  station?: StationStateSource,
) {
  if (typeof station === 'object') store = activeChatsStore.forStation(station);
  const chat = store.getSnapshot()[event.threadId];
  // A session the conversation has moved past (a stopped never-used
  // predecessor shares the chat's key) says nothing about the live one.
  if (chat?.currentSessionId && chat.currentSessionId !== event.threadId)
    return;
  if (chat?.streamingMessage || chat?.orchestrationTurnOpen) {
    // Engine death used to tear down the streaming shell without committing
    // the buffered answer (replay: in-flight-content-dropped-on-session-exit).
    finalizeAssistantTurn(
      event.threadId,
      undefined,
      {
        turnId: chat.openTurnId,
        createdAt: event.createdAt,
        answerEligible: false,
      },
      typeof station === 'object' ? station : undefined,
    );
  }
  store.updateChat(event.threadId, {
    status: 'idle',
    orchestrationStatus: 'exited',
    orchestrationTurnOpen: false,
    orchestrationSessionStarted: false,
    activityHint: undefined,
    backgroundTasks: backgroundTasksAfterSessionEnds(event.threadId, station),
    // #2880: the note speaks for a live engine that may still acknowledge;
    // once the session has ended, nothing will.
    unacknowledgedDecisions: [],
  });
}

/**
 * #2436: a recorded approval-posture decision, from any device. Folded by
 * the server's own order (the frame's global sequence), never by arrival.
 */
export function handleApprovalModeSetEvent(
  event: Extract<OrchestrationEvent, { method: 'session.approval-mode-set' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const update = foldApprovalPosture(
    chatStore.getChatForExecutionSession(event.threadId),
    event.approvalMode,
    eventStreamPosition(event),
  );
  if (Object.keys(update).length > 0)
    chatStore.updateChat(event.threadId, update);
}

export function handleSessionStopSettledEvent(
  event: Extract<OrchestrationEvent, { method: 'session.stop-settled' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  observeStopSettled(event, station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (chat?.streamingMessage || chat?.orchestrationTurnOpen) {
    finalizeAssistantTurn(
      event.threadId,
      undefined,
      {
        turnId: event.turnId ?? chat.openTurnId,
        createdAt: event.createdAt,
        answerEligible: false,
      },
      station,
    );
  }
}
