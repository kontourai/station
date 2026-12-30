import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import { createContext } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import type { ChatUIState } from '../../contexts/active-chats-state';
import { selectAgentModelLabel } from '../../hooks/useAgentModelLabel';
import type { SkillExperienceDraft } from '../../lib/skill-experience-draft';
import type {
  ApprovalMode,
  FullAccessRefusalNotice,
} from '../../utils/approvalMode';
import type { EffectiveModelSource } from '../../utils/execution';
import {
  effortLabel,
  MODEL_NOT_REPORTED,
  type SelectableModel,
} from '../../utils/modelCapabilities';

/** The Agent list when Start asks who should do it. */
export const START_ASKS_WHO = {
  title: 'Who should do this?',
  subtitle: 'Your message is kept.',
} as const;

export const MAX_START_MODELS = 4;
export const PENDING_START_DRAFT_REASON =
  'Starting this chat. Wait before editing the draft.';

/** The dock's rows name a compared chat's model; other lists do not. */
export const ShowModelComparison = createContext(false);

export function startModelEfforts(model: SelectableModel): readonly string[] {
  return model.capabilities?.supportsEffort
    ? (model.capabilities.supportedEffortLevels ?? [])
    : [];
}

export function startEffort(options?: Record<string, unknown>) {
  const effort = options?.effort ?? options?.reasoningEffort;
  return typeof effort === 'string' ? effort : undefined;
}

export function comparisonModelEffort(
  chat?: Pick<
    ChatUIState,
    'startComparison' | 'requestedProviderOptions' | 'providerOptions'
  >,
) {
  return chat?.startComparison
    ? (startEffort(chat.requestedProviderOptions ?? chat.providerOptions) ?? '')
    : undefined;
}

export function comparisonModelLabel(
  model: string | undefined,
  effort?: string,
) {
  return (
    selectAgentModelLabel({
      model: model === MODEL_NOT_REPORTED ? undefined : model,
      effort: effort ? effortLabel(effort) : undefined,
    }).modelAndEffort || undefined
  );
}

// Keep the positional callback for existing NewChatModal callers.
export type StartChatArguments = [
  agent: AgentData,
  projectSlug?: string,
  projectName?: string,
  initialMessage?: string,
  modelOverride?: string,
  modelSource?: EffectiveModelSource,
  defaultModel?: string,
  defaultModelSource?: EffectiveModelSource,
  providerOptions?: Record<string, unknown>,
  providerId?: string,
  providerType?: string,
  experienceDraft?: SkillExperienceDraft,
  sendInitialMessage?: boolean,
  executionAgentId?: string,
  expectedDefinitionFingerprint?: string,
  executionOnCurrentStation?: boolean,
  /** Files for the first message (passed only when there are some). */
  initialFiles?: File[],
  ambientContext?: string,
  /** The Permissions chip's pick, queued on the chat that opens. */
  approvalMode?: ApprovalMode,
  autopilot?: import('../../lib/newChatIntent').StartAutopilot,
  workspaceMode?: WorkspaceIsolationMode,
  initialChatMemoryMode?: import('@kontourai/station-contracts/knowledge-memory').InitialChatMemoryMode,
];

export function readStartChatSelection([
  agent,
  projectSlug,
  projectName,
  initialMessage,
  modelOverride,
  modelSource,
  defaultModel,
  defaultModelSource,
  providerOptions,
  providerId,
  providerType,
  experienceDraft,
  sendInitialMessage,
  executionAgentId,
  expectedDefinitionFingerprint,
  executionOnCurrentStation,
  initialFiles,
  ambientContext,
  approvalMode,
  autopilot,
  workspaceMode,
  initialChatMemoryMode,
]: StartChatArguments) {
  return {
    agent,
    projectSlug,
    projectName,
    initialMessage,
    modelOverride,
    modelSource,
    defaultModel,
    defaultModelSource,
    providerOptions,
    providerId,
    providerType,
    experienceDraft,
    sendInitialMessage,
    executionAgentId,
    expectedDefinitionFingerprint,
    executionOnCurrentStation,
    initialFiles,
    ambientContext,
    workspaceMode,
    permissions:
      approvalMode || autopilot || initialChatMemoryMode
        ? {
            queuedApprovalMode: approvalMode,
            startAutopilot: autopilot,
            ...(initialChatMemoryMode ? { initialChatMemoryMode } : {}),
          }
        : undefined,
  };
}

export type StartChatSelection = ReturnType<typeof readStartChatSelection>;

export type SeveralModelStart = {
  selection: StartChatSelection;
  label: string;
};

export type FirstStartOutcome =
  | 'accepted'
  | 'refused'
  | 'not-sent'
  | 'unconfirmed';

export type StartAnother = {
  isCurrent: () => boolean;
  /** The chat exists now, whatever becomes of its first message. */
  onOpened?: () => void;
  onResult: (
    outcome: FirstStartOutcome | 'released' | 'reserved',
    feedback?: {
      text: string;
      chatTitle?: string;
      fullAccess?: FullAccessRefusalNotice;
      action?: { label: string; onClick: () => void };
    },
    visible?: boolean,
  ) => void;
};
