/** @vitest-environment jsdom */

/**
 * #5869: a chat of a Task an automation rule started offers nothing that
 * continues its work in another conversation: no other Agent, context reset
 * or engine change, and the dock names why. While the rule's mark stands the
 * chat's content also stays in it: no fork, edit and resend, new chat from a
 * message, new Task, Save to Project, Add to Task or share link. Both facts
 * come from one read of the chat's own Session, whatever the new item
 * triggers preview says, never from the Task list.
 *
 * The REAL pane and the REAL boundary-dialog hook run; only the content area
 * is replaced so the props and the held flag it receives are observable, and
 * the view model is fixed to one active conversation.
 */

import { AUTOMATION_CHAT_HELD_REASON } from '@kontourai/station-contracts/automation';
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
  onExecutionModelSelect?: unknown;
  onOpenAgentHandoff?: unknown;
  onForkFromTurn?: unknown;
  onResendFromMessage?: unknown;
  secondaryActions?: {
    handoffDisabled?: boolean;
    handoffDisabledReason?: string;
  };
};
const contentArea = vi.hoisted(() => ({
  props: null as null | AreaProps,
  held: undefined as boolean | undefined,
}));
const previews = vi.hoisted(() => ({ ids: [] as string[] }));
const viewSession = vi.hoisted(() => ({ current: null as unknown }));
/** The Session on screen: a Task's own, or a continuation of it. */
const sessionId = { current: 'task-auto-1' };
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
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://test.local' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://test.local',
    authorityKey: 'host-authority',
    draftRecoveryKey: 'host-draft-key',
    isCurrent: () => true,
  }),
}));
// A verified Station: staging an Agent change (graduated 2026-12-21) has
// settled, so Switch agent is decided by the hold, not "Checking…".
vi.mock('../contexts/AuthorityPersistenceContext', async (load) => {
  const actual =
    await load<typeof import('../contexts/AuthorityPersistenceContext')>();
  return {
    ...actual,
    useAuthorityPersistence: () => ({
      ...actual.useAuthorityPersistence(),
      status: 'verified',
      namespace: 'host-namespace',
      observation: { principal: { id: 'operator' } },
    }),
  };
});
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
    id: 'chat-auto',
    agentSlug: 'station',
    agentName: 'Station',
    conversationId: 'conversation-auto',
    currentSessionId: sessionId.current,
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

const REASON = AUTOMATION_CHAT_HELD_REASON;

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
  hold.current = { held: false };
  hold.reads = [];
  sessionId.current = 'task-auto-1';
  contentArea.held = undefined;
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

/** Renders the pane and waits until the chat's own Session has been read. */
async function renderAfterHoldRead(): Promise<AreaProps> {
  await renderPane();
  await waitFor(() => expect(hold.reads).toContain(sessionId.current));
  await waitFor(() => expect(contentArea.held).toBe(hold.current.held));
  return contentArea.props!;
}

const PREVIEW_STATES = [
  ['on', ['github-automation-new-items', 'standing-agents']],
  ['off', ['standing-agents']],
] as const;

describe('a chat of a Task an automation started', () => {
  test.each(PREVIEW_STATES)(
    'with the preview %s, a held chat offers nothing that continues or copies it, and says why',
    async (_label, ids) => {
      previews.ids = [...ids];
      hold.current = { held: true };
      await renderAfterHoldRead();
      await waitFor(() =>
        expect(contentArea.props?.onForkFromTurn).toBeUndefined(),
      );
      const props = contentArea.props!;
      expect(props.secondaryActions?.handoffDisabled).toBe(true);
      expect(props.secondaryActions?.handoffDisabledReason).toBe(REASON);
      expect(props.onOpenAgentHandoff).toBeUndefined();
      expect(props.onResendFromMessage).toBeUndefined();
      // The message actions (Add to Task, Share, New chat from this message)
      // read the held flag the pane hands down.
      expect(contentArea.held).toBe(true);
      // The refused rows stay in the menu, disabled, with the one reason.
      const labels = await moreMenuLabels();
      expect(labels).toContain(`Make this a Task${REASON}`);
      expect(labels).toContain(`Save to Project…${REASON}`);
      expect(labels).toContain(`Put in Orbit…${REASON}`);
      // The chip beside the title says why.
      expect(
        (await screen.findByTestId('automation-chat-chip')).getAttribute(
          'title',
        ),
      ).toBe(REASON);
    },
  );

  test.each(PREVIEW_STATES)(
    'with the preview %s, any other chat keeps every action',
    async (_label, ids) => {
      previews.ids = [...ids];
      const props = await renderAfterHoldRead();
      expect(props.secondaryActions?.handoffDisabledReason).not.toBe(REASON);
      expect(typeof props.onOpenAgentHandoff).toBe('function');
      expect(typeof props.onForkFromTurn).toBe('function');
      expect(typeof props.onResendFromMessage).toBe('function');
      expect(contentArea.held).toBe(false);
      const labels = await moreMenuLabels();
      expect(labels.some((label) => label.includes('Make this a Task'))).toBe(
        true,
      );
      expect(labels.some((label) => label.includes('Save to Project'))).toBe(
        true,
      );
      expect(labels).not.toContain(`Put in Orbit…${REASON}`);
      expect(screen.queryByTestId('automation-chat-chip')).toBeNull();
    },
  );

  // A continuation's Session id is not a Task's; the dock still asks
  // Station about it and keeps the held chat's gates.
  test('a continuation Session of a held chat keeps its gates', async () => {
    sessionId.current =
      'task-auto-1:session:0b8f2a7e-5c1d-4e7a-9f3b-2d6c8e1a4b5f';
    hold.current = { held: true };
    await renderAfterHoldRead();
    await waitFor(() =>
      expect(contentArea.props?.onForkFromTurn).toBeUndefined(),
    );
    expect(hold.reads).toEqual([sessionId.current]);
    expect(contentArea.held).toBe(true);
    expect(contentArea.props?.secondaryActions?.handoffDisabledReason).toBe(
      REASON,
    );
    expect(await screen.findByTestId('automation-chat-chip')).toBeTruthy();
    expect(await moreMenuLabels()).toContain(`Make this a Task${REASON}`);
  });
});
