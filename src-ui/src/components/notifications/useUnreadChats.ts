import {
  useConversationInventoryQuery,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import { useMemo } from 'react';

/**
 * Whether this person has yet to open each chat, by the chat's id and by the
 * ids of the sessions it ran in. The Station keeps it per person, so a chat
 * opened on one device is no longer new on any other. Nobody waits for each
 * run of an automation, so those are never new. Reads the lists the chat list
 * already holds.
 */
export function useUnreadChats(): ReadonlyMap<string, boolean> {
  const { data: chats } = useConversationInventoryQuery();
  const { data: sessions } = useOrchestrationSessionsQuery();
  return useMemo(() => {
    const unread = new Map<string, boolean>();
    for (const chat of chats ?? []) {
      const { readState } = chat;
      if (readState && !('unavailable' in readState))
        unread.set(chat.id, readState.unread && !chat.automation);
    }
    for (const { threadId, conversationId } of sessions ?? []) {
      const isNew = conversationId ? unread.get(conversationId) : undefined;
      if (isNew !== undefined) unread.set(threadId, isNew);
    }
    return unread;
  }, [chats, sessions]);
}
