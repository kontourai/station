/** @vitest-environment jsdom */

/**
 * The dock's Retry decision, end to end. A Station-marked 403 on the
 * orchestration session read is a refusal asking again cannot change, so the
 * dock offers no inline Retry, no overflow "Refresh chats" (desktop header and
 * phone sheet) and no pull-to-refresh; a transport failure offers all of them.
 *
 * The REAL `fetchOrchestrationSessions` and `useOrchestrationSessionsQuery`
 * run against a stubbed `fetch`, through the REAL `ChatWorkspacePane`: the
 * panel is never handed an already classified error, so a read that drops the
 * HTTP status (a plain `Error`) fails here.
 */

import type { ConversationOpenResolution } from '@kontourai/station-contracts/orchestration';
import { _setApiBase } from '@kontourai/station-sdk';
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
import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { DockShell } from '../components/chat-dock/DockShell';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { ChatSession } from '../types';

const contentArea = vi.hoisted(() => ({
  props: null as null | { onExecutionModelSelect?: unknown },
}));
const viewSession = vi.hoisted(() => ({ current: null as unknown }));
const preview = vi.hoisted(() => ({ settled: true }));

vi.mock('../components/chat-dock/ChatDockContentArea', () => ({
  ChatDockContentArea: (props: { onExecutionModelSelect?: unknown }) => {
    contentArea.props = props;
    return <div data-testid="content-area" />;
  },
}));

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'test', name: 'Test Station' },
    captureCredentialEvidence: () => undefined,
  }),
}));
vi.mock('../components/chat-dock/ConversationBoundaryDialogs', () => ({
  ConversationBoundaryDialogs: () => null,
}));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => vi.fn(),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://test.local' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://test.local',
    authorityKey: 'host-authority',
    isCurrent: () => true,
  }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgentsLoaded: () => true,
}));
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
  useScopedProjectChatDefaultsQuery: () => ({
    data: undefined,
    isFetching: false,
    isPending: false,
  }),
  useProject: () => undefined,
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
vi.mock('../hooks/useActiveChatSessions', () => ({
  useRehydrateSessions: () => () => {},
  useCancelMessage: () => vi.fn(),
}));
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
vi.mock('../hooks/useChatDockActions', () => ({
  useChatDockActions: () => ({}),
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
// The real snapshot lazily imports the outbound queue, which can land after
// a short test tears its environment down. No queued turns is the case here.
vi.mock('../hooks/useOutboundQueueSnapshot', () => ({
  useOutboundQueueSnapshot: () => ({ status: 'ready', turns: [] }),
}));
vi.mock('../hooks/useDerivedSessions', () => ({
  useDerivedSessions: () => [],
}));
vi.mock('../hooks/useExitTransition', () => ({
  useExitTransition: (open: boolean) => ({ mounted: open, exiting: false }),
}));
vi.mock('../hooks/orchestration/ensureOrchestrationEventStream', () => ({
  ensureOrchestrationEventStream: () => {},
}));
vi.mock('../components/chat-dock/useChatDockViewModel', () => ({
  useChatDockViewModel: () => ({
    activeSession: viewSession.current,
    activeChatAgent: undefined,
    activeChatModelLabel: undefined,
    activeSessionForHook: viewSession.current,
    gitStatus: undefined,
    sessionProjectName: undefined,
    sessionDisplayCwd: undefined,
    sessionCodingLayout: undefined,
    dockProjectSlug: undefined,
    mobileProjectName: undefined,
    availableModels: [],
    modelSupportsAttachments: false,
    fileAttachmentsSupported: false,
  }),
}));
vi.mock('../components/chat-dock/useChatDockActiveChatSync', () => ({
  useChatDockActiveChatSync: () => ({ pendingChat: null }),
}));
vi.mock('../components/chat/ShareIntakeController', () => ({
  ShareIntakeController: () => null,
}));
vi.mock('../workspace-panes/RegionPaneHost', () => ({
  RegionPaneHost: () => null,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-sdk')>();
  return {
    ...actual,
    telemetry: { track: () => {} },
    useAcknowledgeConversationMutation: () => ({ mutate: () => {} }),
    useEngineConnectionsQuery: () => ({ data: [] }),
    useFeaturePreviewsQuery: () => ({ data: preview.settled ? [] : undefined }),
    useConversationInventoryQuery: () => ({
      data: [],
      isPending: false,
      isError: false,
    }),
    useTasksQuery: () => ({
      data: [],
      isPending: false,
      isError: false,
      isFetching: false,
      error: null,
    }),
    useRemoteSessionsQuery: () => ({
      data: undefined,
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
    }),
    useGenerateSessionSummaryMutation: () => ({ mutate: () => {} }),
    useInvalidateQuery: () => () => {},
  };
});

function session(
  conversationOpenState?: ConversationOpenResolution,
): ChatSession {
  return {
    id: 'chat-gate',
    agentSlug: 'station',
    agentName: 'Station',
    conversationId: 'conversation-gate',
    currentSessionId: 'session-gate',
    status: 'idle',
    messages: [],
    input: '',
    inputHistory: [],
    attachments: [],
    queuedMessages: [],
    title: 'Gate',
    source: 'manual',
    createdAt: 1,
    updatedAt: 1,
    ...(conversationOpenState ? { conversationOpenState } : {}),
  } as unknown as ChatSession;
}

async function renderPane(active: ChatSession, waitForContent = true) {
  viewSession.current = active;
  contentArea.props = null;
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          <DockShell>
            {(shellChrome) => (
              <ChatWorkspacePane placement="dock" shellChrome={shellChrome} />
            )}
          </DockShell>
        </NavigationProvider>
      </KeyboardShortcutsProvider>
    </QueryClientProvider>,
  );
  await screen.findByTestId(
    waitForContent ? 'content-area' : 'chat-dock-mobile-header',
  );
  // Re-read through the holder's declared type: the reset above narrowed the
  // field to `null`, but the mocked area has assigned it since.
  return (contentArea as { props: null | { onExecutionModelSelect?: unknown } })
    .props;
}

beforeEach(() => {
  preview.settled = true;
  window.localStorage.clear();
  window.history.replaceState({}, '', '/?dock=open');
  navigationStore.navigate('/', { dock: 'open', maximize: null });
});

afterEach(() => {
  viewSession.current = null;
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationStore.navigate('/', { dock: null, maximize: null });
});

const READ_MODEL = /\/api\/orchestration\/sessions\/read-model/;

/** The sessions read answers `mode`; every other read is an empty success. */
function stubStation(mode: 'refused' | 'transport') {
  const reads = { count: 0 };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (READ_MODEL.test(url)) {
        reads.count += 1;
        if (mode === 'transport') throw new TypeError('Failed to fetch');
        return new Response(
          JSON.stringify({ success: false, error: 'Forbidden' }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return reads;
}

const STATION = 'http://station.test';

function touch(type: string, y: number, target: Element) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const point = { identifier: 1, clientX: 10, clientY: y };
  Object.assign(event, {
    touches: type === 'touchend' ? [] : [point],
    changedTouches: [point],
  });
  target.dispatchEvent(event);
}

/** A pull that passes the threshold, through the list's own listeners. */
function pull(list: Element) {
  touch('touchstart', 0, list);
  touch('touchmove', 40, list);
  touch('touchmove', 120, list);
  touch('touchend', 120, list);
}

const settle = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, 50)));

const phoneMatchMedia = () =>
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches:
        query.includes('max-width: 768px') || query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );

beforeEach(() => {
  _setApiBase(STATION);
});

describe('the desktop dock after a failed orchestration session read', () => {
  async function open(mode: 'refused' | 'transport') {
    const reads = stubStation(mode);
    deviceSettingsStore.merge({ inboxOpen: true });
    await renderPane(session());
    const inbox = await waitFor(() => {
      const el = document.querySelector('.chat-dock-inbox') as HTMLElement;
      if (!el) throw new Error('no inbox');
      within(el).getByText("Couldn't load your chats");
      return el;
    });
    return { reads, inbox };
  }
  const overflowItems = () => {
    fireEvent.click(screen.getByRole('button', { name: 'More dock actions' }));
    return screen.queryAllByRole('menuitem').map((item) => item.textContent);
  };

  test('a Station-marked 403 offers no inline Retry and no Refresh chats', async () => {
    const { inbox } = await open('refused');
    expect(within(inbox).queryByRole('button', { name: /Retry/ })).toBeNull();
    expect(overflowItems()).not.toContain('Refresh chats');
  });

  test('a transport failure offers the inline Retry and Refresh chats, and Refresh asks again', async () => {
    const { reads, inbox } = await open('transport');
    expect(within(inbox).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(overflowItems()).toContain('Refresh chats');
    const before = reads.count;
    fireEvent.click(screen.getByRole('menuitem', { name: 'Refresh chats' }));
    await waitFor(() => expect(reads.count).toBeGreaterThan(before));
  });
});

describe('the phone dock after a failed orchestration session read', () => {
  async function open(mode: 'refused' | 'transport') {
    phoneMatchMedia();
    const reads = stubStation(mode);
    navigationStore.navigate('/', { dock: null, maximize: null });
    await renderPane(session(), false);
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }));
    const list = await waitFor(() => {
      const el = document.querySelector('.mobile-inbox__list') as HTMLElement;
      if (!el) throw new Error('no phone inbox');
      within(el).getByText("Couldn't load your chats");
      return el;
    });
    return { reads, list };
  }
  const overflowItems = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Chats' }));
    return screen.queryAllByRole('menuitem').map((item) => item.textContent);
  };

  test('a Station-marked 403 offers no Retry, no Refresh chats and no pull-to-refresh read', async () => {
    const { reads, list } = await open('refused');
    expect(within(list).queryByRole('button', { name: /Retry/ })).toBeNull();
    expect(overflowItems()).not.toContain('Refresh chats');
    expect(document.querySelector('.list-refresh__pull')).toBeNull();
    const before = reads.count;
    pull(list);
    await settle();
    expect(reads.count).toBe(before);
  });

  test('a transport failure offers Retry, Refresh chats and a pull that asks again', async () => {
    const { reads, list } = await open('transport');
    expect(within(list).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(overflowItems()).toContain('Refresh chats');
    expect(document.querySelector('.list-refresh__pull')).not.toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    const before = reads.count;
    pull(list);
    await waitFor(() => expect(reads.count).toBeGreaterThan(before));
  });
});
