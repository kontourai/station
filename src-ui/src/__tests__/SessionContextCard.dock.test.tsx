/** @vitest-environment jsdom */

/**
 * The session context card in the REAL dock (`ChatWorkspacePane` inside
 * `DockShell`): whether it shows is the conversation surface's own measured
 * width, and the header items it replaces (the branch badge, the More
 * trigger's running-count badge) stand down only while it shows. While it is
 * folded away the header chip opens the same rows as a sheet.
 *
 * jsdom has no layout, so the one measurement the fit reads — the
 * conversation surface's rendered width — is supplied per test; everything
 * from that number to the DOM is the production path. The Activity line is
 * the real ladder read over a real inbox row for the active chat.
 *
 * Not proved here: CSS geometry (the card's column, the sheet's docking).
 * The browser screenshots in the PR carry those.
 */

import { WORKTREE_DISCARD_REFUSAL_DETAIL } from '@kontourai/station-contracts/workspace-isolation';
import { ChatHttpError, StationHttpError } from '@kontourai/station-sdk/client';
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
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
import { CommandPaletteHost } from '../components/CommandPaletteHost';
import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { DockShell } from '../components/chat-dock/DockShell';
import { readThisChatCommands } from '../components/chat-dock/thisChatCommands';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { ChatSession } from '../types';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { findDialogWithControl } from './fixtures/dialog-with-control';
import { VerifiedChatHost } from './helpers/verified-chat-host';

const fixture = vi.hoisted(() => ({
  session: null as unknown,
  git: undefined as unknown,
  // What the dock asked its view model and handed the changed-files panel.
  sessionProjectName: 'Demo project' as string | undefined,
  frameProps: undefined as unknown,
  inbox: [] as unknown[],
  backgroundRunning: 0,
  backgroundFinished: 0,
  chatWorkspace: false,
  surfaceWidth: 0,
  // Width taken from the transcript's column by something beside it in the
  // surface, as an open Chat inventory aside takes it (#3882).
  besideTranscript: 0,
  authority: undefined as unknown,
  pullRequests: [] as unknown[],
  // What Station answers about the chat's worktree, what a discard would
  // lose, and every discard asked for.
  worktree: { settlement: null, worktree: null } as Record<string, unknown>,
  branchChanges: undefined as string | undefined,
  worktreeInspection: undefined as unknown,
  discards: [] as unknown[],
  // What Station answers the next discard with, when it refuses it.
  discardRefusal: undefined as Error | undefined,
  // The card chunk's state: `ready` renders the real card; `loading`
  // suspends forever (a chunk still in flight); `failed` throws (a chunk
  // that did not load).
  cardChunk: 'ready' as 'ready' | 'loading' | 'failed',
  // Renders of the real card's rows, counted through the one hook they call.
  cardRowRenders: 0,
  // The session's directory and whether the server reports it as a folder
  // Station created for the chat (`cwdManagedWorkspace`).
  cwd: '/work/demo',
  cwdManaged: false,
  realExit: false,
  // What the dock handed the composer hook: its local chat commands.
  chatInputOptions: undefined as
    | {
        chatDetailsCommands?: {
          canStartFresh: boolean;
          run: (command: string) => 'handled' | 'refused' | false;
        };
      }
    | undefined,
  openModelForExecution: vi.fn(),
  showToast: vi.fn(),
  // What the durable outbound queue reports, when a test sets it; otherwise
  // the real snapshot, which jsdom cannot read and so reports unavailable.
  // The Station's chats the dock can find a dialog's source chat in.
  derivedSessions: [] as unknown[],
  outboundQueue: undefined as
    | { status: 'pending' | 'ready' | 'error'; turns: never[] }
    | undefined,
  // The dock's answer opener, as the transcript (and its Basis chips) see it.
  openAnswerDetails: null as
    | ((
        target: { chatStoreId?: string; sessionId: string; turnId: string },
        trigger: HTMLElement,
      ) => boolean)
    | null,
  // Every whole-chat inventory read Work asked for, and whether it ran.
  inventoryReads: [] as Array<{
    sessionId?: string;
    enabled?: boolean;
    // Details Work's own read, told from Usage's tool-call outcomes (main's).
    work: boolean;
  }>,
  // #6067: the Station tools in chats preview, and the chat's Session
  // summary as Station returns it.
  stationToolsPreview: false,
  orchestrationSession: null as unknown,
}));

vi.mock('@kontourai/station-sdk/session-inventory', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@kontourai/station-sdk/session-inventory')
    >();
  return {
    ...actual,
    useSessionInventoryQuery: (
      scope: { kind: string; sessionId?: string },
      options?: { enabled?: boolean },
    ) => {
      if (scope.kind === 'whole-session')
        fixture.inventoryReads.push({
          sessionId: scope.sessionId,
          enabled: options?.enabled,
          work: Boolean(new Error().stack?.includes('ChatDetailsWork')),
        });
      return actual.useSessionInventoryQuery(
        scope as Parameters<typeof actual.useSessionInventoryQuery>[0],
        { ...options, enabled: false } as Parameters<
          typeof actual.useSessionInventoryQuery
        >[1],
      );
    },
  };
});

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'test', name: 'Test Station', endpoints: [] },
    captureCredentialEvidence: () => undefined,
  }),
}));

// --- Everything NOT under test: mocked to the lightest shape that lets the
// real ChatWorkspacePane mount without crashing. Navigation, device settings
// (a real store, no provider needed) and the keyboard-shortcut registry stay
// real — those are exactly what the shortcut registry exercises.

// `RegionModelProvider` wraps the whole application, so `useShowSurface`
// requires it. This harness mounts a fragment of that tree, and nothing
// here asserts a surface reveal, so the command hook is supplied directly.
const showSurfaceStub = vi.hoisted(() => vi.fn());
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurfaceStub,
  useShowSurfacePage: () => showSurfaceStub,
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://test.local' }),
  useHostRequestAuthorityScope: () => fixture.authority,
}));

vi.mock(
  '@kontourai/station-sdk/conversation-pull-request-links',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@kontourai/station-sdk/conversation-pull-request-links')
    >()),
    getConversationPullRequestLinks: async () => ({
      conversationId: 'conversation-1',
      observedAt: new Date().toISOString(),
      links: fixture.pullRequests,
    }),
  }),
);

vi.mock(
  '@kontourai/station-sdk/worktree-settlement',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@kontourai/station-sdk/worktree-settlement')
    >()),
    getSessionWorktreeSettlement: async (
      _apiBase: string,
      _sessionId: string,
      options?: { inspect?: boolean },
    ) => ({
      ...fixture.worktree,
      ...(options?.inspect ? { inspection: fixture.worktreeInspection } : {}),
    }),
    getWorktreeBranchChanges: async (
      _apiBase: string,
      _sessionId: string,
      branch: string,
    ) => {
      if (fixture.branchChanges === undefined) throw new Error('gone');
      return {
        baseBranch: 'main',
        diff: `${branch}: ${fixture.branchChanges}`,
      };
    },
    discardSessionWorktree: async (
      _apiBase: string,
      sessionId: string,
      request: unknown,
    ) => {
      fixture.discards.push({ sessionId, request });
      if (fixture.discardRefusal) {
        const refusal = fixture.discardRefusal;
        fixture.discardRefusal = undefined;
        throw refusal;
      }
      const settlement = {
        state: 'settled',
        outcome: 'discarded',
        evidence: {},
        settledAt: new Date().toISOString(),
      };
      fixture.worktree = { ...fixture.worktree, settlement };
      return { settlement };
    },
  }),
);

vi.mock('../components/coding-layout/DiffPanel', () => ({
  useWorkingTreeLineCounts: () => undefined,
  ObservedDiffPanel: ({ diff }: { diff: string }) => <pre>{diff}</pre>,
}));

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgentsLoaded: () => true,
}));

vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => ({ defaultChatFontSize: 14, defaultModel: undefined }),
  useConfigSettled: () => true,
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
  useToast: () => ({ showToast: fixture.showToast }),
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
  // The boundary dialogs read the chat's busy turn; this window holds none.
  useActiveChatSelector: <T,>(
    _sessionId: string,
    selector: (state: null) => T,
  ): T => selector(null),
}));

vi.mock('../contexts/open-chats-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/open-chats-store')>()),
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
  useChatAgentCounts: () => ({
    running: fixture.backgroundRunning,
    waiting: 0,
    finished: fixture.backgroundFinished,
    label: [
      fixture.backgroundRunning && fixture.backgroundRunning + ' running',
      fixture.backgroundFinished && fixture.backgroundFinished + ' finished',
    ]
      .filter(Boolean)
      .join(' · '),
  }),
}));
vi.mock('../hooks/useBackgroundTasks', () => ({
  useChatBackgroundTasksLimited: () => false,
  useChatBackgroundTasksRunningCount: () => fixture.backgroundRunning,
}));

vi.mock('../hooks/useChatDockActions', () => ({
  useChatDockActions: () => ({}),
}));

vi.mock('../hooks/useChatInput', () => ({
  useChatInput: (options: typeof fixture.chatInputOptions) => {
    fixture.chatInputOptions = options;
    return chatInputStub();
  },
}));

const chatInputStub = () => ({
  openModelForExecution: fixture.openModelForExecution,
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
});

vi.mock('../hooks/useOutboundQueueSnapshot', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../hooks/useOutboundQueueSnapshot')>();
  return {
    ...actual,
    useOutboundQueueSnapshot: (enabled: boolean) => {
      const real = actual.useOutboundQueueSnapshot(enabled);
      return fixture.outboundQueue ?? real;
    },
  };
});
vi.mock('../hooks/useDerivedSessions', () => ({
  useDerivedSessions: () => fixture.derivedSessions,
}));

// Exits are instant here unless a test asks for the real hook
// (`fixture.realExit`): most of this file is about WHICH surface shows, not
// how it leaves.
vi.mock('../hooks/useExitTransition', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../hooks/useExitTransition')>();
  return {
    useExitTransition: (open: boolean, exitMs: number) => {
      const real = actual.useExitTransition(open, exitMs);
      return fixture.realExit ? real : { mounted: open, exiting: false };
    },
  };
});

vi.mock(
  '../components/chat-dock/ActiveWorkContextFrame',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../components/chat-dock/ActiveWorkContextFrame')
      >();
    return {
      ...actual,
      ActiveWorkContextFrame: (
        props: Parameters<typeof actual.ActiveWorkContextFrame>[0],
      ) => {
        fixture.frameProps = props;
        return <actual.ActiveWorkContextFrame {...props} />;
      },
    };
  },
);

vi.mock('../hooks/orchestration/ensureOrchestrationEventStream', () => ({
  ensureOrchestrationEventStream: () => {},
}));

vi.mock('../components/chat-dock/useChatDockViewModel', () => ({
  useChatDockViewModel: () => {
    return {
      activeSession: fixture.session,
      activeChatAgent: undefined,
      activeChatModelLabel: undefined,
      activeSessionForHook: null,
      activeOrchestrationSession: fixture.orchestrationSession,
      activeOrchestrationSessionRead: 'present',
      gitStatus: fixture.git,
      sessionProjectName: fixture.sessionProjectName,
      sessionDisplayCwd: fixture.cwd,
      sessionCwdManaged: fixture.cwdManaged,
      sessionCodingLayout: undefined,
      dockProjectSlug: undefined,
      mobileProjectName: undefined,
      availableModels: [],
      modelSupportsAttachments: false,
      fileAttachmentsSupported: false,
    };
  },
}));

// The inbox's rows for this harness: one row for the active chat, so the
// card's Activity line is the real ladder read over a real row.
vi.mock('../views/home/useInboxWorkItems', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../views/home/useInboxWorkItems')>();
  return { ...actual, useInboxWorkItems: () => fixture.inbox };
});

vi.mock('../components/chat-dock/useChatDockActiveChatSync', () => ({
  useChatDockActiveChatSync: () => ({ pendingChat: null }),
}));

vi.mock('../components/chat/ShareIntakeController', () => ({
  ShareIntakeController: () => null,
}));

// `ChatDock.tsx` pre-warms `RegionPaneHost`'s lazy chunk at module
// load (`void loadRegionPaneHost`), which this test never
// actually needs (it imports `DockShell` directly, not through the ambient
// host). Left real, that dynamic import cascades into `HomeWorkspacePane` /
// `HomeSurface` and can resolve AFTER this test file's environment tears
// down, throwing an unhandled rejection that Vitest warns can produce false
// positives elsewhere. Stubbed to a no-op component so the prewarm has
// nothing async to chase.
// The transcript and the context meter are other owners' surfaces and need
// providers this fragment does not mount; neither is under test here.
// The stand-in reports whether the Chat details intent is provided: the
// answer menus, Basis chip and context ring treat its presence as the preview
// being on.
vi.mock('../components/chat-dock/ChatDockContentArea', async () => {
  const { useContext } = await import('react');
  const { ChatDetailsIntentContext } = await import(
    '../components/chat-dock/chatDetailsIntent'
  );
  const { AnswerDetailsContext } = await import(
    '../components/chat-dock/answerDetails'
  );
  const Capture = () => {
    fixture.openAnswerDetails = useContext(AnswerDetailsContext);
    return null;
  };
  return {
    ChatDockContentArea: () => (
      <div
        className="chat-dock__content-area"
        data-testid="transcript"
        data-details-intent={
          useContext(ChatDetailsIntentContext) ? 'provided' : 'absent'
        }
      >
        <Capture />
      </div>
    ),
  };
});
// The side chat row needs the chat's own point read to say it is not a side
// chat; that read is another owner's, so it answers `none` here.
vi.mock(
  '../components/chat-dock/useSideChatRelation',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../components/chat-dock/useSideChatRelation')
    >()),
    useSideChatRelation: () => ({ state: 'none' }),
  }),
);

vi.mock(
  '../components/pull-requests/useConversationPullRequestLinks',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../components/pull-requests/useConversationPullRequestLinks')
      >();
    return {
      ...actual,
      useConversationPullRequestLinks: (conversationId: string) => {
        fixture.cardRowRenders += 1;
        return actual.useConversationPullRequestLinks(conversationId);
      },
    };
  },
);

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
      data: [
        ...(fixture.chatWorkspace
          ? [{ id: 'chat-workspace', enabled: true }]
          : []),
        ...(fixture.stationToolsPreview
          ? [{ id: 'station-default-tools', enabled: true }]
          : []),
      ],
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

const SESSION: ChatSession = {
  id: 'chat-1',
  conversationId: 'conversation-1',
  currentSessionId: 'thread-1',
  agentSlug: 'codex' as ChatSession['agentSlug'],
  agentName: 'Codex',
  title: 'Fix the parser',
  source: 'dock' as ChatSession['source'],
  messages: [],
  input: '',
  attachments: [],
  queuedMessages: ['and then run the tests'],
  status: 'idle',
  projectSlug: 'demo',
} as unknown as ChatSession;

const MANAGED = '/station/acp-workspaces/managed-thread';

const GIT = {
  isRepo: true,
  branch: 'feature/parser',
  changes: [' M src/parser.ts', '?? src/new.ts'],
  staged: 0,
  unstaged: 1,
  untracked: 1,
  lastCommit: null,
  ahead: 2,
  behind: 0,
};

function inboxRow(overrides: Partial<HomeWorkItem>): HomeWorkItem {
  return {
    id: 'conversation-1',
    kind: 'chat',
    title: 'Fix the parser',
    projectLabel: 'Demo project',
    agentLabel: 'Codex',
    updatedAt: Date.now(),
    lifecycleLabel: 'Running',
    chatSessionId: 'chat-1',
    conversationId: 'conversation-1',
    orchestrationThreadId: 'thread-1',
    ...overrides,
  } as HomeWorkItem;
}

function DockedChat() {
  return (
    <DockShell>
      {(shellChrome) => (
        <ChatWorkspacePane placement="dock" shellChrome={shellChrome} />
      )}
    </DockShell>
  );
}

const realRect = HTMLElement.prototype.getBoundingClientRect;

/** The conversation surface's ResizeObservers, fired by `resizeSurface`. */
const surfaceObservers: Array<() => void> = [];
class SurfaceResizeObserver {
  constructor(private readonly callback: () => void) {}
  observe() {
    surfaceObservers.push(this.callback);
  }
  disconnect() {
    const index = surfaceObservers.indexOf(this.callback);
    if (index >= 0) surfaceObservers.splice(index, 1);
  }
  unobserve() {}
}

beforeEach(() => {
  window.localStorage.clear();
  // The dock's project binding is a device setting held in a module store
  // that outlives a test: a test that opens a project binds the dock, and the
  // next would no longer see this chat's project as a mismatch.
  deviceSettingsStore.reset('chatDockProjectSlug');
  surfaceObservers.length = 0;
  vi.stubGlobal('ResizeObserver', SurfaceResizeObserver);
  // The open chat is named in the route, as it is in the app: a phone bar
  // offers chat actions only when there is a chat to act on (#4404).
  window.history.replaceState({}, '', '/?dock=open&chat=chat-1');
  navigationStore.navigate('/', {
    dock: 'open',
    chat: 'chat-1',
    maximize: null,
  });
  fixture.session = SESSION;
  fixture.git = GIT;
  fixture.sessionProjectName = 'Demo project';
  fixture.frameProps = undefined;
  fixture.inbox = [inboxRow({})];
  fixture.backgroundRunning = 2;
  fixture.backgroundFinished = 0;
  fixture.chatWorkspace = false;
  fixture.surfaceWidth = 1200;
  fixture.besideTranscript = 0;
  fixture.authority = undefined;
  fixture.pullRequests = [];
  fixture.cardChunk = 'ready';
  fixture.cardRowRenders = 0;
  fixture.cwd = '/work/demo';
  fixture.cwdManaged = false;
  fixture.realExit = false;
  fixture.chatInputOptions = undefined;
  fixture.outboundQueue = undefined;
  fixture.derivedSessions = [];
  fixture.openModelForExecution.mockClear();
  fixture.showToast.mockClear();
  fixture.inventoryReads = [];
  fixture.openAnswerDetails = null;
  deviceSettingsStore.reset('developerToolsEnabled');
  fixture.stationToolsPreview = false;
  fixture.orchestrationSession = null;
  // The one layout fact the fit reads: the transcript column's width. The
  // surface is the dock body less the card's column while the card shows;
  // the column is the surface less anything beside the transcript in it.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const rect = realRect.call(this);
    const surface = fixture.surfaceWidth;
    const width = this.classList.contains('chat-dock__conversation-surface')
      ? surface
      : this.classList.contains('chat-dock__content-area') ||
          this.classList.contains('split-pane-companion__main')
        ? surface - fixture.besideTranscript
        : null;
    if (width === null) return rect;
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: rect.bottom,
      height: rect.height,
      right: width,
      width,
      toJSON: () => ({}),
    } as DOMRect;
  };
});

afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = realRect;
  cleanup();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationStore.navigate('/', { dock: null, maximize: null });
  vi.unstubAllGlobals();
});

function renderDock(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  { withPalette = false, verified = false } = {},
) {
  const dock = (
    <QueryClientProvider client={client}>
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          <DockedChat />
          {withPalette && <CommandPaletteHost />}
        </NavigationProvider>
      </KeyboardShortcutsProvider>
    </QueryClientProvider>
  );
  render(dock, { wrapper: verified ? VerifiedChatHost : undefined });
  expect(
    document.querySelector('.chat-dock__conversation-surface'),
  ).not.toBeNull();
}

const card = () =>
  document.querySelector<HTMLElement>(
    '[role=dialog] .session-context-card--sheet',
  );
const chip = () => screen.queryByRole('button', { name: /^Details/ });

/**
 * Details opens short, its sections folded and their blocks unmounted until
 * opened; a test that checks a section's rows unfolds it first.
 */
async function unfoldDetails(
  sections: readonly ('Setup' | 'Usage' | 'Work')[] = [
    'Setup',
    'Usage',
    'Work',
  ],
) {
  const { dialog } = await findDialogWithControl('Details', 'button', 'Setup');
  for (const name of sections) {
    const toggle = within(dialog).getByRole('button', { name });
    if (toggle.getAttribute('aria-expanded') === 'false')
      fireEvent.click(toggle);
  }
}

async function renderDetailsDock(
  client?: QueryClient,
  open?: readonly ('Setup' | 'Usage' | 'Work')[],
) {
  renderDock(client);
  // Chat workspace's header lists Details in its chat menu; main's header
  // has the Details chip.
  if (fixture.chatWorkspace) {
    fireEvent.click(await screen.findByRole('button', { name: /^More$/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
  } else {
    fireEvent.click(await screen.findByRole('button', { name: /^Details/ }));
  }
  await screen.findByRole('dialog', { name: 'Details' });
  await unfoldDetails(open);
}

describe('Details opens from the dock', () => {
  test.each([600, 1200])(
    'there is one sheet and no inline Details at %ipx',
    async (width) => {
      fixture.surfaceWidth = width;
      renderDock();
      expect(document.querySelector('aside.session-context-card')).toBeNull();
      expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull();
      fireEvent.click(await screen.findByRole('button', { name: /^Details/ }));
      // The loading dialog has the same name. Wait for the checkout controls.
      const { dialog } = await sheetWithBranch();
      expect(dialog.textContent).toContain('feature/parser');
      expect(dialog.textContent).toContain('Demo project');
      expect(dialog.textContent).toContain('Agents');
      expect(screen.getAllByRole('dialog', { name: 'Details' })).toHaveLength(
        1,
      );
    },
  );

  test('pending messages are the message box’s to count, so Details leaves them out', async () => {
    fixture.authority = AUTHORITY;
    fixture.session = {
      ...SESSION,
      queuedMessages: ['first follow-up', 'second follow-up'],
      queuedMessageMetadata: [
        { id: 'local-1', mode: 'queue' },
        { id: 'local-2', mode: 'queue' },
      ],
      outboundQueuedTurns: [
        {
          clientTurnId: 'outbox-1',
          content: 'from a closed window',
          createdAt: 1,
          status: 'pending',
          heldElsewhere: true,
        },
      ],
    } as unknown as ChatSession;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const held = (clientTurnId: string, state: string) => ({
      conversationId: 'conversation-1',
      clientTurnId,
      message: clientTurnId,
      state,
      createdAt: '2026-10-21T00:00:00.000Z',
    });
    // The list's own inbox read: Station holds the second follow-up (one
    // row, not two) and one that may have been sent; a sent one is gone.
    client.setQueryData(
      [
        'conversation-inbox',
        'http://test.local',
        'authority-1',
        'conversation-1',
      ],
      [
        held('local-2', 'queued'),
        held('station-1', 'unconfirmed'),
        held('done', 'sent'),
      ],
    );
    await renderDetailsDock(client);
    await waitFor(() => expect(card()).not.toBeNull());
    // 1 local + 2 Station-held + 1 outbox: the message box's "4 pending"
    // (QueuedMessages' own tests count it). Details no longer repeats it
    // (owner, 2026-12-23): the Agents line names only the agents.
    expect(
      await within(card()!).findByRole('button', {
        name: 'Agents — 2 running',
      }),
    ).toBeTruthy();
    expect(card()!.textContent).not.toMatch(/pending/);
  });

  test('the folded chip carries the same ladder word', async () => {
    fixture.surfaceWidth = 600;
    fixture.inbox = [inboxRow({ lifecycleLabel: 'Needs attention' })];
    await renderDetailsDock();
    await waitFor(() => expect(chip()).not.toBeNull());
    expect(chip()!.textContent).toBe('Needs you');
  });

  // The chat's state is the list's and the message box's (owner,
  // 2026-12-23): Details says when the chat started, never its state, with
  // or without an inbox row.
  test.each([
    ['an inbox row', true],
    ['no inbox row yet', false],
  ])(
    'with %s, Details leaves the chat’s state to the list',
    async (_label, row) => {
      if (!row) fixture.inbox = [];
      await renderDetailsDock();
      await waitFor(() => expect(card()).not.toBeNull());
      // The top block has loaded: its folder line is there.
      await waitFor(() =>
        expect(card()!.textContent).toContain('Demo project'),
      );
      expect(card()!.textContent).not.toContain('Working');
    },
  );

  // #2510: with the menu row gone, finished tasks still need a way in on a
  // phone, so the line stays while any are listed.
  test('finished agents keep the Agents line, and it opens them', async () => {
    fixture.backgroundRunning = 0;
    fixture.backgroundFinished = 3;
    await renderDetailsDock();
    showSurfaceStub.mockClear();
    fireEvent.click(
      await within(card()!).findByRole('button', {
        name: 'Agents — 3 finished',
      }),
    );
    expect(showSurfaceStub).toHaveBeenCalledWith('workspace-agents');
  });

  test('with nothing running, Details draws no Agents line', async () => {
    fixture.backgroundRunning = 0;
    await renderDetailsDock();
    await waitFor(() => expect(card()!.textContent).toContain('Demo project'));
    expect(card()!.textContent).not.toContain('Agents');
    expect(card()!.textContent).not.toContain('None running');
  });

  // Main's Branch row opened the changed files; in Details the branch is a
  // fact of the top block and its changed files are their own button.
  test('the changed files button opens the Active work changed files panel', async () => {
    await renderDetailsDock();
    await waitFor(() =>
      expect(card()!.textContent).toContain('feature/parser'),
    );
    fireEvent.click(
      await within(card()!).findByRole('button', { name: /^2 changed files/ }),
    );
    expect(
      await screen.findByRole('complementary', { name: 'Active work files' }),
    ).not.toBeNull();
  });

  test('Activity opens Agents', async () => {
    await renderDetailsDock();
    await waitFor(() => expect(card()).not.toBeNull());
    showSurfaceStub.mockClear();
    fireEvent.click(
      within(card()!).getByRole('button', { name: /^Agents — 2 running/ }),
    );
    // A desktop dock places the Agents pane (#2050) rather than the sheet.
    expect(showSurfaceStub).toHaveBeenCalledWith('workspace-agents');
  });

  // Main's Workspace row opened the project; in Details the folder line's
  // own action does.
  test('the folder line opens the session project', async () => {
    await renderDetailsDock();
    await waitFor(() => expect(card()!.textContent).toContain('Demo project'));
    fireEvent.click(
      await within(card()!).findByRole('button', {
        name: /^Open (project|in Coding)$/,
      }),
    );
    await waitFor(() =>
      expect(navigationStore.getSnapshot().pathname).toMatch(/demo/),
    );
  });

  // Main's Workspace row; in Details it is the top block's one folder line.
  const folderRow = async () => {
    await renderDetailsDock();
    await waitFor(() =>
      expect(card()!.querySelector('.chat-inspector__folder')).not.toBeNull(),
    );
    return card()!.querySelector<HTMLElement>('.chat-inspector__folder')!;
  };

  test('a folder Station made reads "Private folder" and keeps the hash path out of the text', async () => {
    fixture.cwd = MANAGED;
    fixture.cwdManaged = true;
    const row = await folderRow();
    expect(row.textContent).toContain('Demo project');
    expect(row.textContent).toContain('Private folder');
    expect(row.textContent).not.toContain('acp-workspaces');
    // The path is still there for whoever needs it, as the label's tooltip.
    expect(row.querySelector(`[title="${MANAGED}"]`)).not.toBeNull();
  });

  test('a folder the server does not flag prints its path, even one shaped like a managed workspace', async () => {
    // The UI does not match the path itself: only the server's flag names it.
    fixture.cwd = MANAGED;
    fixture.cwdManaged = false;
    const row = await folderRow();
    expect(row.textContent).not.toContain('Private folder');
    expect(row.textContent).toContain(MANAGED);
  });

  test('a chat without a Project says so, its folder Station made is "Private folder"', async () => {
    fixture.sessionProjectName = undefined;
    fixture.session = { ...SESSION, projectSlug: undefined };
    fixture.cwd = MANAGED;
    fixture.cwdManaged = true;
    const row = await folderRow();
    expect(row.textContent).toContain('No project');
    expect(row.textContent).toContain('Private folder');
    expect(row.textContent).not.toContain('acp-workspaces');
  });
});

// What can be changed stands in Setup: the chat's approval mode and effort,
// each once; a mode nothing recorded leaves its row out.
describe('Setup names the chat’s approvals and effort', () => {
  test.each([false, true])(
    'with Chat workspace %s, a chat with a mode and an effort shows both in Setup',
    async (workspace) => {
      fixture.chatWorkspace = workspace;
      fixture.authority = AUTHORITY;
      fixture.session = {
        ...SESSION,
        lastAppliedApprovalMode: 'ask',
      } as unknown as ChatSession;
      fixture.orchestrationSession = {
        threadId: 'thread-1',
        provider: 'codex',
        effectiveModelOptions: { effort: 'high' },
      };
      await renderDetailsDock(undefined, ['Setup']);
      const setup = await within(card()!).findByRole('region', {
        name: 'Setup',
      });
      const row = async (label: string) =>
        (await within(setup).findByText(label, { exact: true })).closest(
          '.page-row',
        ) as HTMLElement;
      expect((await row('Approvals')).textContent).toContain('Ask first');
      expect((await row('Effort')).textContent).toContain('High');
    },
  );

  test('a chat with no recorded mode has no Approvals row', async () => {
    fixture.authority = AUTHORITY;
    await renderDetailsDock(undefined, ['Setup']);
    const setup = await within(card()!).findByRole('region', {
      name: 'Setup',
    });
    await within(setup).findByText('Model');
    expect(within(setup).queryByText('Approvals')).toBeNull();
  });
});

// Release 08, 2026-12-24: with the preview off, a chat in a separate copy
// showed the Project's branch ("main, working tree is clean").
describe('a chat in a separate copy, with the preview off', () => {
  test('Details shows the copy’s branch and changed files, and the list opens them from the copy', async () => {
    fixture.chatWorkspace = false;
    fixture.cwd = '/work/demo-worktrees/thread-1';
    fixture.git = { ...GIT, branch: 'station/session/thread-1' };
    await renderDetailsDock();
    await waitFor(() =>
      expect(card()!.textContent).toContain('station/session/thread-1'),
    );
    fireEvent.click(
      await within(card()!).findByRole('button', { name: /^2 changed files/ }),
    );
    const panel = await screen.findByRole('complementary', {
      name: 'Active work files',
    });
    expect(
      within(panel).getByRole('button', { name: 'Changed file src/parser.ts' }),
    ).toBeTruthy();
  });
});

const sheetWithBranch = () =>
  findDialogWithControl('Details', 'button', /^2 changed files/);

describe('the chip opens the rows as a sheet', () => {
  test('opens and closes; Escape returns focus to the chip', async () => {
    fixture.surfaceWidth = 600;
    renderDock();
    await waitFor(() => expect(chip()).not.toBeNull());
    fireEvent.click(chip()!);
    const { dialog } = await sheetWithBranch();
    expect(dialog.textContent).toContain('feature/parser');
    expect(chip()!.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull(),
    );
    expect(chip()!.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(document.activeElement).toBe(chip()));
  });

  test('a row action closes the sheet before opening its surface', async () => {
    fixture.surfaceWidth = 600;
    renderDock();
    await waitFor(() => expect(chip()).not.toBeNull());
    fireEvent.click(chip()!);
    const { control: branch } = await sheetWithBranch();
    fireEvent.click(branch);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull(),
    );
    expect(
      await screen.findByRole('complementary', { name: 'Active work files' }),
    ).not.toBeNull();
  });
});

const AUTHORITY = {
  apiBase: 'http://test.local',
  authorityKey: 'authority-1',
  isCurrent: () => true,
};

/**
 * The per-answer Basis chip's call into the dock, through the opener the dock
 * provides around its transcript in every preview state.
 */
function admitBasisAnswer(chatStoreId = 'chat-1') {
  let admitted = false;
  act(() => {
    admitted =
      fixture.openAnswerDetails?.(
        { chatStoreId, sessionId: 'thread-1', turnId: 'answer-turn' },
        document.body,
      ) ?? false;
  });
  return admitted;
}

function stubPhone() {
  // The shell's mobile query (`useIsMobile`) matches; nothing else does.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width: 768px'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }));
}

describe('one inventory host per chat', () => {
  test.each([
    ['desktop', false],
    ['phone', true],
  ] as const)(
    'on a %s an exact answer opens one Details sheet to This answer',
    async (_, phone) => {
      if (phone) stubPhone();
      fixture.authority = AUTHORITY;
      renderDock();
      await waitFor(() => expect(fixture.openAnswerDetails).not.toBeNull());
      expect(admitBasisAnswer()).toBe(true);
      const { dialog: details, control: scope } = await findDialogWithControl(
        'Details',
        'button',
        'This answer',
      );
      expect(scope.getAttribute('aria-pressed')).toBe('true');
      expect(screen.getAllByRole('dialog', { name: 'Details' })).toHaveLength(
        1,
      );
      // Main's inventory footer opened a second host; Details' Chat
      // inventory line opens Work in this same sheet, so there is still one.
      fireEvent.click(
        within(details).getByRole('button', { name: 'Chat inventory' }),
      );
      expect(screen.getAllByRole('dialog', { name: 'Details' })).toHaveLength(
        1,
      );
      expect(
        within(details)
          .getByRole('button', { name: 'Work' })
          .getAttribute('aria-expanded'),
      ).toBe('true');
    },
  );

  test('another chat’s answer is refused, so its chip opens the Basis pane instead', async () => {
    fixture.authority = AUTHORITY;
    renderDock();
    await waitFor(() => expect(fixture.openAnswerDetails).not.toBeNull());
    expect(admitBasisAnswer('chat-other')).toBe(false);
    expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull();
  });
});

describe('the card owns what it shows, so the More menu drops it', () => {
  const menuRows = (includeChecked = false) => {
    fireEvent.click(screen.getByRole('button', { name: /^More dock actions/ }));
    const rows = Array.from(
      screen
        .getByRole('menu', { name: 'More dock actions' })
        .querySelectorAll(
          includeChecked ? '[role^="menuitem"]' : '[role="menuitem"]',
        ),
    ).map((row) => row.textContent?.trim() ?? '');
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    });
    return rows;
  };

  test('preview-off desktop More keeps the main order of pane and dock actions', async () => {
    fixture.surfaceWidth = 919;
    fixture.authority = AUTHORITY;
    renderDock();
    await waitFor(() => expect(chip()).not.toBeNull());
    await vi.dynamicImportSettled();
    expect(menuRows(true)).toEqual([
      'Open chat… (Ctrl+O)',
      'Refresh chats',
      'Make this a Task',
      'Save to Project…',
      'Changed files (2)',
      'Task context',
      'History',
      // The retired Chat settings panel's Summarize keeps a home here.
      'Summarize chat',
      'Agents — 2 running',
      'Browse turns',
      'Copy chat ID',
      'Copy session ID',
      'Copy folder path',
    ]);
  });
});

describe('the Chat inventory footer', () => {
  test('is absent while no host has registered (no authority yet), never a standing loading label', async () => {
    fixture.authority = undefined;
    await renderDetailsDock();
    await waitFor(() => expect(card()).not.toBeNull());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(card()!.textContent).not.toContain('Chat inventory');
  });

  test('Work opens in Details once the chat is readable', async () => {
    fixture.authority = AUTHORITY;
    await renderDetailsDock();
    const work = await within(card()!).findByRole('region', { name: 'Work' });
    expect(
      await within(work).findByRole('button', { name: 'Whole chat' }),
    ).toBeTruthy();
    expect(
      within(work).queryByRole('button', { name: 'Chat inventory' }),
    ).toBeNull();
  });
});

describe('Details’ first line', () => {
  // The chat's state is the list's and the message box's (owner, 2026-12-23);
  // Details says the time the chat's row says (chat list, wave 2).
  test.each(['Completed', 'Failed'] as const)(
    'a %s chat: Details shows the row’s own time and no state word',
    async (lifecycleLabel) => {
      fixture.chatWorkspace = true;
      const updatedAt = Date.parse('2026-09-01T08:00:00.000Z');
      fixture.inbox = [inboxRow({ lifecycleLabel, updatedAt })];
      await renderDetailsDock();
      const summary = card()!.querySelector('.session-context-card__summary');
      expect(summary?.querySelector('time')?.getAttribute('datetime')).toBe(
        new Date(updatedAt).toISOString(),
      );
      expect(summary?.textContent).not.toContain(lifecycleLabel);
    },
  );
});

describe('what the retired surfaces held, at their new places', () => {
  // The coordinator's list (2026-12-28): each row of the old This chat card,
  // Chat settings panel and statistics window is found where it lives now.
  test('a delegated chat’s Details names where it came from on its From line', async () => {
    fixture.orchestrationSession = {
      threadId: 'thread-1',
      provider: 'codex',
      inputOrigin: { kind: 'delegation', taskId: 'thread-1' },
    };
    await renderDetailsDock();
    await waitFor(() =>
      expect(card()!.textContent).toContain('Driven from a delegated task'),
    );
    expect(card()!.textContent).toContain('From');
  });

  test('on a phone the Chat actions sheet keeps Details, the copies, Summarize and Event replay', async () => {
    stubPhone();
    fixture.authority = AUTHORITY;
    deviceSettingsStore.set('developerToolsEnabled', true);
    renderDock();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Chat actions' }),
    );
    expect(
      await screen.findByRole('menuitem', { name: /^Details(?: — |$)/ }),
    ).toBeTruthy();
    for (const name of [
      'Copy chat ID',
      'Copy folder path',
      'Summarize chat',
      'Event replay',
    ])
      expect(await screen.findByRole('menuitem', { name })).toBeTruthy();
  });
});

describe('linked pull requests', () => {
  // Main's card row opened the chat's details; Details is that place now,
  // so the pull request is a row of Work › Checks, and the row opens it.
  test('a linked pull request is a row of Work › Checks, which opens it', async () => {
    fixture.authority = AUTHORITY;
    fixture.pullRequests = [
      {
        provider: 'github',
        host: 'github.com',
        repository: { owner: 'acme', name: 'parser' },
        ref: '42',
        source: 'explicit',
        observedAt: new Date().toISOString(),
        status: {
          state: 'current',
          title: 'Parser fix',
          pullRequestState: 'OPEN',
          url: 'https://github.com/acme/parser/pull/42',
        },
      },
    ];
    await renderDetailsDock(undefined, ['Work']);
    const checks = await within(card()!).findByRole('region', {
      name: 'Checks',
    });
    const row = await within(checks).findByRole('link', {
      name: /^Open pull request #42 · Parser fix/,
    });
    expect(row.getAttribute('href')).toBe(
      'https://github.com/acme/parser/pull/42',
    );
    expect(row.textContent).toContain('Parser fix');
  });

  // #4834: a GitLab link is merge request !n; a list over both kinds names
  // both (chat list, wave 2), in Work › Checks.
  const link = (provider: 'github' | 'gitlab', ref: string, title: string) => ({
    provider,
    host: `${provider}.com`,
    repository: { owner: 'acme', name: 'parser' },
    ref,
    source: 'explicit',
    observedAt: new Date().toISOString(),
    status: { state: 'current', title, pullRequestState: 'OPEN' },
  });

  test('a linked GitLab merge request reads !n in Work › Checks, never #n', async () => {
    fixture.authority = AUTHORITY;
    fixture.pullRequests = [link('gitlab', '42', 'Parser fix')];
    await renderDetailsDock(undefined, ['Work']);
    const checks = await within(card()!).findByRole('region', {
      name: 'Checks',
    });
    await waitFor(() => expect(checks.textContent).toContain('!42'));
    expect(checks.textContent).not.toContain('#42');
  });

  test('GitHub and GitLab links together list #41 and !42 in Work › Checks', async () => {
    fixture.authority = AUTHORITY;
    fixture.pullRequests = [
      link('github', '41', 'Lexer fix'),
      link('gitlab', '42', 'Parser fix'),
    ];
    await renderDetailsDock(undefined, ['Work']);
    const checks = await within(card()!).findByRole('region', {
      name: 'Checks',
    });
    await waitFor(() => {
      expect(checks.textContent).toContain('#41');
      expect(checks.textContent).toContain('!42');
    });
  });

  test('with Chat workspace a linked pull request is listed once, under Work › Checks', async () => {
    fixture.chatWorkspace = true;
    fixture.authority = AUTHORITY;
    fixture.pullRequests = [
      {
        provider: 'github',
        host: 'github.com',
        repository: { owner: 'acme', name: 'parser' },
        ref: '42',
        source: 'explicit',
        observedAt: new Date().toISOString(),
        status: {
          state: 'current',
          title: 'Parser fix',
          pullRequestState: 'MERGED',
        },
      },
    ];
    await renderDetailsDock(undefined, ['Work']);
    const details = screen.getByRole('dialog', { name: 'Details' });
    const checks = await within(details).findByRole('region', {
      name: 'Checks',
    });
    await within(checks).findByText('Parser fix');
    expect(within(checks).getAllByText(/^Merged/).length).toBeGreaterThan(0);
    // No second Pull requests row beside it: one list, not two.
    expect(
      within(details).queryByRole('button', { name: /^Pull requests/ }),
    ).toBeNull();
    expect(details.textContent?.match(/Parser fix/g)).toHaveLength(1);
  });

  test('nothing linked adds no row', async () => {
    fixture.authority = AUTHORITY;
    await renderDetailsDock();
    await waitFor(() => expect(card()).not.toBeNull());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(card()!.textContent).not.toContain('Pull requests');
  });
});

// #5990: a chat in a worktree Project keeps its worktree until a person
// discards it, here.
describe('the chat’s own worktree', () => {
  /** Nothing to decide: no grey button that can't do anything. */
  function expectOnlyClose(dialog: HTMLElement) {
    const close = within(dialog).getByRole('button', { name: 'Close' });
    expect(within(close.parentElement!).getAllByRole('button').length).toBe(1);
  }

  const kept = {
    settlement: null,
    worktree: {
      path: '/work/demo-worktrees/thread-1',
      branch: 'station/session/thread-1',
      baseRef: 'HEAD',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
  };
  const present = {
    state: 'present',
    head: 'a'.repeat(40),
    uncommittedChanges: true,
    ignoredFiles: 0,
    commitsNotOnBase: true,
    baseBranch: 'main',
    turnRunning: false,
    branchCheckedOutElsewhere: false,
  };
  afterEach(() => {
    deviceSettingsStore.reset('chatDetailsCollapsed');
    fixture.worktree = { settlement: null, worktree: null };
    fixture.worktreeInspection = undefined;
    fixture.discards = [];
    fixture.discardRefusal = undefined;
  });
  const worktreeRow = async () => {
    await renderDetailsDock();
    await waitFor(() => expect(card()!.textContent).toContain('Worktree'));
    return within(card()!);
  };

  test('a chat with no worktree of its own has no row', async () => {
    fixture.authority = AUTHORITY;
    await renderDetailsDock();
    await waitFor(() => expect(card()).not.toBeNull());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(card()!.textContent).not.toContain('Worktree');
  });

  test('a removed copy says where its commits are and shows their changes', async () => {
    const own = `station/session/thread-1-${'a'.repeat(32)}`;
    const settled = (branchesLeft: object[], more?: number) => ({
      ...kept,
      settlement: {
        state: 'settled',
        outcome: 'cleaned-up-without-decision',
        evidence: {
          branchesLeft,
          ...(more ? { moreBranchesLeft: more } : {}),
        },
      },
    });
    fixture.authority = AUTHORITY;
    fixture.worktree = settled(
      [
        { branch: own, commits: 12 },
        { branch: `${own}-1`, commits: 1 },
      ],
      undefined,
    );
    const row = await worktreeRow();
    expect(card()!.textContent).toContain('13 commits are on 2 branches');
    expect(card()!.textContent).not.toContain('station/session');
    fireEvent.click(row.getByRole('button', { name: 'Show changes' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Where the commits are',
    });
    fireEvent.click(within(dialog).getByText(`${own}-1`));
    await screen.findByRole('dialog', { name: 'Changes on this branch' });
    // Here is the whole name, with a press to copy it.
    expect(within(dialog).getByText(`${own}-1`)).toBeTruthy();
    within(dialog).getByRole('button', { name: 'Copy the branch name' });
    await within(dialog).findByText('Could not read the changes');
    fixture.branchChanges = 'parser';
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await within(dialog).findByText('Against main');
    await within(dialog).findByText(`${own}-1: parser`);
    fixture.branchChanges = undefined;
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'All branches' }),
    );
    expect(within(dialog).getByText(/12 commits/)).toBeTruthy();
  });

  test('Details explains why a leave-folder discard kept its branch', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = {
      ...kept,
      settlement: {
        state: 'settled',
        outcome: 'discarded',
        evidence: { leftFolder: true, branchKept: 'moved' },
      },
    };
    await renderDetailsDock();
    const result = await screen.findByText(
      'Discarded. Its branch changed and was kept.',
    );
    expect(result.closest('li')?.textContent).toContain('Workspace');
  });

  test('Discard sends the accepted loss and closes while a folder diff is still loading', async ({
    onTestFinished,
  }) => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = present;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const queryKey = [
      'coding-diff',
      kept.worktree.path,
      'demo',
      AUTHORITY.apiBase,
    ];
    client.setQueryData(queryKey, 'prior diff');
    let finish!: (patch: string) => void;
    const refreshed = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const diff = new QueryObserver(client, {
      queryKey,
      staleTime: Infinity,
      queryFn: () => refreshed,
    });
    const unsubscribe = diff.subscribe(() => {});
    onTestFinished(() => {
      unsubscribe();
      finish('');
    });
    await renderDetailsDock(client);
    await screen.findByRole('button', { name: 'Discard worktree' });
    const row = within(card()!);
    expect(diff.getCurrentResult().fetchStatus).toBe('idle');
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Discard this chat’s worktree?',
    });
    await within(dialog).findByText('Changes that are not committed');
    // The branch is the Branch row's to show; the dialog says what happens.
    expect(dialog.textContent).toContain(
      'The chat cannot continue afterwards.',
    );
    expect(dialog.textContent).not.toContain('station/session/thread-1');
    within(dialog).getByText('Commits that are not on main');
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Discard worktree and changes',
      }),
    );
    await waitFor(() => expect(fixture.discards).toHaveLength(1));
    expect(fixture.discards[0]).toMatchObject({
      request: { expectedHead: 'a'.repeat(40), acceptUncommittedLoss: true },
    });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() =>
      expect(card()!.textContent).toContain('Worktree discarded'),
    );
    expect(
      within(card()!).queryByRole('button', { name: 'Discard worktree' }),
    ).toBeNull();
    expect(diff.getCurrentResult().fetchStatus).toBe('fetching');
  });

  test('collapsing Setup from the device setting keeps a worktree discard open', async () => {
    fixture.authority = AUTHORITY;
    fixture.chatWorkspace = true;
    fixture.backgroundRunning = 0;
    fixture.worktree = kept;
    fixture.worktreeInspection = present;
    deviceSettingsStore.reset('chatDetailsCollapsed');
    renderDock();
    // The chat header loads lazily.
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
    const { dialog: details, control: setup } = await findDialogWithControl(
      'Details',
      'button',
      'Setup',
    );
    // Details opens short: Setup is unfolded to reach the worktree's action.
    if (setup.getAttribute('aria-expanded') === 'false') fireEvent.click(setup);
    fireEvent.click(
      await within(details).findByRole('button', { name: 'Discard worktree' }),
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Discard this chat’s worktree?',
    });
    await within(dialog).findByText('Changes that are not committed');
    act(() => deviceSettingsStore.set('chatDetailsCollapsed', { setup: true }));
    expect(setup.getAttribute('aria-expanded')).toBe('false');
    expect(
      screen.getByRole('alertdialog', {
        name: 'Discard this chat’s worktree?',
      }),
    ).toBe(dialog);
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Discard worktree and changes',
      }),
    );
    await waitFor(() => expect(fixture.discards).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    act(() => deviceSettingsStore.reset('chatDetailsCollapsed'));
    expect(await within(details).findByText('Worktree discarded')).toBeTruthy();
  });

  test('a worktree with nothing to lose says so and asks for no acceptance', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = {
      ...present,
      uncommittedChanges: false,
      commitsNotOnBase: false,
    };
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(
      'Station could not check whether something in it is saved nowhere else.',
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Discard worktree' }),
    );
    await waitFor(() => expect(fixture.discards).toHaveLength(1));
    expect(
      (fixture.discards[0] as { request: object }).request,
    ).not.toHaveProperty('acceptUncommittedLoss');
  });

  test('a copy kept for its work says what is saved nowhere else', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = {
      ...kept,
      preserved: { reason: 'unsaved-work', unsaved: { files: 1, commits: 0 } },
    };
    await worktreeRow();
    expect(card()!.textContent).toContain('1 file isn’t saved anywhere else');
    expect(card()!.textContent).not.toContain('Kept for this chat');
  });

  test('a discard says in the same words what it loses, with the names behind a click', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = {
      ...present,
      ignoredFiles: 4,
      unsaved: {
        files: 3,
        commits: 1,
        ignored: 1,
        names: ['app/.env', 'notes.md'],
        buildFolders: ['out', 'build', 'app/dist', 'app/out', 'obj'],
      },
    };
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(
      '.env, 2 more files and 1 commit aren’t saved anywhere else',
    );
    expect(dialog.textContent).toContain('Discarding deletes them.');
    expect(dialog.textContent).not.toContain('files Git ignores');
    within(dialog).getByText('Also deleted: out, build, app/dist and 2 more');
    const names = within(dialog).getByText('Show the files').closest('details');
    expect(names?.open).toBe(false);
    expect(
      [...(names?.querySelectorAll('li') ?? [])].map((li) => li.textContent),
    ).toEqual(['app/.env', 'notes.md', 'And 1 more']);
  });

  test.each([
    [undefined, ['Nothing is lost: everything in it is saved elsewhere.']],
    [
      ['out', 'build'],
      ['Also deleted: out, build', 'Everything else in it is saved elsewhere.'],
    ],
  ])(
    'a discard of a copy without work names its build folders (%s)',
    async (buildFolders, lines) => {
      fixture.authority = AUTHORITY;
      fixture.worktree = kept;
      fixture.worktreeInspection = {
        ...present,
        uncommittedChanges: false,
        unsaved: {
          files: 0,
          commits: 0,
          ...(buildFolders && { buildFolders }),
        },
      };
      const row = await worktreeRow();
      fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
      const dialog = await screen.findByRole('alertdialog');
      await within(dialog).findByText(lines[0]);
      expect(
        [...dialog.querySelectorAll('.worktree-discard__losses li')].map(
          (li) => li.textContent,
        ),
      ).toEqual(lines);
    },
  );

  // Git does not call an ignored file a change, and removes it with the
  // folder: a local settings file or a database is a loss all the same.
  test('files Git ignores are named as a loss, never "nothing is lost"', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = {
      ...present,
      uncommittedChanges: false,
      commitsNotOnBase: false,
      ignoredFiles: 3,
    };
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(
      '3 files Git ignores, such as build output and local settings',
    );
    expect(dialog.textContent).not.toContain('Nothing is lost');
  });

  test.each([false, true])(
    'a missing folder can be discarded at its inspected head (unfinished: %s)',
    async (unfinished) => {
      fixture.authority = AUTHORITY;
      fixture.worktree = unfinished
        ? { ...kept, settlement: { state: 'pending', outcome: 'discarded' } }
        : kept;
      fixture.worktreeInspection = {
        state: 'missing',
        folderMissing: true,
        head: present.head,
      };
      const row = await worktreeRow();
      expect(card()!.textContent).toContain(
        unfinished ? 'Discard did not finish' : 'Kept for this chat',
      );
      fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
      const dialog = await screen.findByRole('alertdialog');
      await within(dialog).findByText(
        'The folder is already gone. Station cannot tell whether it held uncommitted changes.',
      );
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Discard worktree' }),
      );
      await waitFor(() => expect(fixture.discards).toHaveLength(1));
      const { request } = fixture.discards[0] as { request: object };
      expect(request).toHaveProperty('expectedHead', present.head);
      expect(request).not.toHaveProperty('acceptUncommittedLoss');
      await waitFor(() => {
        // The discarded worktree's own Workspace row (the top block's folder
        // line also names "Workspace", for screen readers).
        const workspace = within(card()!)
          .getAllByText('Workspace')
          .map((label) => label.closest('li'))
          .find((row) => row?.textContent?.includes('Worktree discarded'))!;
        expect(within(workspace).getByText('Worktree discarded')).toBeTruthy();
        expect(workspace.querySelector('time[datetime]')).toBeTruthy();
        expect(workspace.textContent).not.toContain('/work/demo');
        expect(
          within(card()!).queryByRole('button', { name: 'Copy folder path' }),
        ).toBeNull();
      });
    },
  );

  // Station never deletes a folder Git will not vouch for. The dialog names
  // the folder and leaves the deleting to the person.
  test('a folder left behind by a removal is named for the person to delete, and nothing is sent', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = {
      ...kept,
      settlement: { state: 'pending', outcome: 'discarded' },
    };
    fixture.worktreeInspection = {
      state: 'left-behind',
      blockedDetail:
        'A folder is still at this worktree’s path. Unless you use it for something else, delete it, then discard again.',
    };
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(
      /A folder is still at this worktree’s path/,
    );
    within(dialog).getByText('This worktree can’t be discarded yet');
    within(dialog).getByText('/work/demo-worktrees/thread-1');
    expectOnlyClose(dialog);
    expect(fixture.discards).toHaveLength(0);
  });

  test.each([
    [
      'a folder without its Git record',
      {
        state: 'left-behind',
        blockedDetail:
          'A folder is still at this worktree’s path. Unless you use it for something else, delete it, then discard again.',
      },
      /A folder is still at this worktree’s path/,
    ],
    [
      'an older host without a reason',
      {
        ...present,
        turnRunning: true,
      },
      'Station cannot discard this worktree right now.',
    ],
  ] as const)(
    'explains blocked discard for %s before any request',
    async (_state, inspection, message) => {
      fixture.authority = AUTHORITY;
      fixture.worktree = kept;
      fixture.worktreeInspection = inspection;
      const row = await worktreeRow();
      fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
      const dialog = await screen.findByRole('alertdialog');
      await within(dialog).findByText(message);
      expectOnlyClose(dialog);
      expect(dialog.textContent).not.toContain(
        'The folder or its branch is already gone.',
      );
      expect(fixture.discards).toHaveLength(0);
    },
  );

  test.each(['present', 'missing'] as const)(
    'shows a Git lock and its reason before confirming discard (%s)',
    async (state) => {
      fixture.authority = AUTHORITY;
      fixture.worktree = kept;
      const blockedDetail =
        'This worktree is locked in Git. Unlock it with git worktree unlock, then discard again.';
      fixture.worktreeInspection = {
        ...(state === 'present'
          ? present
          : {
              state: 'missing' as const,
              folderMissing: true,
              head: present.head,
            }),
        locked: true,
        lockReason: '<strong>External drive</strong>',
        blockedDetail,
      };
      const row = await worktreeRow();
      fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
      const shown = await screen.findByRole('alertdialog');
      const dialog = within(shown);
      await dialog.findByText(blockedDetail);
      expect(dialog.getByText('Lock reason')).toBeTruthy();
      const reason = dialog.getByText('<strong>External drive</strong>');
      expect(reason.tagName).toBe('BDI');
      expect(reason.querySelector('strong')).toBeNull();
      expectOnlyClose(shown);
      expect(fixture.discards).toHaveLength(0);
    },
  );

  test('an unreadable worktree shows the reason without promising a removal', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = {
      state: 'unreadable',
      detail: 'Git could not read this worktree’s branch.',
    };
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const shown = await screen.findByRole('alertdialog');
    const dialog = within(shown);
    await dialog.findByText('Git could not read this worktree’s branch.');
    expect(dialog.queryByText(/Station removes/)).toBeNull();
    expectOnlyClose(shown);
  });

  test.each([
    [present.head, 'Leave folder, discard branch'],
    [null, 'Leave folder and finish'],
  ] as const)(
    'leaving a folder sends the branch head shown (%s)',
    async (head, label) => {
      fixture.authority = AUTHORITY;
      fixture.worktree = kept;
      fixture.worktreeInspection = {
        state: 'folder-not-worktree',
        head,
        pathKind: 'folder',
        commitsNotOnBase: head !== null,
        baseBranch: 'main',
        leftByDiscard: false,
        turnRunning: false,
        branchCheckedOutElsewhere: false,
      };
      const row = await worktreeRow();
      fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
      const dialog = within(await screen.findByRole('alertdialog'));
      const button = await dialog.findByRole('button', { name: label });
      expect(
        dialog.getByText('/work/demo-worktrees/thread-1').getAttribute('dir'),
      ).toBe('ltr');
      fireEvent.click(button);
      await waitFor(() => expect(fixture.discards).toHaveLength(1));
      const { request } = fixture.discards[0] as {
        request: Record<string, unknown>;
      };
      expect(request.leaveFolder).toBe(true);
      expect(request.expectedHead).toBe(head ?? undefined);
      expect(request.acceptUncommittedLoss).toBeUndefined();
    },
  );

  test('Clear record sends only the empty-state choice', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = {
      state: 'missing',
      folderMissing: true,
      nothingLeftToDiscard: true,
      canClearRecord: true,
    };
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    fireEvent.click(
      await dialog.findByRole('button', { name: 'Clear record' }),
    );
    await waitFor(() => expect(fixture.discards).toHaveLength(1));
    expect(fixture.discards[0]).toMatchObject({
      request: { requestKey: expect.any(String), expectedAbsent: true },
    });
    expect(
      (fixture.discards[0] as { request: object }).request,
    ).not.toHaveProperty('expectedHead');
  });

  test.each([
    'branch',
    'branch-gone',
    'file',
    'other-branch',
    'detached',
    'bisect',
    'rebase',
    'running turn',
  ] as const)(
    'describes leaving the folder for %s before confirmation',
    async (outcome) => {
      fixture.authority = AUTHORITY;
      fixture.worktree = kept;
      const blocked =
        outcome === 'bisect'
          ? 'A bisect uses this branch. Finish or reset it, then discard again.'
          : outcome === 'rebase'
            ? 'A rebase uses this branch. Finish or abort it, then discard again.'
            : outcome === 'running turn'
              ? 'A turn is running here.'
              : undefined;
      fixture.worktreeInspection = {
        state: 'folder-not-worktree',
        head: outcome === 'branch-gone' ? null : present.head,
        commitsNotOnBase: false,
        baseBranch: 'main',
        pathKind: outcome === 'file' ? 'file-or-link' : 'folder',
        pathListed: outcome === 'other-branch' || outcome === 'detached',
        ...(outcome === 'other-branch' || outcome === 'detached'
          ? { checkout: outcome }
          : {}),
        leftByDiscard: false,
        turnRunning: outcome === 'running turn',
        branchCheckedOutElsewhere: false,
        blockedDetail: blocked,
      };
      const row = await worktreeRow();
      fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
      const dialog = await screen.findByRole('alertdialog', {
        name:
          outcome === 'branch-gone'
            ? 'Finish this discard?'
            : 'Discard this chat’s branch?',
        description:
          blocked ??
          (outcome === 'file'
            ? /Station.*leaves the file or link/
            : /Station.*leaves the folder/),
      });
      expect(document.activeElement).toBe(
        within(dialog).getByRole('button', {
          name: blocked ? 'Close' : 'Cancel',
        }),
      );
      if (outcome === 'branch-gone') {
        expect(
          within(dialog).getByText(/The branch is already gone/),
        ).toBeTruthy();
        expect(dialog.textContent).not.toContain('discard only the branch');
      }
      if (outcome === 'other-branch' || outcome === 'detached') {
        expect(
          within(dialog).getByText(
            outcome === 'other-branch'
              ? 'This chat’s folder is on another branch.'
              : 'This chat’s folder has no branch checked out.',
          ),
        ).toBeTruthy();
        expect(dialog.textContent).toContain('Git’s worktree record');
      } else {
        expect(dialog.textContent).not.toContain('Git’s worktree record');
      }
      if (blocked) {
        expect(dialog.textContent).not.toContain('Station removes');
        expect(dialog.textContent).not.toContain('Something else is at');
      }
      if (blocked) expectOnlyClose(dialog);
      else
        expect(
          within(dialog).getByRole('button', {
            name:
              outcome === 'branch-gone'
                ? 'Leave folder and finish'
                : 'Leave folder, discard branch',
          }),
        ).toHaveProperty('disabled', false);
    },
  );

  test('a worktree that is already gone, with no discard started, cannot be discarded', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = {
      state: 'missing',
      folderMissing: true,
      nothingLeftToDiscard: true,
    };
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(
      'The folder and its branch are already gone. There is nothing left to discard.',
    );
    expect(dialog.querySelector('.worktree-discard__losses')).toBeNull();
    expect(dialog.textContent).not.toContain('Discarding can remove commits');
    within(dialog).getByText('This worktree is already gone');
    expectOnlyClose(dialog);
  });

  // "Try again in a moment" hid the one thing a person could do. Git fails
  // a removal in three ways, so the server's own sentence is shown, and the
  // next try is a new request.
  test('a removal Git could not finish says what to check, and the next try is a new request', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = present;
    fixture.discardRefusal = new ChatHttpError(
      new StationHttpError(
        409,
        'Git could not finish removing this worktree. If the folder is still there, check that it is writable and close any programs using it.',
        {
          code: 'removal-failed',
          details: { kind: WORKTREE_DISCARD_REFUSAL_DETAIL },
        },
      ),
      true,
    );
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const dialog = await screen.findByRole('alertdialog');
    const discardButton = () =>
      within(dialog).getByRole('button', {
        name: 'Discard worktree and changes',
      });
    await within(dialog).findByText('Changes that are not committed');
    fireEvent.click(discardButton());
    await within(dialog).findByText(/check that it is writable/);
    // One instruction, not two: the fixed words stay out when the server spoke.
    expect(dialog.textContent).not.toContain('read-only or locked in Git');
    expect(dialog.textContent).not.toContain('Try again in a moment');
    expect(dialog.textContent).not.toContain('refused by the server');
    await waitFor(() =>
      expect(discardButton()).toHaveProperty('disabled', false),
    );
    fireEvent.click(discardButton());
    await waitFor(() => expect(fixture.discards).toHaveLength(2));
    const keys = (
      fixture.discards as { request: { requestKey: string } }[]
    ).map(({ request }) => request.requestKey);
    expect(keys[1]).not.toBe(keys[0]);
  });

  test.each([
    [
      'a verified already-settled reply',
      new ChatHttpError(409, 'Internal settlement wording', 'already-settled'),
    ],
    [
      'a verified unknown code',
      new ChatHttpError(409, 'Internal settlement wording', 'unknown-code'),
    ],
    [
      'an error with a discard code but no envelope',
      new StationHttpError(409, 'Internal settlement wording', {
        code: 'removal-failed',
        details: { kind: WORKTREE_DISCARD_REFUSAL_DETAIL },
      }),
    ],
  ] as const)('uses safe recovery copy for %s', async (_label, failure) => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = present;
    fixture.discardRefusal = failure;
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(
      await within(dialog).findByRole('button', {
        name: 'Discard worktree and changes',
      }),
    );
    await within(dialog).findByText('Try again in a moment.');
    expect(dialog.textContent).not.toContain('Internal settlement wording');
  });

  test('announces a changed worktree blocker once after a discard refusal', async () => {
    const detail =
      'Its branch is checked out in another folder. Switch that folder to another branch first.';
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = present;
    fixture.discardRefusal = new ChatHttpError(
      new StationHttpError(409, detail, {
        code: 'branch-checked-out-elsewhere',
        details: { kind: WORKTREE_DISCARD_REFUSAL_DETAIL },
      }),
      true,
    );
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const shown = await screen.findByRole('alertdialog');
    const dialog = within(shown);
    const discard = await dialog.findByRole('button', {
      name: 'Discard worktree and changes',
    });
    fixture.worktreeInspection = {
      ...present,
      branchCheckedOutElsewhere: true,
      blockedDetail: detail,
    };

    fireEvent.click(discard);

    expect((await dialog.findByRole('alert')).textContent).toBe(detail);
    await waitFor(() => {
      expectOnlyClose(shown);
      expect(dialog.getAllByText(detail)).toHaveLength(1);
    });
    // The button that had the focus is gone.
    expect(document.activeElement).toBe(
      dialog.getByRole('button', { name: 'Close' }),
    );
  });

  test.each([false, true])(
    'the header menu omits the discarded folder path (phone: %s)',
    async (phone) => {
      if (phone) stubPhone();
      fixture.authority = AUTHORITY;
      fixture.worktree = kept;
      fixture.cwd = kept.worktree.path;
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      renderDock(client);
      const menuButton = await screen.findByRole('button', {
        name: phone ? 'Chat actions' : /^More dock actions/,
      });
      fireEvent.click(menuButton);
      await screen.findByRole('menuitem', { name: 'Copy folder path' });
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: 'Escape',
      });

      fixture.worktree = {
        ...kept,
        settlement: { state: 'settled', outcome: 'discarded', evidence: {} },
      };
      await act(async () => {
        await client.invalidateQueries({ queryKey: ['session-worktree'] });
      });
      fireEvent.click(menuButton);
      await screen.findByRole('menuitem', { name: 'Copy chat ID' });
      expect(
        screen.queryByRole('menuitem', { name: 'Copy folder path' }),
      ).toBeNull();
      client.clear();
    },
  );

  test('a running turn blocks the discard and says why', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = {
      ...present,
      turnRunning: true,
      blockedDetail: 'A turn is running here. Wait for it to finish.',
    };
    const row = await worktreeRow();
    fireEvent.click(row.getByRole('button', { name: 'Discard worktree' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(
      'A turn is running here. Wait for it to finish.',
    );
    expectOnlyClose(dialog);
    expect(fixture.discards).toHaveLength(0);
  });
});

describe('on a phone', () => {
  beforeEach(() => {
    stubPhone();
  });

  async function openFromActions() {
    const actions = await screen.findByRole('button', { name: 'Chat actions' });
    fireEvent.click(actions);
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Details — Working' }),
    );
    return actions;
  }

  test('never shows the card inline, whatever the width, and adds no third control to the bar', async () => {
    fixture.surfaceWidth = 1200;
    renderDock();
    await screen.findByRole('button', { name: 'Chat actions' });
    expect(card()).toBeNull();
    expect(chip()).toBeNull();
  });

  test('the actions sheet row opens a bottom sheet; closing it returns to ⋯', async () => {
    renderDock();
    const actions = await openFromActions();
    const { dialog } = await sheetWithBranch();
    expect(
      dialog.closest('.responsive-surface-overlay')?.hasAttribute('data-sheet'),
    ).toBe(true);
    // The branch is a labelled row here, not a bare line in the actions sheet.
    await waitFor(() => expect(dialog.textContent).toContain('Branch'));
    expect(dialog.textContent).toContain('feature/parser');
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(actions));
  });

  test('a row in the sheet closes it before opening its surface', async () => {
    renderDock();
    await openFromActions();
    const { control: branch } = await sheetWithBranch();
    fireEvent.click(branch);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull(),
    );
    expect(
      await screen.findByRole('dialog', { name: 'Active work files' }),
    ).not.toBeNull();
  });
});

/** A chat bound to another Station, read here through a relay. */
const RELAY_BINDING: Partial<ChatSession> = {
  stationBinding: {
    version: 1,
    environmentId: 'peer',
    stationName: 'Peer Station',
    affinity: {
      kind: 'peer',
      sourceEnvironmentId: 'host',
      sourceConnectionId: 'host-route',
      principalNamespace: 'peer-principal',
    },
  },
} as Partial<ChatSession>;
const REPLAY: Partial<ChatSession> = {
  replay: { sourceThreadId: 'thread-1', tapeEventCount: 1 },
} as Partial<ChatSession>;

/** A chat of this Station this window may read but not change. */
const readOnly: ChatSession['conversationOpenState'] = {
  status: 'resolved',
  conversation: {
    id: 'conversation-1',
    source: 'runtime',
    agentSlug: SESSION.agentSlug,
    title: 'Fix the parser',
    createdAt: '2026-12-20T12:00:00Z',
    updatedAt: '2026-12-20T12:00:00Z',
    messageCount: 0,
    mutable: false,
    answerability: { answerable: true },
  },
  currentSessionId: 'thread-1',
  transcript: { available: true, owner: 'runtime', messageCount: 0 },
  canContinue: false,
  answerability: { answerable: true },
  recoveryActions: [],
};

describe('This chat in the command palette', () => {
  test.each<[string, Partial<ChatSession>, boolean]>([
    ['writable host', {}, true],
    ['read-only host', { conversationOpenState: readOnly }, false],
    [
      'relay',
      {
        stationBinding: {
          version: 1,
          environmentId: 'peer',
          stationName: 'Peer Station',
          affinity: {
            kind: 'peer',
            sourceEnvironmentId: 'host',
            sourceConnectionId: 'host-route',
            principalNamespace: 'peer-principal',
          },
        },
      },
      false,
    ],
    [
      'replay',
      { replay: { sourceThreadId: 'thread-1', tapeEventCount: 1 } },
      false,
    ],
  ])(
    'publishes only the visible Rename action for a %s',
    async (_label, session, writable) => {
      fixture.chatWorkspace = true;
      fixture.authority = AUTHORITY;
      fixture.session = { ...SESSION, ...session };
      renderDock(undefined, { withPalette: true });
      const more = await screen.findByRole('button', {
        name: /^More$/,
      });
      fireEvent.click(more);
      const menu = screen.getByRole('menu', { name: 'More' });
      expect(
        Boolean(within(menu).queryByRole('menuitem', { name: /^Rename$/ })),
      ).toBe(writable);
      fireEvent.keyDown(menu, { key: 'Escape' });
      await waitFor(() =>
        expect(screen.queryByRole('menu', { name: 'More' })).toBeNull(),
      );
      act(() => window.dispatchEvent(new CustomEvent('open-command-palette')));
      const { dialog: palette, control: search } = await findDialogWithControl(
        'Search this Station',
        'combobox',
        'Search',
      );
      expect(search.getAttribute('aria-activedescendant')).toBe(
        within(palette).getAllByRole('option')[0].id,
      );
      const details = await within(palette).findByRole('option', {
        name: /^Details/,
      });
      expect(details.closest('ul')?.parentElement?.textContent).toContain(
        'This chat',
      );
      if (!writable)
        expect(
          within(palette).queryByRole('option', {
            name: /^New chat from latest answer/,
          }),
        ).toBeNull();
      // An empty query lists only the group's leading rows; Rename is found
      // by searching, inside This chat rather than another group's Rename.
      fireEvent.change(search, { target: { value: 'Rename' } });
      // The search has applied once Details, which it does not match, leaves.
      await waitFor(() =>
        expect(
          within(palette).queryByRole('option', { name: /^Details/ }),
        ).toBeNull(),
      );
      // Chromium separates the highlighted text and its context, jsdom joins them.
      const rename = { name: /^Rename\s*This chat$/ };
      if (writable) {
        const option = within(palette).getByRole('option', rename);
        expect(search.getAttribute('aria-activedescendant')).toBe(option.id);
      } else {
        expect(within(palette).queryByRole('option', rename)).toBeNull();
      }
    },
  );

  test('closes a previously visible command after the captured authority expires', async () => {
    let current = true;
    fixture.chatWorkspace = true;
    fixture.authority = { ...AUTHORITY, isCurrent: () => current };
    renderDock(undefined, { withPalette: true });
    act(() => window.dispatchEvent(new CustomEvent('open-command-palette')));
    const { dialog: palette } = await findDialogWithControl(
      'Search this Station',
      'combobox',
      'Search',
    );
    const details = await within(palette).findByRole('option', {
      name: /^Details/,
    });
    current = false;
    fireEvent.click(details);
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Search this Station' }),
      ).toBeNull(),
    );
    expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull();
  });
});

describe('Chat workspace owns only what it adds', () => {
  const transcript = () => screen.getByTestId('transcript');
  const openDockMore = async () => {
    fireEvent.click(
      await screen.findByRole('button', { name: /^More dock actions/ }),
    );
    return screen.getByRole('menu', { name: 'More dock actions' });
  };

  test.each([
    [false, 'absent'],
    [true, 'provided'],
  ])(
    'Chat workspace %s: the answer menus, Basis chip and context ring see the Details intent %s',
    async (workspace, intent) => {
      fixture.chatWorkspace = workspace;
      fixture.authority = AUTHORITY;
      renderDock();
      await waitFor(() =>
        expect(transcript().getAttribute('data-details-intent')).toBe(intent),
      );
    },
  );

  test.each([false, true])(
    // Details is everyone's home for the chat's inventory (main's reader is
    // retired in every layout), so Work reads it either way, and one Setup
    // serves everyone (owner, 2026-12-22); the composer's local commands
    // come only with the preview.
    'Chat workspace %s: the composer’s local commands come only with it; Setup and Work’s inventory read are everyone’s',
    async (workspace) => {
      fixture.chatWorkspace = workspace;
      fixture.authority = AUTHORITY;
      await renderDetailsDock();
      const details = screen.getByRole('dialog', { name: 'Details' });
      const workReads = () =>
        fixture.inventoryReads.some((read) => read.work && read.enabled);
      await waitFor(() => expect(workReads()).toBe(true));
      expect(Boolean(fixture.chatInputOptions?.chatDetailsCommands)).toBe(
        workspace,
      );
      // One Setup either way: its rows name the model the chat runs on.
      const setup = within(details).getByRole('region', { name: 'Setup' });
      expect(await within(setup).findByText('Model')).toBeTruthy();
    },
  );

  // A sheet row closes the sheet before opening its surface; Setup's
  // buttons follow the same rule, so focus never lands behind the sheet.
  test('with the workspace preview, Setup’s Change model closes the Details sheet before opening the model picker', async () => {
    fixture.chatWorkspace = true;
    fixture.authority = AUTHORITY;
    await renderDetailsDock();
    const details = screen.getByRole('dialog', { name: 'Details' });
    fireEvent.click(
      await within(details).findByRole('button', { name: 'Change model' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull(),
    );
    expect(fixture.openModelForExecution).toHaveBeenCalledOnce();
  });

  test('without Chat workspace the More menu keeps Summarize and Event replay', async () => {
    fixture.authority = AUTHORITY;
    deviceSettingsStore.set('developerToolsEnabled', true);
    renderDock();
    const menu = await openDockMore();
    within(menu).getByRole('menuitem', { name: 'Summarize chat' });
    within(menu).getByRole('menuitem', { name: 'Event replay' });
  });

  test('without Chat workspace a chat this window cannot change has no Summarize row', async () => {
    fixture.authority = AUTHORITY;
    fixture.session = { ...SESSION, conversationOpenState: readOnly };
    renderDock();
    const menu = await openDockMore();
    expect(
      within(menu).queryByRole('menuitem', { name: 'Summarize chat' }),
    ).toBeNull();
  });

  test('without Chat workspace the phone sheet keeps Summarize and Event replay', async () => {
    stubPhone();
    fixture.authority = AUTHORITY;
    deviceSettingsStore.set('developerToolsEnabled', true);
    renderDock();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Chat actions' }),
    );
    await screen.findByRole('menuitem', { name: 'Summarize chat' });
    screen.getByRole('menuitem', { name: 'Event replay' });
  });

  // The row is the composer's Switch agent moved to the chat menu: it is held
  // for the same reasons, failing closed while the queue can't be read.
  test.each([
    [
      'a queued follow-up',
      ['and then run the tests'],
      { status: 'ready', turns: [] },
      'Send or discard queued messages first.',
    ],
    [
      'an unreadable queue',
      [],
      undefined,
      'Queued message state is unavailable. Try again.',
    ],
    ['nothing queued', [], { status: 'ready', turns: [] }, undefined],
  ] as const)(
    'with the workspace preview and %s, the chat menu’s Switch agent is held for the handoff’s reason or opens the Switch agent dialog, never the model picker',
    async (_label, queuedMessages, outboundQueue, held) => {
      fixture.chatWorkspace = true;
      fixture.authority = { ...AUTHORITY, draftRecoveryKey: 'test-host' };
      fixture.session = { ...SESSION, queuedMessages: [...queuedMessages] };
      fixture.outboundQueue = outboundQueue && { ...outboundQueue, turns: [] };
      fixture.derivedSessions = [fixture.session];
      renderDock(undefined, { verified: true });
      fireEvent.click(await screen.findByRole('button', { name: /^More$/ }));
      const row = within(screen.getByRole('menu', { name: 'More' })).getByRole(
        'menuitem',
        { name: /^Switch agent/ },
      );
      fireEvent.click(row);
      expect(fixture.openModelForExecution).not.toHaveBeenCalled();
      if (held) {
        expect(row.getAttribute('aria-disabled')).toBe('true');
        expect(row.textContent).toContain(held);
        expect(
          screen.queryByRole('dialog', { name: /Switch agent/ }),
        ).toBeNull();
      } else {
        // The boundary dialogs load as their own chunk.
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        expect(
          await screen.findByRole('dialog', { name: /Switch agent/ }),
        ).toBeTruthy();
      }
    },
  );

  test.each([
    [
      'a replay',
      { replay: { sourceThreadId: 'thread-1', tapeEventCount: 1 } },
      'A replay can’t start fresh context.',
    ],
  ])(
    '/fresh in %s is refused out loud, not a silent clear',
    async (_label, session, reason) => {
      fixture.chatWorkspace = true;
      fixture.authority = AUTHORITY;
      fixture.session = { ...SESSION, ...session };
      renderDock();
      await waitFor(() =>
        expect(fixture.chatInputOptions?.chatDetailsCommands).toBeDefined(),
      );
      const commands = fixture.chatInputOptions!.chatDetailsCommands!;
      expect(commands.canStartFresh).toBe(false);
      let outcome: string | false = false;
      act(() => {
        outcome = commands.run('/fresh');
      });
      expect(outcome).toBe('refused');
      expect(fixture.showToast).toHaveBeenCalledWith(reason, {
        tone: 'error',
      });
    },
  );
});

describe('the dock wires Work and This chat from the rendered menu', () => {
  test.each<[string, Partial<ChatSession>, boolean]>([
    ['writable host', {}, true],
    // Reading needs only this Station's own record, not the right to write.
    ['read-only host', { conversationOpenState: readOnly }, true],
    ['relay', RELAY_BINDING, false],
    ['replay', REPLAY, false],
  ])(
    'a %s chat’s Details Work reads host inventory only for this Station’s own recorded chat, never a relay or a replay',
    async (_label, session, reads) => {
      fixture.chatWorkspace = true;
      fixture.authority = AUTHORITY;
      fixture.session = { ...SESSION, ...session };
      await renderDetailsDock();
      const details = screen.getByRole('dialog', { name: 'Details' });
      await within(details).findByRole('heading', { name: 'Work' });
      await waitFor(() =>
        expect(fixture.inventoryReads.length).toBeGreaterThan(0),
      );
      expect(fixture.inventoryReads.some((read) => read.enabled)).toBe(reads);
    },
  );

  // O-SQ3: the palette's This chat rows are the rows the chat menu renders,
  // plus palette-only rows; nothing the menu filtered out.
  test.each<[string, Partial<ChatSession>]>([
    ['writable host', {}],
    ['read-only host', { conversationOpenState: readOnly }],
    ['relay', RELAY_BINDING],
    ['replay', REPLAY],
  ])(
    'a %s chat publishes exactly the chat menu’s rows',
    async (_label, session) => {
      fixture.chatWorkspace = true;
      fixture.authority = AUTHORITY;
      fixture.session = { ...SESSION, ...session };
      deviceSettingsStore.set('developerToolsEnabled', true);
      renderDock();
      fireEvent.click(await screen.findByRole('button', { name: /^More$/ }));
      const menu = screen.getByRole('menu', { name: 'More' });
      await vi.dynamicImportSettled();
      // A switch (a panel beside the chat) is the menu's own; the palette
      // runs commands, so it lists none.
      const rendered = Array.from(menu.querySelectorAll('[role^="menuitem"]'))
        .filter((row) => !row.querySelector('.action-overflow__switch'))
        .map((row) => {
          const copy = row.cloneNode(true) as Element;
          for (const hidden of copy.querySelectorAll('[aria-hidden="true"]'))
            hidden.remove();
          return (
            row.getAttribute('aria-label') ??
            copy.textContent ??
            ''
          ).trim();
        });
      const published = (readThisChatCommands()?.rows ?? []).filter(
        (row) => (row as { surface?: string }).surface !== 'palette',
      );
      expect(published.map((row) => row.label).sort()).toEqual(rendered.sort());
    },
  );
});

describe('the Details gear and the lists it opens', () => {
  const PR = {
    provider: 'github',
    host: 'github.com',
    repository: { owner: 'acme', name: 'parser' },
    ref: '42',
    source: 'explicit',
    observedAt: new Date().toISOString(),
    status: {
      state: 'current',
      title: 'Parser fix',
      pullRequestState: 'OPEN',
    },
  };

  async function openDetails(workspace: boolean) {
    if (workspace) {
      fireEvent.click(await screen.findByRole('button', { name: /^More$/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
    } else {
      fireEvent.click(
        await screen.findByRole('button', { name: 'Open chat details' }),
      );
    }
    return screen.findByRole('dialog', { name: 'Details' });
  }

  test('with no chat in the dock the header draws no Details gear', async () => {
    fixture.session = null;
    renderDock();
    await screen.findByRole('button', { name: /^More dock actions/ });
    expect(
      screen.queryByRole('button', { name: 'Open chat details' }),
    ).toBeNull();
  });

  test.each(['Escape', 'Close details'])(
    'the gear opens folded Details and regains focus after %s',
    async (dismiss) => {
      fixture.authority = AUTHORITY;
      deviceSettingsStore.reset('chatDetailsCollapsed');
      renderDock();
      const gear = await screen.findByRole('button', {
        name: 'Open chat details',
      });
      gear.focus();
      fireEvent.click(gear);
      const { dialog } = await findDialogWithControl(
        'Details',
        'button',
        'Setup',
      );
      for (const name of ['Setup', 'Usage', 'Work']) {
        expect(
          within(dialog)
            .getByRole('button', { name })
            .getAttribute('aria-expanded'),
        ).toBe('false');
      }
      const close = within(dialog).getByRole('button', {
        name: 'Close details',
      });
      close.focus();
      expect(document.activeElement).toBe(close);
      if (dismiss === 'Escape') fireEvent.keyDown(close, { key: 'Escape' });
      else fireEvent.click(close);
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull(),
      );
      await waitFor(() => expect(document.activeElement).toBe(gear));
    },
  );

  test.each([false, true])(
    'Chat workspace %s: a linked pull request is listed once in Details',
    async (workspace) => {
      fixture.chatWorkspace = workspace;
      fixture.authority = AUTHORITY;
      fixture.pullRequests = [PR];
      renderDock();
      const sheet = await openDetails(workspace);
      // The pull request is Work's; Details opens with Work folded.
      await unfoldDetails(['Work']);
      await within(sheet).findAllByText(/Parser fix/);
      // Both lists have had their read: the shared links query has settled.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(sheet.textContent?.match(/Parser fix/g)).toHaveLength(1);
    },
  );
});

/**
 * #6067: what Station tools the chat has, as its Session summary recorded
 * them, in Details' Setup on a computer and in the phone's sheet.
 */
describe('the chat’s Station tools', () => {
  const DELIVERED = {
    tools: ['list_conversations', 'read_conversation', 'delegate_task'],
    route: 'session-key',
  };
  const withStationTools = (stationTools: unknown) => {
    fixture.stationToolsPreview = true;
    fixture.orchestrationSession = {
      threadId: 'thread-1',
      provider: 'codex',
      stationTools,
    };
  };
  const stationRow = (root: ParentNode = document) =>
    root.querySelector<HTMLElement>('[data-station-tools]');

  test('a chat with them shows the count, lists them on expand and links to the Agent', async () => {
    withStationTools(DELIVERED);
    await renderDetailsDock(undefined, ['Setup']);
    await waitFor(() => expect(stationRow(card() ?? document)).not.toBeNull());
    const row = stationRow(card()!)!;
    const toggle = within(row).getByRole('button', { name: '3 tools' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const list = document.getElementById(
      toggle.getAttribute('aria-controls')!,
    )!;
    expect(list.hidden).toBe(true);
    fireEvent.click(toggle);
    expect(list.hidden).toBe(false);
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(DELIVERED.tools);
    expect(list.textContent).toContain('Codex');
    fireEvent.click(within(row).getByRole('button', { name: 'Agent’s tools' }));
    expect(window.location.pathname).toBe('/agents/codex/tools');
  });

  test('a chat without them says so and why', async () => {
    withStationTools({ tools: [], reason: 'agent-started' });
    await renderDetailsDock(undefined, ['Setup']);
    await waitFor(() => expect(stationRow(card() ?? document)).not.toBeNull());
    const row = stationRow(card()!)!;
    expect(row.textContent).toContain('Not in this chat');
    expect(row.textContent).toContain('Another agent started this chat.');
    // Where it can be changed is the Agent, so the link stays.
    within(row).getByRole('button', { name: 'Agent’s tools' });
    expect(within(row).queryAllByRole('listitem')).toHaveLength(0);
  });

  test('with the preview off nothing new shows, whatever the Session recorded', async () => {
    withStationTools(DELIVERED);
    fixture.stationToolsPreview = false;
    await renderDetailsDock(undefined, ['Setup']);
    // Setup has drawn its rows: the model it runs on is among them.
    await waitFor(() => expect(card()!.textContent).toContain('Change model'));
    expect(stationRow(card()!)).toBeNull();
    expect(card()!.textContent).not.toContain('Station tools');
  });

  test('a chat another Station holds offers no link to an Agent here', async () => {
    withStationTools(DELIVERED);
    fixture.session = {
      ...SESSION,
      stationBindingInvalid: true,
    } as unknown as ChatSession;
    await renderDetailsDock(undefined, ['Setup']);
    await waitFor(() => expect(stationRow(card() ?? document)).not.toBeNull());
    expect(
      within(stationRow(card()!)!).queryByRole('button', {
        name: 'Agent’s tools',
      }),
    ).toBeNull();
  });

  describe('on a phone', () => {
    beforeEach(() => {
      stubPhone();
    });

    test.each([
      [DELIVERED, '3 tools'],
      [{ tools: [], reason: 'removed' }, 'Removed from this agent.'],
    ])('the sheet carries the same row (%#)', async (stationTools, text) => {
      withStationTools(stationTools);
      renderDock();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Chat actions' }),
      );
      fireEvent.click(
        await screen.findByRole('menuitem', { name: 'Details — Working' }),
      );
      const { dialog } = await findDialogWithControl(
        'Details',
        'button',
        'Setup',
      );
      await unfoldDetails(['Setup']);
      await waitFor(() => expect(stationRow(dialog)).not.toBeNull());
      const row = stationRow(dialog);
      expect(row!.textContent).toContain(text);
      fireEvent.click(
        within(row!).getByRole('button', { name: 'Agent’s tools' }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull(),
      );
      expect(window.location.pathname).toBe('/agents/codex/tools');
    });
  });
});
