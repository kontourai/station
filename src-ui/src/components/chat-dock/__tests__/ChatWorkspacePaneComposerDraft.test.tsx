/**
 * @vitest-environment jsdom
 *
 * Epic #2323 S2 (verifier gap I6): the REAL `ChatWorkspacePane` and its real
 * `station:open-project-chats` listener, the real `ChatDockModalStack` and
 * the real `useChatDockActions`. Only data sources and display-only children
 * are stood in for, and the New Chat picker is a probe that records what it
 * was handed and picks an Agent on request (the picker itself is covered by
 * `NewChatModalSelectDispatch.test.tsx`).
 *
 * The same real pane also owns the dock's file-drop wiring: which view-model
 * state counts as an attachment owner is decided in `ChatDock.tsx`, not in
 * `ChatPaneFileDropBoundary`.
 *
 * Docked inside the real `DockShell`, it also owns the project-binding wiring
 * (archive#4525/#4524): which Project the start composer defaults to and
 * how a changed future-Project binding reaches it without changing a chat. The pure
 * resolvers are table-tested in `chat-dock-utils.test.ts`; these tests pin
 * that the pane hands their results to the right surfaces.
 */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ConversationOpenResolution } from '@kontourai/station-contracts/orchestration';
import {
  type ConversationListItem,
  conversationQueries,
  orchestrationQueries,
} from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  isInaccessible,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { flushHistoryTraversals as flushHistory } from '../../../__tests__/fixtures/history-traversals';
import { ActiveChatsProvider } from '../../../contexts/ActiveChatsContext';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import { ConversationsProvider } from '../../../contexts/ConversationsContext';
import { KeyboardShortcutsProvider } from '../../../contexts/KeyboardShortcutsContext';
import {
  NavigationProvider,
  useNavigation,
} from '../../../contexts/NavigationContext';
import { navigationStore } from '../../../contexts/navigation-store';
import { openChatsStore } from '../../../contexts/open-chats-store';
import {
  PaneRelationsProvider,
  type PaneRelationsValue,
  usePaneRelations,
} from '../../../contexts/PaneRelationsContext';
import {
  RegionModelProvider,
  type RegionModelValue,
  useRegionModel,
} from '../../../contexts/RegionModelContext';
import { ToastProvider, toastStore } from '../../../contexts/ToastContext';
import { useShowSurface } from '../../../contexts/useShowSurface';
import { isChatInForeground } from '../../../hooks/orchestration/chatForeground';
import type { useOpenConversation } from '../../../hooks/useActiveChatSessionLifecycle';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { dispatchNewChatIntent } from '../../../lib/newChatIntent';
import {
  type ProjectChatComposerDraft,
  requestProjectChat,
} from '../../../lib/projectChatEvents';
import { setPageChat } from '../../../workspace-panes/page-chat';
import { conversationConnection } from '../../conversation/__tests__/fixtures';
import { registerDialogHistory } from '../../dialog-history';
import { displayableProjectIcon } from '../../icons/ProjectIcon';
import type { ComposerActionsMenuProps } from '../ComposerActionsMenu';

const {
  createChatSession,
  sendMessage,
  updateChat,
  pickerProps,
  pickerMounts,
  autoStarts,
  dockProbe,
  sendAdmission,
  openConversationAction,
  sideChats,
  sessionGoals,
} = vi.hoisted(() => ({
  /**
   * Session goals (#6294): when `enabled`, the preview is on and the host has
   * a request scope, so the real goal control mounts; `reads` records the
   * Session each mounted control asked the host about.
   */
  sessionGoals: { enabled: false, reads: [] as string[] },
  /**
   * Side chats (#5865): the preview's choice, the fork request the dock makes,
   * and what the dock asked Station to delete. Off by default, which is what
   * every other test in this file runs with.
   */
  sideChats: {
    enabled: false,
    /** Readers of `enabled`, told when a test turns the preview off or on. */
    listeners: new Set<() => void>(),
    fork: vi.fn(),
    /** The transcript the body read from Station, when a test loads one. */
    transcript: undefined as Record<string, unknown>[] | undefined,
    deleted: [] as { agentSlug: string; conversationId: string }[],
    /**
     * The conversation point read (`GET /api/conversations/:id`), by id. A
     * pending promise is a read that has not answered. Unset, the real read.
     */
    lookup: undefined as ((id: string) => unknown) | undefined,
  },
  sendAdmission: {} as { onActiveSessionChange?: (id: string) => void },
  openConversationAction: vi
    .fn<ReturnType<typeof useOpenConversation>>()
    .mockResolvedValue(null),
  createChatSession: vi.fn(() => 'new-session'),
  sendMessage: vi.fn(),
  updateChat: vi.fn(),
  pickerProps: [] as Record<string, any>[],
  /** One entry per mount of the picker, not per render. */
  pickerMounts: [] as Record<string, any>[],
  /** What an automatic start (`startWithDefault`) would have sent, per mount. */
  autoStarts: [] as (string | undefined)[],
  dockProbe: {
    mobile: false,
    realMobileHeader: false,
    chatWorkspace: false,
    agentsLoaded: true,
    sessions: [] as Record<string, any>[],
    agents: [{ slug: 'assistant', name: 'Assistant' }],
  },
}));

const RUN_LOCATIONS = {
  pulse: { kind: 'execution-root', path: '/work/pulse/app' },
};
const runLocationReads: boolean[] = [];

// The shape the icon picker stores: a base64 image data URL.
const PULSE_ICON = 'data:image/png;base64,iVBORw0KGgo=';
const projects = [
  {
    slug: 'pulse',
    name: 'Pulse',
    workingDirectory: '/work/pulse',
    icon: PULSE_ICON,
  },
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
vi.mock('../ChatDockMobileHeader', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../ChatDockMobileHeader')>();
  return {
    ChatDockMobileHeader: (
      props: Parameters<typeof actual.ChatDockMobileHeader>[0],
    ) =>
      dockProbe.realMobileHeader ? (
        <actual.ChatDockMobileHeader {...props} />
      ) : (
        <>
          <div data-testid="mobile-dock-work-badge">{props.activeCount}</div>
          <div data-testid="mobile-dock-front-working">
            {String(props.activeChatWorking)}
          </div>
          <div data-testid="mobile-dock-identity-line">
            {props.identityLine}
          </div>
          <div data-testid="mobile-dock-mismatch">
            {props.sessionProjectMismatchLabel}
          </div>
          <button type="button" onClick={props.onToggleInbox}>
            Open task switcher
          </button>
        </>
      ),
  };
});

// #4266: what the pane hands the "last viewed" recorder on each render. The
// recorder's own rules are tested with it; this pins the pane's wiring.
const acknowledgeCalls = vi.hoisted(
  () => [] as { id: string | undefined; visible: boolean }[],
);
vi.mock('../useAcknowledgeVisibleConversation', () => ({
  useAcknowledgeVisibleConversation: (
    item: { id: string } | undefined,
    visible: boolean,
  ) => {
    acknowledgeCalls.push({ id: item?.id, visible });
  },
}));

vi.mock('../../modals/NewChatModal', async () => {
  const { useEffect } = await import('react');
  return {
    NewChatModal: (props: Record<string, any>) => {
      pickerProps.push(props);
      // The real draft runs its automatic start once per mount, so a
      // remount is what would start (and send) a second time.
      useEffect(() => {
        pickerMounts.push(props);
        if (props.startWithDefault) autoStarts.push(props.initialPrompt);
      }, []);
      return (
        <section aria-label="New chat picker" className="new-chat-modal">
          <textarea aria-label="Draft text" />
        </section>
      );
    },
  };
});
vi.mock('../../../hooks/useActiveChatSessions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCreateChatSession: () => createChatSession,
  // Records the admission callback a send would call (`onSessionMigrate`).
  useSendMessage: (
    _apiBase: string,
    onActiveSessionChange?: (id: string) => void,
  ) => {
    sendAdmission.onActiveSessionChange = onActiveSessionChange;
    return sendMessage;
  },
  useCancelMessage: () => vi.fn(),
  useRehydrateSessions: () => vi.fn(),
  useOpenConversation: () => openConversationAction,
}));
vi.mock('../../../contexts/ActiveChatsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useActiveChatActions: () => ({
    updateChat,
    removeChat: activeChatsStore.removeChat.bind(activeChatsStore),
    initChat: vi.fn(),
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () =>
    sessionGoals.enabled
      ? {
          apiBase: 'http://station.test',
          authorityKey: 'owner',
          isCurrent: () => true,
        }
      : undefined,
}));
vi.mock('@kontourai/station-sdk/session-goals', () => ({
  useSessionGoalQuery: (sessionId: string) => {
    sessionGoals.reads.push(sessionId);
    return {
      data: { state: 'unsupported' },
      isFetching: false,
      isPending: false,
      error: null,
      refetch: vi.fn(),
    };
  },
  useSessionGoalMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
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
  // The run-locations read; each call is one render of a component reading it.
  useScopedProjectRunLocationsQuery: () => {
    runLocationReads.push(true);
    return { data: RUN_LOCATIONS };
  },
}));
vi.mock('../../../contexts/AgentsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgents: () => dockProbe.agents,
  useAgentsLoaded: () => dockProbe.agentsLoaded,
}));

// The active chat's transcript and composer are stood in for: the file-drop
// test asks only which pane owns attachments, and the marker shows a chat is
// active.
vi.mock('../ChatDockBody', async () => {
  const { useEffect, useRef } = await import('react');
  const { ComposerActionsMenu } = await import('../ComposerActionsMenu');
  return {
    // Reports its composer as the real body does, so focus requests reach it.
    ChatDockBody: ({
      onComposerEnabledChange,
      secondaryActions,
      transcriptSnapshotRef,
      activeSession,
    }: {
      /** Where the real body publishes the transcript it shows. */
      transcriptSnapshotRef?: { current: unknown };
      activeSession?: { id: string; conversationId?: string };
      onComposerEnabledChange?: (el: HTMLTextAreaElement | null) => void;
      secondaryActions?: {
        onOpenCodingLayout?: () => void;
        codingLayoutLabel?: string;
        onOpenTerminal?: () => void;
        terminalDisabledReason?: string;
        sideChat?: { onSelect: () => void; disabledReason?: string };
      };
    }) => {
      const composer = useRef<HTMLTextAreaElement>(null);
      useEffect(() => {
        onComposerEnabledChange?.(composer.current);
        return () => onComposerEnabledChange?.(null);
      }, [onComposerEnabledChange]);
      // The transcript a test loaded, published the way the real body
      // publishes the one it read from Station.
      useEffect(() => {
        if (!transcriptSnapshotRef || !sideChats.transcript || !activeSession)
          return;
        transcriptSnapshotRef.current = {
          chatId: activeSession.id,
          conversationId: activeSession.conversationId,
          messages: sideChats.transcript,
        };
      });
      return (
        <div
          data-testid="active-chat-body"
          data-side-chat-row={secondaryActions?.sideChat ? 'offered' : 'none'}
        >
          <p data-testid="answer-selection">Ready for review.</p>
          <textarea aria-label="Chat composer" ref={composer} />
          {/* The real composer "+" menu, with its side chat row, when the chat offers one. */}
          {secondaryActions?.sideChat && (
            <ComposerActionsMenu
              {...(secondaryActions as unknown as ComposerActionsMenuProps)}
            />
          )}
          {/* The composer "+" menu's coding row, as the real composer wires it. */}
          {secondaryActions?.onOpenCodingLayout && (
            <button type="button" onClick={secondaryActions.onOpenCodingLayout}>
              {secondaryActions.codingLayoutLabel}
            </button>
          )}
          {secondaryActions?.onOpenTerminal && (
            <button
              type="button"
              disabled={Boolean(secondaryActions.terminalDisabledReason)}
              title={secondaryActions.terminalDisabledReason}
              onClick={secondaryActions.onOpenTerminal}
            >
              Open terminal
            </button>
          )}
        </div>
      );
    },
  };
});

// A chat's own Project facts: its layouts and the git state of its directory.
vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const { useSyncExternalStore } = await import('react');
  const actual =
    await importOriginal<typeof import('@kontourai/station-sdk')>();
  return {
    ...actual,
    // The preview catalog is read from Station unless a side chat test turns
    // the preview on; the fork request is the one call that leaves the dock.
    useFeaturePreviewsQuery: (
      ...args: Parameters<typeof actual.useFeaturePreviewsQuery>
    ) => {
      const read = actual.useFeaturePreviewsQuery(...args);
      const on = useSyncExternalStore(
        (listener) => {
          sideChats.listeners.add(listener);
          return () => sideChats.listeners.delete(listener);
        },
        () => sideChats.enabled,
      );
      if (dockProbe.chatWorkspace)
        return { data: [{ id: 'chat-workspace', enabled: true }] };
      if (sessionGoals.enabled)
        return {
          data: [
            {
              id: 'session-goals',
              label: 'Session goals',
              description: '',
              enabled: true,
            },
          ],
        };
      return on
        ? {
            data: [
              {
                id: 'side-chats',
                label: 'Side chats',
                description: '',
                enabled: true,
              },
            ],
          }
        : read;
    },
    forkConversation: (...args: unknown[]) => sideChats.fork(...args),
    fetchConversationById: (
      ...args: Parameters<typeof actual.fetchConversationById>
    ) => {
      const scripted = sideChats.lookup?.(args[0]);
      return scripted === undefined
        ? actual.fetchConversationById(...args)
        : Promise.resolve(scripted);
    },
    useDeleteConversationMutation: () => ({
      mutateAsync: async (target: {
        agentSlug: string;
        conversationId: string;
      }) => {
        sideChats.deleted.push(target);
      },
    }),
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
  };
});

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useConnections: () => ({ captureCredentialEvidence: () => null }),
}));

const { ChatWorkspacePane } = await import('../ChatDock');
const { DockShell } = await import('../DockShell');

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
    vi.fn(async (input: RequestInfo | URL) =>
      Response.json({
        success: true,
        data: String(input).endsWith(
          '/api/conversations/saved-conversation/open',
        )
          ? savedDockResolution('saved-conversation', 'Saved conversation')
          : [],
      }),
    ),
  );
});

afterEach(async () => {
  cleanup();
  // An open draft folds its Back entry on unmount; let that traversal land.
  await flushHistory();
  act(() => toastStore.clear());
  paneQueryClient = undefined;
  pickerProps.length = 0;
  pickerMounts.length = 0;
  autoStarts.length = 0;
  runLocationReads.length = 0;
  createChatSession.mockClear();
  sendMessage.mockClear();
  updateChat.mockClear();
  dockProbe.mobile = false;
  dockProbe.realMobileHeader = false;
  dockProbe.chatWorkspace = false;
  dockProbe.agentsLoaded = true;
  dockProbe.sessions = [];
  dockProbe.agents = [{ slug: 'assistant', name: 'Assistant' }];
  acknowledgeCalls.length = 0;
  activeChatsStore.removeChat('chat-a');
  activeChatsStore.removeChat('chat-b');
  activeChatsStore.removeChat('late-saved-tab');
  activeChatsStore.removeChat('background-chat');
  openConversationAction.mockReset().mockResolvedValue(null);
  sideChats.enabled = false;
  sessionGoals.enabled = false;
  sessionGoals.reads.length = 0;
  sideChats.fork.mockReset();
  sideChats.deleted.length = 0;
  sideChats.transcript = undefined;
  sideChats.lookup = undefined;
  updateChat.mockReset();
  activeChatsStore.removeChat('side-tab');
  showSurface = undefined;
  deviceSettingsStore.reset('chatDockProjectSlug');
  navigationStore.navigate('/', { chat: null, dock: null });
});

const draft: ProjectChatComposerDraft = {
  title: 'Plugin authoring',
  description: 'Nothing is sent until you send it.',
  label: 'Opening message',
  detail: 'Continue building Pulse',
  message: 'Read the `plugin-authoring` topic, then run `validate_plugin`.',
};

let showSurface: ReturnType<typeof useShowSurface> | undefined;
function CaptureShowSurface() {
  showSurface = useShowSurface();
  return null;
}

function renderPane(projectSlug: string, onScreen = true) {
  renderInProviders(
    <ChatWorkspacePane
      placement="fullscreen"
      projectSlug={projectSlug}
      layoutSlug="coding"
      onScreen={onScreen}
    />,
  );
}

function RouteScopedChatPane() {
  const { selectedProject, selectedProjectLayout } = useNavigation();
  if (!selectedProject || !selectedProjectLayout) return null;
  return (
    <ChatWorkspacePane
      key={`${selectedProject}:${selectedProjectLayout}`}
      placement="fullscreen"
      projectSlug={selectedProject}
      layoutSlug={selectedProjectLayout}
    />
  );
}

// The phone header can finish loading after the composer is ready.
async function togglePhoneInbox() {
  fireEvent.click(
    await screen.findByRole('button', { name: 'Open task switcher' }),
  );
}

/** The ambient placement: docked inside the real shell that owns the binding. */
function renderDockedPane(client?: QueryClient) {
  renderInProviders(
    <DockShell>
      {(shellChrome) => (
        <ChatWorkspacePane placement="dock" shellChrome={shellChrome} />
      )}
    </DockShell>,
    client,
  );
}

let regionModel: RegionModelValue | undefined;
function CaptureRegionModel() {
  regionModel = useRegionModel();
  return null;
}

let relations: PaneRelationsValue | undefined;
function CaptureRelations() {
  relations = usePaneRelations();
  return null;
}

/** The pane's QueryClient, so a test can see what it invalidates. */
let paneQueryClient: QueryClient | undefined;
function renderInProviders(pane: ReactNode, client?: QueryClient) {
  // A pane mounted again for the same page keeps the page's query client.
  const queryClient =
    client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  paneQueryClient = queryClient;
  render(
    <QueryClientProvider client={queryClient}>
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          <ToastProvider>
            <ConversationsProvider>
              <ActiveChatsProvider>
                <RegionModelProvider>
                  <PaneRelationsProvider>
                    <CaptureShowSurface />
                    <CaptureRelations />
                    <CaptureRegionModel />
                    {pane}
                  </PaneRelationsProvider>
                </RegionModelProvider>
              </ActiveChatsProvider>
            </ConversationsProvider>
          </ToastProvider>
        </NavigationProvider>
      </KeyboardShortcutsProvider>
    </QueryClientProvider>,
  );
}

test('a remote start from the picker closes it, refreshes sessions, and names its Station with Open task', async () => {
  renderPane('pulse');
  act(() => {
    requestProjectChat({
      projectSlug: 'pulse',
      projectName: 'Pulse',
      source: 'new-plugin',
      composerDraft: draft,
    });
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  const props = pickerProps.at(-1)!;
  const invalidate = vi.spyOn(paneQueryClient!, 'invalidateQueries');

  act(() =>
    props.onTaskStarted(
      { sessionId: 'session:remote', activityThreadId: 'activity:local' },
      'brian-media',
    ),
  );

  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  expect(invalidate).toHaveBeenCalledWith({
    queryKey: orchestrationQueries.sessions().queryKey,
  });
  const toast = toastStore
    .getSnapshot()
    .find((entry) => entry.message === 'Task started on brian-media.');
  expect(toast?.sessionId).toBe('activity:local');
  expect(toast?.actions?.map((action) => action.label)).toEqual(['Open task']);
});

test('a fullscreen pane for the requested Project opens its picker with the draft, creates nothing, and sends nothing', async () => {
  renderPane('pulse');

  let claimed = false;
  act(() => {
    claimed = requestProjectChat({
      projectSlug: 'pulse',
      projectName: 'Pulse',
      source: 'new-plugin',
      composerDraft: draft,
    });
  });
  expect(claimed).toBe(true);

  await screen.findByRole('region', { name: 'New chat picker' });
  const props = pickerProps.at(-1)!;
  expect(props.activeProjectSlug).toBe('pulse');
  expect(props.draftContext?.items[0].messageLine).toBe(draft.message);
  // Opening the picker starts nothing.
  expect(createChatSession).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();

  // The person picks an Agent: the chat is created in THIS Project with the
  // draft in its composer, and still nothing is sent.
  act(() => {
    props.onSelect(
      { slug: 'assistant', name: 'Assistant' },
      'pulse',
      'Pulse',
      draft.message,
    );
  });
  expect(createChatSession).toHaveBeenCalledWith(
    'assistant',
    'Assistant',
    undefined,
    'pulse',
    'Pulse',
    expect.anything(),
  );
  expect(updateChat).toHaveBeenCalledWith('new-session', {
    input: draft.message,
  });
  expect(sendMessage).not.toHaveBeenCalled();
});

test('a fullscreen pane bound to another Project leaves the draft alone', async () => {
  renderPane('other');
  // Open this pane's own picker first, so the picker is mounted and would
  // re-render if a later request changed what it offers.
  act(() => {
    requestProjectChat({
      projectSlug: 'other',
      source: 'new-plugin',
      composerDraft: { ...draft, detail: 'own project' },
    });
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  const before = pickerProps.length;

  let claimed = true;
  act(() => {
    claimed = requestProjectChat({
      projectSlug: 'pulse',
      source: 'new-plugin',
      composerDraft: draft,
    });
  });

  expect(claimed).toBe(false);
  // Every picker open bumps its request epoch and remounts it, so a pane
  // that wrongly took this request would have unmounted the open picker by
  // now. It is still the same mounted picker.
  expect(screen.getByRole('region', { name: 'New chat picker' })).toBeTruthy();
  // Whatever re-rendered, the picker still offers this pane's own Project
  // and draft; the request for `pulse` was left for another pane.
  for (const props of pickerProps.slice(before)) {
    expect(props.activeProjectSlug).toBe('other');
    expect(props.draftContext?.items[0].detail).toBe('own project');
  }
  expect(pickerProps.at(-1)!.activeProjectSlug).toBe('other');
  expect(createChatSession).not.toHaveBeenCalled();
});

test('the dock passes a background-only session into its mobile work badge', async () => {
  dockProbe.mobile = true;
  openChatWithBackgroundWork('background-chat');
  renderPane('pulse');
  expect(
    (await screen.findByTestId('mobile-dock-work-badge')).textContent,
  ).toBe('1');
  // It is not the chat on screen, so the bar's Back mark speaks for it.
  expect(screen.getByTestId('mobile-dock-front-working').textContent).toBe(
    'false',
  );
});

test('the dock tells its phone bar when the working chat is the one on screen', async () => {
  dockProbe.mobile = true;
  openChatWithBackgroundWork('chat-a');
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
  renderDockedPane();
  await waitFor(() =>
    expect(screen.getByTestId('mobile-dock-front-working').textContent).toBe(
      'true',
    ),
  );
  // One working chat, and it is this one: none behind it.
  expect(screen.getByTestId('mobile-dock-work-badge').textContent).toBe('1');
});

test('the dock hands its phone bar the Agent and model line, not the connection that reaches the model', async () => {
  dockProbe.mobile = true;
  dockProbe.sessions = [{ ...chatSession('chat-a'), model: 'gpt-6.3-astra' }];
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
  renderDockedPane();
  await waitFor(() =>
    expect(screen.getByTestId('mobile-dock-identity-line').textContent).toBe(
      'Assistant · GPT 6.3 Astra',
    ),
  );
});

/** An open chat whose turn is over while a helper it started still works. */
function openChatWithBackgroundWork(id: string) {
  const conversationActivity = {
    conversationId: id,
    asOfSequence: 4,
    runningChildWork: { count: 1, producers: ['engine-subagent'] },
  };
  dockProbe.sessions = [{ ...chatSession(id), conversationActivity }];
  // The bar counts what the chat list counts, and the list reads the store.
  activeChatsStore.initChat(id, {
    agentSlug: 'assistant',
    agentName: 'Assistant',
    title: 'Background research',
    projectSlug: 'pulse',
  } as Parameters<typeof activeChatsStore.initChat>[1]);
  activeChatsStore.updateChat(id, {
    conversationId: id,
    conversationActivity,
  } as Parameters<typeof activeChatsStore.updateChat>[1]);
}

function chatSession(id: string): Record<string, any> {
  return {
    id,
    agentSlug: 'assistant',
    agentName: 'Assistant',
    title: 'Pulse chat',
    projectSlug: 'pulse',
    status: 'idle',
    source: 'manual',
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

/** Drags one file over the pane and reports whether it offered to take it. */
function dragFileOverPane(): boolean {
  const pane = screen.getByRole('region', { name: 'Chat dock' });
  const dataTransfer = {
    types: ['Files'],
    files: [new File(['x'], 'note.txt')],
    items: [],
  } as unknown as DataTransfer;
  fireEvent.dragEnter(pane, { dataTransfer, relatedTarget: null });
  const offered = screen.queryByTestId('chat-pane-file-drop-overlay') !== null;
  fireEvent.dragLeave(pane, { dataTransfer, relatedTarget: null });
  return offered;
}

test('file drops follow the pane’s attachment owner: none without an active chat, none over an imported conversation', async () => {
  dockProbe.sessions = [chatSession('chat-a')];
  renderPane('pulse');
  expect(dragFileOverPane(), 'a pane with no active chat took a file').toBe(
    false,
  );
  cleanup();

  navigationStore.navigate('/', { chat: 'chat-a' });
  renderPane('pulse');
  await screen.findByTestId('active-chat-body');
  expect(dragFileOverPane(), 'the active chat’s pane refused a file').toBe(
    true,
  );

  // An imported conversation takes over the reading surface; the chat behind
  // it still exists, but nothing on screen can hold an attachment.
  act(() => showSurface!('chat', { session: 'imported-thread' }));
  await act(async () => {});
  expect(
    dragFileOverPane(),
    'an imported conversation’s pane took a file',
  ).toBe(false);
});

/**
 * The dock is bound to Pulse while the active chat belongs to Other.
 * Starting a draft must use Pulse without changing the active chat's context
 * (archive#4525 review HIGH-2, MED-1).
 */
function openForeignChatInPulseBoundDock() {
  deviceSettingsStore.set('chatDockProjectSlug', 'pulse');
  dockProbe.sessions = [
    { ...chatSession('chat-a'), projectSlug: 'other', projectName: 'Other' },
  ];
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
  renderDockedPane();
}

function clickDockedNewChat() {
  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Chats' })).getByRole(
      'button',
      { name: 'New chat' },
    ),
  );
}

test('the docked start composer defaults to the bound Project, never the foreign chat on screen', async () => {
  openForeignChatInPulseBoundDock();
  await act(async () => {});
  expect(screen.queryByRole('button', { name: /^New chats:/ })).toBeNull();
  await screen.findByTestId('active-chat-body');
  // The Chats list mounts lazily; wait for it rather than racing it.
  await screen.findByRole('complementary', { name: 'Chats' });
  clickDockedNewChat();
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerProps.at(-1)!.activeProjectSlug).toBe('pulse');
  expect(pickerProps.at(-1)!.projectBindable).toBe(true);
  expect(createChatSession).not.toHaveBeenCalled();
});

test('a foreign chat’s code layout is its own Project’s, not the future default’s (archive#4525 review HIGH-2)', async () => {
  openForeignChatInPulseBoundDock();
  await act(async () => {});

  // The bar carries no branch badge any more (the context card's Branch row
  // does); the composer menu's Open in Chats still follows the chat's own
  // Project, never the Project the dock is bound to.
  expect(
    document.querySelector('.chat-dock__project-context .git-tooltip-anchor'),
  ).toBeNull();

  fireEvent.click(await screen.findByRole('button', { name: 'Open in Chats' }));
  expect(navigationStore.getSnapshot().pathname).toBe('/chats/chat-a');
  expect(new URLSearchParams(window.location.search).get('project')).toBe(
    'other',
  );
});

test('the composer’s Open terminal places this Project’s Terminal in the bottom dock', async () => {
  openForeignChatInPulseBoundDock();
  // Bind the dock to the chat's own Project, so the Terminal is this chat's.
  act(() => deviceSettingsStore.set('chatDockProjectSlug', 'other'));
  // The region shells are mounted, as in the app (`RegionShells` registers).
  let unregister: (() => void) | undefined;
  act(() => {
    unregister = regionModel!.registerRegionSurfaceHost();
  });
  await act(async () => {});
  const open = await screen.findByRole('button', { name: 'Open terminal' });
  expect((open as HTMLButtonElement).disabled).toBe(false);
  act(() => fireEvent.click(open));
  await act(async () => {});
  expect(regionModel!.readRegions().bottom.panes).toContain('coding:terminal');
  expect(regionModel!.readRegions().bottom.visible).toBe(true);
  act(() => unregister?.());
});

test('a dock bound to another Project refuses Open terminal and names that Project', async () => {
  openForeignChatInPulseBoundDock();
  await act(async () => {});
  const open = await screen.findByRole('button', { name: 'Open terminal' });
  expect((open as HTMLButtonElement).disabled).toBe(true);
  expect(open.getAttribute('title')).toBe('Dock is on pulse');
  expect(regionModel!.readRegions().bottom.panes).not.toContain(
    'coding:terminal',
  );
});

test('a chat that is the page offers its own Project’s Terminal, whatever the dock was on', async () => {
  openForeignChatInPulseBoundDock();
  act(() => setPageChat({ id: 'chat-a', projectSlug: 'other' }));
  const open = await screen.findByRole('button', { name: 'Open terminal' });
  expect((open as HTMLButtonElement).disabled).toBe(false);
  act(() => setPageChat(null));
  expect((open as HTMLButtonElement).disabled).toBe(true);
});

test('a changed future Project binding preserves the active chat and supplies the next draft', async () => {
  openForeignChatInPulseBoundDock();
  await act(async () => {});
  const selectedChat = navigationStore.getSnapshot().activeChat;
  expect(selectedChat).toBe('chat-a');
  const writesBefore = updateChat.mock.calls.length;
  // The picker’s UI owns selection; this parent seam observes its persisted binding.
  act(() => deviceSettingsStore.set('chatDockProjectSlug', 'other'));
  await act(async () => {});
  expect(navigationStore.getSnapshot().activeChat).toBe(selectedChat);
  expect(updateChat).toHaveBeenCalledTimes(writesBefore);
  expect(screen.queryByRole('region', { name: 'New chat picker' })).toBeNull();
  expect(pickerProps).toHaveLength(0);
  await screen.findByTestId('active-chat-body');
  expect(createChatSession).not.toHaveBeenCalled();
  clickDockedNewChat();
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerProps.at(-1)!.activeProjectSlug).toBe('other');
  expect(updateChat).toHaveBeenCalledTimes(writesBefore);
  expect(createChatSession).not.toHaveBeenCalled();
});

test('the docked New chat button opens a draft in the bound Project with one ready Agent', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'pulse');
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});

  clickDockedNewChat();
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerProps.at(-1)!.activeProjectSlug).toBe('pulse');
  expect(pickerProps.at(-1)!.startSurface).toBe(true);
  expect(createChatSession).not.toHaveBeenCalled();
});

test('the dock reads run locations only while the start composer is open, and hands them over', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'pulse');
  navigationStore.navigate('/');
  renderDockedPane();
  await act(async () => {});
  // Nothing reads run locations while the dock shows no start composer
  // (folded to its toolbar).
  expect(runLocationReads).toEqual([]);

  // #5592: an open dock with no chat shows its start composer itself.
  act(() => navigationStore.setDockState(true, false));
  await screen.findByRole('region', { name: 'New chat picker' });

  expect(runLocationReads.length).toBeGreaterThan(0);
  expect(pickerProps.at(-1)!.projectRunLocations).toEqual(RUN_LOCATIONS);
});

test('the dock hands the start composer the sidebar’s project icons', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'pulse');
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});

  clickDockedNewChat();
  await screen.findByRole('region', { name: 'New chat picker' });
  const icons = pickerProps.at(-1)!.projectIconBySlug as ReadonlyMap<
    string,
    string
  >;
  expect(displayableProjectIcon(PULSE_ICON)).toBe(PULSE_ICON);
  expect(icons.get('pulse')).toBe(displayableProjectIcon(PULSE_ICON));
  expect(icons.has('other')).toBe(false);
});

test('the docked New Chat picker defaults to the dock’s bound Project', async () => {
  dockProbe.agents = [
    { slug: 'assistant', name: 'Assistant' },
    { slug: 'reviewer', name: 'Reviewer' },
  ];
  deviceSettingsStore.set('chatDockProjectSlug', 'pulse');
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});

  // New chat retains the bound Project with multiple Agents too.
  clickDockedNewChat();
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerProps.at(-1)!.activeProjectSlug).toBe('pulse');
  expect(createChatSession).not.toHaveBeenCalled();
});

/** `chat-a` open in this tab, which is what puts it in the inbox's rows. */
function openChatA() {
  dockProbe.sessions = [chatSession('chat-a')];
  activeChatsStore.initChat('chat-a', {
    agentSlug: 'assistant',
    agentName: 'Assistant',
    title: 'Pulse chat',
    projectSlug: 'pulse',
  } as Parameters<typeof activeChatsStore.initChat>[1]);
}

test('the open pane records the chat on screen as viewed (#4266)', async () => {
  openChatA();
  navigationStore.navigate('/', { chat: 'chat-a' });
  renderPane('pulse');
  await screen.findByTestId('active-chat-body');
  expect(acknowledgeCalls.at(-1)).toEqual({ id: 'chat-a', visible: true });
});

test.each([
  { where: 'page', stays: 'chat' },
  { where: 'dock', stays: 'list' },
] as const)(
  'a $where that gets narrow beside its list keeps the $stays',
  async ({ where }) => {
    dockProbe.chatWorkspace = true;
    let width = 1000;
    const measured = new Set<() => void>();
    const observerBefore = globalThis.ResizeObserver;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: () => void) {
          measured.add(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {
          measured.delete(this.callback);
        }
      },
    );
    const clientWidth = vi
      .spyOn(Element.prototype, 'clientWidth', 'get')
      .mockImplementation(() => width);
    try {
      openChatA();
      act(() => deviceSettingsStore.set('inboxOpen', true));
      navigationStore.navigate('/', { chat: 'chat-a', dock: 'open' });
      if (where === 'page') renderPane('pulse');
      else renderDockedPane();
      await screen.findByTestId('active-chat-body');
      // A panel opened beside it.
      width = 480;
      act(() => {
        for (const measure of [...measured]) measure();
      });
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(screen.queryByRole('region', { name: 'Chats' }) !== null).toBe(
        where === 'dock',
      );
    } finally {
      clientWidth.mockRestore();
      vi.stubGlobal('ResizeObserver', observerBefore);
      dockProbe.chatWorkspace = false;
    }
  },
);

test('a phone opens its dock at the inbox without adding a modal layer', async () => {
  dockProbe.mobile = true;
  openChatA();
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  const inbox = await screen.findByRole('region', { name: 'Chats' });
  expect(inbox.closest('.chat-dock__workspace')).not.toBeNull();
  expect(screen.queryByRole('dialog', { name: 'Chats and tasks' })).toBeNull();
  expect(screen.getByRole('button', { name: /^Pulse chat\b/ })).toBeTruthy();
});

test('Escape in Chats never reveals a blank phone reader without a conversation', async () => {
  dockProbe.mobile = true;
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  const inbox = await screen.findByRole('region', { name: 'Chats' });
  fireEvent.keyDown(inbox, { key: 'Escape' });
  expect(screen.getByRole('region', { name: 'Chats' })).toBeTruthy();
  expect(within(inbox).getByRole('button', { name: 'New chat' })).toBeTruthy();
  expect(createChatSession).not.toHaveBeenCalled();
});

test.each(['header', 'browser'] as const)(
  'returning to the inbox with %s Back keeps the direct-linked reader and its unsent text',
  async (back) => {
    dockProbe.mobile = true;
    openChatA();
    navigationStore.navigate('/', { chat: 'chat-a', dock: 'open' });
    renderDockedPane();
    const composer = await screen.findByRole('textbox', {
      name: 'Chat composer',
    });
    fireEvent.change(composer, { target: { value: 'Keep this draft' } });
    if (back === 'browser') {
      act(() => window.history.back());
      await flushHistory();
    } else {
      await togglePhoneInbox();
    }
    const inbox = await screen.findByRole('region', { name: 'Chats' });
    expect(composer.isConnected).toBe(true);
    expect(composer.closest('[hidden]')).not.toBeNull();
    await togglePhoneInbox();
    expect(screen.queryByRole('region', { name: 'Chats' })).toBeNull();
    expect(inbox.isConnected).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Chat composer' })).toBe(
      composer,
    );
    expect((composer as HTMLTextAreaElement).value).toBe('Keep this draft');
    expect(navigationStore.getSnapshot().activeChat).toBe('chat-a');
    act(() => window.history.back());
    await screen.findByRole('region', { name: 'Chats' });
  },
);

test.each([
  'inbox',
  'another chat',
  'another page',
  'imported reader',
] as const)(
  'a pending send cannot take the reader back after leaving for %s',
  async (destination) => {
    dockProbe.mobile = true;
    openChatA();
    dockProbe.sessions.push(chatSession('chat-b'));
    navigationStore.navigate('/', { chat: 'chat-a', dock: 'open' });
    renderDockedPane();
    await screen.findByRole('textbox', { name: 'Chat composer' });
    const completeAdmission = sendAdmission.onActiveSessionChange!;
    if (destination === 'inbox') {
      await togglePhoneInbox();
      await screen.findByRole('region', { name: 'Chats' });
    } else if (destination === 'imported reader') {
      act(() => showSurface!('chat', { session: 'imported-thread' }));
      await act(async () => {});
    } else {
      act(() =>
        navigationStore.navigate(
          destination === 'another page' ? '/settings' : '/',
          {
            chat: destination === 'another chat' ? 'chat-b' : null,
            dock: 'open',
          },
        ),
      );
      await act(async () => {});
    }
    const location = window.location.href;
    if (destination === 'another chat')
      expect(navigationStore.getSnapshot().activeChat).toBe('chat-b');
    else if (destination === 'another page')
      expect(navigationStore.getSnapshot().pathname).toBe('/settings');
    act(() =>
      activeChatsStore.assignConversationId('chat-a', 'conversation-a'),
    );
    act(() => completeAdmission('chat-a'));
    await act(async () => {});
    expect(window.location.href).toBe(location);
    if (destination === 'inbox') {
      expect(screen.getByRole('region', { name: 'Chats' })).toBeTruthy();
    }
  },
);

test('closing a linked phone reader after a fragment does not replay the opening slide', async () => {
  dockProbe.mobile = true;
  openChatA();
  window.history.replaceState(window.history.state, '', '/');
  navigationStore.navigate('/', { chat: 'chat-a', dock: 'open' });
  renderDockedPane();
  await screen.findByRole('textbox', { name: 'Chat composer' });

  const animate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
  const slide = vi.fn();
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    value(this: Element, frames: Keyframe[]) {
      if (this.matches('.chat-dock__conversation-surface'))
        slide(frames[0].translate);
      return { cancel() {} };
    },
  });
  try {
    act(() =>
      navigationStore.navigate(
        '/',
        { surface: 'chat', session: 'imported-thread' },
        { transcriptChatLink: true },
      ),
    );
    await waitFor(() =>
      expect(slide).toHaveBeenCalledWith('var(--k-space-2) 0'),
    );
    slide.mockClear();

    const linkedUrl = window.location.href;
    act(() => {
      window.location.hash = 'anything';
    });
    await flushHistory();
    expect(window.location.href).toBe(`${linkedUrl}#anything`);
    const mac = /mac/i.test(navigator.platform);
    fireEvent.keyDown(document.body, { key: 'w', metaKey: mac, ctrlKey: !mac });
    await waitFor(() =>
      expect(
        new URLSearchParams(window.location.search).get('surface'),
      ).toBeNull(),
    );
    await screen.findByRole('textbox', { name: 'Chat composer' });
    await act(
      () => new Promise<void>((done) => requestAnimationFrame(() => done())),
    );
    expect(slide).not.toHaveBeenCalled();
  } finally {
    if (animate) Object.defineProperty(Element.prototype, 'animate', animate);
    else Reflect.deleteProperty(Element.prototype, 'animate');
  }
});

test('Back to Chats on a linked fragment leaves Chats visible through the first browser Back', async () => {
  dockProbe.mobile = true;
  dockProbe.realMobileHeader = true;
  openChatA();
  window.history.replaceState(window.history.state, '', '/');
  navigationStore.navigate('/', { chat: 'chat-a', dock: 'open' });
  renderDockedPane();
  await screen.findByRole('textbox', { name: 'Chat composer' });
  act(() =>
    navigationStore.navigate(
      '/',
      { surface: 'chat', session: 'imported-thread' },
      { transcriptChatLink: true },
    ),
  );
  const linkedUrl = window.location.href;
  act(() => {
    window.location.hash = 'anything';
  });
  await flushHistory();
  expect(window.location.href).toBe(`${linkedUrl}#anything`);
  const fragmentState = window.history.state;

  fireEvent.click(await screen.findByRole('button', { name: /^Chats$/ }));
  await screen.findByRole('region', { name: 'Chats' });
  expect(window.location.href).toBe(`${linkedUrl}#anything`);
  expect(window.history.state).toEqual(fragmentState);

  act(() => window.history.back());
  await flushHistory();
  expect(window.location.href).toBe(linkedUrl);
  expect(screen.getByRole('region', { name: 'Chats' })).toBeTruthy();
});

test.each([true, false])(
  'send admission promotes only an on-screen chat (%s) without losing the open draft',
  async (onScreen) => {
    openChatA();
    navigationStore.navigate('/', { chat: 'chat-a', dock: 'open' });
    renderPane('pulse', onScreen);
    await screen.findByRole('textbox', { name: 'Chat composer' });
    const completeAdmission = sendAdmission.onActiveSessionChange!;
    act(() => dispatchNewChatIntent({ initialPrompt: 'Keep my draft' }));
    await screen.findByRole('region', { name: 'New chat picker' });
    act(() => {
      dockProbe.sessions[0].conversationId = 'conversation-a';
      activeChatsStore.assignConversationId('chat-a', 'conversation-a');
      completeAdmission('chat-a');
    });
    await act(async () => {});
    expect(navigationStore.getSnapshot().activeChat).toBe(
      onScreen ? 'conversation-a' : 'chat-a',
    );
    expect(
      screen.getByRole('region', { name: 'New chat picker' }),
    ).toBeTruthy();
  },
);

test.each(['back', 'navigate'] as const)(
  'mobile Back respects child history after %s',
  async (action) => {
    dockProbe.mobile = true;
    openChatA();
    navigationStore.navigate('/', { chat: 'chat-a', dock: 'open' });
    renderDockedPane();
    await screen.findByRole('textbox', { name: 'Chat composer' });
    const close = vi.fn();
    const release = registerDialogHistory('mobile-reader-top-layer', close);
    if (action === 'navigate') {
      dockProbe.sessions.push(chatSession('chat-b'));
      act(() =>
        navigationStore.navigate('/', { chat: 'chat-b', dock: 'open' }),
      );
      await act(async () => {});
      expect(navigationStore.getSnapshot().activeChat).toBe('chat-b');
    } else {
      act(() => window.history.back());
      await flushHistory();
      expect(navigationStore.getSnapshot().activeChat).toBe('chat-a');
    }
    expect(close).toHaveBeenCalledOnce();
    expect(screen.queryByRole('region', { name: 'Chats' })).toBeNull();
    release();
    act(() => window.history.back());
    await screen.findByRole('region', { name: 'Chats' });
    expect(navigationStore.getSnapshot().activeChat).toBeNull();
  },
);

test('the phone’s task switcher covers the chat, so it stops counting as viewed (#4266)', async () => {
  dockProbe.mobile = true;
  openChatA();
  navigationStore.navigate('/', { chat: 'chat-a' });
  renderPane('pulse');
  await act(async () => {});
  expect(acknowledgeCalls.at(-1)).toEqual({ id: 'chat-a', visible: true });
  await togglePhoneInbox();
  await act(async () => {});
  expect(acknowledgeCalls.at(-1)).toEqual({ id: 'chat-a', visible: false });
});

// A New chat draft covers the chat on screen like the task switcher does, so
// the covered chat stops counting as viewed until the draft goes.
test('a chat covered by a New chat draft stops counting as viewed', async () => {
  openChatA();
  navigationStore.navigate('/', { chat: 'chat-a' });
  renderPane('pulse');
  await act(async () => {});
  expect(acknowledgeCalls.at(-1)).toEqual({ id: 'chat-a', visible: true });
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(acknowledgeCalls.at(-1)).toEqual({ id: 'chat-a', visible: false });
  act(() => pickerProps.at(-1)!.onClose());
  await act(async () => {});
  expect(acknowledgeCalls.at(-1)).toEqual({ id: 'chat-a', visible: true });
});

test('a route-selected Agent does not hide other Agents’ chats from the dock (#1053)', async () => {
  dockProbe.sessions = [chatSession('chat-a')];
  navigationStore.navigate('/agents/codex', { dock: 'open', chat: 'chat-a' });
  expect(navigationStore.getSnapshot().selectedAgent).toBe('codex');
  renderDockedPane();
  await act(async () => {});

  // `chat-a` belongs to `assistant`; the dock still shows it as the active chat.
  await screen.findByTestId('active-chat-body');
  expect(
    document.querySelector('.chat-dock__active-identity-agent')?.textContent,
  ).toBe('Assistant');
});

test('a Project-scoped pane shows only that Project’s chats', async () => {
  dockProbe.sessions = [
    { ...chatSession('chat-other'), projectSlug: 'other', title: 'Other chat' },
  ];
  navigationStore.navigate('/', { chat: 'chat-other' });
  renderPane('pulse');
  await act(async () => {});
  expect(screen.queryByTestId('active-chat-body')).toBeNull();
});

// Review FI-1 / HIGH-1: Home's starts, selections and hand-offs are the
// ambient dock's. A dock scoped to one project leaves them alone, and only a
// dock that took one tells the sender so (the sender keeps its draft
// otherwise).
test('a project-scoped pane leaves Home intents to the ambient dock and says it did not take them', async () => {
  renderPane('pulse');
  const selection = { context: '__global__', agentSlug: 'assistant' };
  for (const detail of [
    { startWithDefault: true, initialPrompt: 'Go', selection },
    { initialPrompt: 'Go', selection, handoff: { kind: 'skills' as const } },
    { initialPrompt: 'Go', selection },
  ]) {
    let accepted = true;
    act(() => {
      accepted = dispatchNewChatIntent(detail);
    });
    expect(accepted).toBe(false);
  }
  expect(screen.queryByRole('region', { name: 'New chat picker' })).toBeNull();
  // An ordinary open is still its own.
  let accepted = false;
  act(() => {
    accepted = dispatchNewChatIntent({});
  });
  expect(accepted).toBe(true);
  await screen.findByRole('region', { name: 'New chat picker' });
});

test("the ambient dock takes Home's hand-off and reports how it ended", async () => {
  renderDockedPane();
  const onClosed = vi.fn();
  let accepted = false;
  act(() => {
    accepted = dispatchNewChatIntent({
      initialPrompt: 'Keep me',
      selection: { context: '__global__', agentSlug: 'assistant' },
      handoff: { kind: 'repair', agentSlug: 'assistant', route: 'models' },
      onClosed,
    });
  });
  expect(accepted).toBe(true);
  await screen.findByRole('region', { name: 'New chat picker' });
  const props = pickerProps.at(-1)!;
  expect(props.initialPrompt).toBe('Keep me');
  expect(props.handoff).toEqual({
    kind: 'repair',
    agentSlug: 'assistant',
    route: 'models',
  });
  // Closed (or its setup journey cancelled, which closes it): dismissed.
  act(() => props.onClose());
  expect(onClosed).toHaveBeenCalledTimes(1);
  expect(onClosed.mock.calls[0][0]).toBe('dismissed');

  const onStarted = vi.fn();
  act(() => {
    dispatchNewChatIntent({
      startWithDefault: true,
      initialPrompt: 'Start me',
      selection: { context: '__global__', agentSlug: 'assistant' },
      onClosed: onStarted,
    });
  });
  await waitFor(() =>
    expect(pickerProps.at(-1)!.initialPrompt).toBe('Start me'),
  );
  act(() => {
    pickerProps
      .at(-1)!
      .onSelect(
        { slug: 'assistant', name: 'Assistant' },
        undefined,
        undefined,
        'Start me',
      );
  });
  expect(onStarted).toHaveBeenCalledTimes(1);
  expect(onStarted.mock.calls[0][0]).toBe('started');
});

// Review FI-A: an unreadable selection from Home reaches the dock's modal as
// such (the modal then says so), and a later ordinary open does not carry
// it over.
test('an unreadable selection reaches the modal as unreadable, and only for that request', async () => {
  renderDockedPane();
  act(() => {
    dispatchNewChatIntent({
      startWithDefault: true,
      initialPrompt: 'Keep me',
      selection: { context: '__global__', agentSlug: '' } as never,
    });
  });
  await waitFor(() => expect(pickerProps.at(-1)!.selectionInvalid).toBe(true));
  expect(pickerProps.at(-1)!.startWithDefault).toBe(false);
  expect(pickerProps.at(-1)!.initialPrompt).toBe('Keep me');
  act(() => pickerProps.at(-1)!.onClose());
  act(() => {
    dispatchNewChatIntent({});
  });
  await waitFor(() => expect(pickerProps.at(-1)!.selectionInvalid).toBe(false));
});

// Review F3: a dismissed hand-off hands back the dock's draft as the person
// left it there, not the text Home first sent.
test("a dismissed hand-off returns the dock's edited draft", async () => {
  renderDockedPane();
  const onClosed = vi.fn();
  act(() => {
    dispatchNewChatIntent({
      initialPrompt: 'First words',
      selection: { context: '__global__', agentSlug: 'assistant' },
      handoff: { kind: 'skills' },
      onClosed,
    });
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  act(() => pickerProps.at(-1)!.onDraftChange('First words, then more'));
  act(() => pickerProps.at(-1)!.onClose());
  expect(onClosed).toHaveBeenCalledExactlyOnceWith(
    'dismissed',
    'First words, then more',
  );
});

// #5491: text typed in a plain New chat draft survives leaving it, as a
// chat's own draft does, through every plain way back in.
// Leaving New chat by opening a chat from the Chats list is the commonest
// way out; the text comes back on the next New chat like any other leave. It
// stays filed under the Project the draft was for, so opening a chat of
// another Project does not move it.
test('New chat text comes back after leaving it by opening a chat row, in its own Project or another', async () => {
  dockProbe.sessions = [
    { ...chatSession('chat-b'), projectSlug: undefined, title: 'Loose chat' },
    chatSession('chat-a'),
  ];
  activeChatsStore.initChat('chat-b', {
    agentSlug: 'assistant',
    agentName: 'Assistant',
    title: 'Loose chat',
  } as Parameters<typeof activeChatsStore.initChat>[1]);
  activeChatsStore.initChat('chat-a', {
    agentSlug: 'assistant',
    agentName: 'Assistant',
    title: 'Pulse chat',
    projectSlug: 'pulse',
  } as Parameters<typeof activeChatsStore.initChat>[1]);
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});

  for (const [row, text] of [
    [/^Loose chat\b/, 'Outline the errands'],
    [/^Pulse chat\b/, 'Outline the errands, then the trip'],
  ] as const) {
    act(() => {
      dispatchNewChatIntent({});
    });
    await screen.findByRole('region', { name: 'New chat picker' });
    expect(pickerProps.at(-1)!.activeProjectSlug ?? null).toBeNull();
    act(() => pickerProps.at(-1)!.onDraftChange(text));
    fireEvent.click(screen.getAllByRole('button', { name: row })[0]);
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'New chat picker' }),
      ).toBeNull(),
    );
    act(() => {
      dispatchNewChatIntent({});
    });
    await screen.findByRole('region', { name: 'New chat picker' });
    expect(pickerProps.at(-1)!.initialPrompt).toBe(text);
    act(() => pickerProps.at(-1)!.onClose());
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'New chat picker' }),
      ).toBeNull(),
    );
  }
  activeChatsStore.removeChat('chat-b');
});

test('a plain New chat draft keeps its text when left and opened again', async () => {
  openChatA();
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});

  clickDockedNewChat();
  await screen.findByRole('region', { name: 'New chat picker' });
  act(() => pickerProps.at(-1)!.onDraftChange('Plan the release notes'));
  // Dismissed (Escape, Back), then the New chat button again.
  act(() => pickerProps.at(-1)!.onClose());
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  clickDockedNewChat();
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerProps.at(-1)!.initialPrompt).toBe('Plan the release notes');

  // Left for a chat, then a plain open (`/new`, the palette, Cmd+T).
  act(() => pickerProps.at(-1)!.onDraftChange('Plan the release notes v2'));
  act(() => navigationStore.navigate('/', { chat: 'chat-a', dock: 'open' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerProps.at(-1)!.initialPrompt).toBe('Plan the release notes v2');
});

test('a started New chat leaves no text behind, and a request with its own prompt keeps it', async () => {
  renderDockedPane();
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  act(() => pickerProps.at(-1)!.onDraftChange('Kept for later'));
  act(() => pickerProps.at(-1)!.onClose());

  // A request carrying its own prompt (Home's hand-off) shows that prompt,
  // and its text goes back to its sender, not into the kept draft.
  const onClosed = vi.fn();
  act(() => {
    dispatchNewChatIntent({
      initialPrompt: 'From Home',
      selection: { context: '__global__', agentSlug: 'assistant' },
      handoff: { kind: 'skills' },
      onClosed,
    });
  });
  await waitFor(() =>
    expect(pickerProps.at(-1)!.initialPrompt).toBe('From Home'),
  );
  // The real draft reports its text as it mounts.
  act(() => pickerProps.at(-1)!.onDraftChange('From Home'));
  act(() => pickerProps.at(-1)!.onClose());
  expect(onClosed).toHaveBeenCalledExactlyOnceWith('dismissed', 'From Home');
  act(() => {
    dispatchNewChatIntent({});
  });
  await waitFor(() =>
    expect(pickerProps.at(-1)!.initialPrompt).toBe('Kept for later'),
  );

  // Started: the text became the chat's first message, so the next New chat
  // opens empty.
  act(() => {
    pickerProps
      .at(-1)!
      .onSelect(
        { slug: 'assistant', name: 'Assistant' },
        undefined,
        undefined,
        'Kept for later',
      );
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerProps.at(-1)!.initialPrompt).toBeUndefined();
});

// Every field a New chat request (`NewChatIntent`) can carry makes it a
// request with its own payload: it never shows kept text; only a plain open
// does.
const KEPT_SELECTION = { context: '__global__', agentSlug: 'assistant' };
for (const [kind, intent] of [
  ['taskShaping', { taskShaping: true }],
  ['startWithDefault', { startWithDefault: true }],
  ['initialPrompt', { initialPrompt: 'Its own prompt' }],
  ['initialFiles', { initialFiles: [new File(['x'], 'notes.txt')] }],
  ['selection', { selection: KEPT_SELECTION }],
  // On the wire this is a selection that does not parse (`readNewChatIntent`
  // derives `selectionInvalid` from it; the field itself is not read).
  [
    'selectionInvalid',
    { selection: { context: '__global__', agentSlug: '' } as never },
  ],
  ['handoff', { handoff: { kind: 'skills' as const } }],
  ['onClosed', { onClosed: () => {} }],
] as const) {
  test(`a request carrying ${kind} never shows kept New chat text`, async () => {
    renderDockedPane();
    await act(async () => {});
    act(() => {
      dispatchNewChatIntent({});
    });
    await screen.findByRole('region', { name: 'New chat picker' });
    act(() => pickerProps.at(-1)!.onDraftChange('Kept from a plain draft'));
    act(() => pickerProps.at(-1)!.onClose());
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'New chat picker' }),
      ).toBeNull(),
    );
    const before = pickerProps.length;
    act(() => {
      dispatchNewChatIntent(
        intent as Parameters<typeof dispatchNewChatIntent>[0],
      );
    });
    await waitFor(() => expect(pickerProps.length).toBeGreaterThan(before));
    await screen.findByRole('region', { name: 'New chat picker' });
    expect(pickerProps.at(-1)!.initialPrompt).not.toBe(
      'Kept from a plain draft',
    );
  });
}

// Intended: a request's own prompt is the draft's text once it is open; if
// the person dismisses it, that text is kept for the dock's Project like any
// other dismissed draft's, replacing what was kept there before.
test("a dismissed request's own prompt becomes the kept text for its Project", async () => {
  renderDockedPane();
  await act(async () => {});
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  act(() => pickerProps.at(-1)!.onDraftChange('Earlier kept text'));
  act(() => pickerProps.at(-1)!.onClose());
  act(() => {
    dispatchNewChatIntent({ initialPrompt: 'From a link' });
  });
  await waitFor(() =>
    expect(pickerProps.at(-1)!.initialPrompt).toBe('From a link'),
  );
  // The real draft reports its text as it mounts.
  act(() => pickerProps.at(-1)!.onDraftChange('From a link'));
  act(() => pickerProps.at(-1)!.onClose());
  act(() => {
    dispatchNewChatIntent({});
  });
  await waitFor(() =>
    expect(pickerProps.at(-1)!.initialPrompt).toBe('From a link'),
  );
});

// Kept text stays with the scope it was typed in: the Project the draft was
// opened for, or none. It is offered only to a New chat for that same scope.
test('kept New chat text is offered only to a New chat for the same Project, both ways', async () => {
  renderDockedPane();
  await act(async () => {});
  const openPlain = async () => {
    act(() => {
      dispatchNewChatIntent({});
    });
    await screen.findByRole('region', { name: 'New chat picker' });
    return pickerProps.at(-1)!;
  };
  const leave = async (text: string) => {
    act(() => pickerProps.at(-1)!.onDraftChange(text));
    act(() => pickerProps.at(-1)!.onClose());
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'New chat picker' }),
      ).toBeNull(),
    );
  };

  // Typed with no Project, then the dock bound to Pulse: nothing offered.
  expect((await openPlain()).activeProjectSlug ?? null).toBeNull();
  await leave('Notes with no project');
  act(() => deviceSettingsStore.set('chatDockProjectSlug', 'pulse'));
  const inPulse = await openPlain();
  expect(inPulse.activeProjectSlug).toBe('pulse');
  expect(inPulse.initialPrompt).toBeUndefined();

  // Typed for Pulse, then back to no Project: each scope gets its own text.
  await leave('Notes for Pulse');
  act(() => deviceSettingsStore.set('chatDockProjectSlug', null));
  expect((await openPlain()).initialPrompt).toBe('Notes with no project');
  await leave('Notes with no project');
  act(() => deviceSettingsStore.set('chatDockProjectSlug', 'pulse'));
  expect((await openPlain()).initialPrompt).toBe('Notes for Pulse');
});

// A dock that goes away with its draft open (a Station switch or sign-out
// remounts it) must not leave Home believing a draft still covers it, or Home
// would show no composer at all.
test('the ambient dock unmounting with its New chat draft open publishes the draft as closed', async () => {
  const { useDockNewChatDraftOpen } = await import(
    '../dockNewChatDraftPresence'
  );
  const { useState } = await import('react');
  const seen: boolean[] = [];
  function Probe() {
    seen.push(useDockNewChatDraftOpen());
    return null;
  }
  let removeDock: () => void = () => {};
  function DockThatCanGo() {
    const [shown, setShown] = useState(true);
    removeDock = () => setShown(false);
    return shown ? (
      <DockShell>
        {(shellChrome) => (
          <ChatWorkspacePane placement="dock" shellChrome={shellChrome} />
        )}
      </DockShell>
    ) : null;
  }
  renderInProviders(
    <>
      <Probe />
      <DockThatCanGo />
    </>,
  );
  await act(async () => {});
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  await waitFor(() => expect(seen.at(-1)).toBe(true));
  act(() => removeDock());
  expect(screen.queryByRole('region', { name: 'New chat picker' })).toBeNull();
  await waitFor(() => expect(seen.at(-1)).toBe(false));
});

// Home's start composer reads this to step aside for the dock's draft; a
// full-screen pane's draft is not the ambient dock's and says nothing.
test('the ambient dock publishes its open New chat draft, and a full-screen pane does not', async () => {
  const { useDockNewChatDraftOpen } = await import(
    '../dockNewChatDraftPresence'
  );
  const seen: boolean[] = [];
  function Probe() {
    seen.push(useDockNewChatDraftOpen());
    return null;
  }
  navigationStore.navigate('/', { dock: 'open' });
  renderInProviders(
    <>
      <Probe />
      <DockShell>
        {(shellChrome) => (
          <ChatWorkspacePane placement="dock" shellChrome={shellChrome} />
        )}
      </DockShell>
    </>,
  );
  await act(async () => {});
  // #5592: an open dock with no chat shows its own draft, and says so.
  await screen.findByRole('region', { name: 'New chat picker' });
  await waitFor(() => expect(seen.at(-1)).toBe(true));
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  await waitFor(() => expect(seen.at(-1)).toBe(true));
  // Asked for, the draft dismisses back to the dock as it was, which has no
  // chat, so the dock's own draft stands again (its text kept).
  act(() => pickerProps.at(-1)!.onClose());
  await screen.findByRole('region', { name: 'New chat picker' });
  await waitFor(() => expect(seen.at(-1)).toBe(true));
  // Dismissing the dock's own draft folds the dock: nothing is published.
  act(() => pickerProps.at(-1)!.onClose());
  await waitFor(() => expect(seen.at(-1)).toBe(false));
  expect(screen.queryByRole('region', { name: 'New chat picker' })).toBeNull();
  cleanup();

  seen.length = 0;
  renderInProviders(
    <>
      <Probe />
      <ChatWorkspacePane
        placement="fullscreen"
        projectSlug="pulse"
        layoutSlug="coding"
      />
    </>,
  );
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  await act(async () => {});
  expect(seen.every((open) => open === false)).toBe(true);
});

test('a Personal Board draft opens one projectless chat picker and stays unsent after Agent selection', async () => {
  renderDockedPane();
  let claimed = false;
  act(() => {
    claimed = requestProjectChat({
      projectSlug: null,
      source: 'personal-board',
      composerDraft: {
        ...draft,
        message: 'Use propose_personal_board for /boards/daily.',
      },
    });
  });
  expect(claimed).toBe(true);
  await screen.findByRole('region', { name: 'New chat picker' });
  const props = pickerProps.at(-1)!;
  expect(props.activeProjectSlug).toBeNull();
  expect(props.draftContext.items[0].messageLine).toBe(
    'Use propose_personal_board for /boards/daily.',
  );
  expect(createChatSession).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  act(() =>
    props.onSelect(
      { slug: 'assistant', name: 'Assistant' },
      undefined,
      undefined,
      props.draftContext.items[0].messageLine,
    ),
  );
  expect(createChatSession).toHaveBeenCalled();
  expect(updateChat).toHaveBeenCalledWith(
    'new-session',
    expect.objectContaining({
      input: 'Use propose_personal_board for /boards/daily.',
    }),
  );
  expect(sendMessage).not.toHaveBeenCalled();
});

/**
 * The real docked pane publishes the conversation it shows as its pane-opener
 * selection (docs/design/pane-relationships.md), so a preview it opened for
 * one conversation hides while another is on screen. Outside a region pane
 * the opener occurrence is the workspace Chat. Removing the pane's
 * `usePublishOpenerSelection` call fails both assertions.
 */
test('the docked pane publishes the conversation it shows, and follows the selection', async () => {
  dockProbe.sessions = [
    { ...chatSession('chat-a'), conversationId: 'conversation-a' },
    { ...chatSession('chat-b'), conversationId: 'conversation-b' },
  ];
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
  renderDockedPane();
  await waitFor(() =>
    expect(relations?.currentSelection('chat-workspace')).toBe(
      'conversation:conversation-a',
    ),
  );
  act(() => navigationStore.setActiveChat('chat-b'));
  await waitFor(() =>
    expect(relations?.currentSelection('chat-workspace')).toBe(
      'conversation:conversation-b',
    ),
  );
});

// New chat is a draft in the dock's own body, in place of the chat on
// screen, not a dialog stacked over the page: a collapsed dock opens to show
// it, and going to a chat leaves it (the request hears 'dismissed').
test('New chat opens as a draft in the dock body, expanding a collapsed dock; focusing a chat leaves it', async () => {
  dockProbe.sessions = [chatSession('chat-a')];
  navigationStore.navigate('/', { chat: 'chat-a' });
  renderDockedPane();
  await screen.findByTestId('active-chat-body');
  // Collapse it. The region model owns visibility; navigation mirrors it.
  act(() => regionModel!.setRegion('bottom', { visible: false }));
  expect(regionModel!.regions.bottom.visible).toBe(false);

  const onClosed = vi.fn();
  act(() => {
    dispatchNewChatIntent({ initialPrompt: 'Draft words', onClosed });
  });
  const draft = await screen.findByRole('region', { name: 'New chat picker' });
  // In the dock's conversation surface, where the transcript was.
  await waitFor(() => expect(regionModel!.regions.bottom.visible).toBe(true));
  expect(draft.closest('.chat-dock__conversation-surface')).not.toBeNull();
  // The chat it opened over stays mounted under it, hidden and inert.
  const covered = screen.getByTestId('active-chat-body');
  expect(covered.closest('[hidden]')).not.toBeNull();
  expect(covered.closest('[inert]')).not.toBeNull();
  expect(pickerProps.at(-1)!.initialPrompt).toBe('Draft words');

  act(() => {
    openChatsStore.focus({ sessionId: 'chat-a' });
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  expect(onClosed).toHaveBeenCalledExactlyOnceWith('dismissed', undefined);
  expect(screen.getByTestId('active-chat-body')).toBe(covered);
  expect(covered.closest('[hidden]')).toBeNull();
});

// Any route that moves the dock to another chat leaves the draft, not only the
// dock's own focus paths: here the `?chat=` pointer (a toast's Open, a share,
// browser history) names another chat.
test('the dock moving to another chat by any route dismisses the draft with its text', async () => {
  dockProbe.sessions = [chatSession('chat-a'), chatSession('chat-b')];
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
  renderDockedPane();
  await act(async () => {});
  const onClosed = vi.fn();
  act(() => {
    dispatchNewChatIntent({ initialPrompt: 'Keep me', onClosed });
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  act(() => pickerProps.at(-1)!.onDraftChange('Keep me, edited'));

  act(() => navigationStore.setActiveChat('chat-b'));
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  expect(onClosed).toHaveBeenCalledExactlyOnceWith(
    'dismissed',
    'Keep me, edited',
  );
});

// A bare New chat (header, Cmd+T, the palette) while a draft is open keeps
// that draft and focuses it; a request carrying something replaces it.
test.each([false, true])(
  'a plain New chat keeps the open draft and focuses it (mobile=%s); one with a prompt replaces it',
  async (mobile) => {
    dockProbe.mobile = mobile;
    navigationStore.navigate('/', { dock: 'open' });
    renderDockedPane();
    await act(async () => {});
    const onClosed = vi.fn();
    act(() => {
      dispatchNewChatIntent({ initialPrompt: 'Mine', onClosed });
    });
    await screen.findByRole('region', { name: 'New chat picker' });
    const mounts = pickerMounts.length;
    if (mobile) {
      await togglePhoneInbox();
      await screen.findByRole('region', { name: 'Chats' });
      expect(pickerProps.at(-1)!.historyActive).toBe(false);
    }

    act(() => {
      dispatchNewChatIntent({});
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: 'Draft text' }),
      ),
    );
    expect(pickerMounts).toHaveLength(mounts);
    expect(onClosed).not.toHaveBeenCalled();

    act(() => {
      dispatchNewChatIntent({ initialPrompt: 'Something else' });
    });
    await waitFor(() => expect(pickerMounts).toHaveLength(mounts + 1));
    expect(pickerProps.at(-1)!.initialPrompt).toBe('Something else');
    expect(onClosed).toHaveBeenCalledExactlyOnceWith('dismissed', undefined);
  },
);

// Collapsing the dock (as a phone's setup journey does) keeps the draft
// mounted, hidden: its whole state survives, and an automatic start that
// already ran never runs again on reopening.
test('collapsing and reopening the dock keeps the same draft and never re-runs its automatic start', async () => {
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  act(() => {
    dispatchNewChatIntent({
      startWithDefault: true,
      initialPrompt: 'Go once',
      selection: { context: '__global__', agentSlug: 'assistant' },
    });
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(autoStarts).toEqual(['Go once']);
  const mounts = pickerMounts.length;

  act(() => regionModel!.setRegion('bottom', { visible: false }));
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  // Hidden, not gone.
  expect(
    document.querySelector('section[aria-label="New chat picker"]'),
  ).not.toBeNull();

  act(() => regionModel!.setRegion('bottom', { visible: true }));
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerMounts).toHaveLength(mounts);
  expect(autoStarts).toEqual(['Go once']);
});

// Wiring only: a collapsed dock passes `historyActive: false` to its hidden
// draft. The mocked draft holds no Back entry, so the Back half below cannot
// fail here; the real seam is the StartComposerParity test "a draft out of
// view holds no Back entry…".
test('a collapsed dock tells its hidden draft it is out of view (no Back entry)', async () => {
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  const onClosed = vi.fn();
  act(() => {
    dispatchNewChatIntent({ initialPrompt: 'Keep me', onClosed });
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerProps.at(-1)!.historyActive).toBe(true);
  await flushHistory();

  act(() => regionModel!.setRegion('bottom', { visible: false }));
  await flushHistory();
  expect(pickerProps.at(-1)!.historyActive).toBe(false);
  act(() => window.history.back());
  await flushHistory();

  expect(onClosed).not.toHaveBeenCalled();
  expect(
    document.querySelector('section[aria-label="New chat picker"]'),
  ).not.toBeNull();
});

// A chat hydrating into its tab after the draft opened (a cold `?chat=`) is
// the same chat, not the person going somewhere: the draft stays.
test('a cold ?chat= hydrating under an open draft does not dismiss it', async () => {
  dockProbe.sessions = [];
  // The cold lookup for the pointer is still in flight when the tab lands.
  const realFetch = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input instanceof Request ? input.url : input).includes('conv-a')
        ? new Promise<Response>(() => {})
        : realFetch(input, init),
    ),
  );
  navigationStore.navigate('/', { dock: 'open', chat: 'conv-a' });
  renderDockedPane();
  await act(async () => {});
  const onClosed = vi.fn();
  act(() => {
    dispatchNewChatIntent({ initialPrompt: 'Mine', onClosed });
  });
  await screen.findByRole('region', { name: 'New chat picker' });

  // The tab for `?chat=conv-a` arrives: its id differs from the pointer.
  dockProbe.sessions = [{ ...chatSession('chat-a'), conversationId: 'conv-a' }];
  // Re-render the dock so it reads the hydrated tab list.
  act(() => regionModel!.setRegion('bottom', { maximized: true }));
  act(() => navigationStore.updateParams({ probe: '1' }));
  // It did hydrate: the chat is mounted under the draft.
  await screen.findByTestId('active-chat-body');

  expect(onClosed).not.toHaveBeenCalled();
  expect(screen.getByRole('region', { name: 'New chat picker' })).toBeTruthy();
  vi.stubGlobal('fetch', realFetch);
});

// The dock's own cover registration, end to end: the chat under a draft is
// not on screen for turn notifications.
test('the chat a draft covers is not foreground while the draft is open', async () => {
  dockProbe.sessions = [chatSession('chat-a')];
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
  renderDockedPane();
  await act(async () => {});
  const ids = { chatKey: 'chat-a', threadId: 'chat-a' };
  expect(isChatInForeground(ids)).toBe(true);
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(isChatInForeground(ids)).toBe(false);
  act(() => pickerProps.at(-1)!.onClose());
  await waitFor(() => expect(isChatInForeground(ids)).toBe(true));
});

test('the ambient Inbox revokes foreground ownership and clears covered answer selection', async () => {
  dockProbe.mobile = true;
  openChatA();
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
  renderDockedPane();
  const answer = await screen.findByTestId('answer-selection');
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.selectNodeContents(answer);
  selection.removeAllRanges();
  selection.addRange(range);
  const ids = { chatKey: 'chat-a', threadId: 'chat-a' };
  expect(isChatInForeground(ids)).toBe(true);
  expect(selection.toString()).toBe('Ready for review.');
  await togglePhoneInbox();
  await screen.findByRole('region', { name: 'Chats' });
  expect(isChatInForeground(ids)).toBe(false);
  expect(selection.isCollapsed).toBe(true);
  await togglePhoneInbox();
  expect(isChatInForeground(ids)).toBe(true);
});

test('the Inbox does not accept a drop for the hidden chat or retain its drag affordance', async () => {
  dockProbe.mobile = true;
  openChatA();
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
  renderDockedPane();
  await act(async () => {});
  expect(dragFileOverPane()).toBe(true);
  await togglePhoneInbox();
  await screen.findByRole('region', { name: 'Chats' });
  expect(dragFileOverPane()).toBe(false);
  expect(screen.queryByTestId('chat-pane-file-drop-overlay')).toBeNull();
});

function addSavedConversation() {
  paneQueryClient!.setQueryData(orchestrationQueries.sessions().queryKey, [
    {
      threadId: 'saved-thread',
      conversationId: 'saved-conversation',
      assignedAgentSlug: 'assistant',
      displayTitle: 'Saved conversation',
      projectSlug: 'pulse',
      provider: 'claude',
      status: 'idle',
      controlMode: 'station-owned',
      answerability: { answerable: true },
      isLoaded: true,
      isPersisted: true,
      eventCount: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ]);
}

function savedDockResolution(
  id: string,
  title: string,
): ConversationOpenResolution {
  const conversation: ConversationListItem = {
    id,
    source: 'runtime',
    agentSlug: agentId('assistant'),
    title,
    projectSlug: 'pulse',
    createdAt: '2026-12-06T12:00:00.000Z',
    updatedAt: '2026-12-06T12:01:00.000Z',
    messageCount: 1,
    mutable: true,
    answerability: { answerable: true },
  };
  return {
    status: 'resolved',
    conversation,
    currentSessionId: id,
    transcript: { available: true, owner: 'runtime', messageCount: 1 },
    canContinue: true,
    answerability: { answerable: true },
    recoveryActions: [],
  };
}

function mockSavedDockOpen(id: string, title: string, tabId: string) {
  const fetchBefore = globalThis.fetch;
  const resolution = savedDockResolution(id, title);
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith(`/api/conversations/${id}/open`)
        ? Promise.resolve(Response.json({ success: true, data: resolution }))
        : fetchBefore(input, init),
    ),
  );
  openConversationAction.mockImplementationOnce(async (...args) => {
    dockProbe.sessions.push({
      ...chatSession(tabId),
      conversationId: id,
      title: 'New chat',
    });
    activeChatsStore.initChat(tabId, {
      agentSlug: resolution.conversation.agentSlug,
      agentName: 'Assistant',
      title: 'New chat',
      conversationId: id,
      projectSlug: 'pulse',
    });
    args[8]?.initialized(tabId);
    return tabId;
  });
  updateChat.mockImplementation((id, patch) =>
    activeChatsStore.updateChat(id, patch),
  );
  return () => vi.stubGlobal('fetch', fetchBefore);
}

test('Inbox selects a cold saved chat with its authoritative title', async () => {
  dockProbe.mobile = true;
  openChatA();
  const restore = mockSavedDockOpen(
    'saved-conversation',
    'Saved Station title',
    'late-saved-tab',
  );
  try {
    navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
    renderDockedPane();
    await act(async () => {});
    act(addSavedConversation);
    await togglePhoneInbox();
    fireEvent.click(
      await screen.findByRole('button', { name: /^Saved conversation\b/ }),
    );
    await waitFor(() => {
      expect(navigationStore.getSnapshot().activeChat).toBe(
        'saved-conversation',
      );
      expect(activeChatsStore.getSnapshot()['late-saved-tab']?.title).toBe(
        'Saved Station title',
      );
    });
  } finally {
    restore();
  }
});

test('a desktop Inbox open superseded by focusing another tab stays quiet', async () => {
  openChatA();
  dockProbe.sessions.push({ ...chatSession('chat-b'), title: 'Other tab' });
  activeChatsStore.initChat('chat-b', {
    agentSlug: agentId('assistant'),
    agentName: 'Assistant',
    title: 'Other tab',
    projectSlug: 'pulse',
  });
  let finishOpen!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    finishOpen = resolve;
  });
  const openRead = vi.fn(() => response);
  const fetchBefore = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/api/conversations/saved-conversation/open')
        ? openRead()
        : fetchBefore(input, init),
    ),
  );
  try {
    navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
    renderDockedPane();
    act(addSavedConversation);
    const inbox = await screen.findByRole('complementary', { name: 'Chats' });
    fireEvent.click(
      await within(inbox).findByRole('button', {
        name: /^Saved conversation\b/,
      }),
    );
    await waitFor(() => expect(openRead).toHaveBeenCalledOnce());
    act(() => openChatsStore.focus({ sessionId: 'chat-b' }));
    await waitFor(() =>
      expect(navigationStore.getSnapshot().activeChat).toBe('chat-b'),
    );
    await act(async () => {
      finishOpen(
        Response.json({
          success: true,
          data: savedDockResolution('saved-conversation', 'Saved conversation'),
        }),
      );
    });
    expect(
      within(inbox).getByRole('button', { name: /^Saved conversation\b/ }),
    ).toBeTruthy();
    expect(navigationStore.getSnapshot().activeChat).toBe('chat-b');
    expect(openConversationAction).not.toHaveBeenCalled();
    expect(
      toastStore.getSnapshot().map(({ message }) => message),
    ).not.toContain('Could not open this conversation. Try again.');
  } finally {
    vi.stubGlobal('fetch', fetchBefore);
  }
});

test('an Inbox row without its execution Session opens the recovery notice', async () => {
  openChatA();
  const id = 'saved-conversation';
  const { conversation } = savedDockResolution(id, 'Saved conversation');
  const resolution: ConversationOpenResolution = {
    status: 'missing-session',
    conversation,
    transcript: { available: false, owner: 'runtime' },
    canContinue: false,
    answerability: { answerable: true },
    recoveryActions: ['retry', 'start-new'],
  };
  const fetchBefore = globalThis.fetch;
  const openRead = vi.fn(async () =>
    Response.json({ success: true, data: resolution }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith(`/api/conversations/${id}/open`)
        ? openRead()
        : fetchBefore(input, init),
    ),
  );
  try {
    navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
    renderDockedPane();
    act(addSavedConversation);
    const inbox = await screen.findByRole('complementary', { name: 'Chats' });
    fireEvent.click(
      await within(inbox).findByRole('button', {
        name: /^Saved conversation\b/,
      }),
    );
    await waitFor(() => expect(openRead).toHaveBeenCalledOnce());
    const readOnly = await screen.findByText('This chat is read-only.');
    expect(readOnly.getAttribute('title')).toBe('Saved conversation');
    expect(isInaccessible(readOnly)).toBe(false);
    expect(
      isInaccessible(
        screen.getByText('Its execution session is no longer available.'),
      ),
    ).toBe(false);
    expect(screen.getByRole('button', { name: /^Retry$/ })).toBeTruthy();
    expect(openConversationAction).not.toHaveBeenCalled();
  } finally {
    vi.stubGlobal('fetch', fetchBefore);
  }
});

test('a real failed history open stays at Inbox instead of falling back to the imported reader', async () => {
  dockProbe.mobile = true;
  openChatA();
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
  renderDockedPane();
  await act(async () => {});
  act(addSavedConversation);
  await togglePhoneInbox();
  const saved = await screen.findByRole('button', {
    name: /^Saved conversation\b/,
  });
  fireEvent.click(saved);
  await waitFor(() =>
    expect(toastStore.getSnapshot().map(({ message }) => message)).toContain(
      'Could not open this conversation. Try again.',
    ),
  );
  expect(openConversationAction).toHaveBeenCalledOnce();
  expect(screen.getByRole('region', { name: 'Chats' })).toBeTruthy();
  expect(navigationStore.getSnapshot().activeChat).toBe('chat-a');
});

test.each([false, true])(
  'the global picker routes only a current selection; a routed open keeps the new-chat Project (deferred: %s)',
  async (deferred) => {
    openChatA();
    const conversation: ConversationListItem = {
      id: 'other-conversation',
      source: 'runtime',
      agentSlug: agentId('assistant'),
      title: 'Other Project conversation',
      projectSlug: 'other',
      mutable: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messageCount: 2,
      answerability: { answerable: true },
    };
    const resolution: ConversationOpenResolution = {
      status: 'resolved',
      conversation,
      currentSessionId: conversation.id,
      transcript: { available: true, owner: 'runtime', messageCount: 2 },
      canContinue: true,
      answerability: { answerable: true },
      recoveryActions: [],
    };
    dockProbe.sessions.push({
      ...chatSession('chat-b'),
      conversationId: conversation.id,
      projectSlug: 'other',
      title: conversation.title,
    });
    activeChatsStore.initChat('chat-b', {
      agentSlug: agentId('assistant'),
      agentName: 'Assistant',
      title: conversation.title,
      projectSlug: 'other',
      conversationId: conversation.id,
    });
    let resolveOpen: (() => void) | undefined;
    const fetchBefore = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.endsWith('/api/conversations/other-conversation/open')) {
          if (deferred)
            await new Promise<void>((resolve) => {
              resolveOpen = resolve;
            });
          return Response.json({ success: true, data: resolution });
        }
        return fetchBefore(input, init);
      }),
    );
    try {
      navigationStore.setLayout('pulse', 'workbench');
      navigationStore.setActiveChat('chat-a');
      // Entering Pulse's workspace chose Pulse for new chats.
      expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('pulse');
      renderInProviders(<RouteScopedChatPane />);
      await act(async () => {});
      act(() =>
        paneQueryClient!.setQueryData(
          conversationQueries.inventory().queryKey,
          {
            pages: [{ items: [conversation], hasMore: false }],
            pageParams: [undefined],
          },
        ),
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'More dock actions' }),
      );
      fireEvent.click(
        await screen.findByRole('menuitem', { name: /^Open chat/ }),
      );
      await screen.findByRole('dialog', { name: 'Open chat' });
      fireEvent.click(
        screen.getByRole('button', { name: /Other Project conversation/ }),
      );
      if (deferred) {
        await waitFor(() => expect(resolveOpen).toBeDefined());
        fireEvent.keyDown(document, { key: 'Escape' });
        await waitFor(() =>
          expect(
            screen.queryByRole('dialog', { name: 'Open chat' }),
          ).toBeNull(),
        );
        act(() => dispatchNewChatIntent({}));
        await screen.findByRole('region', { name: 'New chat picker' });
        await act(async () => resolveOpen!());
        expect(navigationStore.getSnapshot().activeChat).toBe('chat-a');
        expect(navigationStore.getSnapshot().pathname).toContain(
          '/projects/pulse/',
        );
        expect(
          screen.getByRole('region', { name: 'New chat picker' }),
        ).toBeTruthy();
        return;
      }
      await waitFor(() =>
        expect(navigationStore.getSnapshot().pathname).toContain(
          '/projects/other/',
        ),
      );
      await waitFor(() =>
        expect(navigationStore.getSnapshot().activeChat).toBe(conversation.id),
      );
      expect(navigationStore.getSnapshot().pathname).toContain(
        '/projects/other/',
      );
      // Opening an existing conversation routes to its own Project without
      // replacing the Project chosen for new chats.
      expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('pulse');
      expect(openConversationAction).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal('fetch', fetchBefore);
    }
  },
);

test.each(['another-chat', 'new-chat', 'same-loading-chat'] as const)(
  'a delayed saved open preserves healthy hydration after selecting %s',
  async (next) => {
    dockProbe.mobile = true;
    openChatA();
    dockProbe.sessions.push({
      ...chatSession('chat-b'),
      title: 'Later conversation',
    });
    activeChatsStore.initChat('chat-b', {
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title: 'Later conversation',
      projectSlug: 'pulse',
    } as Parameters<typeof activeChatsStore.initChat>[1]);
    let finishOpen: ((id: string) => void) | undefined;
    let hydration: Parameters<ReturnType<typeof useOpenConversation>>[8];
    openConversationAction.mockImplementationOnce((...args) => {
      hydration = args[8];
      activeChatsStore.initChat('late-saved-tab', {
        agentSlug: agentId('assistant'),
        agentName: 'Assistant',
        title: 'Hydrating saved chat',
        conversationId: 'saved-conversation',
        projectSlug: 'pulse',
      });
      hydration!.initialized('late-saved-tab');
      return new Promise<string>((resolve) => {
        finishOpen = (id) => {
          if (hydration!.current())
            activeChatsStore.updateChat(id, {
              messages: [
                { role: 'assistant', content: 'Hydrated saved history' },
              ],
            });
          resolve(id);
        };
      });
    });
    navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
    renderDockedPane();
    await act(async () => {});
    act(addSavedConversation);
    await togglePhoneInbox();
    fireEvent.click(
      await screen.findByRole('button', { name: /^Saved conversation\b/ }),
    );
    await waitFor(() => expect(finishOpen).toBeDefined());
    if (next === 'same-loading-chat') {
      dockProbe.sessions.push({
        ...chatSession('late-saved-tab'),
        conversationId: 'saved-conversation',
        title: 'Loading saved chat',
      });
      activeChatsStore.initChat('late-saved-tab', {
        title: 'Loading saved chat',
        agentSlug: agentId('assistant'),
        agentName: 'Assistant',
        conversationId: 'saved-conversation',
        projectSlug: 'pulse',
      });
      await togglePhoneInbox();
      await togglePhoneInbox();
      act(() => openChatsStore.focus({ sessionId: 'late-saved-tab' }));
    } else if (next === 'another-chat')
      fireEvent.click(
        screen.getByRole('button', { name: /^Later conversation\b/ }),
      );
    else act(() => dispatchNewChatIntent({}));
    if (next === 'another-chat')
      expect(navigationStore.getSnapshot().activeChat).toBe('chat-b');
    else if (next === 'new-chat')
      await screen.findByRole('region', { name: 'New chat picker' });
    else
      expect(navigationStore.getSnapshot().activeChat).toBe(
        'saved-conversation',
      );
    expect(hydration!.current()).toBe(true);
    await act(async () => finishOpen!('late-saved-tab'));
    expect(
      activeChatsStore.getSnapshot()['late-saved-tab']?.conversationId,
    ).toBe('saved-conversation');
    expect(activeChatsStore.getSnapshot()['late-saved-tab']?.messages).toEqual([
      { role: 'assistant', content: 'Hydrated saved history' },
    ]);
    if (next === 'another-chat')
      expect(navigationStore.getSnapshot().activeChat).toBe('chat-b');
    else if (next === 'same-loading-chat')
      expect(navigationStore.getSnapshot().activeChat).toBe(
        'saved-conversation',
      );
    else {
      expect(
        screen.getByRole('region', { name: 'New chat picker' }),
      ).toBeTruthy();
      expect(navigationStore.getSnapshot().activeChat).toBe('chat-a');
    }
  },
);

test.each(['external-history', 'url-lookup', 'url-history'] as const)(
  'a pending %s open cannot replace a later New chat draft',
  async (entry) => {
    dockProbe.mobile = true;
    openChatA();
    let finishHistory: ((id: string) => void) | undefined;
    let finishLookup: (() => void) | undefined;
    openConversationAction.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finishHistory = resolve;
        }),
    );
    const fetchBefore = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.endsWith('/api/conversations/cold-conversation')) {
          if (entry === 'url-lookup')
            await new Promise<void>((resolve) => {
              finishLookup = resolve;
            });
          return Response.json({
            success: true,
            data: {
              id: 'cold-conversation',
              agentSlug: 'assistant',
              projectSlug: 'other',
            },
          });
        }
        return fetchBefore(input, init);
      }),
    );
    try {
      navigationStore.navigate('/', {
        dock: 'open',
        chat: entry === 'external-history' ? 'chat-a' : 'cold-conversation',
      });
      renderDockedPane();
      await act(async () => {});
      if (entry === 'external-history')
        act(() =>
          openChatsStore.focus({
            conversationId: 'cold-conversation',
            agentSlug: 'assistant',
            projectSlug: 'other',
            threadId: 'cold-thread',
          }),
        );
      await waitFor(() =>
        expect(
          entry === 'url-lookup' ? finishLookup : finishHistory,
        ).toBeDefined(),
      );
      act(() => dispatchNewChatIntent({}));
      await screen.findByRole('region', { name: 'New chat picker' });
      await act(async () => {
        if (entry === 'url-lookup') finishLookup!();
        else finishHistory!('late-cold-tab');
      });
      expect(
        screen.getByRole('region', { name: 'New chat picker' }),
      ).toBeTruthy();
      expect(navigationStore.getSnapshot().activeChat).toBe(
        entry === 'external-history' ? 'chat-a' : 'cold-conversation',
      );
      expect(navigationStore.getSnapshot().pathname).toBe('/');
      if (entry === 'url-lookup')
        expect(openConversationAction).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal('fetch', fetchBefore);
    }
  },
);

test.each(['timer', 'catalog'] as const)(
  'a cold URL %s retry cannot renew selection after New chat',
  async (retry) => {
    dockProbe.mobile = true;
    dockProbe.agentsLoaded = retry !== 'catalog';
    openChatA();
    let releaseLookup: (() => void) | undefined;
    let lookupCount = 0;
    const fetchBefore = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.endsWith('/api/conversations/cold-conversation')) {
          lookupCount += 1;
          if (lookupCount === 1) {
            await new Promise<void>((resolve) => {
              releaseLookup = resolve;
            });
            if (retry === 'timer')
              return Response.json(
                { success: false, error: 'Temporary failure' },
                { status: 503 },
              );
          }
          return Response.json({
            success: true,
            data: {
              id: 'cold-conversation',
              agentSlug: 'assistant',
              projectSlug: 'other',
            },
          });
        }
        return fetchBefore(input, init);
      }),
    );
    try {
      navigationStore.navigate('/', {
        dock: 'open',
        chat: 'cold-conversation',
      });
      renderDockedPane();
      await waitFor(() => expect(releaseLookup).toBeDefined());
      await act(async () => releaseLookup!());
      act(() => {
        dispatchNewChatIntent({});
        dockProbe.agentsLoaded = true;
      });
      await screen.findByRole('region', { name: 'New chat picker' });
      if (retry === 'timer')
        await act(
          async () => new Promise((resolve) => setTimeout(resolve, 350)),
        );
      await act(async () => {});
      expect(lookupCount).toBe(1);
      expect(openConversationAction).not.toHaveBeenCalled();
      expect(navigationStore.getSnapshot().activeChat).toBe(
        'cold-conversation',
      );
      expect(
        screen.getByRole('region', { name: 'New chat picker' }),
      ).toBeTruthy();
    } finally {
      vi.stubGlobal('fetch', fetchBefore);
    }
  },
);

// The draft owns a file dropped on it; the chat it covers must not take it.
test('the covered chat does not take file drops while a draft is open', async () => {
  dockProbe.sessions = [chatSession('chat-a')];
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
  renderDockedPane();
  await act(async () => {});
  expect(dragFileOverPane(), 'the active chat refused a file').toBe(true);
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(dragFileOverPane(), 'the covered chat took a file').toBe(false);
});

// Coming back from a setup journey that collapsed the dock shows the draft.
test('returning from setup reveals a collapsed dock’s draft', async () => {
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  act(() => {
    dispatchNewChatIntent({ initialPrompt: 'Mine' });
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  act(() => regionModel!.setRegion('bottom', { visible: false }));
  expect(regionModel!.regions.bottom.visible).toBe(false);
  act(() => pickerProps.at(-1)!.onReturnFromSetup());
  await waitFor(() => expect(regionModel!.regions.bottom.visible).toBe(true));
  await screen.findByRole('region', { name: 'New chat picker' });
});

// A send admission completing in another chat moves the dock
// (`onSessionMigrate`); that is not the person leaving the draft.
test('a send admission moving the dock does not dismiss the open draft', async () => {
  dockProbe.sessions = [chatSession('chat-a'), chatSession('chat-b')];
  navigationStore.navigate('/', { dock: 'open', chat: 'chat-b' });
  renderDockedPane();
  await act(async () => {});
  const onClosed = vi.fn();
  act(() => {
    dispatchNewChatIntent({ initialPrompt: 'Mine', onClosed });
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(sendAdmission.onActiveSessionChange).toBeTypeOf('function');
  act(() => sendAdmission.onActiveSessionChange!('chat-a'));
  await act(async () => {});
  expect(onClosed).not.toHaveBeenCalled();
  expect(screen.getByRole('region', { name: 'New chat picker' })).toBeTruthy();
});

// The draft's own project chip is the one destination: the header's project
// controls stand down while it is open, on desktop and on a phone.
test('the header shows no project destination while a draft is open', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'pulse');
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  expect(screen.queryByRole('button', { name: /^New chats:/ })).toBeNull();
  expect(
    within(screen.getByRole('complementary', { name: 'Chats' })).getByRole(
      'button',
      { name: 'New chat' },
    ),
  ).toBeTruthy();
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(screen.queryByRole('button', { name: /^New chats:/ })).toBeNull();
  act(() => pickerProps.at(-1)!.onClose());
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  expect(screen.queryByRole('button', { name: /^New chats:/ })).toBeNull();
  expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('pulse');
  cleanup();

  dockProbe.mobile = true;
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
});

// A phone opens the draft full height from a half sheet; a dismissed draft
// gives the half sheet back, maximize memory included. A started one stays.
test('a phone draft dismissed from a half sheet restores the half sheet', async () => {
  dockProbe.mobile = true;
  dockProbe.sessions = [chatSession('new-session')];
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  act(() => regionModel!.setRegion('bottom', { maximized: false }));
  act(() => navigationStore.setDockState(true, false));
  expect(navigationStore.lastDockMaximized).toBe(false);

  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  await waitFor(() => expect(regionModel!.regions.bottom.maximized).toBe(true));

  act(() => pickerProps.at(-1)!.onClose());
  await waitFor(() =>
    expect(regionModel!.regions.bottom.maximized).toBe(false),
  );
  expect(regionModel!.regions.bottom.visible).toBe(true);
  expect(navigationStore.lastDockMaximized).toBe(false);
  expect(
    new URLSearchParams(window.location.search).get('maximize'),
  ).toBeNull();

  // Started: a phone keeps the new chat full screen (#4391); only the
  // dismissed draft above returned to the half sheet.
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  await waitFor(() => expect(regionModel!.regions.bottom.maximized).toBe(true));
  act(() => {
    pickerProps
      .at(-1)!
      .onSelect(
        { slug: 'assistant', name: 'Assistant' },
        undefined,
        undefined,
        'Go',
      );
  });
  await act(async () => {});
  expect(createChatSession).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(regionModel!.regions.bottom.maximized).toBe(true));
  expect(regionModel!.regions.bottom.visible).toBe(true);
  // The full-screen chat is also what the dock remembers on a phone.
  expect(navigationStore.lastDockMaximized).toBe(true);
});

// The covered chat's project-mismatch note stands down while a draft is open.
test('the phone header hides the chat’s project facts only while a draft is open', async () => {
  dockProbe.mobile = true;
  openForeignChatInPulseBoundDock();
  await screen.findByTestId('mobile-dock-mismatch');
  const mismatch = () =>
    screen.getByTestId('mobile-dock-mismatch').textContent ?? '';
  expect(mismatch()).not.toBe('');
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(mismatch()).toBe('');
  act(() => pickerProps.at(-1)!.onClose());
  await waitFor(() => expect(mismatch()).not.toBe(''));
});

// Leaving a phone draft for a chat is going to that chat: the dock that the
// draft opened full height must stay open, not fold back to how it was.
test('a phone draft left for another chat keeps the dock open on that chat', async () => {
  dockProbe.mobile = true;
  dockProbe.sessions = [chatSession('chat-a')];
  navigationStore.navigate('/', { dock: null });
  renderDockedPane();
  await act(async () => {});
  act(() => regionModel!.setRegion('bottom', { visible: false }));
  expect(regionModel!.regions.bottom.visible).toBe(false);

  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(regionModel!.regions.bottom.visible).toBe(true);

  // A toast's Open: the URL names the chat and an open dock.
  act(() => navigationStore.updateParams({ dock: 'open', chat: 'chat-a' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  await act(async () => {});
  expect(regionModel!.regions.bottom.visible).toBe(true);
  const body = await screen.findByTestId('active-chat-body');
  expect(body.closest('[hidden]')).toBeNull();
});

// Start navigates to its new chat while the draft still holds its Back entry;
// that navigation collapses the entry through the draft's own close. The
// draft has already started by then, so the close must not restore the
// phone dock's earlier (closed) size or tell the requester 'dismissed'.
test('a phone draft started from a closed dock opens its chat full screen', async () => {
  dockProbe.mobile = true;
  dockProbe.sessions = [chatSession('new-session')];
  navigationStore.navigate('/', { dock: null });
  renderDockedPane();
  await act(async () => {});
  // Closed, remembering a half sheet.
  act(() => navigationStore.setDockState(false, false));
  act(() =>
    regionModel!.setRegion('bottom', { visible: false, maximized: false }),
  );
  const outcomes: string[] = [];
  act(() => {
    dispatchNewChatIntent({ onClosed: (outcome) => outcomes.push(outcome) });
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(regionModel!.regions.bottom.visible).toBe(true);
  // The real draft holds a Back entry closed by its own onClose.
  const draft = pickerProps.at(-1)!;
  const release = registerDialogHistory('draft-under-test', () =>
    draft.onClose(),
  );
  act(() => {
    pickerProps
      .at(-1)!
      .onSelect(
        { slug: 'assistant', name: 'Assistant' },
        undefined,
        undefined,
        'Go',
      );
  });
  release();
  await act(async () => {});
  expect(outcomes).toEqual(['started']);
  expect(regionModel!.regions.bottom.visible).toBe(true);
  // A phone keeps the started chat full screen (#4391), whatever size the
  // closed dock remembered.
  expect(regionModel!.regions.bottom.maximized).toBe(true);
  expect(new URL(window.location.href).searchParams.get('chat')).toBe(
    'new-session',
  );
});

// Start hands focus to the new chat's composer (`requestComposerFocus`),
// not back to whatever opened the draft.
test('Start focuses the new chat’s composer', async () => {
  dockProbe.sessions = [chatSession('new-session')];
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  act(() => {
    pickerProps
      .at(-1)!
      .onSelect(
        { slug: 'assistant', name: 'Assistant' },
        undefined,
        undefined,
        'Go',
      );
  });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: 'Chat composer' }),
    ),
  );
});

// #5592: no "No chat open" card. An open dock with no chat shows its New
// chat draft, ready to type; nothing is created until it is sent.
test('an open dock with no chat shows its New chat draft and starts nothing until sent', async () => {
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(screen.queryByText('No chat open')).toBeNull();
  expect(createChatSession).not.toHaveBeenCalled();

  act(() => {
    pickerProps
      .at(-1)!
      .onSelect(
        { slug: 'assistant', name: 'Assistant' },
        undefined,
        undefined,
        'Go',
      );
  });
  await act(async () => {});
  expect(createChatSession).toHaveBeenCalledTimes(1);
});

test('dismissing the dock’s own draft folds the dock to its toolbar and it stays folded', async () => {
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  await screen.findByRole('region', { name: 'New chat picker' });

  act(() => pickerProps.at(-1)!.onClose());
  await waitFor(() =>
    expect(navigationStore.getSnapshot().isDockOpen).toBe(false),
  );
  await act(async () => {});
  // Folded, the dock has no pane to fill: the draft does not come back.
  expect(screen.queryByRole('region', { name: 'New chat picker' })).toBeNull();
  expect(createChatSession).not.toHaveBeenCalled();
});

test('a page change that opens a chat leaves the dock’s own draft for it, with the dock open', async () => {
  dockProbe.sessions = [chatSession('chat-a')];
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  await screen.findByRole('region', { name: 'New chat picker' });
  // Without a chat to go to, the draft stays.
  let handled: boolean | undefined;
  act(() => {
    navigationStore.navigate('/projects/pulse');
    handled = pickerProps.at(-1)!.onPageChange();
  });
  expect(handled).toBe(true);
  expect(screen.getByRole('region', { name: 'New chat picker' })).toBeTruthy();

  act(() => {
    navigationStore.navigate('/', { chat: 'chat-a', dock: 'open' });
    handled = pickerProps.at(-1)!.onPageChange();
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  expect(handled).toBe(true);
  expect(navigationStore.getSnapshot().isDockOpen).toBe(true);
});

test('the dock’s own draft stays with the Project it was written for, and an empty one follows the page', async () => {
  navigationStore.navigate('/projects/pulse', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  await screen.findByRole('region', { name: 'New chat picker' });
  const project = () => pickerProps.at(-1)!.activeProjectSlug;
  expect(project()).toBe('pulse');

  // Nothing written: another Project's page makes it that Project's.
  act(() => navigationStore.navigate('/projects/other'));
  expect(project()).toBe('other');
  act(() => navigationStore.navigate('/projects/pulse'));
  expect(project()).toBe('pulse');

  act(() => pickerProps.at(-1)!.onDraftChange('Round the tide times'));
  act(() => navigationStore.navigate('/projects/other'));
  expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('other');
  expect(project()).toBe('pulse');
  // New chat returns to the open draft, and does not move it either.
  act(() => {
    dispatchNewChatIntent({});
  });
  expect(project()).toBe('pulse');

  // Dismissed on the other page, its text is still the first Project's.
  act(() => pickerProps.at(-1)!.onClose());
  await act(async () => {});
  act(() => {
    dispatchNewChatIntent({});
  });
  await waitFor(() => expect(project()).toBe('other'));
  expect(pickerProps.at(-1)!.initialPrompt).toBeUndefined();
  act(() => pickerProps.at(-1)!.onClose());
  await act(async () => {});
  act(() => navigationStore.navigate('/projects/pulse'));
  act(() => {
    dispatchNewChatIntent({});
  });
  await waitFor(() => expect(project()).toBe('pulse'));
  expect(pickerProps.at(-1)!.initialPrompt).toBe('Round the tide times');
});

test('a Project chosen on the page moves the dock’s written draft, and its text with it', async () => {
  navigationStore.navigate('/projects/pulse', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  await screen.findByRole('region', { name: 'New chat picker' });
  const project = () => pickerProps.at(-1)!.activeProjectSlug;
  act(() => pickerProps.at(-1)!.onDraftChange('Round the tide times'));

  // The draft's chip writes this setting (`useBindStartProject`).
  act(() => deviceSettingsStore.set('chatDockProjectSlug', 'other'));
  expect(project()).toBe('other');

  // From there it is that Project's draft: a page change does not move it.
  act(() => navigationStore.navigate('/'));
  act(() => navigationStore.navigate('/projects/pulse'));
  expect(project()).toBe('other');

  // Back on that page, its chip names the Project the dock already shows.
  act(() => pickerProps.at(-1)!.onProjectChosen('pulse'));
  expect(project()).toBe('pulse');

  act(() => pickerProps.at(-1)!.onClose());
  await act(async () => {});
  act(() => {
    dispatchNewChatIntent({});
  });
  await waitFor(() =>
    expect(pickerProps.at(-1)!.initialPrompt).toBe('Round the tide times'),
  );
  expect(project()).toBe('pulse');
});

test('a draft started from another Project’s page leaves no text behind in its own', async () => {
  navigationStore.navigate('/projects/pulse', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  await screen.findByRole('region', { name: 'New chat picker' });
  // Kept once already: the dock folded over it and was opened again.
  act(() => pickerProps.at(-1)!.onDraftChange('Round the tide times'));
  act(() => pickerProps.at(-1)!.onClose());
  await waitFor(() =>
    expect(navigationStore.getSnapshot().isDockOpen).toBe(false),
  );
  act(() => navigationStore.setDockState(true));
  await waitFor(() =>
    expect(pickerProps.at(-1)!.initialPrompt).toBe('Round the tide times'),
  );
  act(() => pickerProps.at(-1)!.onDraftChange('Round the tide times'));

  act(() => navigationStore.navigate('/projects/other'));
  expect(pickerProps.at(-1)!.activeProjectSlug).toBe('pulse');
  act(() => {
    pickerProps
      .at(-1)!
      .onSelect(
        { slug: 'assistant', name: 'Assistant' },
        'pulse',
        'Pulse',
        'Round the tide times',
      );
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );

  act(() => navigationStore.navigate('/projects/pulse'));
  act(() => {
    dispatchNewChatIntent({});
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerProps.at(-1)!.activeProjectSlug).toBe('pulse');
  expect(pickerProps.at(-1)!.initialPrompt).toBeUndefined();
});

test('a file alone keeps the dock’s own draft with its Project', async () => {
  navigationStore.navigate('/projects/pulse', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  await screen.findByRole('region', { name: 'New chat picker' });
  act(() => pickerProps.at(-1)!.onDraftChange('', true));
  act(() => navigationStore.navigate('/projects/other'));
  expect(pickerProps.at(-1)!.activeProjectSlug).toBe('pulse');
});

test('a phone keeps its Chats list and a hidden layout does not open a draft', async () => {
  dockProbe.mobile = true;
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  expect(screen.queryByRole('region', { name: 'New chat picker' })).toBeNull();
  cleanup();
  dockProbe.mobile = false;
  renderPane('pulse', false);
  await act(async () => {});
  expect(screen.queryByRole('region', { name: 'New chat picker' })).toBeNull();
});

test('an idle Coding pane opens its Project draft and never folds the ambient dock', async () => {
  navigationStore.navigate('/', { dock: 'open' });
  renderPane('pulse');
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(pickerProps.at(-1)!.activeProjectSlug).toBe('pulse');
  expect(pickerProps.at(-1)!.historyActive).toBe(true);
  expect(pickerProps.at(-1)!.holdBackEntry).toBe(false);
  expect(screen.queryByText('No chat open')).toBeNull();
  act(() => pickerProps.at(-1)!.onClose());
  expect(navigationStore.getSnapshot().isDockOpen).toBe(true);
  expect(screen.getByRole('region', { name: 'New chat picker' })).toBeTruthy();
  expect(createChatSession).not.toHaveBeenCalled();
});

test('the same draft owns setup when the catalog is empty', async () => {
  dockProbe.agents = [];
  renderPane('pulse');
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(createChatSession).not.toHaveBeenCalled();
});

test('a Project-requested draft over the dock’s own draft dismisses as a requested one', async () => {
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  await screen.findByRole('region', { name: 'New chat picker' });
  act(() => {
    requestProjectChat({
      projectSlug: 'pulse',
      projectName: 'Pulse',
      source: 'new-plugin',
      composerDraft: draft,
    });
  });
  await screen.findByRole('region', { name: 'New chat picker' });
  // Requested, it is not the dock's own draft: dismissing it does not fold
  // the dock. The dock's own draft then stands, and that one folds it.
  act(() => pickerProps.at(-1)!.onClose());
  await screen.findByRole('region', { name: 'New chat picker' });
  expect(navigationStore.getSnapshot().isDockOpen).toBe(true);
  act(() => pickerProps.at(-1)!.onClose());
  await waitFor(() =>
    expect(navigationStore.getSnapshot().isDockOpen).toBe(false),
  );
  await act(async () => {});
  expect(screen.queryByRole('region', { name: 'New chat picker' })).toBeNull();
});

test('opening conversation history replaces the dock’s own draft', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'pulse');
  navigationStore.navigate('/', { dock: 'open' });
  renderDockedPane();
  await act(async () => {});
  await screen.findByRole('region', { name: 'New chat picker' });

  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Chats' })).getByRole(
      'button',
      { name: 'Browse all conversations' },
    ),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull(),
  );
  // History holds the pane; the dock's own draft does not come back under it.
  await act(async () => {});
  expect(screen.queryByRole('region', { name: 'New chat picker' })).toBeNull();
  expect(createChatSession).not.toHaveBeenCalled();
});

test('History opens the saved title and selects that chat from an empty dock', async () => {
  const conversation: ConversationListItem = {
    id: 'saved-conversation',
    source: 'runtime',
    agentSlug: agentId('assistant'),
    title: 'Saved conversation',
    createdAt: '2026-12-06T12:00:00.000Z',
    updatedAt: '2026-12-06T12:01:00.000Z',
    messageCount: 1,
    mutable: true,
    answerability: { answerable: true },
  };
  const resolution: ConversationOpenResolution = {
    status: 'resolved',
    conversation,
    currentSessionId: conversation.id,
    transcript: { available: true, owner: 'runtime', messageCount: 1 },
    canContinue: true,
    answerability: { answerable: true },
    recoveryActions: [],
  };
  const fetchBefore = globalThis.fetch;
  let replyToOpen: ((response: Response) => void) | undefined;
  const openResponse = new Promise<Response>((resolve) => {
    replyToOpen = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/api/conversations/saved-conversation/open')
        ? openResponse
        : fetchBefore(input, init),
    ),
  );
  openConversationAction.mockImplementationOnce(async (...args) => {
    const tabId = 'late-saved-tab';
    dockProbe.sessions.push({
      ...chatSession(tabId),
      conversationId: conversation.id,
      title: 'New chat',
    });
    activeChatsStore.initChat(tabId, {
      agentSlug: conversation.agentSlug,
      agentName: 'Assistant',
      title: 'New chat',
      conversationId: conversation.id,
    });
    args[8]?.initialized(tabId);
    return tabId;
  });
  updateChat.mockImplementation((id, patch) =>
    activeChatsStore.updateChat(id, patch),
  );
  try {
    deviceSettingsStore.set('chatDockProjectSlug', 'pulse');
    navigationStore.navigate('/', { dock: 'open' });
    renderDockedPane();
    await screen.findByRole('region', { name: 'New chat picker' });
    act(() =>
      paneQueryClient!.setQueryData(conversationQueries.inventory().queryKey, {
        pages: [{ items: [conversation], hasMore: false }],
        pageParams: [undefined],
      }),
    );
    fireEvent.click(
      within(
        await screen.findByRole('complementary', { name: 'Chats' }),
      ).getByRole('button', { name: 'Browse all conversations' }),
    );
    const saved = await screen.findByRole('button', {
      name: 'Open conversation Saved conversation',
    });
    fireEvent.click(saved);
    expect(saved.isConnected).toBe(true);
    expect(
      screen.queryByRole('region', { name: 'New chat picker' }),
    ).toBeNull();

    replyToOpen!(Response.json({ success: true, data: resolution }));
    await waitFor(() => {
      expect(activeChatsStore.getSnapshot()['late-saved-tab']?.title).toBe(
        'Saved conversation',
      );
      expect(navigationStore.getSnapshot().activeChat).toBe(conversation.id);
      expect(saved.isConnected).toBe(false);
    });
  } finally {
    vi.stubGlobal('fetch', fetchBefore);
  }
});

// Customize's "Ask Station to set something up" opens a draft carrying its
// request and asks to fill only an empty one (`fillOnlyIfEmpty`). The pane that
// takes it decides from its own draft, text and attachments both: an empty
// draft is filled, anything in it is revealed, focused and kept.
describe('a request that fills only an empty draft', () => {
  const ask = {
    initialPrompt: 'SEED: help me set something up',
    selection: { context: '__global__', agentSlug: 'assistant' },
    fillOnlyIfEmpty: true,
  } as const;

  async function openPlainDraft() {
    act(() => {
      dispatchNewChatIntent({});
    });
    await screen.findByRole('region', { name: 'New chat picker' });
  }

  async function settleFocus() {
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  }

  test('keeps and focuses a draft the person edited, and does not open another', async () => {
    renderDockedPane();
    await openPlainDraft();
    act(() => pickerProps.at(-1)!.onDraftChange('My own words', false));
    const mounts = pickerMounts.length;
    act(() => {
      dispatchNewChatIntent(ask);
    });
    await settleFocus();
    expect(pickerMounts).toHaveLength(mounts);
    expect(pickerProps.at(-1)!.initialPrompt).not.toBe(ask.initialPrompt);
    expect(document.activeElement).toBe(screen.getByLabelText('Draft text'));
    expect(createChatSession).not.toHaveBeenCalled();
  });

  test('tells the sender when its text was not used, and only then', async () => {
    renderDockedPane();
    await openPlainDraft();
    const onDraftKept = vi.fn();
    act(() => {
      dispatchNewChatIntent({ ...ask, onDraftKept });
    });
    await waitFor(() =>
      expect(pickerProps.at(-1)!.initialPrompt).toBe(ask.initialPrompt),
    );
    expect(onDraftKept).not.toHaveBeenCalled();
    act(() => pickerProps.at(-1)!.onDraftChange('My own words', false));
    act(() => {
      dispatchNewChatIntent({ ...ask, onDraftKept });
    });
    await settleFocus();
    expect(onDraftKept).toHaveBeenCalledTimes(1);
  });

  test('keeps a draft that holds only an attachment', async () => {
    renderDockedPane();
    await openPlainDraft();
    act(() => pickerProps.at(-1)!.onDraftChange('', true));
    const mounts = pickerMounts.length;
    act(() => {
      dispatchNewChatIntent(ask);
    });
    await settleFocus();
    expect(pickerMounts).toHaveLength(mounts);
    expect(pickerProps.at(-1)!.initialPrompt).not.toBe(ask.initialPrompt);
    expect(document.activeElement).toBe(screen.getByLabelText('Draft text'));
  });

  test('fills a draft that is empty (no text, no attachment)', async () => {
    renderDockedPane();
    await openPlainDraft();
    act(() => pickerProps.at(-1)!.onDraftChange('  ', false));
    act(() => {
      dispatchNewChatIntent(ask);
    });
    await waitFor(() =>
      expect(pickerProps.at(-1)!.initialPrompt).toBe(ask.initialPrompt),
    );
    expect(pickerProps.at(-1)!.startWithDefault).toBeFalsy();
    expect(createChatSession).not.toHaveBeenCalled();
  });

  test('what a closed draft held does not carry over to the next draft', async () => {
    renderDockedPane();
    await openPlainDraft();
    act(() => pickerProps.at(-1)!.onDraftChange('', true));
    act(() => pickerProps.at(-1)!.onClose());
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'New chat picker' }),
      ).toBeNull(),
    );
    // A new draft opens; nothing has been reported for it yet.
    await openPlainDraft();
    act(() => {
      dispatchNewChatIntent(ask);
    });
    await waitFor(() =>
      expect(pickerProps.at(-1)!.initialPrompt).toBe(ask.initialPrompt),
    );
  });

  test('opens a draft with the request when none is open, still not starting it', async () => {
    renderDockedPane();
    act(() => {
      dispatchNewChatIntent(ask);
    });
    await screen.findByRole('region', { name: 'New chat picker' });
    expect(pickerProps.at(-1)!.initialPrompt).toBe(ask.initialPrompt);
    expect(pickerProps.at(-1)!.startWithDefault).toBeFalsy();
    expect(autoStarts).toHaveLength(0);
  });

  test('a draft that was filled then had its text and attachment removed counts as empty again', async () => {
    renderDockedPane();
    await openPlainDraft();
    act(() => pickerProps.at(-1)!.onDraftChange('words', true));
    act(() => pickerProps.at(-1)!.onDraftChange('', false));
    act(() => {
      dispatchNewChatIntent(ask);
    });
    await waitFor(() =>
      expect(pickerProps.at(-1)!.initialPrompt).toBe(ask.initialPrompt),
    );
  });

  // The composer loads on demand, so a draft is accepted before it can report
  // what it holds. This harness's picker reports only when told to, which is
  // the same accepted-but-unreported state (the real composer's load cannot be
  // held here without breaking the module cache): Ask must judge the draft by
  // what the pane accepted, not treat it as empty.
  describe('a draft accepted before its composer has reported', () => {
    test('keeps a pending attachment', async () => {
      renderDockedPane();
      const onClosed = vi.fn();
      act(() => {
        dispatchNewChatIntent({
          initialFiles: [new File(['x'], 'incoming.txt')],
          onClosed,
        });
      });
      // The picker has mounted but has reported nothing yet.
      await screen.findByRole('region', { name: 'New chat picker' });
      const mounts = pickerMounts.length;
      act(() => {
        dispatchNewChatIntent(ask);
      });
      await settleFocus();
      expect(pickerMounts).toHaveLength(mounts);
      expect(pickerProps.at(-1)!.initialFiles).toHaveLength(1);
      expect(pickerProps.at(-1)!.initialPrompt).not.toBe(ask.initialPrompt);
      // Nothing dismissed the sender's draft.
      expect(onClosed).not.toHaveBeenCalled();
    });

    test('keeps a pending prompt', async () => {
      renderDockedPane();
      act(() => {
        dispatchNewChatIntent({ initialPrompt: 'Words from a link' });
      });
      await screen.findByRole('region', { name: 'New chat picker' });
      const mounts = pickerMounts.length;
      act(() => {
        dispatchNewChatIntent(ask);
      });
      await settleFocus();
      expect(pickerMounts).toHaveLength(mounts);
      expect(pickerProps.at(-1)!.initialPrompt).toBe('Words from a link');
    });

    test('keeps the text a plain New chat restores before the composer reports', async () => {
      renderDockedPane();
      await openPlainDraft();
      act(() => pickerProps.at(-1)!.onDraftChange('Kept for later', false));
      act(() => pickerProps.at(-1)!.onClose());
      await waitFor(() =>
        expect(
          screen.queryByRole('region', { name: 'New chat picker' }),
        ).toBeNull(),
      );
      // The next plain New chat restores that text, before any report.
      await openPlainDraft();
      const mounts = pickerMounts.length;
      act(() => {
        dispatchNewChatIntent(ask);
      });
      await settleFocus();
      expect(pickerMounts).toHaveLength(mounts);
      expect(pickerProps.at(-1)!.initialPrompt).not.toBe(ask.initialPrompt);
    });

    test('fills a pending draft that has nothing in it', async () => {
      renderDockedPane();
      act(() => {
        dispatchNewChatIntent({ selection: { context: '__global__' } });
      });
      act(() => {
        dispatchNewChatIntent(ask);
      });
      await waitFor(() =>
        expect(pickerProps.at(-1)!.initialPrompt).toBe(ask.initialPrompt),
      );
    });

    test("the composer's own report takes over once it arrives", async () => {
      renderDockedPane();
      act(() => {
        dispatchNewChatIntent({
          initialFiles: [new File(['x'], 'incoming.txt')],
        });
      });
      await screen.findByRole('region', { name: 'New chat picker' });
      // The person removes the file: the live report says the draft is empty.
      act(() => pickerProps.at(-1)!.onDraftChange('', false));
      act(() => {
        dispatchNewChatIntent(ask);
      });
      await waitFor(() =>
        expect(pickerProps.at(-1)!.initialPrompt).toBe(ask.initialPrompt),
      );
    });

    test('a dismissal still hands back exactly what the composer last reported', async () => {
      renderDockedPane();
      const onClosed = vi.fn();
      act(() => {
        dispatchNewChatIntent({
          initialFiles: [new File(['x'], 'incoming.txt')],
          onClosed,
        });
      });
      await screen.findByRole('region', { name: 'New chat picker' });
      act(() => pickerProps.at(-1)!.onClose());
      // No report ever arrived, so there is no text to hand back.
      expect(onClosed).toHaveBeenCalledExactlyOnceWith('dismissed', undefined);
    });
  });

  describe('with an ambient dock and a project pane both mounted', () => {
    // An intent both panes accept (no selection, so the project pane takes it
    // too), carrying the seed and the instruction to fill only an empty draft.
    const both = {
      initialPrompt: 'SEED for both panes',
      fillOnlyIfEmpty: true,
    } as const;

    const mountBoth = async () => {
      renderInProviders(
        <>
          <DockShell>
            {(shellChrome) => (
              <ChatWorkspacePane placement="dock" shellChrome={shellChrome} />
            )}
          </DockShell>
          <ChatWorkspacePane
            placement="fullscreen"
            projectSlug="pulse"
            layoutSlug="coding"
          />
        </>,
      );
      act(() => {
        dispatchNewChatIntent({});
      });
      await waitFor(() => {
        expect(
          pickerMounts.some((props) => props.projectBindable === false),
        ).toBe(true);
        expect(
          pickerMounts.some((props) => props.projectBindable !== false),
        ).toBe(true);
      });
    };
    const scoped = () =>
      pickerProps.filter((props) => props.projectBindable === false);
    const ambient = () =>
      pickerProps.filter((props) => props.projectBindable !== false);
    const mounted = (which: 'scoped' | 'ambient') =>
      pickerMounts.filter((props) =>
        which === 'scoped'
          ? props.projectBindable === false
          : props.projectBindable !== false,
      ).length;

    test('the empty project pane is filled and the edited ambient dock keeps its text', async () => {
      await mountBoth();
      act(() => ambient().at(-1)!.onDraftChange('Ambient edit', false));
      act(() => scoped().at(-1)!.onDraftChange('', false));
      const before = { scoped: mounted('scoped'), ambient: mounted('ambient') };
      act(() => {
        dispatchNewChatIntent(both);
      });
      await settleFocus();
      expect(mounted('ambient')).toBe(before.ambient);
      expect(ambient().at(-1)!.initialPrompt).not.toBe(both.initialPrompt);
      expect(mounted('scoped')).toBe(before.scoped + 1);
      expect(scoped().at(-1)!.initialPrompt).toBe(both.initialPrompt);
    });

    test('the empty ambient dock is filled and the edited project pane keeps its text', async () => {
      await mountBoth();
      act(() => ambient().at(-1)!.onDraftChange('', false));
      act(() => scoped().at(-1)!.onDraftChange('Project pane edit', false));
      const before = { scoped: mounted('scoped'), ambient: mounted('ambient') };
      act(() => {
        dispatchNewChatIntent(both);
      });
      await settleFocus();
      expect(mounted('scoped')).toBe(before.scoped);
      expect(scoped().at(-1)!.initialPrompt).not.toBe(both.initialPrompt);
      expect(mounted('ambient')).toBe(before.ambient + 1);
      expect(ambient().at(-1)!.initialPrompt).toBe(both.initialPrompt);
    });

    test('the project pane declines the Ask that carries a selection, as it always has', async () => {
      await mountBoth();
      act(() => scoped().at(-1)!.onDraftChange('', false));
      const before = mounted('scoped');
      act(() => {
        dispatchNewChatIntent(ask);
      });
      await settleFocus();
      expect(mounted('scoped')).toBe(before);
    });
  });
});

/**
 * #5865: side chats, through the real dock. The composer menu's **Open a side
 * chat** row is the real row (the real `ComposerActionsMenu` is mounted in the
 * stand-in body), and it runs the dock's own action: the real fork path
 * Regenerate and Edit and resend use. What is stood in for is what lies outside
 * the dock: Station's answer to the fork request and the tab the fork opens in.
 */
describe('side chats', () => {
  const PARENT = 'conversation-parent';
  const SIDE = 'conversation:fork:5f1e0c7a9d2b';

  /** `chat-a` as a started chat with one finished turn and one in flight. */
  function openParentChat() {
    const messages = [
      { role: 'user', content: 'Add the flag', turnId: 'turn-1' },
      {
        role: 'assistant',
        content: 'Added --dry-run.',
        turnId: 'turn-1',
        answerEligible: true,
        agentSlug: 'assistant',
        sessionId: 'session-parent',
      },
      { role: 'user', content: 'Now wire it up', turnId: 'turn-2' },
      // Still running: no side chat may start from it.
      {
        role: 'assistant',
        content: 'Working…',
        turnId: 'turn-2',
        agentSlug: 'assistant',
        sessionId: 'session-parent',
      },
    ];
    dockProbe.sessions = [
      { ...chatSession('chat-a'), conversationId: PARENT, messages },
    ];
    activeChatsStore.initChat('chat-a', {
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title: 'Pulse chat',
      projectSlug: 'pulse',
      conversationId: PARENT,
    } as Parameters<typeof activeChatsStore.initChat>[1]);
  }

  /** What the point read answers for the parent, and for its side chat. */
  const pointRead = (id: string) =>
    id !== SIDE && id !== PARENT && id !== 'conversation-other'
      ? undefined
      : id === SIDE
        ? {
            id: SIDE,
            agentSlug: 'assistant',
            projectSlug: 'pulse',
            title: 'Fork of Pulse chat',
            forkProvenance: {
              forkedFrom: {
                sourceConversationId: PARENT,
                targetConversationId: SIDE,
                targetAgent: 'assistant',
                forkedAt: '2026-12-06T12:00:00.000Z',
                relation: 'side-chat',
              },
              forkedTo: [],
            },
          }
        : {
            id,
            agentSlug: 'assistant',
            projectSlug: 'pulse',
            title: id === PARENT ? 'Pulse chat' : 'Other chat',
            forkProvenance: { forkedTo: [] },
          };

  /** Station's part: the fork is created, and opens in a tab of its own. */
  function stationForksAndOpens() {
    sideChats.lookup = pointRead;
    sideChats.fork.mockResolvedValue({
      conversationId: SIDE,
      seed: '',
      continuation: 'replay-seed',
      idempotent: false,
      relation: 'side-chat',
    });
    openConversationAction.mockImplementation(
      async (conversationId: string, agentSlug: string) => {
        activeChatsStore.initChat('side-tab', {
          agentSlug,
          agentName: 'Assistant',
          // An ordinary fork's stored title.
          title: 'Fork of Pulse chat',
          projectSlug: 'pulse',
          conversationId,
        } as Parameters<typeof activeChatsStore.initChat>[1]);
        dockProbe.sessions = [
          ...dockProbe.sessions,
          {
            ...chatSession('side-tab'),
            conversationId,
            title: 'Fork of Pulse chat',
          },
        ];
        return 'side-tab';
      },
    );
    updateChat.mockImplementation((id: string, updates: object) =>
      activeChatsStore.updateChat(id, updates),
    );
  }

  async function mountParent() {
    openParentChat();
    navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
    renderDockedPane();
    await act(async () => {});
    // The dock's chunks load on demand: wait for the body rather than for one
    // tick, as a busy host can need more than that.
    expect(
      await screen.findByTestId('active-chat-body', undefined, {
        timeout: 10_000,
      }),
    ).toBeTruthy();
    // The row is offered once the chat is known to be an ordinary one.
    if (sideChats.enabled)
      await waitFor(() =>
        expect(
          screen
            .getByTestId('active-chat-body')
            .getAttribute('data-side-chat-row'),
        ).toBe('offered'),
      );
  }

  /** The preview is turned off now: every reader of it re-renders. */
  const turnPreviewOff = () =>
    act(() => {
      sideChats.enabled = false;
      for (const listener of [...sideChats.listeners]) listener();
    });

  /** The preview is turned on now: every reader of it re-renders. */
  const turnPreviewOn = () =>
    act(() => {
      sideChats.enabled = true;
      for (const listener of [...sideChats.listeners]) listener();
    });

  /** The real "+" menu, opened. */
  const openMenu = async () =>
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Composer actions' },
        { timeout: 10_000 },
      ),
    );
  const sideChatRow = () =>
    screen.getByRole('menuitem', { name: /Open a side chat/ });
  const input = (chat: string) => activeChatsStore.getSnapshot()[chat]?.input;

  test('the real menu row opens an empty side chat through the ordinary fork path, and sends nothing', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    await mountParent();
    act(() =>
      activeChatsStore.updateChat('chat-a', { input: 'a draft in progress' }),
    );
    await openMenu();
    expect(sideChatRow().textContent).toContain('Re-reads this chat');
    fireEvent.click(sideChatRow());

    await waitFor(() => expect(sideChats.fork).toHaveBeenCalledTimes(1));
    // The ordinary fork request, with the marker and nothing else added.
    expect(sideChats.fork.mock.calls[0]).toEqual([
      'assistant',
      PARENT,
      'assistant',
      {
        relation: 'side-chat',
        // The finished turn, not the one still running.
        branchPointTurnId: 'turn-1',
        targetProjectSlug: 'pulse',
        idempotencyKey: expect.any(String),
        signal: expect.anything(),
      },
    ]);
    // Opened the way every fork opens.
    await waitFor(() =>
      expect(openConversationAction).toHaveBeenCalledTimes(1),
    );
    expect(openConversationAction.mock.calls[0]?.slice(0, 2)).toEqual([
      SIDE,
      'assistant',
    ]);
    expect(navigationStore.getSnapshot().activeChat).toBe(SIDE);
    expect(
      await screen.findByRole('button', { name: 'Back to Pulse chat' }),
    ).toBeTruthy();
    expect(input('side-tab') ?? '').toBe('');
    // Nothing was sent anywhere, and the parent's composer is as it was.
    expect(sendMessage).not.toHaveBeenCalled();
    expect(input('chat-a')).toBe('a draft in progress');
  });

  test('a chat whose engine records no turn identities forks at the turn Station picks: no branch point is sent', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    openParentChat();
    dockProbe.sessions = [
      {
        ...chatSession('chat-a'),
        conversationId: PARENT,
        // A stored conversation's rows, as the built-in engine lists them.
        messages: [
          { role: 'user', content: 'Add the flag' },
          { role: 'assistant', content: 'Added --dry-run.' },
        ],
      },
    ];
    navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
    renderDockedPane();
    await act(async () => {});

    await openMenu();
    expect((sideChatRow() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(sideChatRow());
    await waitFor(() => expect(sideChats.fork).toHaveBeenCalledTimes(1));
    const options = sideChats.fork.mock.calls[0]?.[3] as Record<
      string,
      unknown
    >;
    expect(options.relation).toBe('side-chat');
    expect(options.branchPointTurnId).toBeUndefined();
  });

  // A reopened chat: its tab holds no rows, and the transcript on screen is
  // the one its body read from Station.
  test('a reopened chat starts its side chat from the transcript on screen, not from its empty tab', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    openParentChat();
    dockProbe.sessions = [
      { ...chatSession('chat-a'), conversationId: PARENT, messages: [] },
    ];
    sideChats.transcript = [
      { role: 'user', content: 'Add the flag', turnId: 'turn-9' },
      {
        role: 'assistant',
        content: 'Added --dry-run.',
        turnId: 'turn-9',
        answerEligible: true,
        agentSlug: 'assistant',
        sessionId: 'session-parent',
      },
    ];
    navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
    renderDockedPane();
    await act(async () => {});

    await openMenu();
    fireEvent.click(sideChatRow());
    await waitFor(() => expect(sideChats.fork).toHaveBeenCalledTimes(1));
    expect(sideChats.fork.mock.calls[0]?.[3]).toMatchObject({
      relation: 'side-chat',
      branchPointTurnId: 'turn-9',
    });
  });

  test('a chat with no finished reply shows the row disabled, with the reason, and makes nothing', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    openParentChat();
    dockProbe.sessions = [
      {
        ...chatSession('chat-a'),
        conversationId: PARENT,
        messages: [{ role: 'user', content: 'Add the flag', turnId: 'turn-1' }],
      },
    ];
    navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
    renderDockedPane();
    await act(async () => {});

    await openMenu();
    const row = sideChatRow();
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect(row.textContent).toContain('No finished reply yet');
    fireEvent.click(row);
    expect(sideChats.fork).not.toHaveBeenCalled();
  });

  function seedOpenedSideChat() {
    activeChatsStore.initChat('side-tab', {
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title: 'Fork of Pulse chat',
      projectSlug: 'pulse',
      conversationId: SIDE,
    } as Parameters<typeof activeChatsStore.initChat>[1]);
    dockProbe.sessions = [
      ...dockProbe.sessions.filter(({ id }) => id !== 'side-tab'),
      {
        ...chatSession('side-tab'),
        conversationId: SIDE,
        title: 'Fork of Pulse chat',
        orchestrationSessionStarted: true,
        messages: [
          { role: 'user', content: 'What does it skip?', turnId: 'turn-s1' },
          {
            role: 'assistant',
            content: 'Nothing.',
            turnId: 'turn-s1',
            answerEligible: true,
            agentSlug: 'assistant',
            sessionId: 'session-side',
          },
        ],
      },
    ];
  }

  /** The side chat as a cold reopen leaves it: its tab, and no inventory loaded. */
  function reopenedSideChat(client?: QueryClient) {
    seedOpenedSideChat();
    navigationStore.navigate('/', { dock: 'open', chat: 'side-tab' });
    renderDockedPane(client);
  }
  const rowState = () =>
    screen.getByTestId('active-chat-body').getAttribute('data-side-chat-row');

  test('an older, sent side chat reopened by link outside the loaded inventory has its way back to a parent outside it, the way back opens the parent, and the menu offers no side chat', async () => {
    sideChats.enabled = true;
    sideChats.lookup = pointRead;
    const restore = mockSavedDockOpen(PARENT, 'Pulse chat', 'chat-a');
    try {
      reopenedSideChat();
      const back = await screen.findByRole(
        'button',
        { name: 'Back to Pulse chat' },
        { timeout: 10_000 },
      );
      await waitFor(() => expect(rowState()).toBe('none'));
      fireEvent.click(back);
      await waitFor(() => {
        expect(navigationStore.getSnapshot().activeChat).toBe(PARENT);
        expect(activeChatsStore.getSnapshot()['chat-a']?.title).toBe(
          'Pulse chat',
        );
      });
      expect(openConversationAction.mock.calls[0]?.slice(0, 2)).toEqual([
        PARENT,
        'assistant',
      ]);
    } finally {
      restore();
    }
  });

  test('a cold side-chat parent whose open read fails keeps its point-read recovery', async () => {
    sideChats.enabled = true;
    sideChats.lookup = pointRead;
    const fetchBefore = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        String(input).endsWith(`/api/conversations/${PARENT}/open`)
          ? Promise.resolve(
              Response.json(
                { success: false, error: 'Open unavailable' },
                { status: 503 },
              ),
            )
          : fetchBefore(input, init),
      ),
    );
    try {
      reopenedSideChat();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Back to Pulse chat' }),
      );
      const notice = await screen.findByText("Couldn't check this chat.");
      expect(notice.getAttribute('title')).toBe('Pulse chat');
      expect(isInaccessible(notice)).toBe(false);
      expect(screen.getByRole('button', { name: /^Retry$/ })).toBeTruthy();
      expect(navigationStore.getSnapshot().activeChat).toBe('side-tab');
      expect(openConversationAction).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal('fetch', fetchBefore);
    }
  });

  test('until the chat on screen has been read it is neither offered a side chat nor given a way back, and the answer then decides', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    let answer!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      answer = resolve;
    });
    sideChats.lookup = (id) => (id === SIDE ? pending : pointRead(id));
    reopenedSideChat();
    await act(async () => {});
    await screen.findByTestId('active-chat-body', undefined, {
      timeout: 10_000,
    });
    expect(rowState()).toBe('none');
    expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();
    await act(async () => {
      answer(pointRead(SIDE));
    });
    expect(
      await screen.findByRole('button', { name: 'Back to Pulse chat' }),
    ).toBeTruthy();
    expect(rowState()).toBe('none');
  });

  test('turning the preview off while a marked fork is still starting stops it: no request leaves and nothing is focused', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    await mountParent();
    await openMenu();
    const row = sideChatRow();
    // The click and the preview change land in one turn: the fork has recorded
    // that it is marked, but has not got past its imports.
    fireEvent.click(row);
    turnPreviewOff();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(sideChats.fork).not.toHaveBeenCalled();
    expect(openConversationAction).not.toHaveBeenCalled();
    expect(navigationStore.getSnapshot().activeChat).toBe('chat-a');
  });

  // The late live checks (before the request, after it, before focus) read the
  // preview as it is when they run. With the preview back on by then they pass,
  // so only the intent's own retirement, which happened when it went off, can
  // stop this fork: it must have recorded that it is marked when it began.
  test('turning the preview off and on again while a marked fork is still starting still stops it', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    await mountParent();
    await openMenu();
    const row = sideChatRow();
    // One turn: the click begins the marked fork, which cannot get past its
    // imports before the preview goes off, commits, comes on again, and commits.
    // Nothing in between yields, so the first import is still held when the
    // preview reads on again.
    fireEvent.click(row);
    turnPreviewOff();
    turnPreviewOn();
    expect(sideChats.enabled).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    expect(sideChats.fork).not.toHaveBeenCalled();
    expect(openConversationAction).not.toHaveBeenCalled();
    expect(navigationStore.getSnapshot().activeChat).toBe('chat-a');
  });

  test('turning the preview off after the marked request left but before it is answered focuses nothing', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    let answer!: (value: unknown) => void;
    // The marked request is made and not answered yet.
    sideChats.fork.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    await mountParent();
    await openMenu();
    fireEvent.click(sideChatRow());
    await waitFor(() => expect(sideChats.fork).toHaveBeenCalledTimes(1));
    turnPreviewOff();
    await act(async () => {
      answer({
        conversationId: SIDE,
        seed: '',
        continuation: 'replay-seed',
        idempotent: false,
        relation: 'side-chat',
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(openConversationAction).not.toHaveBeenCalled();
    expect(navigationStore.getSnapshot().activeChat).toBe('chat-a');
  });

  // The fork dialog a marked request falls back to when it fails.
  // The Station can answer a point read without the marker while it still has
  // the preview off, and that answer must not outlive the preview being turned
  // on: it is asked again, and until it answers the chat is unknown.
  test('an answer read without the marker is not reused when the preview is turned on again: the read is asked again, and the chat is unknown until it answers', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    const asked = vi.fn();
    let answerNow!: (value: unknown) => void;
    const strippedAnswer = {
      ...(pointRead(SIDE) as object),
      forkProvenance: { forkedTo: [] },
    };
    sideChats.lookup = (id) => {
      asked(id);
      if (id !== SIDE) return pointRead(id);
      // The first read is answered without the marker; the one after the
      // preview was turned on again is held until the test answers it.
      return asked.mock.calls.filter(([read]) => read === SIDE).length === 1
        ? strippedAnswer
        : new Promise((resolve) => {
            answerNow = resolve;
          });
    };
    reopenedSideChat();
    await act(async () => {});
    // Read without the marker, the chat looks ordinary: it is offered the row.
    await waitFor(() => expect(rowState()).toBe('offered'), {
      timeout: 10_000,
    });
    expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();

    await turnPreviewOff();
    await turnPreviewOn();
    await waitFor(() =>
      expect(asked.mock.calls.filter(([read]) => read === SIDE)).toHaveLength(
        2,
      ),
    );
    // Asked again, not answered: neither the old answer's row nor a missing way
    // back is shown.
    expect(rowState()).toBe('none');
    expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();
    await act(async () => {
      answerNow(pointRead(SIDE));
    });
    expect(
      await screen.findByRole('button', { name: 'Back to Pulse chat' }),
    ).toBeTruthy();
    expect(rowState()).toBe('none');
  });

  // The change is seen by one pane; the next pane for the same page comes later.
  test('a pane mounted after the preview was turned on again does not reuse an answer cached before it', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    const asked = vi.fn();
    let answerNow!: (value: unknown) => void;
    const strippedAnswer = {
      ...(pointRead(SIDE) as object),
      forkProvenance: { forkedTo: [] },
    };
    sideChats.lookup = (id) => {
      asked(id);
      if (id !== SIDE) return pointRead(id);
      return asked.mock.calls.filter(([read]) => read === SIDE).length === 1
        ? strippedAnswer
        : new Promise((resolve) => {
            answerNow = resolve;
          });
    };
    reopenedSideChat();
    await act(async () => {});
    await waitFor(() => expect(rowState()).toBe('offered'), {
      timeout: 10_000,
    });
    const page = paneQueryClient as QueryClient;

    // The first pane sees the preview go off and on, and asks again; that
    // answer is still on its way when the pane goes away.
    await turnPreviewOff();
    await turnPreviewOn();
    await waitFor(() =>
      expect(asked.mock.calls.filter(([read]) => read === SIDE)).toHaveLength(
        2,
      ),
    );
    cleanup();
    await flushHistory();

    // A new pane for the same chat under the same page's query client.
    reopenedSideChat(page);
    await act(async () => {});
    await screen.findByTestId('active-chat-body', undefined, {
      timeout: 10_000,
    });
    // It does not take the old answer: the chat is unknown, not an ordinary
    // one offered a side chat, and it has no way back yet.
    expect(rowState()).toBe('none');
    expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();
    await act(async () => {
      answerNow(pointRead(SIDE));
    });
    expect(
      await screen.findByRole('button', { name: 'Back to Pulse chat' }),
    ).toBeTruthy();
    expect(rowState()).toBe('none');
  });

  test('turning the preview off closes a side chat dialog left open, and it cannot retry the marked request', async () => {
    sideChats.enabled = true;
    stationForksAndOpens();
    sideChats.fork.mockRejectedValue(
      new Error('The fork could not be created.'),
    );
    await mountParent();
    await openMenu();
    fireEvent.click(sideChatRow());
    // The quiet fork failed, so its dialog is up, titled for what was asked.
    const dialog = await screen.findByRole(
      'dialog',
      { name: 'Open a side chat' },
      { timeout: 10_000 },
    );
    expect(dialog).toBeTruthy();
    const attempts = sideChats.fork.mock.calls.length;

    // The preview is turned off: the dialog goes and nothing is retried.
    turnPreviewOff();
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Open a side chat' }),
      ).toBeNull(),
    );
    expect(sideChats.fork).toHaveBeenCalledTimes(attempts);
  });

  // Closing a side chat's tab is closing any fork's tab.
  describe('closing a side chat', () => {
    /** The parent and its side chat, as Station's inventory records them. */
    function seedInventory() {
      const row = (id: string, title: string, forkProvenance?: object) => ({
        id,
        title,
        agentSlug: 'assistant',
        projectSlug: 'pulse',
        source: 'runtime',
        updatedAt: '2026-12-06T12:00:00.000Z',
        referenceEligibility: {
          eligible: true,
          visibility: 'personal-private',
        },
        ...(forkProvenance ? { forkProvenance } : {}),
      });
      act(() =>
        paneQueryClient!.setQueryData(
          conversationQueries.inventory().queryKey,
          {
            pages: [
              {
                items: [
                  row(PARENT, 'Pulse chat', {
                    forkedTo: [
                      {
                        sourceConversationId: PARENT,
                        targetConversationId: SIDE,
                        targetAgent: 'assistant',
                        forkedAt: '2026-12-06T12:00:00.000Z',
                        relation: 'side-chat',
                      },
                    ],
                  }),
                  row(SIDE, 'Fork of Pulse chat', {
                    forkedFrom: {
                      sourceConversationId: PARENT,
                      targetConversationId: SIDE,
                      targetAgent: 'assistant',
                      forkedAt: '2026-12-06T12:00:00.000Z',
                      relation: 'side-chat',
                    },
                    forkedTo: [],
                  }),
                ],
                hasMore: false,
              },
            ],
            pageParams: [undefined],
          },
        ),
      );
    }

    test('removes the tab like any chat, deletes nothing, and leaves the side chat listed under its parent', async () => {
      sideChats.enabled = true;
      sideChats.lookup = pointRead;
      openParentChat();
      seedOpenedSideChat();
      navigationStore.navigate('/', { dock: 'open', chat: SIDE });
      renderDockedPane();
      seedInventory();
      await screen.findByRole('button', { name: 'Back to Pulse chat' });
      expect(navigationStore.getSnapshot().activeChat).toBe(SIDE);

      fireEvent.click(screen.getByRole('button', { name: 'Close chat' }));
      await waitFor(() => {
        expect(activeChatsStore.getSnapshot()['side-tab']).toBeUndefined();
        expect(activeChatsStore.getSnapshot()['chat-a']).toBeDefined();
        expect(navigationStore.getSnapshot().activeChat).toBe(PARENT);
      });
      // The same as an ordinary chat: the tab goes, no request deletes anything.
      expect(sideChats.deleted).toEqual([]);

      // The dock's own list of every conversation, read after the Close: the
      // parent is one row and its side chat is still listed under it, not gone
      // and not a row of its own.
      const rail = await screen.findByRole('complementary', { name: 'Chats' });
      fireEvent.click(
        within(rail).getByRole('button', { name: 'Browse all conversations' }),
      );
      expect(await screen.findByText('Side chats')).toBeTruthy();
      const listed = screen.getAllByRole('button', {
        name: 'Fork of Pulse chat',
      });
      // One entry, under its parent's row: the side chat has no top-level row.
      expect(listed).toHaveLength(1);
      expect(openConversationAction).not.toHaveBeenCalled();
    });
  });

  test('with the preview off there is no row and no back link', async () => {
    stationForksAndOpens();
    await mountParent();
    expect(
      screen.queryByRole('button', { name: 'Composer actions' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();
    expect(sideChats.fork).not.toHaveBeenCalled();
  });
});

test.each([
  { mobile: true, workspace: true },
  { mobile: false, workspace: true },
  { mobile: true, workspace: false },
  { mobile: false, workspace: false },
])(
  'the chat header names its Station until a new draft covers it (mobile=$mobile, workspace=$workspace)',
  async ({ mobile, workspace }) => {
    dockProbe.mobile = mobile;
    dockProbe.realMobileHeader = mobile;
    dockProbe.chatWorkspace = workspace;
    const stationBinding = conversationConnection('relay').binding;
    const chat = { ...chatSession('chat-a'), stationBinding };
    dockProbe.sessions = [chat];
    activeChatsStore.initChat('chat-a', {
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title: 'Pulse chat',
      projectSlug: 'pulse',
      stationBinding,
    });
    navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
    renderDockedPane();
    await screen.findByTestId('active-chat-body');
    const selector = workspace
      ? '[data-surface="chat-header"]'
      : mobile
        ? '.chat-dock__mobile-header'
        : '.chat-dock__active-identity';
    const header = () => within(document.querySelector<HTMLElement>(selector)!);
    await waitFor(() => expect(header().getByText('Pulse chat')).toBeTruthy());
    expect(header().getByTitle('Station: Receiver').textContent).toContain(
      'Receiver',
    );
    act(() => {
      dispatchNewChatIntent({});
    });
    await screen.findByRole('region', { name: 'New chat picker' });
    expect(header().queryByTitle('Station: Receiver')).toBeNull();
  },
);

describe('Session goals in Chat settings with the Chat workspace preview off (#6294)', () => {
  async function openChatSettings(chat: Record<string, unknown>) {
    sessionGoals.enabled = true;
    dockProbe.sessions = [{ ...chatSession('chat-a'), ...chat }];
    activeChatsStore.initChat('chat-a', {
      agentSlug: 'assistant',
      agentName: 'Assistant',
      title: 'Pulse chat',
      projectSlug: 'pulse',
      ...chat,
    } as Parameters<typeof activeChatsStore.initChat>[1]);
    navigationStore.navigate('/', { dock: 'open', chat: 'chat-a' });
    renderDockedPane();
    await screen.findByTestId('active-chat-body');
    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    return within(await screen.findByRole('dialog', { name: 'Chat settings' }));
  }

  test("this Station's chat reaches its exact Session goal from Chat settings", async () => {
    const settings = await openChatSettings({
      currentSessionId: 'host-session',
    });
    expect(settings.getByRole('region', { name: 'Session goal' })).toBeTruthy();
    expect(new Set(sessionGoals.reads)).toEqual(new Set(['host-session']));
  });

  test("a chat another Station owns never asks this host for its Session's goal", async () => {
    const settings = await openChatSettings({
      currentSessionId: 'peer-session',
      stationBinding: conversationConnection('relay').binding,
    });
    expect(settings.queryByRole('region', { name: 'Session goal' })).toBeNull();
    expect(sessionGoals.reads).toEqual([]);
  });
});
