// @vitest-environment jsdom

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { AUTOMATION_CHAT_HELD_REASON } from '@kontourai/station-contracts/automation';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { ChatDockContentArea } from '../components/chat-dock/ChatDockContentArea';
import { AutomationChatHeldContext } from '../components/conversation/ConversationConnectionContext';
import type { ChatSession } from '../types';
// The migration suite owns recovery interactions; this route test uses its real cached module.
import '../components/conversation/LegacyConversationRecovery';

vi.mock('../components/skill-experiences/SkillExperienceWorkspace', () => ({
  SkillExperienceWorkspace: ({ children }: { children: React.ReactNode }) =>
    children,
}));

const bodyLoaded = vi.hoisted(() => vi.fn());
// #5869: the held chat test reads the props the body was handed.
const body = vi.hoisted(() => ({
  props: null as null | { onNewChat?: unknown },
}));
vi.mock('../components/chat-dock/ChatDockBody', () => {
  bodyLoaded();
  return {
    ChatDockBody: (props: {
      activeSession: ChatSession;
      onNewChat?: unknown;
    }) => {
      body.props = props;
      return <div>Chat body for {props.activeSession.title}</div>;
    },
  };
});

const session: ChatSession = {
  id: 'saved-chat',
  agentSlug: agentId('codex'),
  agentName: 'Codex',
  title: 'Saved chat',
  projectSlug: 'source-project',
  source: 'manual',
  messages: [],
  input: '',
  attachments: [],
  queuedMessages: [],
  status: 'idle',
  inputHistory: [],
  createdAt: 1,
  updatedAt: 1,
};

describe('ChatDockContentArea', () => {
  test('loads the transcript and reply controls only when a chat opens', async () => {
    const idle = renderContentArea();
    expect(bodyLoaded).not.toHaveBeenCalled();
    idle.unmount();
    renderContentArea(vi.fn(), session);
    expect(screen.getByRole('status', { name: 'Opening chat' })).toBeTruthy();
    expect(await screen.findByText('Chat body for Saved chat')).toBeTruthy();
    expect(bodyLoaded).toHaveBeenCalledOnce();
  });

  test('an invalid saved remote destination cannot expose the local composer', async () => {
    const onNewChat = vi.fn();
    renderContentArea(onNewChat, {
      ...session,
      peerChatInvalid: true,
    });
    expect(
      await screen.findByText(
        'This remote chat’s saved destination could not be read',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Chat body for/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(onNewChat).toHaveBeenCalledOnce();
  });

  // #5869: "New chat from this message" carries a message into a new chat;
  // a chat an automation rule started keeps its content while held.
  test.each([
    [true, 'undefined'],
    [false, 'function'],
  ])(
    'a chat whose held flag is %s hands its body a new-chat action of type %s',
    async (held, type) => {
      const onNewChat = vi.fn();
      // An open chat renders inside its skill workspace, which reads
      // feature previews; the app always provides a query client.
      const queryClient = new QueryClient({
        defaultOptions: { queries: { enabled: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <AutomationChatHeldContext.Provider
            value={held ? AUTOMATION_CHAT_HELD_REASON : undefined}
          >
            <ContentArea activeSession={openChat} onNewChat={onNewChat} />
          </AutomationChatHeldContext.Provider>
        </QueryClientProvider>,
      );
      // The chat body loads on demand.
      expect(await screen.findByText(/^Chat body for /)).toBeTruthy();
      expect(typeof body.props?.onNewChat).toBe(type);
    },
  );

  test('leaves an idle pane to the shared draft without a second start action', () => {
    renderContentArea();
    expect(screen.queryByText('No chat open')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
  });
});

const openChat = {
  id: 'chat-1',
  agentSlug: agentId('codex'),
  agentName: 'Codex',
  title: 'Open chat',
  source: 'manual',
  messages: [],
  input: '',
  attachments: [],
  queuedMessages: [],
  status: 'idle',
  inputHistory: [],
  createdAt: 1,
  updatedAt: 1,
} as ChatSession;

function renderContentArea(
  onNewChat = vi.fn(),
  activeSession: ChatSession | null = null,
) {
  return render(
    <ContentArea onNewChat={onNewChat} activeSession={activeSession} />,
  );
}

function ContentArea({
  onNewChat,
  activeSession,
}: {
  onNewChat: () => void;
  activeSession: ChatSession | null;
}) {
  return (
    <ChatDockContentArea
      activeSession={activeSession}
      activeOrchestrationSession={null}
      activeOrchestrationSessionRead="present"
      onRetryOrchestrationSessions={() => {}}
      chatFontSize={14}
      dockHeight={400}
      modelSupportsAttachments={false}
      fileAttachmentsSupported={false}
      modelProviders={[]}
      agentDefaultModelId={null}
      availableModels={[]}
      chatInput={{} as never}
      onToggleStatsPanel={vi.fn()}
      onNewChat={onNewChat}
    />
  );
}
