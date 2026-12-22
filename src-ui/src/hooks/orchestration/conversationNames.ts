import type {
  ConversationListItem,
  OrchestrationSessionSummary,
} from '@kontourai/station-contracts/orchestration';
import type { QueryClient } from '@tanstack/react-query';
import { activeChatsStore } from '../../contexts/active-chats-store';

type NamedSession = Pick<
  OrchestrationSessionSummary,
  'conversationId' | 'displayTitle' | 'titleSource'
>;

/** The last title each conversation's lists were re-read for, so once each. */
const refreshed = new Map<string, string>();

/**
 * Carry the names people gave conversations, from any device, into this
 * client. The Session list is what the server refreshes on a rename. A name
 * titles every open chat on its conversation; once cleared, those chats take
 * the automatic title back, and any other title an open chat holds is left
 * alone. A conversation list still showing the old title is read again.
 */
export function applyConversationNames(
  client: QueryClient,
  sessions: readonly NamedSession[],
  conversations: readonly Pick<
    ConversationListItem,
    'id' | 'title' | 'titleSource'
  >[],
): void {
  const byConversation = new Map(
    sessions.flatMap((session) =>
      session.conversationId && session.displayTitle
        ? [[session.conversationId, session] as const]
        : [],
    ),
  );
  for (const [id, chat] of Object.entries(activeChatsStore.getSnapshot())) {
    if (chat.stationBinding || chat.peerChat || !chat.conversationId) continue;
    const session = byConversation.get(chat.conversationId);
    if (!session) continue;
    const named = session.titleSource === 'user' || undefined;
    if (
      (named || chat.titleByPerson) &&
      (chat.title !== session.displayTitle || chat.titleByPerson !== named)
    )
      activeChatsStore.updateChat(id, {
        title: session.displayTitle,
        titleByPerson: named,
      });
  }
  const stale = conversations.filter((item) => {
    const session = byConversation.get(item.id);
    if (
      !session?.displayTitle ||
      (session.titleSource !== 'user' && item.titleSource !== 'user') ||
      (session.displayTitle === item.title &&
        session.titleSource ===
          (item.titleSource === 'user' ? 'user' : undefined)) ||
      refreshed.get(item.id) === session.displayTitle
    )
      return false;
    refreshed.set(item.id, session.displayTitle);
    return true;
  });
  if (stale.length > 0)
    for (const key of ['conversation-inventory', 'conversations'])
      void client.invalidateQueries({ queryKey: [key] });
}
