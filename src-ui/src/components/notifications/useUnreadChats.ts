import {
  useAcknowledgeConversationMutation,
  useConversationInventoryQuery,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import { useMemo } from 'react';
import { useIsStationMember } from '../../hooks/useStationPolicyReadOnly';
import { finishedThread } from '../needs/finished-result';
import type { InboxUpdate } from './inbox-updates';

/** RD-7: the host's conversations are the owner's; a guest's app never asks. */
const useOwnersChats = () =>
  useConversationInventoryQuery({ enabled: !useIsStationMember() });

/**
 * Whether this person has yet to open each chat, by the chat's id and by the
 * ids of the sessions it ran in. The Station keeps it per person, so a chat
 * opened on one device is no longer new on any other. Nobody waits for each
 * run of an automation, so those are never new. Reads the lists the chat list
 * already holds.
 */
export function useUnreadChats(): ReadonlyMap<string, boolean> {
  const { data: chats } = useOwnersChats();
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

/**
 * For a finished entry marked done: marks its chat as opened as well, so it
 * leaves Home and every other device too. Called when the entry is pressed, it
 * notes what the chat held then; only running the result writes. Whatever
 * arrives in the chat after the press therefore stays new.
 */
export function useMarkChatOpened(): (
  row: InboxUpdate,
) => (() => Promise<unknown>) | undefined {
  const { data: chats } = useOwnersChats();
  const { data: sessions } = useOrchestrationSessionsQuery();
  const { mutateAsync } = useAcknowledgeConversationMutation();
  return (row) => {
    const thread =
      row.kind === 'notification' ? finishedThread(row.item) : undefined;
    if (!thread) return undefined;
    const conversationId =
      (sessions ?? []).find((session) => session.threadId === thread)
        ?.conversationId ?? thread;
    const chat = (chats ?? []).find(({ id }) => id === conversationId);
    const readState = chat?.readState;
    if (!chat || !readState || 'unavailable' in readState || !readState.unread)
      return undefined;
    const { id, updatedAt } = chat;
    const { version } = readState;
    return () =>
      mutateAsync({
        conversationId: id,
        updatedAt,
        readVersion: version,
        // Undo may end because the page closes.
        keepalive: true,
      });
  };
}
