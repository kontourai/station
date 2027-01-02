import { EXECUTION_MODE } from '@kontourai/station-contracts/tool';
import type { ConversationHandoffReceipt } from '@kontourai/station-sdk/client';
import type { AgentData } from '../../contexts/AgentsContext';
import type { ChatUIState } from '../../contexts/active-chats-state';
import { resolveAgentExecution } from '../../utils/execution';

export function beginConversationHandoffUiState(
  state: ChatUIState | undefined,
  input: { message: string; clientTurnId: string; now: number },
): Partial<ChatUIState> {
  const messages = state?.messages ?? [];
  return {
    status: 'sending',
    // #2309: the handoff's first turn has not been opened by the server yet.
    sendAwaitingTurnStart: true,
    pendingClientTurnId: input.clientTurnId,
    messages: messages.some(
      (candidate) => candidate.clientId === input.clientTurnId,
    )
      ? messages
      : [
          ...messages,
          {
            role: 'user',
            content: input.message,
            clientId: input.clientTurnId,
            timestamp: input.now,
          },
        ],
  };
}

export function refuseConversationHandoffUiState(
  state: ChatUIState | undefined,
  clientTurnId: string,
): Partial<ChatUIState> {
  return {
    status: 'idle',
    pendingClientTurnId: undefined,
    messages: (state?.messages ?? []).filter(
      (candidate) => candidate.clientId !== clientTurnId,
    ),
  };
}

export function acceptConversationHandoffUiState(
  state: ChatUIState | undefined,
  target: AgentData | undefined,
  receipt: ConversationHandoffReceipt,
  executionTarget?: AgentData,
): Partial<ChatUIState> {
  const binding = receipt.target.executionAgentId ? executionTarget : target;
  const execution = binding
    ? resolveAgentExecution(binding)
    : {
        executionMode: undefined,
        executionScope: undefined,
        agentConnectionId:
          receipt.target.engine.kind === 'connection'
            ? receipt.target.engine.connectionId
            : undefined,
        provider: undefined,
        providerId: undefined,
        defaultProviderId: undefined,
        providerOptions: {},
        model: undefined,
        modelSource: 'unknown' as const,
      };
  return {
    ...execution,
    executionAgentId: receipt.target.executionAgentId,
    executionOnCurrentStation: true,
    expectedDefinitionFingerprint: receipt.target.executionAgentId
      ? receipt.target.expectedDefinitionFingerprint
      : undefined,
    executionMode:
      receipt.target.engine.kind === 'station'
        ? EXECUTION_MODE.STATION
        : EXECUTION_MODE.EXTERNAL,
    provider: receipt.target.provider ?? execution.provider,
    agentConnectionId:
      receipt.target.engine.kind === 'connection'
        ? receipt.target.engine.connectionId
        : undefined,
    // The handoff starts its target Session on exactly this engine.
    agentConnectionObservedFor: receipt.currentSessionId,
    agentSlug: receipt.target.agentId,
    agentName: target?.name ?? `Deleted Agent (${receipt.target.agentId})`,
    currentSessionId: receipt.currentSessionId,
    // A predecessor observation is not evidence about the newly admitted child.
    orchestrationModel: undefined,
    orchestrationProvider: undefined,
    orchestrationDurability: undefined,
    requestedProviderOptions: {},
    model: receipt.target.modelId ?? execution.model,
    modelSource: receipt.target.modelId
      ? 'session override'
      : execution.modelSource,
    requestedModel: receipt.target.modelId ?? null,
    requestedModelSource: receipt.target.modelId
      ? 'session override'
      : 'runtime',
    queuedMessages: [],
    queuedMessageFailure: undefined,
    isEditingQueue: false,
    sessionAutoApprove: [],
    pendingApprovals: [],
    answeredApprovals: [],
    pendingApprovalTurnIds: {},
    approvalToasts: new Map(),
    unacknowledgedDecisions: [],
    abortController: undefined,
    stopPending: undefined,
    stoppingTurnId: undefined,
    pendingClientTurnId: undefined,
    // The engine's reports belong to the predecessor. The recorded posture
    // is the conversation's, and the server applies it to the successor; a
    // queued pick still rides the next send (#2436).
    lastAppliedApprovalMode: undefined,
    reportedApprovalReviewer: undefined,
    approvalEscalationRejected: undefined,
    approvalTakeoverFailed: undefined,
    isProcessingStep: false,
    error: null,
    orchestrationTurnOpen: false,
    openTurnId: undefined,
    openTurnShellSuperseded: undefined,
    streamingMessage: undefined,
    toolCalls: [],
    ephemeralMessages: [],
    currentModeId: null,
    planArtifact: null,
    flowRun: null,
    activityHint: undefined,
    backgroundTasks: [],
    liveUsage: undefined,
    engineMcpServers: undefined,
    engineMcpReconnect: undefined,
    engineMcpComplete: undefined,
    status: 'sending',
    sendAwaitingTurnStart: true,
    orchestrationSessionStarted: true,
    orchestrationHistoryRevision:
      (state?.orchestrationHistoryRevision ?? 0) + 1,
  };
}
