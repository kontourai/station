import type { AgentData } from '../../contexts/AgentsContext';
import type { StartAutopilot } from '../../lib/newChatIntent';
import type { SkillExperienceDraft } from '../../lib/skill-experience-draft';
import type { ApprovalMode } from '../../utils/approvalMode';
import type { EffectiveModelSource } from '../../utils/execution';

export const MAX_START_MODELS = 4;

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
  autopilot?: StartAutopilot,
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
    approvalMode,
    autopilot,
  };
}

export type StartChatSelection = ReturnType<typeof readStartChatSelection>;

export function startChatPermissions({
  approvalMode,
  autopilot,
}: StartChatSelection) {
  return { queuedApprovalMode: approvalMode, startAutopilot: autopilot };
}

export type SeveralModelStart = {
  selection: StartChatSelection;
  label: string;
};
