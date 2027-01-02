import type {
  ConversationDiscoveryPage,
  ConversationDiscoveryQuery,
} from '@kontourai/station-contracts/orchestration';
import { z } from 'zod';
import { envelopeError } from './api-error-message';
import { readConversationEnvelope } from './conversation-envelope';
import type { ConversationInventoryPage } from './conversations';
import { type ClientRequestOptions, getJson, mutateJson } from './http';

// Keep optional Inbox validation out of the startup path for ordinary chat reads.
// An older host may ignore view=discovery and send its full inventory.
// Never forward that payload or infer permissions from a missing field.
const discoveryPage = () =>
  z.object({
    currentChat: z
      .object({ id: z.string(), projectSlug: z.string().nullable() })
      .nullable(),
    items: z
      .array(
        z.object({
          id: z.string(),
          title: z.string().nullable(),
          agentSlug: z.string(),
          projectSlug: z.string().nullable(),
          updatedAt: z.string(),
          source: z.enum(['runtime', 'store']),
          hasActiveTurn: z.boolean().optional(),
          canRead: z.boolean(),
          canSettle: z.boolean(),
        }),
      )
      .max(50),
    coverage: z.enum(['partial', 'complete']),
    sources: z.array(z.enum(['runtime', 'store'])),
    hasMore: z.boolean(),
    nextCursor: z.string().min(1).max(8192).optional(),
  });

export async function listConversationDiscovery(
  apiBase: string,
  query: ConversationDiscoveryQuery = {},
  opts?: ClientRequestOptions,
): Promise<ConversationDiscoveryPage> {
  const params = new URLSearchParams({ view: 'discovery' });
  for (const key of [
    'agent',
    'inboxState',
    'source',
    'cursor',
    'limit',
  ] as const)
    if (query[key] !== undefined) params.set(key, String(query[key]));
  const response = await getJson(
    `${apiBase}/api/conversations?${params}`,
    opts,
  );
  const result = await readConversationEnvelope<unknown>(response);
  if (!response.ok || !result.success)
    throw envelopeError(response, result, 'Failed to list chats');
  const parsed = discoveryPage().safeParse(result.data);
  if (
    !parsed.success ||
    parsed.data.hasMore !== Boolean(parsed.data.nextCursor) ||
    (parsed.data.hasMore && parsed.data.coverage !== 'partial')
  )
    throw new Error('Chat discovery unavailable. Check the Station version.');
  return parsed.data;
}

const reviewItem = () =>
  z.object({
    id: z.string(),
    title: z.string(),
    updatedAt: z.string(),
    projectSlug: z.string().optional(),
  });
export type ConversationReviewItem = z.infer<ReturnType<typeof reviewItem>>;

/** Open private chats in the personal Inbox. The preview and owner are checked on every page. */
export async function listConversationReviewPage(
  apiBase: string,
  query: Pick<ConversationDiscoveryQuery, 'cursor' | 'limit'> = {},
  opts?: ClientRequestOptions,
): Promise<ConversationInventoryPage<ConversationReviewItem>> {
  const params = new URLSearchParams({ view: 'review' });
  if (query.cursor !== undefined) params.set('cursor', query.cursor);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const response = await getJson(
    `${apiBase}/api/conversations?${params}`,
    opts,
  );
  const result = await readConversationEnvelope<unknown>(response);
  if (!response.ok || !result.success)
    throw envelopeError(response, result, 'Could not list chats for review.');
  const parsed = z
    .object({
      view: z.literal('review'),
      items: z.array(reviewItem()).max(50),
      hasMore: z.boolean(),
      nextCursor: z.string().min(1).max(8192).optional(),
    })
    .safeParse(result.data);
  if (
    !parsed.success ||
    parsed.data.hasMore !== Boolean(parsed.data.nextCursor)
  )
    throw new Error('Chat review unavailable. Check the Station version.');
  return parsed.data;
}

export async function canQuoteConversations(
  apiBase: string,
  ids: readonly string[],
  destination: string,
  opts?: ClientRequestOptions,
): Promise<boolean> {
  if (!destination || !ids.length || ids.length > 10) return false;
  const params = new URLSearchParams({ destination });
  for (const id of ids) params.append('share', id);
  const response = await getJson(
    `${apiBase}/api/conversations/work-state?${params}`,
    opts,
  );
  const result = await readConversationEnvelope<{ allowed: boolean }>(response);
  return response.ok && result.success && result.data?.allowed === true;
}

export interface ChatReviewChecks {
  currentChat: string | null;
  requireWorktree: boolean;
  requirePullRequest: boolean;
}

export type ChatReviewResult = { id: string } & (
  | { reason: string }
  | { revision: string; merged: number; removed: number }
);

export async function reviewConversationWork(
  apiBase: string,
  ids: readonly string[],
  checks: ChatReviewChecks,
  opts?: ClientRequestOptions,
): Promise<ChatReviewResult[]> {
  const params = new URLSearchParams();
  for (const id of ids) params.append('review', id);
  if (checks.currentChat) params.set('currentChat', checks.currentChat);
  if (checks.requireWorktree) params.set('requireWorktree', '1');
  if (checks.requirePullRequest) params.set('requirePullRequest', '1');
  const response = await getJson(
    `${apiBase}/api/conversations/work-state?${params}`,
    opts,
  );
  const result = await readConversationEnvelope<{ review: ChatReviewResult[] }>(
    response,
  );
  if (!response.ok || !result.success || !Array.isArray(result.data?.review))
    throw envelopeError(
      response,
      result,
      'Station could not review these chats.',
    );
  return result.data.review;
}

export async function changeReviewedConversation(
  apiBase: string,
  conversationId: string,
  change:
    | { settled: true; review: ChatReviewChecks; revision: string }
    | { settled: false; undoAt: string },
  opts?: ClientRequestOptions,
): Promise<string> {
  const response = await mutateJson(
    `${apiBase}/api/conversations/${encodeURIComponent(conversationId)}/work-state`,
    'PUT',
    opts,
    change,
  );
  const result = await readConversationEnvelope<{ at: string }>(response);
  if (!response.ok || !result.success || !result.data?.at)
    throw envelopeError(
      response,
      result,
      'Station could not confirm this change.',
    );
  return result.data.at;
}
