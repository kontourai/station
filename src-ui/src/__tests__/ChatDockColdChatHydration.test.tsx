/** @vitest-environment jsdom */

/**
 * A reload restores the conversation `?chat=` names by hydrating it cold
 * (`useChatDockActiveChatSync`), and that hydration is not a reveal: the URL's
 * own `dock` and `maximize` stand.
 *
 * Found on Android (pane workspace native review): from a full-screen Chat, a
 * reload with a file preview open over it restored the preview, and leaving
 * it came back docked with `maximize` gone. After the reload Chat's pane
 * first mounts when the preview is left, the conversation has no hydrated tab
 * yet, and the cold open's reveal wrote `setDockState(true, false)`. A
 * desktop browser kept its locally hydrated tab and never took the cold path.
 *
 * This mounts the real `ChatWorkspacePane` with the real sync hook, the real
 * `useChatDockActions` and the real navigation store; only the network
 * lookup, the conversation fetch and contexts unrelated to dock state are
 * stubbed.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ConnectionQuotaResult } from '@kontourai/station-contracts/connection-quota';
import type { ApiRequestScope } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ChatWorkspacePreviewContext } from '../app-shell/chat-workspace-preview';
import { RequiredSlotRecoveryKernel } from '../app-shell/RequiredSlotRenderRecovery';
import { resolveViewFromPath } from '../app-shell/routing';
import {
  ChatWorkspacePane,
  renderAmbientChatPane,
} from '../components/chat-dock/ChatDock';
import { ambientChatPaneFailureContext } from '../components/chat-dock/chatPaneFailureContext';
import { DockShell } from '../components/chat-dock/DockShell';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import {
  NavigationProvider,
  useNavigation,
} from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { dispatchNewChatIntent } from '../lib/newChatIntent';
import type { ChatSession } from '../types';
import { RegionPaneHost } from '../workspace-panes/RegionPaneHost';
import {
  entryState,
  reportHistoryPositions,
} from './fixtures/history-traversals';

const accountRead = vi.hoisted(
  (): {
    scope?: ApiRequestScope & { isCurrent: () => boolean };
    quota?: ConnectionQuotaResult;
    quotaReads: number;
  } => ({ quotaReads: 0 }),
);
const renderFault = vi.hoisted(() => ({ enabled: false }));
/** The conversation the dock showed before a deep link asked for another. */
const shown = vi.hoisted(() => ({
  session: null as Partial<ChatSession> | null,
  changes: false,
  agentsLoaded: true,
  mobile: false,
  sessions: [] as Partial<ChatSession>[],
}));
const preview = vi.hoisted(() => ({ enabled: false }));
const fetchConversationById = vi.hoisted(() => vi.fn());
const openConversationAction = vi.hoisted(() => vi.fn());

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'test', name: 'Test Station' },
    captureCredentialEvidence: () => undefined,
  }),
}));

vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => vi.fn(),
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://test.local' }),
  useHostRequestAuthorityScope: () => accountRead.scope,
}));

vi.mock('../contexts/AgentsContext', () => {
  const agents = [{ slug: 'claude', name: 'Claude' }];
  return { useAgents: () => agents, useAgentsLoaded: () => shown.agentsLoaded };
});

vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => ({ defaultChatFontSize: 14, defaultModel: undefined }),
  CONFIG_DEFAULTS: { defaultChatFontSize: 14 },
}));

vi.mock('../contexts/ModelsContext', () => ({
  useModelsCatalog: () => ({
    models: [],
    isLiveConfirmed: true,
    modelsLoading: false,
  }),
}));

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
  useScopedProjectsQuery: () => ({ data: [], isSuccess: true }),
  useScopedProjectQuery: () => ({ data: undefined, isSuccess: true }),
  useScopedProjectRunLocationsQuery: () => ({ data: undefined }),
  useScopedProjectChatDefaultsQuery: () => ({
    data: undefined,
    isFetching: false,
    isPending: false,
  }),
  useProject: () => ({ project: undefined, isLoading: false }),
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('../contexts/ActiveChatsContext', () => ({
  activeChatsStore: {
    getState: () => ({}),
    getSnapshot: () => ({}),
    subscribe: () => () => {},
  },
  useActiveChatActions: () => ({
    initChat: vi.fn(),
    removeChat: vi.fn(),
    updateChat: vi.fn(),
    addEphemeralMessage: vi.fn(),
    clearEphemeralMessages: vi.fn(),
  }),
}));

vi.mock('../contexts/open-chats-store', () => ({
  openChatsStore: {
    getState: () => ({}),
    subscribe: () => () => {},
    registerNavigation: () => () => {},
  },
  useOpenChats: () => [],
  useOpenChatInbox: () => ({
    items: [],
    currentSessionIdByConversation: new Map(),
  }),
}));

// The conversation fetch the cold open delegates to: it hands back the tab
// it created, which is all the dock-state decision after it depends on.
vi.mock('../hooks/useActiveChatSessions', () => ({
  useRehydrateSessions: () => () => {},
  useCancelMessage: () => vi.fn(),
  useCreateChatSession: () => () => {
    const created = {
      id: 'session-fresh',
      agentSlug: agentId('claude'),
      title: 'Fresh chat',
      messages: [],
      attachments: [],
      queuedMessages: [],
    };
    shown.sessions.push(created);
    shown.session = created;
    return created.id;
  },
  useOpenConversation: () => openConversationAction,
}));

vi.mock('../hooks/useOutboundQueueSnapshot', () => {
  const snapshot = { status: 'ready', turns: [] };
  return { useOutboundQueueSnapshot: () => snapshot };
});

vi.mock('../hooks/useActiveProject', () => ({
  useActiveProject: () => ({ projectSlug: undefined }),
}));

vi.mock('../hooks/useChatAgentCounts', () => ({
  useChatAgentCounts: () => ({ running: 0, waiting: 0, finished: 0 }),
}));
vi.mock('../hooks/useBackgroundTasks', () => ({
  useChatBackgroundTasksLimited: () => false,
  useChatBackgroundTasksRunningCount: () => 0,
}));

vi.mock('../hooks/useChatInput', () => ({
  useChatInput: () => ({
    input: '',
    attachments: [],
    textareaRef: { current: null },
    currentModel: undefined,
    canModelSelect: false,
    modelQuery: null,
    commandQuery: null,
    slashCommands: [],
    handleInputChange: vi.fn(),
    handleSend: vi.fn(async () => {}),
    handleCancel: vi.fn(),
    handleClearInput: vi.fn(),
    handleAddAttachments: vi.fn(),
    handleRemoveAttachment: vi.fn(),
    handleClearAttachments: vi.fn(),
    handleModelSelect: vi.fn(),
    handleModelReset: vi.fn(),
    handleModelClose: vi.fn(),
    handleModelOpen: vi.fn(),
    handleModelRuntimeOptionChange: vi.fn(),
    handleApprovalModeChange: vi.fn(),
    handleCommandSelect: vi.fn(async () => {}),
    handleCommandClose: vi.fn(),
    handleHistoryUp: vi.fn(),
    handleHistoryDown: vi.fn(),
    updateFromInput: vi.fn(),
    closeAll: vi.fn(),
    setAttachmentError: vi.fn(),
    selectAttachmentFiles: vi.fn(async () => {}),
  }),
}));

// No hydrated tab: the reload's state, which is what sends the sync cold.
vi.mock('../hooks/useDerivedSessions', () => ({
  useDerivedSessions: () => shown.sessions,
}));

vi.mock('../hooks/useExitTransition', () => ({
  useExitTransition: (open: boolean) => ({ mounted: open, exiting: false }),
}));

vi.mock('../hooks/orchestration/ensureOrchestrationEventStream', () => ({
  ensureOrchestrationEventStream: () => {},
}));

vi.mock('../components/chat-dock/useChatDockViewModel', () => ({
  useChatDockViewModel: () => {
    if (
      renderFault.enabled &&
      navigationStore.getSnapshot().activeChat === 'conversation-crash'
    ) {
      throw new Error('injected real Chat render failure');
    }
    return {
      chatEngineConnection: accountRead.scope
        ? { id: 'future-engine-local', name: 'Future engine' }
        : undefined,
      conversationAgents: [],
      activeSession: shown.session,
      activeChatAgent: undefined,
      activeChatModelLabel: undefined,
      activeSessionForHook: shown.session,
      gitStatus: shown.changes
        ? {
            isRepo: true,
            branch: 'fixture-branch',
            changes: [{ path: 'notes.md' }],
            ahead: 0,
            behind: 0,
          }
        : undefined,
      sessionProjectName: undefined,
      sessionDisplayCwd: undefined,
      sessionCodingLayout: undefined,
      dockProjectSlug: undefined,
      mobileProjectName: undefined,
      availableModels: [],
      modelSupportsAttachments: false,
      fileAttachmentsSupported: false,
    };
  },
}));

// The reader body is out of scope here; this stand-in names the
// conversation it is given, so a covered one is observable.
vi.mock('../components/chat-dock/ChatDockContentArea', () => ({
  ChatDockContentArea: ({
    activeSession,
  }: {
    activeSession?: { title?: string } | null;
  }) => <p data-testid="reader">{activeSession?.title ?? 'no session'}</p>,
}));

vi.mock('../components/chat/ShareIntakeController', () => ({
  ShareIntakeController: () => null,
}));

vi.mock('@kontourai/station-sdk/engine-accounts', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@kontourai/station-sdk/engine-accounts')
    >();
  return {
    ...actual,
    useEngineAccountsQuery: (id: string) =>
      id === 'future-engine-local'
        ? { isError: true, error: new actual.EngineAccountRequestError(404) }
        : {},
    useEngineAccountUsageQuery: () => ({}),
  };
});

vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-sdk')>();
  return {
    ...actual,
    getJson: async (...args: Parameters<typeof actual.getJson>) => {
      if (
        args[0] ===
          'http://test.local/api/connections/future-engine-local/quota' &&
        accountRead.quota
      ) {
        accountRead.quotaReads++;
        return Response.json(accountRead.quota);
      }
      return actual.getJson(...args);
    },
    fetchConversationById: (...args: unknown[]) =>
      fetchConversationById(...args),
    telemetry: { track: () => {} },
    useAcknowledgeConversationMutation: () => ({ mutate: () => {} }),
    useEngineConnectionsQuery: () => ({ data: [] }),
    useConversationInventoryQuery: () => ({ data: [] }),
    useConversationUsageTreeQuery: () => ({}),
    useStatsQuery: () => ({
      data: { modelId: 'sonnet', turns: 2, toolCalls: 4, totalTokens: 1200 },
      refetch: async () => {},
    }),
    useFeaturePreviewsQuery: () => ({
      data: [{ id: 'chat-workspace', enabled: preview.enabled }],
    }),
    useGenerateSessionSummaryMutation: () => ({ mutate: () => {} }),
    useInvalidateQuery: () => () => {},
    useOrchestrationSessionsQuery: () => ({
      data: [],
      status: 'success',
      refetch: () => {},
    }),
  };
});

function params() {
  return new URLSearchParams(window.location.search);
}

beforeEach(() => {
  accountRead.scope = undefined;
  accountRead.quota = undefined;
  accountRead.quotaReads = 0;
  renderFault.enabled = false;
  shown.session = null;
  shown.sessions = [];
  shown.changes = false;
  shown.agentsLoaded = true;
  shown.mobile = false;
  preview.enabled = false;
  window.localStorage.clear();
  fetchConversationById.mockReset();
  openConversationAction.mockReset();
  fetchConversationById.mockResolvedValue({
    id: 'conversation-cold',
    agentSlug: 'claude',
    projectSlug: null,
  });
  openConversationAction.mockImplementation(
    async (
      _conversationId: string,
      _agentSlug: string,
      ..._rest: unknown[]
    ) => {
      const lifecycle = _rest[6] as
        | { initialized?: (id: string) => void }
        | undefined;
      lifecycle?.initialized?.('session-cold');
      return 'session-cold';
    },
  );
});

afterEach(async () => {
  cleanup();
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationStore.navigate('/', { dock: null, maximize: null, chat: null });
});

vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => shown.mobile,
}));

vi.mock('../components/modals/NewChatModal', () => ({
  NewChatModal: ({
    agents,
    onSelect,
  }: {
    agents: { slug: string }[];
    onSelect: (agent: { slug: string }) => void;
  }) => (
    <button type="button" onClick={() => onSelect(agents[0])}>
      Start fixture chat
    </button>
  ),
}));

function ChatsRoute() {
  const { pathname } = useNavigation();
  const route = resolveViewFromPath(pathname);
  if (route.type !== 'chats') return null;
  return (
    <ChatWorkspacePreviewContext.Provider
      value={{
        enabled: preview.enabled,
        foldLeft: false,
        foldRight: false,
        foldSidebar: false,
        spanDock: false,
        workspaceWidth: 1200,
      }}
    >
      <ChatWorkspacePane
        placement="fullscreen"
        conversationScope="ambient"
        chatsRouteId={route.chatId ?? null}
        chatsRouteUsage={route.usage}
      />
    </ChatWorkspacePreviewContext.Provider>
  );
}

function mountChat(route = false) {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          {route ? (
            <ChatsRoute />
          ) : (
            <DockShell>
              {(shellChrome) => (
                <ChatWorkspacePane placement="dock" shellChrome={shellChrome} />
              )}
            </DockShell>
          )}
        </NavigationProvider>
      </KeyboardShortcutsProvider>
    </QueryClientProvider>,
  );
}

describe('a cold conversation pointer hydrates without moving the dock', () => {
  test('a full-screen Chat stays full screen while its conversation hydrates', async () => {
    window.history.replaceState(
      {},
      '',
      '/?chat=conversation-cold&dock=open&maximize=true',
    );
    navigationStore.navigate('/', {
      chat: 'conversation-cold',
      dock: 'open',
      maximize: 'true',
    });

    mountChat();

    // The cold path has to have actually run, or the URL below would hold
    // its maximize for the wrong reason.
    await waitFor(() =>
      expect(openConversationAction).toHaveBeenCalledWith(
        'conversation-cold',
        'claude',
        'Claude',
        undefined,
        undefined,
        expect.anything(),
        undefined,
        undefined,
        expect.anything(),
      ),
    );
    await waitFor(() =>
      expect(navigationStore.getSnapshot().activeChat).toBe(
        'conversation-cold',
      ),
    );
    expect(params().get('dock')).toBe('open');
    expect(params().get('maximize')).toBe('true');
    expect(navigationStore.getSnapshot().isDockMaximized).toBe(true);
    expect(navigationStore.lastDockMaximized).toBe(true);
  });

  test('a closed dock stays closed while its conversation hydrates', async () => {
    window.history.replaceState({}, '', '/?chat=conversation-cold');
    navigationStore.navigate('/', {
      chat: 'conversation-cold',
      dock: null,
      maximize: null,
    });

    mountChat();

    await waitFor(() => expect(openConversationAction).toHaveBeenCalled());
    await waitFor(() =>
      expect(navigationStore.getSnapshot().activeChat).toBe(
        'conversation-cold',
      ),
    );
    expect(params().get('dock')).toBeNull();
    expect(navigationStore.getSnapshot().isDockOpen).toBe(false);
  });
});

describe('a warm deep link while another conversation is shown', () => {
  test('the dock says it is opening the new one and stops naming the previous one', async () => {
    shown.session = {
      id: 'session-prev',
      conversationId: 'conversation-prev',
      agentSlug: agentId('claude'),
      agentName: 'Claude',
      title: 'PREVIOUS THREAD',
      source: 'manual',
      messages: [],
      input: '',
      attachments: [],
      queuedMessages: [],
    };
    // The lookup for the tapped conversation has not answered yet.
    fetchConversationById.mockReturnValue(new Promise(() => {}));
    navigationStore.navigate('/', {
      chat: 'conversation-new',
      dock: 'open',
      maximize: null,
    });

    mountChat();

    const opening = await screen.findByRole('status', {
      name: 'Opening conversation',
    });
    // Said, not only announced: the label is the skeleton's visible text.
    expect(opening.textContent).toContain('Opening conversation');
    const shownOutsideHidden = (text: string) =>
      screen
        .queryAllByText(text)
        .filter((element) => !element.closest('[hidden]'));
    // The previous thread's reader is kept hidden while one label names the open.
    const reader = screen.getByTestId('reader');
    expect(reader.textContent).toBe('PREVIOUS THREAD');
    expect(reader.closest('[hidden]')).not.toBeNull();
    expect(shownOutsideHidden('PREVIOUS THREAD')).toEqual([]);
    expect(shownOutsideHidden('Opening conversation')).toHaveLength(1);
  });
});

function mountExistingRouteChat({
  mobile = false,
  changes = false,
  chatWorkspace = true,
  listBehind = true,
  provider,
}: {
  mobile?: boolean;
  changes?: boolean;
  chatWorkspace?: boolean;
  /** The Chats list is the history entry behind the chat. */
  listBehind?: boolean;
  provider?: ChatSession['provider'];
} = {}) {
  preview.enabled = chatWorkspace;
  shown.mobile = mobile;
  shown.changes = changes;
  const session: Partial<ChatSession> = {
    id: 'session-original',
    conversationId: 'conversation-original',
    agentSlug: agentId('claude'),
    agentName: 'Claude',
    title: 'Original chat',
    provider,
    projectSlug: 'project',
    messages: [],
    attachments: [],
    queuedMessages: [],
  };
  shown.session = session;
  shown.sessions = [session];
  if (listBehind) navigationStore.navigate('/chats');
  navigationStore.navigate('/chats/conversation-original');
  mountChat(true);
}

test('starting a draft from Chats keeps the new reader at its own URL', async () => {
  mountExistingRouteChat();
  expect(
    await screen.findByText('Original chat', {
      selector: '[data-testid="reader"]',
    }),
  ).toBeTruthy();
  act(() => {
    dispatchNewChatIntent({});
  });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Start fixture chat' }),
  );
  await waitFor(() =>
    expect(window.location.pathname).toBe('/chats/session-fresh'),
  );
  expect(params().has('chat')).toBe(false);
  expect(
    await screen.findByText('Fresh chat', {
      selector: '[data-testid="reader"]',
    }),
  ).toBeTruthy();
});

test('phone Chats Back returns to the existing list entry and Forward reopens its chat', async () => {
  const history = reportHistoryPositions();
  try {
    mountExistingRouteChat({ mobile: true });
    const back = await screen.findByRole('button', { name: 'Back to chats' });
    const chatPosition = history.position();
    fireEvent.click(back);
    await waitFor(() => {
      expect(window.location.pathname).toBe('/chats');
      expect(history.position()).toBe(chatPosition - 1);
    });
    const listState = entryState(window.history.state);
    act(() => window.history.forward());
    await waitFor(() => {
      expect(window.location.pathname).toBe('/chats/conversation-original');
      expect(history.position()).toBe(chatPosition);
    });
    act(() => window.history.back());
    await waitFor(() => {
      expect(window.location.pathname).toBe('/chats');
      expect(history.position()).toBe(chatPosition - 1);
    });
    expect(entryState(window.history.state)).toEqual(listState);
  } finally {
    history.stop();
  }
});

// The report: on a phone, Back to chats showed the list and then the Open
// chat dialog over it. The bar's drag gesture answers a tap by clicking the
// control, the list replaces the chat, and the browser sends the tap's own
// click to what is under the finger by then. The list's tools come with its
// bar and never stand in the list meanwhile, so that click meets none of them
// (`phone-bar-tap-once.browser.test.tsx` has the real touch).
test('a phone tap on Back to chats shows the Chats list and opens no dialog over it', async () => {
  // Nothing behind the chat, so Back replaces the entry in the same commit.
  mountExistingRouteChat({ mobile: true, listBehind: false });
  const back = await screen.findByRole('button', { name: 'Back to chats' });
  // The list is mounted behind the chat; wait for it so the tap shows it at
  // once, as it does on a phone.
  await waitFor(() =>
    expect(document.querySelector('.mobile-inbox')).not.toBeNull(),
  );

  fireEvent.pointerDown(back, { pointerId: 1, clientY: 80 });
  fireEvent.pointerUp(window, { pointerId: 1, clientY: 80 });
  expect(window.location.pathname).toBe('/chats');
  expect(screen.queryByRole('button', { name: 'Search chats' })).toBeNull();

  const searchChats = await screen.findByRole('button', {
    name: 'Search chats',
  });
  expect(searchChats.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('dialog', { name: 'Open chat' })).toBeNull();

  // The person's own tap on Search chats is what opens that dialog.
  fireEvent.pointerDown(searchChats, { pointerId: 2, clientY: 80 });
  fireEvent.click(searchChats, { detail: 1 });
  expect(await screen.findByRole('dialog', { name: 'Open chat' })).toBeTruthy();
});

test('the Chats inspector opens Changes and clears the prior chip on a failed route lookup', async () => {
  mountExistingRouteChat({ changes: true });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(
    screen.queryByRole('button', { name: /^Chat inspector, / }),
  ).toBeNull();
  const list = await screen.findByRole('complementary', { name: 'Chats' });
  const workspace = list.closest('.chat-dock__workspace');
  expect(workspace?.contains(screen.getByTestId('reader'))).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
  expect(
    await screen.findByRole('button', { name: 'Chat inspector, Details' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Changes: 1 file' }));
  expect(
    screen.getByRole('button', { name: 'Chat inspector, Changes (1)' }),
  ).toBeTruthy();

  fetchConversationById.mockResolvedValue(null);
  act(() => navigationStore.navigate('/chats/missing-conversation'));
  expect(screen.queryByRole('button', { name: 'Changes: 1 file' })).toBeNull();
  const retry = await screen.findByRole('button', { name: 'Retry' });
  // The failed lookup has already read the missing chat once; Retry reads it
  // exactly once more.
  const before = fetchConversationById.mock.calls.length;
  expect(fetchConversationById).toHaveBeenLastCalledWith(
    'missing-conversation',
    expect.anything(),
  );
  fireEvent.click(retry);
  await waitFor(() =>
    expect(fetchConversationById).toHaveBeenCalledTimes(before + 1),
  );
  expect(fetchConversationById).toHaveBeenLastCalledWith(
    'missing-conversation',
    expect.anything(),
  );
  expect(window.location.pathname).toBe('/chats/missing-conversation');
});

test.each([false, true])(
  'the Usage route opens this chat’s usage in the inspector with Chat workspace %s',
  async (chatWorkspace) => {
    mountExistingRouteChat({ chatWorkspace });
    if (chatWorkspace) {
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(
        screen.queryByRole('button', { name: /^Chat inspector, / }),
      ).toBeNull();
    } else {
      expect(
        await screen.findByRole('button', { name: 'Chat inspector, Details' }),
      ).toBeTruthy();
    }
    act(() => navigationStore.navigate('/usage/conversation-original'));
    // With Chat workspace, Usage is a section of Details: the route opens
    // Details with that section expanded. Without it, Usage is its own view.
    // The inspector's views are a menu beside its close button, not tabs.
    const view = chatWorkspace ? 'Details' : 'Usage';
    expect(
      await screen.findByRole('button', { name: `Chat inspector, ${view}` }),
    ).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Usage' })).toBeNull();
    const panel = await screen.findByRole('region', { name: view });
    const usage = chatWorkspace
      ? panel.querySelector<HTMLElement>(
          '[data-chat-details-section="usage"] > .session-context-card__section-body',
        )!
      : panel;
    expect(usage.hidden).toBe(false);
    const tab = within(usage);
    expect(await tab.findByText('1,200')).toBeTruthy();
    expect(tab.getByText('Tool calls').nextElementSibling?.textContent).toBe(
      '4',
    );
    expect(
      screen.queryByRole('dialog', { name: 'Conversation Statistics' }),
    ).toBeNull();
  },
);

test('Chats exits the opening state and offers Retry when the Agent catalog is unavailable', async () => {
  shown.agentsLoaded = false;
  preview.enabled = true;
  const link = '/chats/conversation-cold';
  let resolveLookup: (value: { id: string; agentSlug: string }) => void = () =>
    undefined;
  fetchConversationById.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveLookup = resolve;
    }),
  );
  navigationStore.navigate(link);
  mountChat(true);

  const opening = await screen.findByRole('status', {
    name: 'Opening conversation',
  });
  await act(async () => {
    resolveLookup({ id: 'conversation-cold', agentSlug: 'claude' });
  });
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(opening.isConnected).toBe(false);
  expect(openConversationAction).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(fetchConversationById).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(window.location.pathname).toBe(link);
});

test.each([false, true])(
  'Chat workspace preview enabled=%s selects the matching dock header',
  async (enabled) => {
    preview.enabled = enabled;
    navigationStore.navigate('/', { chat: null, dock: 'open' });
    mountChat();
    if (enabled) {
      // The workspace bar is known by its Chats toggle. With no chat open its
      // menu has no rows left to hold: New chat is a bar action, and the
      // start composer already on screen is that action's result.
      const chats = await screen.findByRole('button', {
        name: /^Show chats\b/,
      });
      expect(
        screen.queryByRole('button', { name: 'Open chat details' }),
      ).toBeNull();
      expect(chats.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(chats);
      expect(chats.getAttribute('aria-expanded')).toBe('true');
    } else {
      // The classic bar is known by its More dock actions menu. With no chat
      // open there is nothing for Details to describe, so its gear is absent.
      expect(
        await screen.findByRole('button', { name: /^More dock actions/ }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Open chat details' }),
      ).toBeNull();
      expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    }
  },
);

test('a built-in Chat render error in the hydrated dock offers kernel recovery actions', async () => {
  const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (
        _name: string,
        _options: unknown,
        callback: (lock: object) => unknown,
      ) => callback({}),
    },
  });
  const enterSafeMode = vi.fn();
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  navigationStore.navigate('/', { chat: null, dock: 'open', maximize: null });
  try {
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <RequiredSlotRecoveryKernel enterSafeMode={enterSafeMode}>
          <KeyboardShortcutsProvider>
            <NavigationProvider>
              <RegionPaneHost
                renderChatPane={renderAmbientChatPane}
                chatPaneFailureContext={ambientChatPaneFailureContext}
              />
            </NavigationProvider>
          </KeyboardShortcutsProvider>
        </RequiredSlotRecoveryKernel>
      </QueryClientProvider>,
    );
    await screen.findByRole('region', { name: 'Chat dock' });
    // Exercise the dock after the workspace host has restored its document.
    await waitFor(() =>
      expect(
        Object.keys(localStorage).some((key) =>
          key.startsWith('station:workspace-pane-host:'),
        ),
      ).toBe(true),
    );
    renderFault.enabled = true;
    act(() => navigationStore.setActiveChat('conversation-crash'));
    const failure = await screen.findByRole('region', {
      name: 'Chat unavailable',
    });
    expect(
      within(failure).getByText(/injected real Chat render failure/),
    ).toBeTruthy();
    expect(
      within(failure).getByRole('button', { name: 'Minimize' }),
    ).toBeTruthy();
    fireEvent.click(
      within(failure).getByRole('button', { name: 'Close this chat' }),
    );
    expect(within(failure).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(enterSafeMode).not.toHaveBeenCalled();
    expect(navigationStore.getSnapshot().activeChat).toBe('conversation-crash');
  } finally {
    consoleError.mockRestore();
    if (locks) Object.defineProperty(navigator, 'locks', locks);
    else delete (navigator as { locks?: unknown }).locks;
  }
});

// The connection quota route serves account usage at the read tier (lane O,
// SS-O1): Details reads account limits only through the scoped account-usage
// route, so the quota snapshot below must never be read or shown.
test.each([10080, 300])(
  'Details never reads the connection quota for account limits (%s minutes)',
  async (windowDurationMins) => {
    accountRead.scope = {
      apiBase: 'http://test.local',
      authorityKey: 'owner',
      isCurrent: () => true,
    };
    accountRead.quota = {
      kind: 'snapshot',
      snapshot: {
        provider: 'openai',
        connectionId: 'future-engine-local',
        accountScope: 'global',
        source: 'provider-reported',
        observedAt: '2026-12-11T08:00:00Z',
        windows: [
          {
            id: 'account-allowance',
            scope: 'account',
            windowDurationMins,
            observedAt: '2026-12-11T08:00:00Z',
            usedPercent: 38,
          },
          {
            id: 'seven_day_opus',
            windowDurationMins: 10080,
            observedAt: '2026-12-11T08:00:00Z',
            usedPercent: 80,
          },
        ],
      },
    };
    mountExistingRouteChat({ provider: 'openai' });
    await screen.findByTestId('reader');
    // The chat header loads lazily.
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
    const region = await screen.findByRole('region', { name: 'Usage' });
    // Details opens short; Usage is unfolded to show the account's limits.
    const toggle = within(region).getByRole('button', { name: 'Usage' });
    if (toggle.getAttribute('aria-expanded') === 'false')
      fireEvent.click(toggle);
    const usage = within(region);
    await waitFor(() =>
      expect(usage.queryByText('Loading engine account')).toBeNull(),
    );
    // The account block loads with Usage; its one read lands after that.
    await waitFor(() => expect(accountRead.quotaReads).toBe(1));
    if (windowDurationMins === 10080) {
      expect(usage.getByText('62% left')).toBeTruthy();
    } else {
      expect(usage.queryByText('Weekly limit')).toBeNull();
    }
  },
);
