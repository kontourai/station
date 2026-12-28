/** @vitest-environment jsdom */

/**
 * #6245, end to end through the REAL `ChatWorkspacePane`: the dock passes
 * the reads that failed to the Inbox, so a "couldn't refresh" warning hidden
 * over held rows comes back when a different read fails with the same held
 * time. The panel-level tests cannot see a dock that forgets to pass them.
 */

import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { DockShell } from '../components/chat-dock/DockShell';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { ChatSession } from '../types';

const HELD = Date.parse('2026-12-09T16:52:00Z');
const reads = vi.hoisted(() => ({
  tasks: false,
  remote: false,
  inventoryAt: 0,
}));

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

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  // Hidden warning choices are kept in the real device storage.
  defaultStorage: (
    await importOriginal<typeof import('@kontourai/station-connect')>()
  ).defaultStorage,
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
      dataUpdatedAt: reads.inventoryAt || HELD,
      isPending: false,
      isError: false,
      isFetching: false,
      error: null,
    }),
    useTasksQuery: () =>
      reads.tasks
        ? {
            data: [],
            dataUpdatedAt: HELD,
            isPending: false,
            isError: true,
            isFetching: false,
            error: new TypeError('Failed to fetch'),
          }
        : {
            data: [],
            dataUpdatedAt: HELD,
            isPending: false,
            isError: false,
            isFetching: false,
            error: null,
          },
    useRemoteSessionsQuery: () =>
      reads.remote
        ? {
            data: undefined,
            isLoading: false,
            isError: true,
            isFetching: false,
            error: new TypeError('Failed to fetch'),
          }
        : {
            data: undefined,
            isLoading: false,
            isError: false,
            isFetching: false,
            error: null,
          },
    useGenerateSessionSummaryMutation: () => ({ mutate: () => {} }),
    useInvalidateQuery: () => () => {},
  };
});

const session = {
  id: 'chat-warning',
  agentSlug: 'station',
  agentName: 'Station',
  conversationId: 'conversation-warning',
  currentSessionId: 'session-warning',
  status: 'idle',
  messages: [],
  input: '',
  inputHistory: [],
  attachments: [],
  queuedMessages: [],
  title: 'Warning',
  source: 'manual',
  createdAt: 1,
  updatedAt: 1,
} as unknown as ChatSession;

async function mountDock() {
  viewSession.current = session;
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <HiddenWarningsPreviewContext.Provider value={true}>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'dock-warning-test',
            observation: null,
          }}
        >
          <KeyboardShortcutsProvider>
            <NavigationProvider>
              <DockShell>
                {(shellChrome) => (
                  <ChatWorkspacePane
                    placement="dock"
                    shellChrome={shellChrome}
                  />
                )}
              </DockShell>
            </NavigationProvider>
          </KeyboardShortcutsProvider>
        </AuthorityPersistenceContext.Provider>
      </HiddenWarningsPreviewContext.Provider>
    </QueryClientProvider>,
  );
  await screen.findByTestId('content-area');
  const inbox = await waitFor(() => {
    const el = document.querySelector('.chat-dock-inbox') as HTMLElement;
    if (!el) throw new Error('no inbox');
    return el;
  });
  return { ...view, inbox };
}

beforeEach(() => {
  _setApiBase('http://station.test');
  preview.settled = true;
  reads.tasks = false;
  reads.remote = false;
  reads.inventoryAt = 0;
  window.localStorage.clear();
  deviceSettingsStore.merge({ inboxOpen: true });
  window.history.replaceState({}, '', '/?dock=open');
  navigationStore.navigate('/', { dock: 'open', maximize: null });
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ),
  );
});

afterEach(() => {
  viewSession.current = null;
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationStore.navigate('/', { dock: null, maximize: null });
});

test('a hidden Inbox warning returns when a different read fails over the same held rows', async () => {
  const hide = { name: 'Hide until it changes' };
  reads.tasks = true;
  const first = await mountDock();
  fireEvent.click(await within(first.inbox).findByRole('button', hide));
  expect(
    within(first.inbox).queryByText("Couldn't refresh your chats"),
  ).toBeNull();
  first.unmount();

  // The same failure, remounted after conversations answered again (a newer
  // held time): still hidden.
  reads.inventoryAt = HELD + 60_000;
  const again = await mountDock();
  expect(
    within(again.inbox).queryByText("Couldn't refresh your chats"),
  ).toBeNull();
  again.unmount();

  // Tasks recover and the remote read fails, with the same held time.
  reads.tasks = false;
  reads.remote = true;
  const different = await mountDock();
  expect(
    await within(different.inbox).findByText("Couldn't refresh your chats"),
  ).toBeTruthy();
  expect(within(different.inbox).getByRole('button', hide)).toBeTruthy();
});
