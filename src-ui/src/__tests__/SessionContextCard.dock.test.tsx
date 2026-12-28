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
import {
  closeSessionInventoryOccurrence,
  openSessionInventoryOccurrence,
} from '../components/chat-dock/sessionInventoryOccurrence';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import {
  getCustomAppearanceSnapshot,
  publishPresentation,
} from '../lib/custom-appearance/presentation';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { ChatSession } from '../types';
import type { HomeWorkItem } from '../views/home/home-view-model';

const fixture = vi.hoisted(() => ({
  session: null as unknown,
  git: undefined as unknown,
  inbox: [] as unknown[],
  backgroundRunning: 0,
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
  // #6067: the Station tools in chats preview, and the chat's Session
  // summary as Station returns it.
  stationToolsPreview: false,
  orchestrationSession: null as unknown,
}));

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'test', name: 'Test Station' },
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
  ObservedDiffPanel: ({ diff }: { diff: string }) => <pre>{diff}</pre>,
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
  useChatBackgroundTasksRunningCount: () => fixture.backgroundRunning,
}));

vi.mock('../hooks/useChatDockActions', () => ({
  useChatDockActions: () => ({}),
}));

const openSavedChat = vi.hoisted(() => vi.fn(async () => true));
vi.mock(
  '../components/chat-dock/conversationOpenController',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../components/chat-dock/conversationOpenController')
    >()),
    openConversationForDock: openSavedChat,
  }),
);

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

vi.mock('../hooks/useDerivedSessions', () => ({
  useDerivedSessions: () => [],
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

vi.mock('../hooks/orchestration/ensureOrchestrationEventStream', () => ({
  ensureOrchestrationEventStream: () => {},
}));

vi.mock('../components/chat-dock/useChatDockViewModel', () => ({
  useChatDockViewModel: () => ({
    activeSession: fixture.session,
    activeChatAgent: undefined,
    activeChatModelLabel: undefined,
    activeSessionForHook: null,
    activeOrchestrationSession: fixture.orchestrationSession,
    activeOrchestrationSessionRead: 'present',
    gitStatus: fixture.git,
    sessionProjectName: 'Demo project',
    sessionDisplayCwd: fixture.cwd,
    sessionCwdManaged: fixture.cwdManaged,
    sessionCodingLayout: undefined,
    dockProjectSlug: undefined,
    mobileProjectName: undefined,
    availableModels: [],
    modelSupportsAttachments: false,
    fileAttachmentsSupported: false,
  }),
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
vi.mock('../components/chat-dock/ChatDockContentArea', () => ({
  ChatDockContentArea: () => (
    <div className="chat-dock__content-area" data-testid="transcript" />
  ),
}));
vi.mock('../components/conversation-stats/ConversationStats', () => ({
  ContextPercentage: () => null,
}));

// The inventory's lazily loaded entry, reduced to the one decision under test:
// which presentation the REAL resolver picks from the props the dock's host
// handed it. The chunk itself is another lane's surface.
vi.mock('../components/chat-dock/SessionInventoryEntryPoint', async () => {
  const { resolveSessionInventoryCompactHost } = await import(
    '../components/chat-dock/sessionInventoryCompactHost'
  );
  return {
    SessionInventoryEntryPoint: (props: {
      isMobile: boolean;
      dockMode: 'bottom' | 'right';
      fullscreen: boolean;
    }) => (
      <div
        data-testid="inventory-entry"
        data-host={resolveSessionInventoryCompactHost(props)}
      />
    ),
  };
});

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

// The card's module stands as itself unless a test holds its chunk back.
vi.mock(
  '../components/chat-dock/SessionContextCard',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../components/chat-dock/SessionContextCard')
      >();
    const never = new Promise<never>(() => {});
    return {
      ...actual,
      SessionContextCard: (
        props: Parameters<typeof actual.SessionContextCard>[0],
      ) => {
        if (fixture.cardChunk === 'loading') throw never;
        if (fixture.cardChunk === 'failed') throw new Error('chunk failed');
        return <actual.SessionContextCard {...props} />;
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

/** Resize the conversation surface the way a dock resize does. */
async function resizeSurface(width: number) {
  fixture.surfaceWidth = width;
  await act(async () => {
    for (const callback of [...surfaceObservers]) callback();
  });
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
  fixture.inbox = [inboxRow({})];
  fixture.backgroundRunning = 2;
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
  fixture.stationToolsPreview = false;
  fixture.orchestrationSession = null;
  // The one layout fact the fit reads: the transcript column's width. The
  // surface is the dock body less the card's column while the card shows;
  // the column is the surface less anything beside the transcript in it.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const rect = realRect.call(this);
    const surface = fixture.surfaceWidth - (card() ? 280 : 0);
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
) {
  render(
    <QueryClientProvider client={client}>
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          <DockedChat />
        </NavigationProvider>
      </KeyboardShortcutsProvider>
    </QueryClientProvider>,
  );
  expect(
    document.querySelector('.chat-dock__conversation-surface'),
  ).not.toBeNull();
}

const card = () =>
  document.querySelector<HTMLElement>('aside.session-context-card');
const branchBadge = () => document.querySelector('.git-tooltip-anchor');
/**
 * The background-task count on the More trigger: a number badge, or — while
 * the inbox toggle beside it wears the working count — a dot, so the bar
 * never shows two numbers side by side. Either way the trigger names it.
 */
const moreBadge = () =>
  document.querySelector(
    '.chat-dock__more .chat-dock__more-badge, .chat-dock__more .action-overflow__status-dot',
  );
const expectMoreCarriesRunning = (count: number) => {
  expect(moreBadge()).not.toBeNull();
  expect(
    screen.getByRole('button', {
      name: new RegExp(
        `^More dock actions — .*${count} background tasks running`,
      ),
    }),
  ).toBeTruthy();
};
// The header no longer repeats the chat's branch or project at all: the card
// (or, folded, the chip's sheet) is where they live. Kept as a probe so the
// tests below fail if either comes back to the bar.
const mismatchLabel = () =>
  document.querySelector('.chat-dock__project-session-name');
const chip = () => screen.queryByRole('button', { name: /^This chat/ });

describe('session context card visibility follows the dock body width', () => {
  test('one landscape spans the reader and the inline details card', async () => {
    fixture.surfaceWidth = 1200;
    const previous = getCustomAppearanceSnapshot();
    try {
      publishPresentation({
        ...previous,
        active: {
          version: 1,
          name: 'Valley',
          css: '',
          palette: {},
          visual: { landscape: 0.65 },
        },
      });
      renderDock();
      await waitFor(() => expect(card()).not.toBeNull());
      const row = card()!.parentElement!;
      expect(row.classList.contains('chat-dock__workspace')).toBe(true);
      await waitFor(() =>
        expect(
          row.querySelector(':scope > .workspace-landscape'),
        ).not.toBeNull(),
      );
      expect(row.querySelectorAll('.workspace-landscape')).toHaveLength(1);
      act(() => publishPresentation(previous));
      expect(row.querySelector('.workspace-landscape')).toBeNull();
    } finally {
      act(() => publishPresentation(previous));
    }
  });

  test('a wide dock shows the card and hides the header items it repeats', async () => {
    fixture.surfaceWidth = 1200;
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    expect(branchBadge()).toBeNull();
    expect(moreBadge()).toBeNull();
    expect(mismatchLabel()).toBeNull();
    expect(chip()).toBeNull();
    const aside = card()!;
    expect(aside.textContent).toContain('feature/parser');
    expect(aside.textContent).toContain('2 changed files');
    expect(aside.textContent).toContain('Background tasks — 2 running');
    expect(aside.textContent).toContain('1 pending message');
    expect(aside.textContent).toContain('Demo project');
  });

  test('the card counts what the pending list lists: this window’s follow-ups, its outbox and what Station holds', async () => {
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
    renderDock(client);
    await waitFor(() => expect(card()).not.toBeNull());
    // 1 local + 2 Station-held + 1 outbox: the list's "4 pending".
    expect(card()!.textContent).toContain('4 pending messages');
  });

  test('a narrow dock folds the card behind a chip; the bar keeps only the running count', async () => {
    // 919px: one short of the 640px transcript floor plus the 280px card.
    fixture.surfaceWidth = 919;
    renderDock();
    await waitFor(() => expect(chip()).not.toBeNull());
    expect(card()).toBeNull();
    // The branch is the chip's sheet's, not a header badge.
    expect(branchBadge()).toBeNull();
    expect(mismatchLabel()).toBeNull();
    expectMoreCarriesRunning(2);
  });

  test.each([
    ['still loading', 'loading'],
    ['failed to load', 'failed'],
  ] as const)(
    'while the card chunk is %s the More trigger keeps the running count',
    async (_, state) => {
      fixture.cardChunk = state;
      fixture.surfaceWidth = 1200;
      renderDock();
      if (state === 'failed')
        await screen.findByText("Couldn't load this part of Station.");
      else
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
        });
      expect(card()).toBeNull();
      expectMoreCarriesRunning(2);
      expect(branchBadge()).toBeNull();
    },
  );

  test('a card that unmounts stops counting as present, so a regrow with its chunk held back keeps the running count', async () => {
    fixture.surfaceWidth = 1200;
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    expect(moreBadge()).toBeNull();
    // Shrink: the card folds away (and unmounts).
    await resizeSurface(600);
    await waitFor(() => expect(card()).toBeNull());
    expectMoreCarriesRunning(2);
    // Grow again while the card's chunk is held back: the card is wanted but
    // not on screen, so the header must still carry the facts.
    fixture.cardChunk = 'loading';
    await resizeSurface(1200);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(chip()).toBeNull();
    expect(card()).toBeNull();
    expectMoreCarriesRunning(2);
  });

  test('the threshold is the transcript floor plus the card column', async () => {
    fixture.surfaceWidth = 920;
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
  });

  test('#3882: a column opening beside the transcript (Chat inventory) folds the card though the surface keeps its width', async () => {
    fixture.surfaceWidth = 1200;
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    // The inventory aside takes 352px beside the transcript: 1200px less it
    // is 848px, less than the 920px the transcript floor and the card need
    // together, though the surface itself is unchanged.
    fixture.besideTranscript = 352;
    await resizeSurface(1200);
    await waitFor(() => expect(card()).toBeNull());
    expect(chip()).not.toBeNull();
    // The branch is the chip's sheet's, not a header badge.
    expect(branchBadge()).toBeNull();
    // Closing it gives the room back.
    fixture.besideTranscript = 0;
    await resizeSurface(1200);
    await waitFor(() => expect(card()).not.toBeNull());
    expect(chip()).toBeNull();
  });
});

describe('the Activity row speaks the status ladder', () => {
  test.each([
    ['Running', 'Working'],
    ['Needs attention', 'Needs you'],
    ['Failed', 'Failed'],
    ['Completed', 'Idle'],
  ] as const)('%s reads %s', async (lifecycleLabel, word) => {
    fixture.inbox = [inboxRow({ lifecycleLabel })];
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    const status = card()!.querySelector('.session-context-card__status');
    expect(status?.textContent).toBe(word);
  });

  test('the folded chip carries the same ladder word', async () => {
    fixture.surfaceWidth = 600;
    fixture.inbox = [inboxRow({ lifecycleLabel: 'Needs attention' })];
    renderDock();
    await waitFor(() => expect(chip()).not.toBeNull());
    expect(chip()!.textContent).toBe('Needs you');
  });

  test('with no inbox row yet the card names no state', async () => {
    fixture.inbox = [];
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    expect(card()!.querySelector('.session-context-card__status')).toBeNull();
  });
});

describe('each row opens the existing surface', () => {
  test('Branch opens the Active work changed files panel', async () => {
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    fireEvent.click(
      screen.getByRole('button', {
        name: /^Branch feature\/parser\s*2 changed files/,
      }),
    );
    expect(
      await screen.findByRole('complementary', { name: 'Active work files' }),
    ).not.toBeNull();
  });

  test('Activity opens Background tasks', async () => {
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    showSurfaceStub.mockClear();
    fireEvent.click(
      screen.getByRole('button', { name: /Background tasks — 2 running/ }),
    );
    // A desktop dock places the Agents pane (#2050) rather than the sheet.
    expect(showSurfaceStub).toHaveBeenCalledWith('workspace-agents');
  });

  test('From opens the chat that started this one in the dock, not a page', async () => {
    fixture.orchestrationSession = {
      threadId: 'thread-1',
      provider: 'codex',
      inputOrigin: {
        kind: 'delegation',
        taskId: 'thread-1',
        askingChat: { conversationId: 'lead', title: 'Plan the release' },
      },
    };
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    const before = navigationStore.getSnapshot().pathname;
    // It looks like the same link as in the Chats page's Details.
    expect(screen.getByText('Plan the release').className).toBe('inline-link');
    fireEvent.click(
      screen.getByRole('button', { name: /^From Plan the release/ }),
    );
    await waitFor(() =>
      expect(openSavedChat).toHaveBeenCalledWith(
        { id: 'lead', title: 'Plan the release' },
        expect.anything(),
      ),
    );
    // Without the Chats page preview, `/chats/…` is not a page.
    expect(navigationStore.getSnapshot().pathname).toBe(before);
  });

  test('From stays a plain note when the asking chat is not this reader’s', async () => {
    fixture.orchestrationSession = {
      threadId: 'thread-1',
      provider: 'codex',
      inputOrigin: { kind: 'delegation', taskId: 'thread-1' },
    };
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    expect(card()!.textContent).toContain('Driven from a delegated task');
    expect(screen.queryByRole('button', { name: /^From / })).toBeNull();
  });

  test('Workspace opens the session project', async () => {
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    fireEvent.click(
      screen.getByRole('button', { name: /^Workspace Demo project/ }),
    );
    await waitFor(() =>
      expect(navigationStore.getSnapshot().pathname).toMatch(/demo/),
    );
  });
});

describe('the card and its chip trade places without a snap', () => {
  test('a folding card plays its exit while the chip enters, then leaves the tree', async () => {
    fixture.realExit = true;
    fixture.surfaceWidth = 1200;
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    expect(card()!.classList.contains('session-context-card--exiting')).toBe(
      false,
    );

    await resizeSurface(600);
    // Still mounted, leaving: inert and out of the accessibility tree.
    expect(card()?.classList.contains('session-context-card--exiting')).toBe(
      true,
    );
    expect(card()!.getAttribute('aria-hidden')).toBe('true');
    expect(chip()).not.toBeNull();
    // Gone once its exit has played.
    await waitFor(() => expect(card()).toBeNull());
  });

  test('the chip fades and transfers focus to the card’s Chat inventory button', async () => {
    fixture.realExit = true;
    fixture.surfaceWidth = 600;
    fixture.authority = AUTHORITY;
    renderDock();
    await waitFor(() => expect(chip()).not.toBeNull());
    chip()?.focus();
    expect(document.activeElement).toBe(chip());

    await resizeSurface(1200);
    await waitFor(() => expect(card()).not.toBeNull());
    // The leaving chip is hidden from assistive tech, so query it directly.
    const leaving = document.querySelector('.session-context-chip');
    expect(leaving?.classList.contains('session-context-chip--exiting')).toBe(
      true,
    );
    expect(leaving?.getAttribute('tabindex')).toBe('-1');
    await waitFor(() =>
      expect(document.querySelector('.session-context-chip')).toBeNull(),
    );
    expect(document.activeElement).toBe(
      within(card()!).getByRole('button', { name: 'Chat inventory' }),
    );
  });

  test('a regrow mounts the card in the same commit the chip starts leaving: one width change, no gap', async () => {
    fixture.realExit = true;
    fixture.surfaceWidth = 1200;
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    await resizeSurface(600);
    await waitFor(() => expect(card()).toBeNull());

    // Its chunk is loaded now, so the regrow's own commit carries the card,
    // while the chip is still playing its exit. A synchronous act: no promise
    // (a lazy that suspends again) gets to settle before the check.
    fixture.surfaceWidth = 1200;
    act(() => {
      for (const callback of [...surfaceObservers]) callback();
    });
    expect(card()).not.toBeNull();
    expect(
      document
        .querySelector('.session-context-chip')
        ?.classList.contains('session-context-chip--exiting'),
    ).toBe(true);
  });
});

describe('a folder Station made for the chat is named, not printed', () => {
  const MANAGED = `/home/me/.station/runtime/acp-workspaces/session/${'ab12'.repeat(16)}`;

  test('the Workspace row says "Chat workspace" and keeps the hash path out of the text', async () => {
    fixture.cwd = MANAGED;
    fixture.cwdManaged = true;
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    const row = card()!.querySelector('.session-context-card__row')!;
    expect(row.textContent).toContain('Chat workspace');
    expect(row.textContent).not.toContain('acp-workspaces');
    // The path is still there for whoever needs it, as the label's tooltip.
    expect(row.querySelector(`[title="${MANAGED}"]`)).not.toBeNull();
  });

  test('a folder the server does not flag prints its path, even one shaped like a managed workspace', async () => {
    // The UI does not match the path itself: only the server's flag names it.
    fixture.cwd = MANAGED;
    fixture.cwdManaged = false;
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    const row = card()!.querySelector('.session-context-card__row')!;
    expect(row.textContent).not.toContain('Chat workspace');
    expect(row.textContent).toContain(MANAGED);
  });
});

describe('the chip opens the rows as a sheet', () => {
  test('opens and closes; Escape returns focus to the chip', async () => {
    fixture.surfaceWidth = 600;
    renderDock();
    await waitFor(() => expect(chip()).not.toBeNull());
    fireEvent.click(chip()!);
    const dialog = await screen.findByRole('dialog', { name: 'This chat' });
    expect(dialog.textContent).toContain('feature/parser');
    expect(chip()!.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'This chat' })).toBeNull(),
    );
    expect(chip()!.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(document.activeElement).toBe(chip()));
  });

  test('a row action closes the sheet before opening its surface', async () => {
    fixture.surfaceWidth = 600;
    renderDock();
    await waitFor(() => expect(chip()).not.toBeNull());
    fireEvent.click(chip()!);
    await screen.findByRole('dialog', { name: 'This chat' });
    fireEvent.click(
      screen.getByRole('button', {
        name: /^Branch feature\/parser\s*2 changed files/,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'This chat' })).toBeNull(),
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
 * The per-answer Basis chip's own admission call: it names the chat and the
 * authority, not a host, so it is admitted only when exactly ONE host is
 * registered for that chat (`matches.length === 1`).
 */
function admitBasisOccurrence() {
  return openSessionInventoryOccurrence({
    authorityKey: AUTHORITY.authorityKey,
    activeSessionId: 'chat-1',
    executionSessionId: 'thread-1',
    executionRead: 'present',
    trigger: null,
  });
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
  afterEach(() => closeSessionInventoryOccurrence());

  test.each([
    ['desktop', false],
    ['phone', true],
  ] as const)(
    'on a %s exactly one host registers, so an answer can open Chat inventory',
    async (_, phone) => {
      if (phone) stubPhone();
      fixture.authority = AUTHORITY;
      renderDock();
      await waitFor(() => expect(admitBasisOccurrence()).toBe(true));
      // The admitted occurrence renders through that one host, which hands the
      // entry the phone/desktop presentation it was mounted for.
      const entry = await screen.findByTestId('inventory-entry');
      // One host, so one presentation: a second host under the same id would
      // render the occurrence twice, and one under another id would make the
      // admission above refuse.
      expect(screen.getAllByTestId('inventory-entry')).toHaveLength(1);
      if (phone) expect(entry.dataset.host).toBe('full-fallback');
      else expect(entry.dataset.host).not.toBe('full-fallback');
      // And the card's footer is pressable once that host exists.
      if (!phone) {
        await waitFor(() =>
          expect(
            within(card()!).getByRole('button', { name: 'Chat inventory' }),
          ).toHaveProperty('disabled', false),
        );
      }
    },
  );
});

describe('the card is not re-rendered by dock renders that change none of its facts', () => {
  test('a dock re-render leaves the card alone', async () => {
    fixture.authority = AUTHORITY;
    renderDock();
    await waitFor(() =>
      expect(
        within(card()!).getByRole('button', { name: 'Chat inventory' }),
      ).toHaveProperty('disabled', false),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const before = fixture.cardRowRenders;
    // A route param the card does not read: the dock re-renders.
    for (const n of [1, 2, 3]) {
      await act(async () => {
        navigationStore.navigate('/', { dock: 'open', probe: String(n) });
      });
    }
    expect(fixture.cardRowRenders).toBe(before);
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
      'Changed files (2)',
      'Task context',
      'History',
      'Background tasks — 2 running',
      'Chat inventory',
      'Browse turns',
    ]);
  });

  test("beside the transcript: Copy and Background tasks are the card's, not the menu's", async () => {
    fixture.surfaceWidth = 1200;
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    expect(
      within(card()!).getByRole('button', { name: 'Copy chat ID' }),
    ).toBeTruthy();
    const rows = menuRows();
    expect(rows).not.toContain('Copy chat ID');
    expect(rows.some((row) => row.startsWith('Background tasks'))).toBe(false);
  });

  test('folded behind the chip: Copy leaves the menu, Background tasks stays with its count', async () => {
    fixture.surfaceWidth = 919;
    renderDock();
    await waitFor(() => expect(chip()).not.toBeNull());
    const rows = menuRows();
    expect(rows).not.toContain('Copy chat ID');
    expect(rows.some((row) => row.startsWith('Background tasks'))).toBe(true);
    expectMoreCarriesRunning(2);
  });

  test('a card chunk that failed to load leaves every row in the menu', async () => {
    fixture.cardChunk = 'failed';
    fixture.surfaceWidth = 1200;
    renderDock();
    await screen.findByText("Couldn't load this part of Station.");
    const rows = menuRows();
    expect(rows).toContain('Copy chat ID');
    expect(rows.some((row) => row.startsWith('Background tasks'))).toBe(true);
  });
});

describe('the Chat inventory footer', () => {
  test('is absent while no host has registered (no authority yet), never a standing loading label', async () => {
    fixture.authority = undefined;
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(card()!.textContent).not.toContain('Chat inventory');
  });

  test('appears, pressable, once the host registers', async () => {
    fixture.authority = AUTHORITY;
    renderDock();
    const footer = await within(card()!).findByRole('button', {
      name: 'Chat inventory',
    });
    expect(footer).toHaveProperty('disabled', false);
    expect(card()!.contains(footer)).toBe(true);
  });
});

describe('linked pull requests', () => {
  test('a linked pull request shows its row, which opens Chat details', async () => {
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
        },
      },
    ];
    renderDock();
    const row = await screen.findByRole('button', {
      name: /^Pull requests\s*#42/,
    });
    expect(row.textContent).toContain('#42');
    expect(row.textContent).toContain('Parser fix');
    showSurfaceStub.mockClear();
    fireEvent.click(row);
    expect(showSurfaceStub).toHaveBeenCalledWith('chat', {
      session: 'thread-1',
    });
  });

  // #4834: a GitLab link is merge request !n, and the row's name says so;
  // a row over both kinds names both.
  const link = (provider: 'github' | 'gitlab', ref: string, title: string) => ({
    provider,
    host: `${provider}.com`,
    repository: { owner: 'acme', name: 'parser' },
    ref,
    source: 'explicit',
    observedAt: new Date().toISOString(),
    status: { state: 'current', title, pullRequestState: 'OPEN' },
  });

  test('a linked GitLab merge request reads “Merge requests” and !n', async () => {
    fixture.authority = AUTHORITY;
    fixture.pullRequests = [link('gitlab', '42', 'Parser fix')];
    renderDock();
    const row = await screen.findByRole('button', {
      name: /^Merge requests\s*!42\s*Parser fix/,
    });
    expect(row.textContent).toContain('!42');
    expect(row.textContent).not.toContain('#42');
    expect(row.textContent).not.toMatch(/pull request/i);
  });

  test('GitHub and GitLab links together read “Pull and merge requests”', async () => {
    fixture.authority = AUTHORITY;
    fixture.pullRequests = [
      link('github', '41', 'Lexer fix'),
      link('gitlab', '42', 'Parser fix'),
    ];
    renderDock();
    const row = await screen.findByRole('button', {
      name: /^Pull and merge requests\s*#41\s*Lexer fix.*!42\s*Parser fix/,
    });
    expect(
      [...row.querySelectorAll('.session-context-card__pr-ref')].map(
        (node) => node.textContent,
      ),
    ).toEqual(['#41', '!42']);
  });

  test('nothing linked adds no row', async () => {
    fixture.authority = AUTHORITY;
    renderDock();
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
    renderDock();
    await waitFor(() => expect(card()!.textContent).toContain('Worktree'));
    return within(card()!);
  };

  test('a chat with no worktree of its own has no row', async () => {
    fixture.authority = AUTHORITY;
    renderDock();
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
    renderDock();
    const result = await screen.findByText(
      'Discarded. Its branch changed and was kept.',
    );
    expect(result.closest('li')?.textContent).toContain('Workspace');
  });

  test('Discard says what is lost, then sends the head shown and the loss accepted', async () => {
    fixture.authority = AUTHORITY;
    fixture.worktree = kept;
    fixture.worktreeInspection = present;
    const row = await worktreeRow();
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
    const details = await screen.findByRole('dialog', { name: 'This chat' });

    const setup = within(details).getByRole('button', { name: 'Setup' });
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
        const workspace = within(card()!).getByText('Workspace').closest('li')!;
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
      else fixture.cardChunk = 'failed';
      fixture.authority = AUTHORITY;
      fixture.worktree = kept;
      fixture.cwd = kept.worktree.path;
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      renderDock(client);
      if (!phone)
        await screen.findByText("Couldn't load this part of Station.");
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
      await screen.findByRole('menuitem', { name: 'This chat — Working' }),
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
    const dialog = await screen.findByRole('dialog', { name: 'This chat' });
    expect(
      dialog.closest('.responsive-surface-overlay')?.hasAttribute('data-sheet'),
    ).toBe(true);
    // The branch is a labelled row here, not a bare line in the actions sheet.
    expect(dialog.textContent).toContain('Branch');
    expect(dialog.textContent).toContain('feature/parser');
    fireEvent.click(screen.getByRole('button', { name: 'Close chat context' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'This chat' })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(actions));
  });

  test('a row in the sheet closes it before opening its surface', async () => {
    renderDock();
    await openFromActions();
    await screen.findByRole('dialog', { name: 'This chat' });
    fireEvent.click(
      screen.getByRole('button', {
        name: /^Branch feature\/parser\s*2 changed files/,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'This chat' })).toBeNull(),
    );
    expect(
      await screen.findByRole('dialog', { name: 'Active work files' }),
    ).not.toBeNull();
  });
});

/**
 * #6067: what Station tools the chat has, as its Session summary recorded
 * them, in the card beside the transcript and in the phone's sheet.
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
    renderDock();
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
    renderDock();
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
    renderDock();
    await waitFor(() => expect(card()).not.toBeNull());
    expect(stationRow(card()!)).toBeNull();
    expect(card()!.textContent).not.toContain('Station tools');
  });

  test('a chat another Station holds offers no link to an Agent here', async () => {
    withStationTools(DELIVERED);
    fixture.session = {
      ...SESSION,
      stationBindingInvalid: true,
    } as unknown as ChatSession;
    renderDock();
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
        await screen.findByRole('menuitem', { name: 'This chat — Working' }),
      );
      const dialog = await screen.findByRole('dialog', { name: 'This chat' });
      const row = stationRow(dialog);
      expect(row).not.toBeNull();
      expect(row!.textContent).toContain(text);
      fireEvent.click(
        within(row!).getByRole('button', { name: 'Agent’s tools' }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'This chat' })).toBeNull(),
      );
      expect(window.location.pathname).toBe('/agents/codex/tools');
    });
  });
});
