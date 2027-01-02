// @vitest-environment jsdom
/**
 * #2309: the inbox row's running state, RENDERED, read from the same
 * conversation activity record the thread uses. Built as production builds
 * the dock inbox (ChatDock.tsx -> `useInboxWorkItems`:
 * `buildHomeWorkItems({ chats: {}, sessions, chatItems })`, where the chat
 * items come from `useOpenChatInbox`, i.e. `buildActiveChatTaskItems`).
 */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type {
  ConversationTurnActivity,
  OrchestrationSessionSummary,
} from '@kontourai/station-contracts/orchestration';
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import {
  type ChatUIState,
  createDefaultChatState,
} from '../contexts/active-chats-state';
import { deviceSettingsStore } from '../lib/device-settings-store';
import {
  buildActiveChatTaskItems,
  buildHomeWorkItems,
} from '../views/home/home-view-model';
import { renderChatList as render } from './helpers/chat-list-providers';

// The app supplies connection authority; these isolated row tests supply the
// project catalogue used by the scope labels without starting remote reads.
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

const CONVERSATION = 'claude:conv-inbox-2309';
const CHILD = `${CONVERSATION}:session:child`;
const NOW = Date.parse('2026-09-22T19:00:00.000Z');

const OPEN: ConversationTurnActivity = {
  conversationId: CONVERSATION,
  asOfSequence: 40,
  openTurn: {
    turnId: 'turn-inbox',
    threadId: CHILD,
    startedAt: '2026-09-22T18:55:25.000Z',
  },
};
const CLOSED: ConversationTurnActivity = {
  conversationId: CONVERSATION,
  asOfSequence: 41,
  lastActivityAt: '2026-09-22T18:59:00.000Z',
};

function rows(
  activity: ConversationTurnActivity,
): OrchestrationSessionSummary[] {
  const root: OrchestrationSessionSummary = {
    threadId: CONVERSATION,
    conversationId: CONVERSATION,
    provider: 'claude',
    status: 'running',
    controlMode: 'station-owned',
    lifecycleState: 'running',
    assignedAgentSlug: agentId('claude-code'),
    createdAt: '2026-09-22T18:00:00Z',
    // The idle root is the newest row by updatedAt.
    updatedAt: '2026-09-22T18:58:00Z',
    isLoaded: true,
    isPersisted: true,
    answerability: { answerable: true },
    eventCount: 4,
    hasActiveTurn: false,
    conversationActivity: activity,
  };
  return [
    root,
    {
      ...root,
      threadId: CHILD,
      updatedAt: '2026-09-22T18:55:25Z',
      hasActiveTurn: activity.openTurn !== undefined,
    },
  ];
}

function chat(overrides: Partial<ChatUIState>): ChatUIState {
  return {
    ...createDefaultChatState(
      {
        agentSlug: 'claude-code',
        agentName: 'Claude Code',
        title: 'Lineage inbox chat',
        conversationId: CONVERSATION,
      },
      NOW - 3_600_000,
    ),
    currentSessionId: CONVERSATION,
    orchestrationSessionStarted: true,
    orchestrationStatus: 'running',
    messages: [{ role: 'user', content: 'go', timestamp: NOW - 300_000 }],
    ...overrides,
  };
}

function renderInbox(
  sessions: OrchestrationSessionSummary[],
  chatState: ChatUIState,
) {
  const chatItems = buildActiveChatTaskItems({
    chats: { [CONVERSATION]: chatState },
    agents: [],
    sessions,
  });
  const items = buildHomeWorkItems({
    chats: {},
    sessions,
    agents: [],
    chatItems,
  });
  return render(
    <ChatDockInboxPanel
      items={items}
      activeChatSessionId={null}
      openChatSessionIds={[CONVERSATION]}
      onFocusChat={vi.fn()}
      onOpenConversation={vi.fn()}
      onOpenSession={vi.fn()}
      onCloseChat={vi.fn()}
      now={NOW}
    />,
  );
}

describe('#2309 inbox running state from the conversation record', () => {
  beforeEach(() => {
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
  });

  it('a turn in a lineage child renders Running, though the newest row is the idle root', () => {
    renderInbox(rows(OPEN), chat({ conversationActivity: OPEN }));
    const active = screen.getByRole('region', { name: /^Working/ });
    // The status line reads "Running", the lane's own word.
    expect(
      within(active).getByText('Working', { selector: '.inbox-row__word' }),
    ).not.toBeNull();
  });

  it('with only the session rows carrying the record (the chat has none yet), the row still renders Running', () => {
    renderInbox(rows(OPEN), chat({}));
    const active = screen.getByRole('region', { name: /^Working/ });
    expect(
      within(active).getByText('Working', { selector: '.inbox-row__word' }),
    ).not.toBeNull();
  });

  it('a finished turn does not render Running, though local status still says sending', () => {
    renderInbox(
      rows(CLOSED),
      chat({ status: 'sending', conversationActivity: CLOSED }),
    );
    // The row is still listed (the chat is open), without the in-motion status.
    expect(
      screen.getByRole('button', { name: /^Lineage inbox chat/ }),
    ).not.toBeNull();
    expect(
      document.querySelector('.inbox-row__status[data-tone="active"]'),
    ).toBeNull();
    expect(screen.queryByRole('region', { name: /^Working/ })).toBeNull();
  });
});
