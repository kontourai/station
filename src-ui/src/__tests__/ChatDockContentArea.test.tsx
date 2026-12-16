// @vitest-environment jsdom

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { ChatDockContentArea } from '../components/chat-dock/ChatDockContentArea';
import type { ChatSession } from '../types';
// The migration suite owns recovery interactions; this route test uses its real cached module.
import '../components/conversation/LegacyConversationRecovery';

let historyPending: Promise<void> | null = null;
let historyError: Error | null = null;

vi.mock('../components/chat/ConversationHistory', () => ({
  ConversationHistory: () => {
    if (historyError) throw historyError;
    if (historyPending) throw historyPending;
    return <div role="dialog">Conversation history</div>;
  },
}));

vi.mock('../components/skill-experiences/SkillExperienceWorkspace', () => ({
  SkillExperienceWorkspace: ({ children }: { children: React.ReactNode }) =>
    children,
}));

const bodyLoaded = vi.hoisted(() => vi.fn());
vi.mock('../components/chat-dock/ChatDockBody', () => {
  bodyLoaded();
  return {
    ChatDockBody: ({ activeSession }: { activeSession: ChatSession }) => (
      <div>Chat body for {activeSession.title}</div>
    ),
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
    const idle = renderContentArea(vi.fn(), vi.fn(), false);
    expect(bodyLoaded).not.toHaveBeenCalled();
    idle.unmount();
    renderContentArea(vi.fn(), vi.fn(), false, session);
    expect(screen.getByRole('status', { name: 'Loading chat' })).toBeTruthy();
    expect(await screen.findByText('Chat body for Saved chat')).toBeTruthy();
    expect(bodyLoaded).toHaveBeenCalledOnce();
  });

  test('an invalid saved remote destination cannot expose the local composer', async () => {
    const onNewChat = vi.fn();
    renderContentArea(vi.fn(), onNewChat, false, {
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

  test('leaves an idle pane to the shared draft without a second start action', () => {
    renderContentArea(vi.fn(), vi.fn(), false);
    expect(screen.queryByText('No chat open')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
  });

  test('closes by pointer through a named non-tabbable semantic control', async () => {
    const onCloseHistory = vi.fn();
    render(
      <ChatDockContentArea
        activeSession={null}
        activeOrchestrationSession={null}
        activeOrchestrationSessionRead="present"
        onRetryOrchestrationSessions={() => {}}
        activeSessionId={null}
        sessions={[]}
        agents={[]}
        projects={[]}
        chatFontSize={14}
        dockHeight={400}
        showReasoning={false}
        showToolDetails={false}
        modelSupportsAttachments={false}
        fileAttachmentsSupported={false}
        modelProviders={[]}
        agentDefaultModelId={null}
        availableModels={[]}
        chatInput={{} as never}
        isHistoryOpen
        onCloseHistory={onCloseHistory}
        onToggleStatsPanel={vi.fn()}
        onTitleUpdate={vi.fn()}
        onDeleteSession={vi.fn()}
        onFocusSession={vi.fn()}
        onOpenConversation={vi.fn()}
        onNewChat={vi.fn()}
      />,
    );

    const backdrop = screen.getByRole('button', {
      name: 'Close history',
    });
    expect(backdrop.getAttribute('type')).toBe('button');
    expect(backdrop.getAttribute('tabindex')).toBe('-1');
    fireEvent.click(backdrop);
    expect(onCloseHistory).toHaveBeenCalledOnce();
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  test('keeps panel chrome and a skeleton visible while history is delayed', async () => {
    let resolveHistory: (() => void) | undefined;
    historyPending = new Promise<void>((resolve) => {
      resolveHistory = resolve;
    });
    renderContentArea();

    expect(
      await screen.findByRole('status', {
        name: 'Loading history',
      }),
    ).toBeTruthy();
    historyPending = null;
    resolveHistory?.();
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  test('contains a history failure in the panel and retries without losing the dock', async () => {
    const onCloseHistory = vi.fn();
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    historyError = new Error('history chunk unavailable');
    renderContentArea(onCloseHistory);

    const failure = await screen.findByRole('alert');
    expect(failure.getAttribute('data-lazy-surface')).toBe(
      'conversation-history',
    );
    expect(failure.textContent).toContain("Couldn't load History.");
    expect(screen.queryByText('No chat open')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close history' }));
    expect(onCloseHistory).toHaveBeenCalledOnce();

    historyError = null;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    consoleError.mockRestore();
  });
});

function renderContentArea(
  onCloseHistory = vi.fn(),
  onNewChat = vi.fn(),
  isHistoryOpen = true,
  activeSession: ChatSession | null = null,
) {
  return render(
    <ChatDockContentArea
      activeSession={activeSession}
      activeOrchestrationSession={null}
      activeOrchestrationSessionRead="present"
      onRetryOrchestrationSessions={() => {}}
      activeSessionId={null}
      sessions={[]}
      agents={[]}
      projects={[]}
      chatFontSize={14}
      dockHeight={400}
      showReasoning={false}
      showToolDetails={false}
      modelSupportsAttachments={false}
      fileAttachmentsSupported={false}
      modelProviders={[]}
      agentDefaultModelId={null}
      availableModels={[]}
      chatInput={{} as never}
      isHistoryOpen={isHistoryOpen}
      onCloseHistory={onCloseHistory}
      onToggleStatsPanel={vi.fn()}
      onTitleUpdate={vi.fn()}
      onDeleteSession={vi.fn()}
      onFocusSession={vi.fn()}
      onOpenConversation={vi.fn()}
      onNewChat={onNewChat}
    />,
  );
}
