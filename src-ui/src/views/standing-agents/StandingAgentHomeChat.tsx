import { lazy, Suspense } from 'react';
import { SkeletonBlock } from '../../components/state';

const ChatWorkspacePane = lazy(() =>
  import('../../components/chat-dock/ChatDock').then((module) => ({
    default: module.ChatWorkspacePane,
  })),
);

export function StandingAgentHomeChat() {
  return (
    <Suspense fallback={<SkeletonBlock />}>
      <ChatWorkspacePane
        placement="fullscreen"
        conversationScope="ambient"
        ownsDockShortcuts={false}
      />
    </Suspense>
  );
}
