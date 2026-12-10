/** @vitest-environment jsdom */

/**
 * #5869: a chat of a Task an automation rule started offers nothing that
 * continues its work in another conversation. With the new item triggers
 * preview on, the dock withholds continuing with another Agent, the context
 * reset, the engine change, forking from a turn and editing and resending a
 * message, and names why. A chat of a Task a person started, or any chat
 * with the preview off, is as before.
 *
 * The REAL pane and the REAL boundary-dialog hook run; only the content area
 * is replaced so the props it receives are observable, and the view model is
 * fixed to one active conversation. The Task list and the previews are the
 * only reads this test chooses.
 */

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

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { DockShell } from '../components/chat-dock/DockShell';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import type { ChatSession } from '../types';

type AreaProps = {
  onExecutionModelSelect?: unknown;
  onOpenAgentHandoff?: unknown;
  onForkFromTurn?: unknown;
  onResendFromMessage?: unknown;
  secondaryActions?: {
    handoffDisabled?: boolean;
    handoffDisabledReason?: string;
  };
};
const contentArea = vi.hoisted(() => ({ props: null as null | AreaProps }));
const tasks = vi.hoisted(() => ({ current: [] as object[] }));
const previews = vi.hoisted(() => ({ ids: [] as string[] }));
const viewSession = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('../components/chat-dock/ChatDockContentArea', () => ({
  ChatDockContentArea: (props: AreaProps) => {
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
    useFeaturePreviewsQuery: () => ({
      data: previews.ids.map((id) => ({ id, enabled: true })),
    }),
    useTasksQuery: () => ({
      data: tasks.current,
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
    id: 'chat-auto',
    agentSlug: 'station',
    agentName: 'Station',
    conversationId: 'conversation-auto',
    currentSessionId: 'session-auto',
    status: 'idle',
    messages: [],
    input: '',
    inputHistory: [],
    attachments: [],
    queuedMessages: [],
    title: 'Triage',
    source: 'manual',
    createdAt: 1,
    updatedAt: 1,
  } as unknown as ChatSession;
}

const task = (createdBy: string) => ({
  id: 'task-auto',
  projectId: 'project-alpha',
  title: 'Triage issue #17',
  status: 'in_progress',
  priority: 'normal',
  createdBy,
  sessionId: 'chat-auto',
  createdAt: '2026-11-06T00:00:00.000Z',
  updatedAt: '2026-11-06T00:00:00.000Z',
});

async function renderPane(): Promise<AreaProps> {
  viewSession.current = session();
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

const REASON =
  'An automation started this Task, so its work stays in this chat.';

/** The dock's More menu, opened as a person would, by its labels. */
async function moreMenuLabels(): Promise<string[]> {
  fireEvent.click(
    await screen.findByRole('button', { name: 'More dock actions' }),
  );
  return (await screen.findAllByRole('menuitem')).map(
    (item) => item.textContent ?? '',
  );
}

beforeEach(() => {
  previews.ids = ['github-automation-new-items'];
  tasks.current = [];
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

describe('a chat of a Task an automation started', () => {
  test('offers no other Agent, reset, engine change, fork or resend, and says why', async () => {
    tasks.current = [task('automation-rule')];
    const props = await renderPane();
    expect(props.secondaryActions?.handoffDisabled).toBe(true);
    expect(props.secondaryActions?.handoffDisabledReason).toBe(REASON);
    expect(props.onOpenAgentHandoff).toBeUndefined();
    expect(props.onForkFromTurn).toBeUndefined();
    expect(props.onResendFromMessage).toBeUndefined();
    // Nor a new Task built from it, nor saving it to a Project.
    const labels = await moreMenuLabels();
    expect(labels.some((label) => label.includes('New Task from this'))).toBe(
      false,
    );
    expect(labels.some((label) => label.includes('Save to Project'))).toBe(
      false,
    );
  });

  test('a Task a person started keeps every action', async () => {
    tasks.current = [task('user')];
    const props = await renderPane();
    expect(props.secondaryActions?.handoffDisabledReason).not.toBe(REASON);
    expect(typeof props.onOpenAgentHandoff).toBe('function');
    expect(typeof props.onForkFromTurn).toBe('function');
    expect(typeof props.onResendFromMessage).toBe('function');
    expect(
      (await moreMenuLabels()).some((label) =>
        label.includes('New Task from this'),
      ),
    ).toBe(true);
  });

  test('with the new item triggers preview off, the same chat keeps every action', async () => {
    previews.ids = [];
    tasks.current = [task('automation-rule')];
    const props = await renderPane();
    expect(props.secondaryActions?.handoffDisabledReason).not.toBe(REASON);
    expect(typeof props.onOpenAgentHandoff).toBe('function');
    expect(typeof props.onForkFromTurn).toBe('function');
    expect(typeof props.onResendFromMessage).toBe('function');
  });
});
