import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import {
  childChatTarget,
  useChildChatNavigation,
} from '../../components/chat-dock/ChildChatNavigationContext';
import { useOptionalConversationConnection } from '../../components/conversation/ConversationConnectionContext';
import { useShowSurface } from '../../contexts/useShowSurface';

/**
 * Open a child's own chat, one way for every Agents row that can: over its
 * parent in place when the pane is that chat's sheet, else through Chat,
 * which opens the parent with the child over it. A delegate whose parent is
 * unknown opens as a chat of its own.
 */
export function useOpenChildWork(
  parentOf: (threadId: string) => string | undefined,
): (item: ChildWorkItem, title: string) => void {
  const openChild = useChildChatNavigation();
  const connection = useOptionalConversationConnection();
  const showSurface = useShowSurface();
  return (item, title) => {
    if (openChild && connection) {
      openChild({ ...childChatTarget(item, connection), title });
      return;
    }
    if (item.producer !== 'station-delegate') {
      showSurface('chat', {
        session: item.reporterThreadId,
        childId: item.childId,
        childTitle: title,
      });
      return;
    }
    const handle = item.result?.handle;
    const sessionId =
      handle?.kind === 'session' ? handle.threadId : item.childId;
    const parent =
      item.reporterThreadId !== sessionId
        ? item.reporterThreadId
        : parentOf(sessionId);
    showSurface(
      'chat',
      parent
        ? { session: parent, childSessionId: sessionId, childTitle: title }
        : { session: sessionId },
    );
  };
}
