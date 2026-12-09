import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';

export default function ChatsRoute({ chatId }: { chatId: string | null }) {
  return (
    <ChatWorkspacePane
      placement="fullscreen"
      conversationScope="ambient"
      ownsDockShortcuts={false}
      chatsRouteId={chatId}
    />
  );
}
