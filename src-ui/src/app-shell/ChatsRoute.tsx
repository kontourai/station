import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { useProjectSearch } from '../views/project-page/project-room-navigation';

export default function ChatsRoute({ chatId }: { chatId: string | null }) {
  const project = new URLSearchParams(useProjectSearch()).get('project');
  return (
    <ChatWorkspacePane
      placement="fullscreen"
      conversationScope={project ? 'project' : 'ambient'}
      projectSlug={project ?? undefined}
      ownsDockShortcuts={false}
      chatsRouteId={chatId}
    />
  );
}
