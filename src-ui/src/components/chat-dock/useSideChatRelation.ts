import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import { fetchConversationById } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';

/**
 * Whether a conversation is a side chat (#5865), as its own conversation point
 * read answers it. That read carries the marker and the parent's id for any
 * conversation, loaded in a list or not, opened here or reopened by a link.
 *
 * - `none`: there is nothing to ask (no conversation yet, not a chat of this
 *   Station), or the Station answered that it is an ordinary chat.
 * - `unknown`: asked, not answered yet (or the answer failed). The chat is
 *   neither offered a side chat nor given a way back until it is known.
 * - `side-chat`: it is a side chat of `parentId`.
 */
export type SideChatRelation =
  | { state: 'none' }
  | { state: 'unknown' }
  | { state: 'side-chat'; parentId: string };

const NONE: SideChatRelation = { state: 'none' };
const UNKNOWN: SideChatRelation = { state: 'unknown' };

/** The relation a point read answers, without asking. */
export function sideChatRelationOf(
  lookup: Pick<ConversationListItem, 'forkProvenance'> | undefined,
): SideChatRelation {
  if (!lookup) return UNKNOWN;
  const forkedFrom = lookup.forkProvenance?.forkedFrom;
  return forkedFrom?.relation === 'side-chat'
    ? { state: 'side-chat', parentId: forkedFrom.sourceConversationId }
    : NONE;
}

/** The point read of one conversation of this Station, while `enabled`. */
export function useConversationPointRead(input: {
  enabled: boolean;
  apiBase: string | undefined;
  conversationId: string | undefined;
}) {
  const { enabled, apiBase, conversationId } = input;
  return useQuery({
    queryKey: ['conversation-point-read', apiBase, conversationId],
    queryFn: () => fetchConversationById(conversationId as string, apiBase),
    enabled: enabled && Boolean(conversationId),
    // A conversation's relation and parent do not change; its title can, so a
    // later mount asks again.
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

export function useSideChatRelation(input: {
  enabled: boolean;
  apiBase: string | undefined;
  conversationId: string | undefined;
}): SideChatRelation {
  const read = useConversationPointRead({
    enabled: input.enabled,
    apiBase: input.apiBase,
    conversationId: input.conversationId,
  });
  if (!input.enabled || !input.conversationId) return NONE;
  if (read.isPending || read.isError) return UNKNOWN;
  return read.data ? sideChatRelationOf(read.data) : NONE;
}
