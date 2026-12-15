import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { ConversationHandoffReceipt } from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  activeChatsStore,
  type useActiveChatActions,
} from '../../contexts/ActiveChatsContext';
import type { AgentData } from '../../contexts/AgentsContext';
import { chatDraftsStore } from '../../contexts/chat-drafts-store';
import type { useChatInput } from '../../hooks/useChatInput';
import type { StagedHandoffAttempt } from '../../lib/staged-handoff-attempt-store';
import { acceptConversationHandoffUiState } from './conversationHandoffUiState';

export type StagedAgentSelection = {
  agent: AgentData;
  executionAgent?: AgentData;
  connectionId?: string;
  sourceSessionId: string;
  modelId?: string;
  options: Record<string, unknown>;
};

export type StagedAgentComposer = Pick<
  ReturnType<typeof useChatInput>,
  | 'prepareOutgoingText'
  | 'attachments'
  | 'attachmentStages'
  | 'handleClearInput'
  | 'cancelAttachmentStage'
>;

/** Prepare a new request only. A retry always uses its retained attempt. */
export async function prepareStagedAgentSubmission({
  selected,
  composer,
  key,
  projectSlug,
  ambientContext,
  report,
}: {
  selected: StagedAgentSelection;
  composer: StagedAgentComposer;
  key: string;
  projectSlug?: string;
  ambientContext?: string;
  report: (message: string) => void;
}): Promise<StagedHandoffAttempt | undefined> {
  const prepared = await composer.prepareOutgoingText();
  if (!prepared) return;
  if ('refused' in prepared) {
    report(prepared.refused);
    return;
  }
  const { attachments, attachmentStages } = composer;
  if (
    attachments.some((file) => !file.data) ||
    attachmentStages.some(
      (stage) =>
        stage.state !== 'complete' ||
        !attachments.some(
          (file) => file.id === stage.clientAttachmentId && file.data,
        ),
    )
  ) {
    report('Reattach the files in this draft before sending to the new Agent.');
    return;
  }
  const { inlineComposerAttachments } = await import(
    '../../lib/attachment-staging-queue'
  );
  if (!prepared.text.trim() && !attachments.length) return;
  if (prepared.draft.startsWith('/')) {
    report('Undo the Agent change before sending a command.');
    return;
  }
  const idempotencyKey = randomCorrelationId();
  const model = {
    override: selected.modelId,
    options: Object.keys(selected.options).length
      ? selected.options
      : undefined,
  };
  return {
    key,
    draft: prepared.draft,
    quotes: prepared.quotes,
    attachmentIds: attachments.map((file) => file.id),
    request: {
      idempotencyKey,
      clientTurnId: `handoff:${idempotencyKey}`,
      message: prepared.text,
      ambientContext,
      attachments: inlineComposerAttachments(attachments),
      stagedHandoff: {
        expectedCurrentSessionId: selected.sourceSessionId,
        contextPolicy: 'continue-from-history',
      },
      target: {
        environment: { kind: 'current' },
        agent: selected.executionAgent
          ? {
              kind: 'agent-execution-override',
              agent: selected.agent.slug,
              executionAgent: selected.executionAgent.slug,
              expectedDefinitionFingerprint:
                selected.agent.definitionFingerprint,
            }
          : agentId(selected.agent.slug),
        expectedEngine: selected.connectionId
          ? {
              kind: 'connection',
              connectionId: engineConnectionId(selected.connectionId),
            }
          : { kind: 'station' },
        model,
        ...(projectSlug
          ? {
              workspace: {
                kind: 'project',
                projectSlug,
              },
            }
          : {}),
      },
    },
  };
}

/** Consume just the draft and attachments covered by this accepted attempt. */
export function acceptStagedAgentSubmission({
  chatId,
  composer,
  exact,
  receipt,
  agents,
  updateChat,
}: {
  chatId: string;
  composer: StagedAgentComposer;
  exact: StagedHandoffAttempt;
  receipt: ConversationHandoffReceipt;
  agents: readonly AgentData[];
  updateChat: ReturnType<typeof useActiveChatActions>['updateChat'];
}) {
  const state = activeChatsStore.getSnapshot()[chatId];
  if (state?.currentSessionId === receipt.predecessorSessionId) {
    updateChat(
      chatId,
      acceptConversationHandoffUiState(
        state,
        agents.find((agent) => agent.slug === receipt.target.agentId),
        receipt,
        agents.find((agent) => agent.slug === receipt.target.executionAgentId),
      ),
    );
  }
  if (
    state?.currentSessionId !== receipt.predecessorSessionId &&
    state?.currentSessionId !== receipt.currentSessionId
  ) {
    return;
  }
  const quotes = chatDraftsStore.getQuotes(chatId);
  if (
    state?.input === exact.draft &&
    quotes.every((quote) => exact.quotes.includes(quote))
  ) {
    composer.handleClearInput();
  }
  chatDraftsStore.consumeQuotes(chatId, exact.quotes);
  if (state && exact.attachmentIds.length) {
    const consumed = new Set(
      state.attachments
        .filter((file) =>
          exact.attachmentIds.some(
            (id, index) =>
              id === file.id &&
              exact.request.attachments?.[index]?.dataUrl === file.data,
          ),
        )
        .map((file) => file.id),
    );
    for (const id of consumed) void composer.cancelAttachmentStage(id);
    updateChat(chatId, {
      attachments: state.attachments.filter((file) => !consumed.has(file.id)),
      attachmentStages: (state.attachmentStages ?? []).filter(
        (stage) => !consumed.has(stage.clientAttachmentId),
      ),
    });
  }
}
