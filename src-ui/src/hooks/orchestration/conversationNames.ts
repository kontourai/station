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

/** The last name each conversation was seen under, kept as long as the open
 *  chats it corrects: for this tab. */
export const CHAT_NAMES_KEY = 'station:chat-names';
const NAMES_KEPT = 200;

function readNames(): Record<string, string> {
  try {
    const stored = JSON.parse(sessionStorage.getItem(CHAT_NAMES_KEY) ?? '{}');
    return stored && typeof stored === 'object' ? stored : {};
  } catch {
    return {};
  }
}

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
): void {
  const byConversation = new Map(
    sessions.flatMap((session) =>
      session.conversationId && session.displayTitle
        ? [[session.conversationId, session] as const]
        : [],
    ),
  );
  const names = readNames();
  for (const [id, chat] of Object.entries(activeChatsStore.getSnapshot())) {
    if (chat.stationBinding || chat.peerChat || !chat.conversationId) continue;
    const session = byConversation.get(chat.conversationId);
    if (
      session?.displayTitle &&
      chat.title !== session.displayTitle &&
      (session.titleSource === 'user' ||
        chat.title === names[chat.conversationId])
    )
      activeChatsStore.updateChat(id, { title: session.displayTitle });
  }
  // Remembered after it is cleared too: a chat reopened later may still hold it.
  const named = [...byConversation].flatMap(([id, session]) =>
    session.titleSource === 'user' ? [[id, session.displayTitle]] : [],
  );
  if (named.some(([id, name]) => names[id as string] !== name))
    try {
      sessionStorage.setItem(
        CHAT_NAMES_KEY,
        JSON.stringify(
          Object.fromEntries(
            [...Object.entries(names), ...named].slice(-NAMES_KEPT),
          ),
        ),
      );
    } catch {
      // Without storage a cleared name stays on a reopened chat until it loads.
    }
  const conversations = client
    .getQueriesData<{ pages: { items: ConversationListItem[] }[] }>({
      queryKey: ['conversation-inventory'],
    })
    .flatMap(([, data]) => data?.pages.flatMap((page) => page.items) ?? []);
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
