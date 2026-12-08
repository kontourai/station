import { fetchConversationById } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

/**
 * Whether a conversation is a side chat (#5865, the Side chats preview), as its
 * own conversation point read answers it. That read carries the marker and the
 * parent's id while the preview is on, for any conversation, loaded in a list
 * or not, opened here or reopened by a link.
 *
 * - `none`: there is nothing to ask (preview off, no conversation yet, not a
 *   chat of this Station), or the Station answered that it is an ordinary chat.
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
  lookup: Awaited<ReturnType<typeof fetchConversationById>> | undefined,
): SideChatRelation {
  const forkedFrom = lookup?.forkProvenance?.forkedFrom;
  return forkedFrom?.relation === 'side-chat'
    ? { state: 'side-chat', parentId: forkedFrom.sourceConversationId }
    : NONE;
}

/**
 * The point read of one conversation of this Station, while `enabled`.
 * `epoch` names which stretch of the preview being on the answer belongs to: a
 * read answered in an earlier stretch (or with the marker stripped, while the
 * Station still had the preview off) is another query, never reused.
 */
export function useConversationPointRead(input: {
  enabled: boolean;
  apiBase: string | undefined;
  conversationId: string | undefined;
  epoch?: number;
}) {
  const { enabled, apiBase, conversationId, epoch = 0 } = input;
  return useQuery({
    queryKey: ['conversation-point-read', apiBase, conversationId, epoch],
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
  // Each time the preview is turned on is a new stretch: what was read before
  // it may have been read with the marker stripped, so it is asked again, and
  // the chat is unknown until that answer arrives.
  const [previewWas, setPreviewWas] = useState(input.enabled);
  const [epoch, setEpoch] = useState(0);
  if (previewWas !== input.enabled) {
    setPreviewWas(input.enabled);
    if (input.enabled) setEpoch((current) => current + 1);
  }
  const read = useConversationPointRead({ ...input, epoch });
  if (!input.enabled || !input.conversationId) return NONE;
  if (read.isPending || read.isError) return UNKNOWN;
  return sideChatRelationOf(read.data ?? undefined);
}
