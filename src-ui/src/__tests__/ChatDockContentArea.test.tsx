// @vitest-environment jsdom

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { AUTOMATION_CHAT_HELD_REASON } from '@kontourai/station-contracts/automation';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { ChatDockContentArea } from '../components/chat-dock/ChatDockContentArea';
import { AutomationChatHeldContext } from '../components/conversation/ConversationConnectionContext';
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

const body = vi.hoisted(() => ({
  props: null as null | { onNewChat?: unknown },
}));
vi.mock('../components/chat-dock/ChatDockBody', () => ({
  ChatDockBody: (props: { onNewChat?: unknown }) => {
    body.props = props;
    return <div>Chat body</div>;
  },
}));

describe('ChatDockContentArea', () => {
  test('an invalid saved remote destination cannot expose the local composer', async () => {
    const onNewChat = vi.fn();
    renderContentArea(vi.fn(), onNewChat, false, {
      id: 'invalid-remote',
      agentSlug: agentId('codex'),
      agentName: 'Codex',
      title: 'Remote',
      projectSlug: 'source-project',
      peerChatInvalid: true,
      source: 'manual',
      messages: [],
      input: '',
      attachments: [],
      queuedMessages: [],
      status: 'idle',
      inputHistory: [],
      createdAt: 1,
      updatedAt: 1,
    });
    expect(
      await screen.findByText(
        'This remote chat’s saved destination could not be read',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Chat body')).toBeNull();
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
    (held, type) => {
      const onNewChat = vi.fn();
      render(
        <AutomationChatHeldContext.Provider
          value={held ? AUTOMATION_CHAT_HELD_REASON : undefined}
        >
          <ContentArea
            activeSession={openChat}
            onNewChat={onNewChat}
            isHistoryOpen={false}
          />
        </AutomationChatHeldContext.Provider>,
      );
      expect(screen.getByText('Chat body')).toBeTruthy();
      expect(typeof body.props?.onNewChat).toBe(type);
    },
  );

  test('says there are no Agents when none exist', () => {
    renderContentArea(vi.fn(), vi.fn(), false, null, true);
    expect(screen.getByText('No Agents yet')).toBeTruthy();
    expect(screen.getByText('Create an Agent to start a chat.')).toBeTruthy();
    expect(screen.queryByText('No chat open')).toBeNull();
  });

  test('starts a chat through the empty dock action', () => {
    const onNewChat = vi.fn();
    renderContentArea(vi.fn(), onNewChat, false);

    expect(screen.getByText('No chat open')).toBeTruthy();
    // The one New chat action, not a second "Start a chat" wording.
    expect(screen.queryByText('Start a chat')).toBeNull();
    const action = screen.getByRole('button', { name: 'New chat' });
    expect(action.className).toContain('new-chat-action');
    fireEvent.click(action);
    expect(onNewChat).toHaveBeenCalledExactlyOnceWith();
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
    expect(screen.getByText('No chat open')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close history' }));
    expect(onCloseHistory).toHaveBeenCalledOnce();

    historyError = null;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    consoleError.mockRestore();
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
  onCloseHistory = vi.fn(),
  onNewChat = vi.fn(),
  isHistoryOpen = true,
  activeSession: ChatSession | null = null,
  noAgentReady = false,
) {
  return render(
    <ContentArea
      onCloseHistory={onCloseHistory}
      onNewChat={onNewChat}
      isHistoryOpen={isHistoryOpen}
      activeSession={activeSession}
      noAgentReady={noAgentReady}
    />,
  );
}

function ContentArea({
  onCloseHistory = vi.fn(),
  onNewChat,
  isHistoryOpen,
  activeSession,
  noAgentReady = false,
}: {
  onCloseHistory?: () => void;
  onNewChat: () => void;
  isHistoryOpen: boolean;
  activeSession: ChatSession | null;
  noAgentReady?: boolean;
}) {
  return (
    <ChatDockContentArea
      activeSession={activeSession}
      noAgentReady={noAgentReady}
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
    />
  );
}
