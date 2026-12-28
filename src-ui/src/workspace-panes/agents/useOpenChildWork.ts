import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import {
  childChatTarget,
  useChildChatNavigation,
} from '../../components/chat-dock/ChildChatNavigationContext';
import { useOptionalConversationConnection } from '../../components/conversation/ConversationConnectionContext';
import { sessionChatOpenTarget } from '../../components/session-detail/sessionDetailPresentation';
import { openChatsStore } from '../../contexts/open-chats-store';
import { useShowSurface } from '../../contexts/useShowSurface';

/** Delegates use the same writable-chat policy as session details. */
export function useOpenChildWork(
  sessions: readonly OrchestrationSessionSummary[],
) {
  const openChild = useChildChatNavigation();
  const connection = useOptionalConversationConnection();
  const showSurface = useShowSurface();
  return (item: ChildWorkItem, title: string) => {
    if (item.producer === 'station-delegate') {
      const session = sessions.find((s) => s.threadId === item.childId);
      const target = session && sessionChatOpenTarget(session);
      if (target) openChatsStore.focus(target);
      else showSurface('chat', { session: item.childId });
    } else if (openChild && connection) {
      openChild({ ...childChatTarget(item, connection), title });
    } else
      showSurface('chat', {
        session: item.reporterThreadId,
        childId: item.childId,
        childTitle: title,
      });
  };
}
