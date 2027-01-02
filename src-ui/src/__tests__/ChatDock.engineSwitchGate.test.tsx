/** @vitest-environment jsdom */

/**
 * The engine switch ("Change engine for this chat") is offered only
 * when the server's open resolution lets this caller change the
 * conversation. `ChatWorkspacePane` owns that gate: it hands the content
 * area `onExecutionModelSelect` only while `conversationCanMutate` holds, the
 * same gate that offers the composer menu's Agent change. Without the
 * callback the picker lists no engine switch (ChatDockBody, covered in
 * `ChatDockBody.engineSwitchEntry.test.tsx`).
 *
 * The REAL pane and the REAL boundary-dialog hook run; only the content area
 * is replaced so the prop it receives is observable, and the view model is
 * fixed to one active conversation whose open resolution the test chooses.
 */

import type { ConversationOpenResolution } from '@kontourai/station-contracts/orchestration';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { DockShell } from '../components/chat-dock/DockShell';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import type { ChatSession } from '../types';
import { VerifiedChatHost } from './helpers/verified-chat-host';

const contentArea = vi.hoisted(() => ({
  props: null as null | { onExecutionModelSelect?: unknown },
}));
const viewSession = vi.hoisted(() => ({ current: null as unknown }));
const host = vi.hoisted(() => ({
  recoveryKey: 'host-draft-key' as string | undefined,
}));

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
    draftRecoveryKey: host.recoveryKey,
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
    conversationAgents: [],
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
    useFeaturePreviewsQuery: () => ({ data: undefined }),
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
      <VerifiedChatHost>
        <KeyboardShortcutsProvider>
          <NavigationProvider>
            <DockShell>
              {(shellChrome) => (
                <ChatWorkspacePane placement="dock" shellChrome={shellChrome} />
              )}
            </DockShell>
          </NavigationProvider>
        </KeyboardShortcutsProvider>
      </VerifiedChatHost>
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
  host.recoveryKey = 'host-draft-key';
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

describe('ChatWorkspacePane engine-switch gate', () => {
  // Restore returns a full-screen chat to where it was before it went full
  // screen (owner decision, replacing "restore to a peek" in every case): a
  // chat maximized from its bar goes back to the bar, and one that was
  // already open returns to the level it was on.
  test('a collapsed phone chat goes full screen and restores open; an open one restores to its dock', async () => {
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
    navigationStore.navigate('/', { dock: null, maximize: null });
    await renderPane(session(), false);
    fireEvent.click(screen.getByRole('button', { name: 'Full screen chat' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Restore chat size' }),
    );
    // Restore never closes the dock: a chat maximized from its bar comes
    // back open, with full screen offered again.
    expect(
      screen.getByRole('button', { name: 'Full screen chat' }),
    ).toBeTruthy();
    expect(await screen.findByTestId('content-area')).toBeTruthy();

    // Full screen again from the open dock: Restore comes back to it.
    fireEvent.click(screen.getByRole('button', { name: 'Full screen chat' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Restore chat size' }),
    );
    expect(
      screen.getByRole('button', { name: 'Full screen chat' }),
    ).toBeTruthy();
    expect(screen.getByTestId('content-area')).toBeTruthy();
  });

  test('a writable conversation offers the engine switch before the preview catalog answers', async () => {
    const props = await renderPane(session());
    expect(typeof props?.onExecutionModelSelect).toBe('function');
  });

  test('a writable conversation cannot switch engines without a recovery key', async () => {
    host.recoveryKey = undefined;
    const props = await renderPane(session());
    expect(props).not.toBeNull();
    expect(props?.onExecutionModelSelect).toBeUndefined();
  });

  test('a conversation the server resolved as not continuable offers none', async () => {
    const props = await renderPane(
      session({
        status: 'resolved',
        canContinue: false,
      } as ConversationOpenResolution),
    );
    expect(props).not.toBeNull();
    expect(props?.onExecutionModelSelect).toBeUndefined();
  });
});
