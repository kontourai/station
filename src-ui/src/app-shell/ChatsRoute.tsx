import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { useProjectSearch } from '../views/project-page/project-room-navigation';

export default function ChatsRoute({
  chatId,
  usage,
}: {
  chatId: string | null;
  usage?: true;
}) {
  const project = new URLSearchParams(useProjectSearch()).get('project');
  return (
    <ChatWorkspacePane
      placement="fullscreen"
      conversationScope={project ? 'project' : 'ambient'}
      projectSlug={project ?? undefined}
      ownsDockShortcuts={false}
      chatsRouteId={chatId}
      chatsRouteUsage={usage}
    />
  );
}
