import {
  type ConversationListItem,
  withNormalizedAnswerability,
} from '@kontourai/station-contracts/orchestration';
import { getJson } from '@kontourai/station-sdk/client';
import type { ChatRequestOptions } from './chat-mcp-tools.js';

/** Point reads under the paired device's authority, including each linked chat. */
export async function lookupChat(
  base: string,
  chatId: string,
  opts: ChatRequestOptions,
  includeWorkspace = false,
): Promise<ConversationListItem | null> {
  if (!chatId || chatId === '.' || chatId === '..') return null;
  const response = await getJson(
    `${base}/api/conversations/${encodeURIComponent(chatId)}${includeWorkspace ? '?includeWorkspace=true' : ''}`,
    opts,
  );
  if (response.status === 403 || response.status === 404) return null;
  const result = (await response.json()) as {
    success?: boolean;
    data?: ConversationListItem;
  };
  if (!response.ok || !result.success || result.data?.id !== chatId)
    throw new Error('Could not resolve this chat.');
  return withNormalizedAnswerability(result.data);
}

/** Allowlist display fields. Store records can contain arbitrary metadata. */
export function chatSummary(row: ConversationListItem) {
  return {
    chatId: row.id,
    title: row.title,
    link: `/?chat=${encodeURIComponent(row.id)}&dock=open`,
    archived: row.archived,
    delegated: row.delegated,
    source: row.source,
    agentSlug: row.agentSlug,
    projectSlug: row.projectSlug,
    engine: row.provider,
    status: row.lifecycleState,
    model: row.model ?? row.acceptedModel,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    messageCount: row.messageCount,
    hasActiveTurn: row.hasActiveTurn,
    activeTurnId: row.activity?.openTurn?.turnId,
    branch: row.observedWorkspace?.branch,
    pullRequests: row.pullRequests?.map(
      ({ provider, host, repository, ref, status }) => ({
        provider,
        host,
        repository,
        ref,
        state:
          status.state === 'current' ? status.pullRequestState : status.state,
        url: status.state === 'current' ? status.url : undefined,
      }),
    ),
  };
}
