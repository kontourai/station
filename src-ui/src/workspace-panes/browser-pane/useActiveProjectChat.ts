import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import { useCallback, useSyncExternalStore } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { conversationOnScreenStore } from '../../contexts/conversation-on-screen-store';
import { navigationStore } from '../../contexts/navigation-store';

export interface ActiveProjectChat {
  /** Every id a Browser session of this chat may carry. */
  ids: string[];
  /** The chat as the server knows it; absent until its first message. */
  conversationId?: string;
  /** Its messages are in view, not only its name in a folded dock. */
  open: boolean;
}

/** The chat the window has selected, when it is one of this Project's. */
export function useActiveProjectChat(
  projectSlug: string,
): ActiveProjectChat | undefined {
  const id = useSyncExternalStore(navigationStore.subscribe, () => {
    const { activeChat, activeConversation } = navigationStore.getSnapshot();
    return activeChat ?? activeConversation;
  });
  // The dock says which chat is in view by its tab's key, the address by any
  // of its ids.
  const key = useSyncExternalStore(activeChatsStore.subscribe, () =>
    id ? activeChatsStore.getChatKeyForExecutionSession(id) : undefined,
  );
  const chat = useSyncExternalStore(activeChatsStore.subscribe, () =>
    key ? activeChatsStore.getSnapshot()[key] : undefined,
  );
  const onScreen = useSyncExternalStore(
    conversationOnScreenStore.subscribe,
    conversationOnScreenStore.current,
  );
  if (!id || chat?.projectSlug !== projectSlug) return undefined;
  const ids = [id, key, chat.currentSessionId, chat.conversationId].filter(
    (value): value is string => !!value,
  );
  return {
    ids,
    open: onScreen !== null && ids.includes(onScreen),
    conversationId: chat.conversationId ?? chat.currentSessionId ?? undefined,
  };
}

/** A chat's name in the lists, by any of its ids; undefined until known. */
export function useChatTitle(chatId: string | undefined): string | undefined {
  const select = useCallback(
    (sessions: OrchestrationSessionSummary[]) =>
      sessions
        .find(
          ({ threadId, conversationId, displayTitle }) =>
            displayTitle?.trim() &&
            (threadId === chatId || conversationId === chatId),
        )
        ?.displayTitle?.trim() ?? null,
    [chatId],
  );
  return (
    useOrchestrationSessionsQuery({ select, enabled: chatId !== undefined })
      .data ?? undefined
  );
}
