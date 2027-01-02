/** @vitest-environment jsdom */

/**
 * Built-in Coding is no longer a place: its address redirects to Chats. So
 * its entry in a docked chat (the composer's More menu, the phone's Chat
 * actions and the context card read the same action) opens this chat on the
 * Chats page, "Open in Chats", without the Chat workspace preview, and is not
 * offered with it, where the chat and its panels already sit side by side. A
 * plugin's own layout that owns Chat keeps its entry either way.
 *
 * The REAL pane runs; only the content area is replaced so the composer's
 * actions it receives are observable, and the view model is fixed to one
 * Project chat.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { DockShell } from '../components/chat-dock/DockShell';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import type { ChatSession } from '../types';

type AreaProps = {
  secondaryActions?: {
    codingLayoutLabel?: string;
    onOpenCodingLayout?: () => void;
  };
};
const contentArea = vi.hoisted(() => ({
  props: null as null | AreaProps,
  held: undefined as boolean | undefined,
}));
const previews = vi.hoisted(() => ({ ids: [] as string[] }));
const viewSession = vi.hoisted(() => ({ current: null as unknown }));
/** The chat's primary layout: built-in Coding, or a plugin's own. */
const layout = vi.hoisted(() => ({ current: undefined as unknown }));
const phone = vi.hoisted(() => ({ current: false }));
/** Details' folder-line action, as its sheet receives it. */
const card = vi.hoisted(() => ({
  action: undefined as undefined | { label: string; onSelect: () => void },
  rendered: false,
}));
/** The Session on screen: a Task's own, or a continuation of it. */
const sessionId = { current: 'session-open-1' };
const hold = vi.hoisted(() => ({
  current: { held: false },
  reads: [] as string[],
}));

vi.mock('../components/chat-dock/ChatDockContentArea', async () => {
  const { useAutomationChatHeld } = await import(
    '../components/conversation/ConversationConnectionContext'
  );
  return {
    ChatDockContentArea: (props: AreaProps) => {
      contentArea.props = props;
      contentArea.held = useAutomationChatHeld();
      return <div data-testid="content-area" />;
    },
  };
});
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  readSessionAutomationHold: async (_apiBase: string, sessionId: string) => {
    hold.reads.push(sessionId);
    return hold.current;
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
// Details replaced the inline card: its sheet receives the folder line.
vi.mock('../components/chat-dock/SessionContextSheet', () => ({
  SessionContextSheet: (props: {
    workspace?: { action?: { label: string; onSelect: () => void } };
  }) => {
    card.rendered = true;
    card.action = props.workspace?.action;
    return null;
  },
}));
vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => phone.current,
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
    sessionCodingLayout: layout.current,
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
    useFeaturePreviewsQuery: () => ({
      data: previews.ids.map((id) => ({ id, enabled: true })),
    }),
    // The inbox reads the Tasks list; it holds no Task here, so the hold
    // can only come from the chat's own read.
    useTasksQuery: () => ({
      data: [],
      isPending: false,
      isError: false,
      refetch: () => {},
    }),
    useConversationInventoryQuery: () => ({ data: [] }),
    useGenerateSessionSummaryMutation: () => ({ mutate: () => {} }),
    useInvalidateQuery: () => () => {},
    useOrchestrationSessionsQuery: () => ({
      data: [],
      status: 'success',
      refetch: () => {},
    }),
  };
});

function session(): ChatSession {
  return {
    id: 'chat-open',
    agentSlug: 'station',
    agentName: 'Station',
    conversationId: 'conversation-open',
    projectSlug: 'harbor',
    currentSessionId: sessionId.current,
    status: 'idle',
    messages: [],
    input: '',
    inputHistory: [],
    attachments: [],
    queuedMessages: [],
    title: 'Tide heights',
    source: 'manual',
    createdAt: 1,
    updatedAt: 1,
  } as unknown as ChatSession;
}

async function renderPane(
  overrides: Partial<ChatSession> = {},
): Promise<AreaProps> {
  viewSession.current = { ...session(), ...overrides };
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
  await screen.findByTestId('content-area');
  const props = (contentArea as { props: null | AreaProps }).props;
  if (!props) throw new Error('The content area never rendered.');
  return props;
}

const BUILTIN = { slug: 'coding', name: 'Coding', type: 'coding' };
const PLUGIN = {
  slug: 'review-room',
  name: 'Review room',
  type: 'coding',
  plugin: 'review-plugin',
};

beforeEach(() => {
  card.action = undefined;
  card.rendered = false;
  previews.ids = [];
  layout.current = BUILTIN;
  phone.current = false;
  hold.current = { held: false };
  hold.reads = [];
  window.localStorage.clear();
  window.history.replaceState({}, '', '/?dock=open');
  navigationStore.navigate('/', { dock: 'open', maximize: null });
});

afterEach(() => {
  viewSession.current = null;
  cleanup();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationStore.navigate('/', { dock: null, maximize: null });
});

const DEVICES = [
  ['a computer', false],
  ['a phone', true],
] as const;

describe.each(DEVICES)('on %s', (_device, isPhone) => {
  test('without the Chat workspace preview, the entry opens this chat in Chats', async () => {
    phone.current = isPhone;
    await renderPane();
    const actions = await waitFor(() => {
      const current = contentArea.props?.secondaryActions;
      expect(current?.codingLayoutLabel).toBe('Open in Chats');
      return current!;
    });
    actions.onOpenCodingLayout?.();
    await waitFor(() =>
      expect(window.location.pathname).toBe('/chats/conversation-open'),
    );
    expect(new URLSearchParams(window.location.search).get('project')).toBe(
      'harbor',
    );
  });

  test('with the Chat workspace preview, built-in Coding is not offered', async () => {
    phone.current = isPhone;
    previews.ids = ['chat-workspace'];
    await renderPane();
    await waitFor(() => expect(contentArea.props).not.toBeNull());
    expect(contentArea.props?.secondaryActions?.codingLayoutLabel).toBe(
      undefined,
    );
    expect(contentArea.props?.secondaryActions?.onOpenCodingLayout).toBe(
      undefined,
    );
  });

  test.each([
    ['off', []],
    ['on', ['chat-workspace']],
  ] as const)(
    "with the preview %s, a plugin's own layout keeps its entry",
    async (_state, ids) => {
      phone.current = isPhone;
      previews.ids = [...ids];
      layout.current = PLUGIN;
      await renderPane();
      const actions = await waitFor(() => {
        const current = contentArea.props?.secondaryActions;
        expect(current?.codingLayoutLabel).toBe('Open in Review room');
        return current!;
      });
      actions.onOpenCodingLayout?.();
      await waitFor(() =>
        expect(window.location.pathname).toBe(
          '/projects/harbor/layouts/review-room',
        ),
      );
    },
  );
});

/** The card stands beside a chat on a computer, without the preview. */
/**
 * Open Details from the chat header, as a person does: main's header has the
 * Details gear; Chat workspace's header lists Details in its chat menu.
 */
async function openDetails() {
  if (previews.ids.includes('chat-workspace')) {
    fireEvent.click(await screen.findByRole('button', { name: /^More$/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
  } else {
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open chat details' }),
    );
  }
}

describe('the chat details card', () => {
  test('names the same action: Open in Chats opens this chat', async () => {
    await renderPane();
    await openDetails();
    await waitFor(() => expect(card.action?.label).toBe('Open in Chats'));
    card.action?.onSelect();
    await waitFor(() =>
      expect(window.location.pathname).toBe('/chats/conversation-open'),
    );
  });

  test("names a plugin's own layout by its name, as the menu does", async () => {
    layout.current = PLUGIN;
    await renderPane();
    await openDetails();
    await waitFor(() => expect(card.action?.label).toBe('Open in Review room'));
  });

  // Owner's drawing (2026-12-26): with Chat workspace a line about a folder
  // opens the folder (Open files) and nothing else; the Project is one press
  // away in Details' first line.
  test('with the Chat workspace preview, the folder line offers no page to open', async () => {
    previews.ids = ['chat-workspace'];
    await renderPane();
    await openDetails();
    await waitFor(() => expect(card.rendered).toBe(true));
    expect(card.action).toBeUndefined();
  });

  test("without the chat's id, offers the project rather than Chats", async () => {
    await renderPane({ conversationId: undefined, id: '' });
    await openDetails();
    await waitFor(() => expect(card.rendered).toBe(true));
    expect(card.action?.label).toBe('Open project');
    // Nor does the composer's menu offer it.
    expect(contentArea.props?.secondaryActions?.codingLayoutLabel).toBe(
      undefined,
    );
  });
});
