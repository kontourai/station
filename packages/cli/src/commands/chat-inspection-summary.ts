import {
  type ConversationListItem,
  type ConversationReadPage,
  withNormalizedAnswerability,
} from '@kontourai/station-contracts/orchestration';
import { getJson } from '@kontourai/station-sdk/client';
import { ProtocolError } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type ChatRequestOptions } from './chat-mcp-tools.js';

/** Point reads under the paired device's authority, including each linked chat. */
export async function chatPoint(
  base: string,
  chatId: string,
  opts: ChatRequestOptions,
  includeWorkspace = false,
): Promise<ConversationListItem | 'missing' | null> {
  if (!chatId || chatId === '.' || chatId === '..') return null;
  const response = await getJson(
    `${base}/api/conversations/${encodeURIComponent(chatId)}${includeWorkspace ? '?includeWorkspace=true' : ''}`,
    opts,
  );
  if (response.status === 403) return null;
  if (response.status === 404) return 'missing';
  const result = (await response.json()) as {
    success?: boolean;
    data?: ConversationListItem;
  };
  if (!response.ok || !result.success || result.data?.id !== chatId)
    throw new Error('Could not resolve this chat.');
  return withNormalizedAnswerability(result.data);
}

export async function lookupChat(
  base: string,
  chatId: string,
  opts: ChatRequestOptions,
  includeWorkspace = false,
) {
  const row = await chatPoint(base, chatId, opts, includeWorkspace);
  return row === 'missing' ? null : row;
}

export async function requireVisibleChat(
  base: string,
  chatId: string,
  opts: ChatRequestOptions,
  includeWorkspace = false,
) {
  const row = await lookupChat(base, chatId, opts, includeWorkspace);
  if (!row) throw new ProtocolError(-32602, 'Choose a visible chat.');
  return row;
}

export const chatSummarySchema = z.looseObject({
  chatId: z.string(),
  link: z.string(),
  createdAt: z.string().optional(),
  hasActiveTurn: z.boolean().optional(),
  activeTurnId: z.string().optional(),
  title: z.string().nullish(),
  source: z.string(),
  agentSlug: z.string().optional(),
  projectSlug: z.string().optional(),
  engine: z.string().optional(),
  model: z.string().optional(),
  status: z.string().optional(),
  branch: z.string().optional(),
  pullRequests: z
    .array(
      z.object({
        provider: z.string(),
        host: z.string(),
        repository: z.object({ owner: z.string(), name: z.string() }),
        ref: z.string(),
        state: z.string(),
        url: z.string().optional(),
      }),
    )
    .optional(),
  updatedAt: z.string().optional(),
  messageCount: z.number().optional(),
  messageCountSource: z
    .enum(['inventory', 'transcript'])
    .optional()
    .describe(
      'Runtime inventory estimates from turn events. Use read_chat for the readable transcript count.',
    ),
  archived: z.boolean().optional(),
  delegated: z.boolean().optional(),
});

export type InspectedChat = Pick<ConversationListItem, 'id' | 'source'> &
  Partial<ConversationListItem>;

/** Allowlist display fields. Store records can contain arbitrary metadata. */
export function chatSummary(
  row: InspectedChat,
  page?: Pick<ConversationReadPage, 'messageCount'>,
) {
  const messageCount = page?.messageCount ?? row.messageCount;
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
    messageCount,
    messageCountSource:
      messageCount === undefined
        ? undefined
        : page?.messageCount !== undefined
          ? 'transcript'
          : 'inventory',
    hasActiveTurn: row.hasActiveTurn,
    activeTurnId: row.activity?.openTurn?.turnId,
    branch: row.observedWorkspace?.branch,
    pullRequests: row.pullRequests?.map(
      ({ provider, host, repository, ref, status }) => ({
        provider,
        host,
        repository: { owner: repository.owner, name: repository.name },
        ref,
        state:
          status.state === 'current' ? status.pullRequestState : status.state,
        url: status.state === 'current' ? status.url : undefined,
      }),
    ),
  } satisfies z.output<typeof chatSummarySchema>;
}
