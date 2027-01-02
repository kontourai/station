import {
  type AttentionItem,
  isNeedsYouAttentionItem,
} from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { useEffect, useRef, useState } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { isChatInForeground } from '../../hooks/orchestration/chatForeground';

function isInFront(item: AttentionItem): boolean {
  const { sessionId } = item;
  if (!sessionId) return false;
  const chatKey = activeChatsStore.getChatKeyForExecutionSession(sessionId);
  return isChatInForeground({
    threadId: sessionId,
    chatKey,
    conversationId: chatKey
      ? activeChatsStore.getSnapshot()[chatKey]?.conversationId
      : undefined,
  });
}

/**
 * Something new needs the person: `beat` goes up by one, for the bell's one
 * pulse, and `said` is its one sentence for a screen reader. Not for what was
 * there when the Station was opened, and not for the chat on screen, which
 * asks for itself.
 */
export function useBellNews(
  station: string | undefined,
  items: readonly AttentionItem[] | undefined,
  count: number,
): { beat: number; said: string } {
  const known = useRef<{ station: string; keys: ReadonlySet<string> }>(
    undefined,
  );
  const [news, setNews] = useState({ beat: 0, said: '' });
  useEffect(() => {
    // A read that failed has no list; what was known stays known.
    if (!station || !items) return;
    const open = items.filter(isNeedsYouAttentionItem);
    const before =
      known.current?.station === station ? known.current.keys : undefined;
    known.current = { station, keys: new Set(open.map(requestInstanceKey)) };
    if (
      before &&
      open.some(
        (item) => !before.has(requestInstanceKey(item)) && !isInFront(item),
      )
    )
      setNews(({ beat }) => ({
        beat: beat + 1,
        said: count === 1 ? '1 needs you' : `${count} need you`,
      }));
  }, [station, items, count]);
  return news;
}
