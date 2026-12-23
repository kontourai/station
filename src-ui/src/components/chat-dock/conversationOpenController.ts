import type {
  ConversationListItem,
  ConversationOpenResolution,
} from '@kontourai/station-contracts/orchestration';
import { readProviderDurabilityProfile } from '@kontourai/station-contracts/provider';
import { EXECUTION_MODE } from '@kontourai/station-contracts/tool';
import { StationRequestAuthorityError } from '@kontourai/station-sdk/client';
// Static: this module is itself a lazy chunk, so the open client loads with
// it instead of as a third chunk after it.
import { resolveConversationOpen } from '@kontourai/station-sdk/conversation-open';
import type { StationConnection } from '../../connections/station-connection';
import { chatBelongsToStation } from '../../connections/station-state';
import type { ChatUIState } from '../../contexts/active-chats-state';
import type { workObservation } from '../../contexts/work-observation';
import { newerConversationActivity } from '../../utils/conversation-activity';
import { currentOptionNames } from '../../utils/modelCapabilities';

export type ConversationOpenRecovery = {
  conversation: Pick<ConversationListItem, 'id' | 'title'>;
  status: 'missing-session' | 'unavailable' | 'error';
  /** The server's answer for this caller; absent when the read failed. */
  callerAccess?: ConversationOpenResolution['callerAccess'];
};

export type ConversationOpenCommit =
  | { kind: 'recovery'; recovery: ConversationOpenRecovery }
  | { kind: 'opened'; tabId: string; patch: Partial<ChatUIState> };

interface ConversationOpenDockEffects {
  apiBase: string;
  connection?: StationConnection;
  observation?: ReturnType<typeof workObservation>;
  open: Parameters<typeof commitConversationOpen>[0]['open'];
  projectName: Parameters<typeof commitConversationOpen>[0]['projectName'];
  findTab: Parameters<typeof commitConversationOpen>[0]['findTab'];
  readChat?: (tabId: string) => Partial<ChatUIState> | undefined;
  agentName?: (agentId: string) => string | undefined;
  updateChat: (tabId: string, patch: Partial<ChatUIState>) => void;
  setRecovery: (recovery: ConversationOpenRecovery | null) => void;
  recoverOnAttachFailure?: boolean;
  /**
   * The caller access last reported for this conversation, if any. A failed
   * read keeps it rather than forgetting it (see the error path below).
   */
  lastCallerAccess?: (
    conversationId: string,
  ) => ConversationOpenRecovery['callerAccess'];
  isCurrent?: () => boolean;
}

export async function resolveConversationOpenAuthoritatively(
  conversationId: string,
  apiBase: string,
  observation?: ReturnType<typeof workObservation>,
  isCurrent?: () => boolean,
  connection?: StationConnection,
): Promise<ConversationOpenResolution> {
  const current = () =>
    isCurrent?.() !== false && (!connection || connection.isCurrent());
  const read = observation?.read(conversationId, 'open', current);
  try {
    if (!current()) throw new StationRequestAuthorityError();
    const resolution = await resolveConversationOpen(
      conversationId,
      connection?.targetApiBase ?? apiBase,
      connection ? { requestScope: connection.requestScope } : undefined,
    );
    if (!current()) throw new StationRequestAuthorityError();
    if (resolution.status === 'unavailable') read?.failed();
    else if (resolution.status === 'resolved')
      read?.observed(
        (resolution.activity ?? resolution.conversation.activity)?.asOfSequence,
      );
    return resolution;
  } catch (error) {
    read?.failed();
    throw error;
  }
}

/** Provider is a model-provider field for native chats; keep the engine domain separate. */
export function conversationExecutionChanged(
  resolution: ConversationOpenResolution,
  previous?: Partial<ChatUIState>,
): boolean {
  if (!previous || resolution.status !== 'resolved') return false;
  const execution = resolution.execution;
  const previousEngine =
    previous.executionMode === EXECUTION_MODE.STATION
      ? 'station-agent'
      : (previous.orchestrationProvider ?? previous.provider);
  const previousEngineConnection =
    previous.executionMode === EXECUTION_MODE.STATION
      ? undefined
      : previous.agentConnectionId;
  return (
    (previous.currentSessionId ?? previous.conversationId) !==
      resolution.currentSessionId ||
    Boolean(
      execution &&
        (previous.agentSlug !== execution.agentId ||
          previous.executionAgentId !== execution.executionAgentId ||
          previousEngine !== execution.provider ||
          previousEngineConnection !== execution.engineConnectionId),
    )
  );
}

/** One total binding patch prevents retry and reload paths from drifting. */
export function conversationOpenPatch(
  resolution: ConversationOpenResolution,
  previous?: Partial<ChatUIState>,
  choice?: {
    /** The confirmed list's match; absent while the list is unknown. */
    validModelIds?: readonly string[];
    /** The list is unknown and nothing is checking it: keep, do not wait. */
    unconfirmed?: true;
    provider?: string;
    engineConnectionId?: string;
    providerOptions?: Record<string, unknown>;
    modelProvider?: { id: string; type: string };
    validModelProviderIds?: readonly string[];
    agentName?: string;
  },
): Partial<ChatUIState> {
  const resolved = resolution.status === 'resolved' ? resolution : undefined;
  const freshContext =
    resolution.status === 'fresh-context-ready' ? resolution : undefined;
  if (freshContext && previous?.currentSessionId) {
    const current = previous.currentSessionId;
    if (
      current !== freshContext.predecessorSessionId &&
      (current !== freshContext.reservedSessionId ||
        previous.agentConnectionObservedFor === current ||
        previous.conversationActivity?.openTurn?.threadId === current ||
        (previous.conversationOpenState?.status === 'resolved' &&
          previous.conversationOpenState.currentSessionId === current))
    )
      return {};
  }
  const execution = resolved?.execution;
  const changedChild = conversationExecutionChanged(resolution, previous);
  const native = execution?.provider === 'station-agent';
  const unknownReplacement = changedChild && !execution;
  const unknownChoice = Boolean(
    execution &&
      !changedChild &&
      previous?.requestedModel &&
      choice?.validModelIds === undefined,
  );
  const pendingChoice = unknownChoice && !choice?.unconfirmed;
  const catalogMatchesExecution = Boolean(
    execution &&
      choice?.provider === execution.provider &&
      choice.engineConnectionId === execution.engineConnectionId &&
      (execution.engineConnectionId !== undefined ||
        execution.provider === 'station-agent'),
  );
  const keepRequested =
    !changedChild &&
    Boolean(
      previous?.requestedModel &&
        (unknownChoice ||
          (catalogMatchesExecution &&
            (!native ||
              (choice?.modelProvider &&
                choice.validModelProviderIds?.includes(
                  choice.modelProvider.id,
                ) &&
                (!previous.providerId ||
                  previous.providerId === choice.modelProvider.id))) &&
            choice?.validModelIds?.includes(previous.requestedModel))),
    );
  const nativeProvider = unknownChoice
    ? previous?.provider
    : keepRequested
      ? choice?.modelProvider?.type
      : undefined;
  const nativeProviderId = unknownChoice
    ? previous?.providerId
    : keepRequested
      ? choice?.modelProvider?.id
      : undefined;
  const nativeDefaultProviderId = unknownChoice
    ? previous?.defaultProviderId
    : keepRequested &&
        previous?.defaultProviderId &&
        choice?.validModelProviderIds?.includes(previous.defaultProviderId)
      ? previous.defaultProviderId
      : undefined;
  const executionPatch: Partial<ChatUIState> = execution
    ? {
        agentSlug: execution.agentId,
        executionAgentId: execution.executionAgentId,
        expectedDefinitionFingerprint: execution.executionAgentId
          ? execution.expectedDefinitionFingerprint
          : undefined,
        agentName: choice?.agentName ?? execution.agentId,
        projectSlug: resolution.conversation.projectSlug,
        projectName:
          previous?.projectSlug === resolution.conversation.projectSlug
            ? previous?.projectName
            : undefined,
        provider: native ? nativeProvider : execution.provider,
        orchestrationProvider: execution.provider,
        orchestrationDurability: readProviderDurabilityProfile(execution),
        executionMode:
          execution.provider === 'station-agent'
            ? EXECUTION_MODE.STATION
            : EXECUTION_MODE.EXTERNAL,
        executionScope: resolution.conversation.projectSlug
          ? 'project'
          : 'global',
        agentConnectionId: execution.engineConnectionId,
        agentConnectionObservedFor: execution.sessionId,
        providerId: native ? nativeProviderId : undefined,
        defaultProviderId: native ? nativeDefaultProviderId : undefined,
        defaultModel: undefined,
        defaultModelSource: undefined,
        model: execution.model ?? execution.acceptedModel,
        orchestrationModel: execution.model ?? execution.acceptedModel,
        modelSource:
          execution.model || execution.acceptedModel ? 'runtime' : 'unknown',
        requestedModel: keepRequested ? previous!.requestedModel : null,
        requestedModelSource: keepRequested
          ? previous!.requestedModelSource
          : 'runtime',
        requestedProviderOptions: unknownChoice
          ? currentOptionNames(previous?.requestedProviderOptions ?? {})
          : keepRequested
            ? (choice?.providerOptions ?? {})
            : {},
        providerOptions: {},
        ...(changedChild
          ? {
              // Clear the predecessor's process status when binding a new child.
              orchestrationStatus: undefined,
              sessionAutoApprove: [],
              pendingApprovals: [],
              answeredApprovals: [],
              pendingApprovalTurnIds: {},
              approvalToasts: new Map(),
              unacknowledgedDecisions: [],
              // Engine reports about the predecessor's session. The
              // recorded posture is the CONVERSATION's and stays, as does a
              // queued pick (#2436).
              lastAppliedApprovalMode: undefined,
              reportedApprovalReviewer: undefined,
              approvalEscalationRejected: undefined,
              approvalTakeoverFailed: undefined,
              currentModeId: null,
              planArtifact: null,
              flowRun: null,
              activityHint: undefined,
              backgroundTasks: [],
              liveUsage: undefined,
              engineMcpServers: undefined,
              engineMcpReconnect: undefined,
              engineMcpComplete: undefined,
              toolCalls: [],
              ephemeralMessages: [],
              // A boundary read may arrive after the new child's live turn.
              // Keep that child's stream; only predecessor state is retired.
              ...(previous?.currentSessionId === execution.sessionId &&
              previous.orchestrationTurnOpen
                ? {}
                : {
                    orchestrationTurnOpen: false,
                    openTurnId: undefined,
                    openTurnShellSuperseded: undefined,
                    streamingMessage: undefined,
                  }),
              pendingClientTurnId: undefined,
              isProcessingStep: false,
              ...(previous?.queuedMessages?.length
                ? {
                    queuedMessageFailure: {
                      reviewReason: 'execution-binding-changed',
                      message:
                        'This conversation changed Agent or Session elsewhere. Review queued messages before retrying.',
                      at: Date.now(),
                    },
                  }
                : {}),
            }
          : {}),
        ...(!changedChild && previous?.requestedModel && !keepRequested
          ? {
              // Said beside the composer until the next turn or pick.
              droppedModel: previous.requestedModel,
            }
          : {}),
      }
    : unknownReplacement
      ? {
          agentSlug: undefined,
          agentName: 'Unknown Agent',
          provider: undefined,
          orchestrationProvider: undefined,
          orchestrationDurability: undefined,
          agentConnectionId: undefined,
          agentConnectionObservedFor: undefined,
          executionMode: undefined,
          model: undefined,
          orchestrationModel: undefined,
          requestedModel: null,
          requestedProviderOptions: {},
          providerOptions: {},
          queuedApprovalMode: undefined,
          approvalPosture: undefined,
          approvalPostureSequence: undefined,
          error:
            "This chat's agent isn't available. Reopen the chat before sending.",
        }
      : {};
  // #2309: the resolution's own activity read is fresher than the row's copy;
  // `mergeChatUpdates` keeps whichever is newest of these and what the chat
  // already holds.
  const activity = newerConversationActivity(
    resolution.conversation.activity,
    resolved?.activity,
  );
  return {
    ...(activity ? { conversationActivity: activity } : {}),
    ...(freshContext
      ? {
          agentSlug: resolution.conversation.agentSlug,
          executionAgentId: undefined,
          expectedDefinitionFingerprint: undefined,
          agentConnectionId: undefined,
          agentConnectionObservedFor: undefined,
          orchestrationProvider: undefined,
          orchestrationModel: undefined,
          orchestrationStatus: undefined,
          orchestrationTurnOpen: false,
          openTurnId: undefined,
          lastAppliedApprovalMode: undefined,
          reportedApprovalReviewer: undefined,
        }
      : {}),
    conversationOpenPending: pendingChoice,
    conversationOpenFailed: unknownReplacement,
    conversationOpenState: resolution,
    title: resolution.conversation.title,
    ...executionPatch,
    executionOnCurrentStation:
      execution?.environment?.kind === 'current' ? true : undefined,
    currentSessionId: undefined,
    orchestrationSessionStarted: false,
    // A resolved open identifies a recorded Session. A fresh-context
    // reservation holds an identity for the next start, without a Session yet.
    ...(resolution.status === 'resolved'
      ? {
          currentSessionId: resolution.currentSessionId,
          orchestrationSessionStarted: true,
        }
      : {}),
  };
}

/** Resolve, open, and bind one picker/recovery row as a single UI command. */
export async function openConversationForDock(
  conversation: ConversationOpenRecovery['conversation'] | string,
  effects: ConversationOpenDockEffects,
): Promise<boolean> {
  const generation = effects.observation?.streamEpochGeneration();
  const isCurrent = () =>
    effects.observation?.streamEpochGeneration() === generation &&
    effects.isCurrent?.() !== false &&
    (!effects.connection || effects.connection.isCurrent());
  let transcriptAvailable = false;
  const shouldShowRecovery = () =>
    typeof conversation !== 'string' &&
    (!transcriptAvailable || effects.recoverOnAttachFailure !== false);
  try {
    const resolution = await resolveConversationOpenAuthoritatively(
      typeof conversation === 'string' ? conversation : conversation.id,
      effects.apiBase,
      effects.observation,
      isCurrent,
      effects.connection,
    );
    if (!isCurrent()) return false;
    transcriptAvailable = resolution.transcript.available;
    const outcome = await commitConversationOpen({
      resolution,
      connection: effects.connection,
      open: effects.open,
      projectName: effects.projectName,
      findTab: effects.findTab,
      isCurrent,
      readChat: effects.readChat,
      agentName: effects.agentName,
    });
    if (!isCurrent()) return false;
    if (outcome.kind === 'recovery') {
      if (!shouldShowRecovery()) return false;
      effects.setRecovery(outcome.recovery);
      return true;
    }
    effects.updateChat(outcome.tabId, outcome.patch);
    effects.setRecovery(null);
    return true;
  } catch {
    if (!isCurrent()) return false;
    if (typeof conversation === 'string' || !shouldShowRecovery()) return false;
    // A failed read says nothing new about this caller's access, so the last
    // answer for the same conversation stands: a retry that fails must not
    // bring back a Start new chat the server already refused.
    const lastKnown = effects.lastCallerAccess?.(conversation.id);
    effects.setRecovery({
      conversation,
      status: 'error',
      ...(lastKnown ? { callerAccess: lastKnown } : {}),
    });
    return true;
  }
}

export async function retryActiveConversationForDock(
  sessionId: string,
  conversationId: string,
  apiBase: string,
  updateChat: ConversationOpenDockEffects['updateChat'],
  onUnavailable: () => void,
  readChat?: (tabId: string) => Partial<ChatUIState> | undefined,
  observation?: ReturnType<typeof workObservation>,
  connection?: StationConnection,
): Promise<void> {
  if (
    readChat &&
    !chatBelongsToStation(readChat(sessionId) ?? {}, connection)
  ) {
    onUnavailable();
    return;
  }
  const generation = observation?.streamEpochGeneration();
  const isCurrent = () =>
    observation?.streamEpochGeneration() === generation &&
    (!connection || connection.isCurrent());
  try {
    const resolution = await resolveConversationOpenAuthoritatively(
      conversationId,
      apiBase,
      observation,
      isCurrent,
      connection,
    );
    if (!isCurrent()) return;
    updateChat(
      sessionId,
      conversationOpenPatch(resolution, readChat?.(sessionId)),
    );
  } catch {
    if (!isCurrent()) return;
    onUnavailable();
  }
}

export async function commitConversationOpen({
  resolution,
  connection,
  open,
  projectName,
  findTab,
  isCurrent,
  readChat,
  agentName,
}: {
  resolution: ConversationOpenResolution;
  connection?: StationConnection;
  open: (
    conversationId: string,
    agentSlug: string,
    projectSlug?: string,
    projectName?: string,
    model?: string,
    updatedAt?: string,
    acceptedModel?: string,
    execution?: {
      hydrateMessages: true;
      connection?: StationConnection;
      beforeFocus?: () => boolean;
      isCurrent?: () => boolean;
    },
  ) => boolean | Promise<boolean>;
  projectName: (projectSlug: string | undefined) => string | undefined;
  findTab: (
    conversationId: string,
    connection?: StationConnection,
  ) => string | undefined;
  isCurrent?: () => boolean;
  readChat?: (tabId: string) => Partial<ChatUIState> | undefined;
  agentName?: (agentId: string) => string | undefined;
}): Promise<ConversationOpenCommit> {
  const conversation = resolution.conversation;
  if (
    isCurrent?.() === false ||
    resolution.status === 'missing-session' ||
    resolution.status === 'unavailable'
  ) {
    return {
      kind: 'recovery',
      recovery: {
        conversation,
        status:
          resolution.status === 'missing-session'
            ? 'missing-session'
            : 'unavailable',
        ...(resolution.callerAccess
          ? { callerAccess: resolution.callerAccess }
          : {}),
      },
    };
  }

  const opened = await open(
    conversation.id,
    conversation.agentSlug,
    conversation.projectSlug,
    projectName(conversation.projectSlug),
    conversation.model,
    conversation.updatedAt,
    conversation.acceptedModel,
    {
      hydrateMessages: true,
      ...(connection ? { connection } : {}),
      ...(isCurrent ? { beforeFocus: isCurrent, isCurrent } : {}),
    },
  );
  if (!opened) {
    return {
      kind: 'recovery',
      recovery: {
        conversation,
        status: 'unavailable',
        ...(resolution.callerAccess
          ? { callerAccess: resolution.callerAccess }
          : {}),
      },
    };
  }

  const tabId = findTab(conversation.id, connection);
  if (
    !tabId ||
    (connection &&
      readChat?.(tabId) &&
      !chatBelongsToStation(readChat(tabId)!, connection))
  ) {
    return {
      kind: 'recovery',
      recovery: {
        conversation,
        status: 'unavailable',
        ...(resolution.callerAccess
          ? { callerAccess: resolution.callerAccess }
          : {}),
      },
    };
  }
  return {
    kind: 'opened',
    tabId,
    patch: {
      ...(connection ? { stationBinding: connection.binding } : {}),
      ...conversationOpenPatch(resolution, readChat?.(tabId), {
        agentName:
          resolution.status === 'resolved' && resolution.execution
            ? agentName?.(resolution.execution.agentId)
            : undefined,
      }),
    },
  };
}
