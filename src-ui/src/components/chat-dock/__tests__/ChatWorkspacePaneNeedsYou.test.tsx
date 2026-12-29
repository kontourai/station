/** @vitest-environment jsdom */

/**
 * #3046 round: the full-screen Chat publishes how many conversations need
 * the reader — the bell's own number (`needsYou`) — so a host that folds the
 * inbox can still say that something is waiting. The REAL `ChatWorkspacePane` and its derivation,
 * with the dock's providers; only transport and the session list are mocked.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { ActiveChatsProvider } from '../../../contexts/ActiveChatsContext';
import { ConversationsProvider } from '../../../contexts/ConversationsContext';
import { KeyboardShortcutsProvider } from '../../../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import { navigationStore } from '../../../contexts/navigation-store';
import { RegionModelProvider } from '../../../contexts/RegionModelContext';
import { ToastProvider } from '../../../contexts/ToastContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';

const { createChatSession, sendMessage, updateChat, pickerProps, dockProbe } =
  vi.hoisted(() => ({
    createChatSession: vi.fn(() => 'new-session'),
    sendMessage: vi.fn(),
    updateChat: vi.fn(),
    pickerProps: [] as Record<string, any>[],
    dockProbe: {
      mobile: false,
      sessions: [] as Record<string, any>[],
      agents: [{ slug: 'assistant', name: 'Assistant' }],
    },
  }));

// What the bell has read, with its real count over it (`needsYou`).
const bell = vi.hoisted(() => ({
  read: undefined as { items: unknown[] } | undefined,
  listeners: new Set<() => void>(),
}));
function bellAsks(...sessionIds: string[]) {
  const at = '2026-12-26T00:00:00Z';
  bell.read = {
    items: sessionIds.map((sessionId) => ({
      id: `approval:${sessionId}`,
      kind: 'approval',
      title: 'Run the tests?',
      createdAt: at,
      updatedAt: at,
      sessionId,
      openHref: '/',
      source: { threadId: sessionId },
    })),
  };
  for (const listener of bell.listeners) listener();
}
vi.mock('../../../hooks/useScopedAttention', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useScopedAttention: () => ({
      attention: useSyncExternalStore(
        (listener) => {
          bell.listeners.add(listener);
          return () => bell.listeners.delete(listener);
        },
        () => bell.read,
      ),
    }),
  };
});

const projects = [
  { slug: 'pulse', name: 'Pulse', workingDirectory: '/work/pulse' },
  { slug: 'other', name: 'Other', workingDirectory: '/work/other' },
];

// Honours the Agent argument the way the real hook does, so a pane that
// passed a route-selected Agent would lose other Agents' chats.
vi.mock('../../../hooks/useDerivedSessions', () => ({
  useDerivedSessions: (_apiBase: string, agentSlug: string | null) =>
    agentSlug
      ? dockProbe.sessions.filter((session) => session.agentSlug === agentSlug)
      : dockProbe.sessions,
}));
vi.mock('../../../hooks/useDockShellChrome', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../hooks/useDockShellChrome')>();
  return {
    ...actual,
    useDockShellChrome: (
      ...args: Parameters<typeof actual.useDockShellChrome>
    ) => ({
      ...actual.useDockShellChrome(...args),
      isMobile: dockProbe.mobile,
    }),
  };
});
vi.mock('../ChatDockMobileHeader', () => ({
  ChatDockMobileHeader: ({ activeCount }: { activeCount: number }) => (
    <>
      <div data-testid="mobile-dock-work-badge">{activeCount}</div>
    </>
  ),
}));

vi.mock('../../modals/NewChatModal', () => ({
  NewChatModal: (props: Record<string, any>) => {
    pickerProps.push(props);
    return <div role="dialog" aria-label="New chat picker" />;
  },
}));
vi.mock('../../../hooks/useActiveChatSessions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCreateChatSession: () => createChatSession,
  useSendMessage: () => sendMessage,
  useCancelMessage: () => vi.fn(),
  useRehydrateSessions: () => vi.fn(),
  useOpenConversation: () => vi.fn(),
}));
vi.mock('../../../contexts/ActiveChatsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useActiveChatActions: () => ({
    updateChat,
    removeChat: vi.fn(),
    initChat: vi.fn(),
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../../contexts/ProjectsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProjects: () => ({
    projects,
    isLoading: false,
    isConfirmedLoaded: true,
  }),
  useProject: (slug: string) => ({
    project: projects.find((project) => project.slug === slug),
    isLoading: false,
  }),
}));
vi.mock('../../../contexts/AgentsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgents: () => dockProbe.agents,
  useAgentsLoaded: () => true,
}));

// The active chat's transcript and composer are stood in for: the file-drop
// test asks only which pane owns attachments, and the marker shows a chat is
// active.
vi.mock('../ChatDockBody', () => ({
  ChatDockBody: () => <div data-testid="active-chat-body" />,
}));

// A chat's own Project facts: its layouts and the git state of its directory.
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProjectLayoutsQuery: (projectSlug: string) => ({
    data:
      projectSlug === 'other'
        ? [{ slug: 'other-code', name: 'Code', type: 'coding' }]
        : [],
  }),
  useGitStatusQuery: (location: { workingDir?: string } | null) => ({
    data:
      location?.workingDir === '/work/other'
        ? { isRepo: true, branch: 'other-branch', changes: [] }
        : null,
  }),
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useConnections: () => ({ captureCredentialEvidence: () => null }),
}));

const { ChatWorkspacePane } = await import('../ChatDock');
const { activeChatsStore } = await import(
  '../../../contexts/active-chats-store'
);

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ success: true, data: [] })),
  );
});

afterEach(() => {
  cleanup();
  pickerProps.length = 0;
  createChatSession.mockClear();
  sendMessage.mockClear();
  updateChat.mockClear();
  dockProbe.mobile = false;
  dockProbe.sessions = [];
  bell.read = undefined;
  dockProbe.agents = [{ slug: 'assistant', name: 'Assistant' }];
  deviceSettingsStore.reset('chatDockProjectSlug');
  navigationStore.navigate('/', { chat: null, dock: null });
});

function renderInProviders(pane: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          <ToastProvider>
            <ConversationsProvider>
              <ActiveChatsProvider>
                <RegionModelProvider>{pane}</RegionModelProvider>
              </ActiveChatsProvider>
            </ConversationsProvider>
          </ToastProvider>
        </NavigationProvider>
      </KeyboardShortcutsProvider>
    </QueryClientProvider>,
  );
}

function session(overrides: Record<string, unknown>) {
  return {
    id: 'chat',
    agentSlug: 'assistant',
    agentName: 'Assistant',
    title: 'A chat',
    projectSlug: 'pulse',
    status: 'idle',
    source: 'manual',
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    messages: [],
    orchestrationSessionStarted: true,
    ...overrides,
  };
}

test('publishes the bell’s number of chats that need the person: an approval owed is one, none owed is none', async () => {
  bellAsks('conv-owed');
  for (const [id, title] of [
    ['idle-chat', 'Idle'],
    ['owed', 'Waiting on you'],
  ] as const) {
    activeChatsStore.initChat(id, {
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title,
      conversationId: `conv-${id}`,
      projectSlug: 'pulse',
      projectName: 'Pulse',
    });
  }
  activeChatsStore.updateChat('owed', {
    orchestrationStatus: 'awaiting-approval',
  });
  dockProbe.sessions = [
    session({ id: 'idle-chat', title: 'Idle' }),
    session({ id: 'owed', title: 'Waiting on you' }),
  ];
  const onInboxNeedsYouChange = vi.fn();
  renderInProviders(
    <ChatWorkspacePane
      placement="fullscreen"
      projectSlug="pulse"
      layoutSlug="coding"
      onInboxNeedsYouChange={onInboxNeedsYouChange}
    />,
  );
  await act(async () => undefined);
  expect(onInboxNeedsYouChange).toHaveBeenLastCalledWith(1);

  // The approval answered: the count follows the bell.
  act(() => {
    bellAsks();
    activeChatsStore.updateChat('owed', { orchestrationStatus: 'idle' });
  });
  await act(async () => undefined);
  expect(onInboxNeedsYouChange).toHaveBeenLastCalledWith(0);
  activeChatsStore.removeChat('idle-chat');
  activeChatsStore.removeChat('owed');
});

/**
 * The bar's inbox toggle is the one keyboard and screen-reader control for a
 * hidden inbox, so it names what the inbox holds for you — the bell's number,
 * so a question put off while the inbox is hidden leaves the count at once.
 */
test('a hidden inbox’s toggle says how many need you, and a question put off leaves that count at once', async () => {
  bellAsks('conv-owed');
  for (const [id, title] of [
    ['idle-chat', 'Idle'],
    ['owed', 'Waiting on you'],
  ] as const) {
    activeChatsStore.initChat(id, {
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title,
      conversationId: `conv-${id}`,
      projectSlug: 'pulse',
      projectName: 'Pulse',
    });
  }
  activeChatsStore.updateChat('owed', {
    orchestrationStatus: 'awaiting-approval',
  });
  dockProbe.sessions = [
    session({ id: 'idle-chat', title: 'Idle' }),
    session({ id: 'owed', title: 'Waiting on you' }),
  ];
  deviceSettingsStore.set('inboxOpen', false);
  try {
    renderInProviders(
      <ChatWorkspacePane
        placement="fullscreen"
        projectSlug="pulse"
        layoutSlug="coding"
      />,
    );
    const toggle = await screen.findByRole(
      'button',
      { name: 'Show chats, 1 needs you' },
      { timeout: 15_000 },
    );
    expect(toggle.getAttribute('title')).toBe('Show chats, 1 needs you');

    // Put off, its question is out of the bell's read until its time.
    act(() => bellAsks());
    expect(
      await screen.findByRole('button', { name: 'Show chats' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Show chats, / })).toBeNull();
  } finally {
    deviceSettingsStore.reset('inboxOpen');
    activeChatsStore.removeChat('idle-chat');
    activeChatsStore.removeChat('owed');
  }
});

/**
 * The toggle's "N working" badge counts the inbox's own Running rows, not
 * the dock's open tabs: a chat the inbox shows Running (here, from the
 * chats store the inbox reads) counts even when the dock's session list has
 * not caught up (it reads idle, as after a reload).
 */
test('the toggle’s working count is the inbox’s Running rows', async () => {
  for (const [id, title] of [
    ['one', 'First running'],
    ['two', 'Second running'],
    ['rest', 'Idle'],
  ] as const) {
    activeChatsStore.initChat(id, {
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title,
      conversationId: `conv-${id}`,
      projectSlug: 'pulse',
      projectName: 'Pulse',
    });
  }
  for (const id of ['one', 'two'])
    activeChatsStore.updateChat(id, {
      orchestrationStatus: 'running',
      orchestrationTurnOpen: true,
      status: 'sending',
    });
  // The dock's own list has not caught up: every chat reads idle there.
  dockProbe.sessions = [
    session({ id: 'one', title: 'First running' }),
    session({ id: 'two', title: 'Second running' }),
    session({ id: 'rest', title: 'Idle' }),
  ];
  deviceSettingsStore.set('inboxOpen', false);
  try {
    renderInProviders(
      <ChatWorkspacePane
        placement="fullscreen"
        projectSlug="pulse"
        layoutSlug="coding"
      />,
    );
    const toggle = await screen.findByRole(
      'button',
      { name: 'Show chats, 2 working' },
      { timeout: 15_000 },
    );
    expect(toggle.textContent).toBe('Chats');
  } finally {
    deviceSettingsStore.reset('inboxOpen');
    for (const id of ['one', 'two', 'rest']) activeChatsStore.removeChat(id);
  }
});
