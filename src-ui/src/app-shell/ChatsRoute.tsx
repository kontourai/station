import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';

export default function ChatsRoute({
  chatId,
  usage,
}: {
  chatId: string | null;
  usage?: true;
}) {
  return (
    <ChatWorkspacePane
      placement="fullscreen"
      conversationScope="ambient"
      ownsDockShortcuts={false}
      chatsRouteId={chatId}
      chatsRouteUsage={usage}
    />
  );
}
