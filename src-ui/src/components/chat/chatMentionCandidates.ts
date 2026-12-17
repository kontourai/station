import { fetchConversationInventory } from '@kontourai/station-sdk';
import {
  type ConversationMessageSearchResult,
  searchConversationMessages,
} from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { rankSearchResults } from '../../lib/composerSearch';

/**
 * The `@` menu's Chats group (#6606): which chats a message can mention, and
 * in what order.
 *
 * Two server reads answer it. The conversation inventory names each chat
 * (title, project, recency) and says whether a message may reference it
 * (`referenceEligibility`). The server's message search finds chats by what
 * was said in them. Search hits name only a conversation id, so a hit shows
 * when the inventory lists that chat: the inventory is what proves a title
 * and eligibility. Hits from another Station are never offered.
 */

export interface ChatMentionCandidate {
  id: string;
  title: string;
  projectSlug?: string;
  updatedAt?: string;
  /** The server's answer: may a message reference this chat? */
  eligible: boolean;
  /** Where a message search found the query, when it did. */
  excerpt?: string;
}

/** The inventory window the server serves on one personal page. */
export const CHAT_MENTION_INVENTORY_LIMIT = 100;
/** Rows the Chats group shows at once. */
export const MAX_CHAT_MENTION_ROWS = 6;
/** The server refuses shorter message-search queries. */
const MIN_MESSAGE_SEARCH_QUERY = 2;
/** Typing settles this long before a message search goes out. */
const MESSAGE_SEARCH_DEBOUNCE_MS = 200;

/**
 * The inventory proves this Station never admits chat references: every chat
 * it lists is ineligible (a hosted Station's answer). The `@` menu then offers
 * no Chats group rather than chats that can never be chosen.
 */
export function chatMentionsUnavailable(
  items: readonly InventoryItem[],
): boolean {
  return (
    items.length > 0 &&
    items.every((item) => item.referenceEligibility?.eligible !== true)
  );
}

interface InventoryItem {
  id: string;
  title?: string;
  projectSlug?: string;
  updatedAt?: string;
  referenceEligibility?: { eligible: boolean };
}

export function rankChatMentionCandidates(input: {
  items: readonly InventoryItem[];
  query: string;
  messageHits?: readonly ConversationMessageSearchResult[];
  activeConversationId?: string;
}): ChatMentionCandidate[] {
  const excerpts = new Map<string, string>();
  for (const hit of input.messageHits ?? []) {
    // A peer Station's hit names a chat this Station cannot reference.
    if ((hit as { sourceInstanceId?: string }).sourceInstanceId) continue;
    if (!excerpts.has(hit.conversationId))
      excerpts.set(hit.conversationId, hit.excerpt);
  }
  const candidates: ChatMentionCandidate[] = input.items
    .filter((item) => item.id !== input.activeConversationId)
    .map((item) => ({
      id: item.id,
      title: item.title?.trim() || 'Untitled chat',
      ...(item.projectSlug ? { projectSlug: item.projectSlug } : {}),
      ...(item.updatedAt ? { updatedAt: item.updatedAt } : {}),
      eligible: item.referenceEligibility?.eligible === true,
      ...(excerpts.has(item.id) ? { excerpt: excerpts.get(item.id) } : {}),
    }));
  const ranked = rankSearchResults(candidates, input.query, (candidate) => [
    { text: candidate.title, kind: 'name' },
    { text: candidate.projectSlug, kind: 'alias', fuzzy: false },
  ]);
  if (input.query.trim()) {
    // Chats found by what was said in them follow every title match, in
    // the server's own order.
    const listed = new Set(ranked.map((candidate) => candidate.id));
    for (const candidate of candidates)
      if (candidate.excerpt !== undefined && !listed.has(candidate.id))
        ranked.push(candidate);
  }
  return ranked.slice(0, MAX_CHAT_MENTION_ROWS);
}

export interface ChatMentionScope {
  apiBase: string;
  authorityKey: string;
  isCurrent: () => boolean;
}

export type ChatMentionCandidatesState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'unavailable' }
  | {
      status: 'ready';
      candidates: ChatMentionCandidate[];
      /** The inventory window was full: older chats are not listed. */
      windowFull: boolean;
      searching: boolean;
    };

/**
 * Reads the chats `@` can offer. Nothing is fetched until the menu opens
 * (`enabled`), and the inventory read is reused while the menu stays open.
 */
export function useChatMentionCandidates({
  scope,
  query,
  activeConversationId,
  enabled,
}: {
  scope: ChatMentionScope | undefined;
  query: string;
  activeConversationId?: string;
  enabled: boolean;
}): ChatMentionCandidatesState {
  const live = enabled && !!scope && scope.isCurrent();
  const inventory = useQuery({
    queryKey: [
      'chat-mention-candidates',
      scope?.apiBase ?? '',
      scope?.authorityKey ?? '',
    ],
    queryFn: ({ signal }) =>
      fetchConversationInventory(scope?.apiBase, {
        limit: CHAT_MENTION_INVENTORY_LIMIT,
        signal,
        ...(scope ? { requestScope: scope } : {}),
      }),
    enabled: live,
    staleTime: 30_000,
    retry: false,
  });
  const [searchQuery, setSearchQuery] = useState(() => query.trim());
  useEffect(() => {
    const timer = setTimeout(
      () => setSearchQuery(query.trim()),
      MESSAGE_SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [query]);
  const unavailable = inventory.data
    ? chatMentionsUnavailable(inventory.data.items)
    : false;
  const messageSearch = useQuery({
    queryKey: [
      'chat-mention-message-search',
      scope?.apiBase ?? '',
      scope?.authorityKey ?? '',
      searchQuery,
    ],
    queryFn: ({ signal }) =>
      searchConversationMessages(scope!.apiBase, searchQuery, {
        signal,
        requestScope: scope,
      }),
    enabled:
      live &&
      !unavailable &&
      inventory.isSuccess &&
      searchQuery.length >= MIN_MESSAGE_SEARCH_QUERY,
    staleTime: 30_000,
    retry: false,
  });
  const items = inventory.data?.items;
  const messageHits =
    searchQuery === query.trim() ? messageSearch.data : undefined;
  const candidates = useMemo(
    () =>
      items
        ? rankChatMentionCandidates({
            items,
            query,
            // A failed message search leaves the title matches standing.
            messageHits,
            activeConversationId,
          })
        : [],
    [items, query, messageHits, activeConversationId],
  );
  if (!live || inventory.isPending) return { status: 'loading' };
  if (inventory.isError) return { status: 'failed' };
  if (unavailable) return { status: 'unavailable' };
  return {
    status: 'ready',
    candidates,
    windowFull: inventory.data.hasMore,
    searching:
      messageSearch.isFetching ||
      (searchQuery !== query.trim() &&
        query.trim().length >= MIN_MESSAGE_SEARCH_QUERY),
  };
}
