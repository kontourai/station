/** @vitest-environment jsdom */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';
import { RequiredSlotRecoveryKernel } from '../app-shell/RequiredSlotRenderRecovery';
import { foundEnginesLede } from '../components/home/found-engines';
import WaitingStarts from '../components/home/WaitingStarts';
import { navigationStore } from '../contexts/navigation-store';
import { openChatsStore } from '../contexts/open-chats-store';
import { publishStationReachability } from '../hooks/useOwnFailure';
import {
  resetStartChoicesForTests,
  seedHomeStartProjectForTests,
} from '../hooks/useStartSelection';
import {
  type BackgroundStart,
  onBackgroundStart,
} from '../lib/background-start';
import { closeWindowForTests } from '../lib/kept-text';
import type { NewChatIntent } from '../lib/newChatIntent';
import { resetWaitingStartsForTests } from '../lib/waiting-start';
import { loadHomeTaskStatus } from '../views/home/home-task-status-loader';
import * as homeLanes from '../views/home/useHomeWorkLanes';
import { peerRecordSummary } from './fixtures/peer-delegation-record';

// #928: Activity has no route left, so every Home affordance that used to
// navigate to `{ type: 'activity' }` now reveals the region surface instead.
// `useShowSurface` reaches the region model through a provider this file does
// not mount, so the double is both the stand-in and what the assertions read.
const platformRef = vi.hoisted(() => ({
  mobile: false,
  apiBase: 'http://station.test',
}));
beforeEach(() => {
  platformRef.mobile = false;
  platformRef.apiBase = 'http://station.test';
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});
vi.mock('../platform/PlatformProfileContext', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../platform/PlatformProfileContext')>();
  return {
    ...actual,
    usePlatformProfile: () => ({
      ...actual.usePlatformProfile(),
      ...(platformRef.mobile
        ? { isTauri: true, isMobile: true, target: 'android' as const }
        : {}),
    }),
  };
});
const showSurface = vi.hoisted(() => vi.fn());
const showSurfacePage = vi.hoisted(() => vi.fn());
// Mutable so the authority-switching test can move the mounted Home between
// two same-origin authorities (and to none).
const authorityRef = vi.hoisted(() => ({
  current: {
    apiBase: 'http://station.test',
    authorityKey: 'ui-scope-test-authority',
    isCurrent: () => true,
  } as
    | {
        apiBase: string;
        authorityKey: string;
        isCurrent: () => boolean;
      }
    | undefined,
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApiBase: () => ({ apiBase: platformRef.apiBase }),
  useHostRequestAuthorityScope: () => authorityRef.current,
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({ deviceClass: 'host', hostName: 'Kontour' }),
}));

vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
  useShowSurfacePage: () => showSurfacePage,
}));
// What is under the message box loads after the first view. These tests read
// it, so they start once that view has passed.
vi.mock('../app-shell/AfterFirstView', () => ({
  AfterFirstView: ({ children }: { children: ReactNode }) => children,
}));

import { HomeView } from '../views/HomeView';

async function settleBoard() {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const frame = () => document.querySelector('.home-frame');
  if (vi.isFakeTimers()) {
    expect(frame()).toBeNull();
    return;
  }
  await waitFor(() => expect(frame()).toBeNull());
}

async function renderHomeView(
  props: Pick<ComponentProps<typeof HomeView>, 'onNavigate'>,
  queryClient = new QueryClient(),
) {
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <HomeView continuation={null} {...props} />
    </QueryClientProvider>,
  );
  await settleBoard();
  return rendered;
}

/** Another computer set up over SSH, and not connected. */
const BUILD_BOX = {
  profile: {
    schemaVersion: 1,
    id: 'build-box',
    name: 'Build box',
    hostAlias: 'build-box',
    remoteProjectPath: '/srv/work',
    remotePort: 3141,
    launchMode: 'attach',
    environmentId: null,
    hostIdentity: null,
    verifiedProjectPath: null,
  },
  state: { phase: 'idle' },
};

const fixtures = vi.hoisted(() => ({
  setupError: null as unknown,
  refreshSetup: vi.fn(async () => undefined),
  projects: [{ id: 'p1', slug: 'station', name: 'Station' }],
  projectsByAuthority: {} as Record<
    string,
    Array<{ id: string; slug: string; name: string }>
  >,
  projectsLoading: false,
  sessions: [] as any[],
  conversationInventory: Array.of<ConversationListItem>(),
  tasks: [] as any[],
  chats: {} as Record<string, any>,
  agents: [{ slug: 'codex-agent', name: 'Codex', model: 'gpt-5.3-codex' }],
  agentsLoaded: true,
  developerToolsEnabled: false,
  sessionsError: false,
  sessionsLoading: false,
  tasksError: false,
  tasksLoading: false,
  defaultAgent: { slug: 'codex-agent', name: 'Codex' } as any,
  engines: [] as unknown[],
  defaultModelLabel: 'gpt-5.3-codex',
  /** The dock's remembered project binding (device setting). */
  chatDockProjectSlug: null as string | null,
  selectedContextResolved: true,
  setDeviceSetting: vi.fn(),
  continueDecoy: false,
  selectionInputs: [] as Array<{
    selectedContext: string;
    revalidateSelection?: boolean;
  }>,
  sessionsRefetch: vi.fn(),
  /** U1: a project's layouts, by slug; absent means none. */
  layoutsBySlug: {} as Record<string, Array<{ slug: string; type: string }>>,
  listProjectLayouts: vi.fn(),
  // #2312: the server command a Draft row's discard dispatches.
  discardDraft: vi.fn(async (command: { threadId: string }) => ({
    receipt: {
      commandId: 'discard-1',
      threadId: command.threadId,
      commandType: 'discardDraft',
      status: 'accepted',
      createdAt: '2026-09-23T00:00:00.000Z',
    },
    result: null,
  })),
  tasksRefetch: vi.fn(),
  inventoryRefetch: vi.fn(),
  remoteSessionsError: null as Error | null,
  /** Other computers set up on this Station. */
  sshEnvironments: [] as unknown[] | undefined,
  remoteSessionsRefetch: vi.fn(),
  remoteSessionsResult: undefined as
    | {
        environments: any[];
        unavailable: any[];
        authenticationRequired?: any[];
      }
    | undefined,
}));

/** A newer chat of no Project, beside the one a test is about. */
const CONTINUE_DECOY = {
  'continue-decoy': {
    title: 'Newest work',
    agentSlug: 'codex-agent',
    agentName: 'Codex',
    messages: [{ role: 'user', content: 'hi', timestamp: 9_999_999_999_999 }],
  },
};

vi.mock('../contexts/open-chats-store', async () => {
  // #1582 B9: the work selector shares the store's own predicate rather than
  // restating it, so this double cannot disagree with production about which
  // chats Home may name.
  const { activeChatHasWork } = await import('../contexts/active-chats-state');
  const map = (entries: [string, any][]) =>
    entries.map(([id, chat]: [string, any]) => ({
      id: chat.conversationId ?? id,
      chatSessionId: id,
      kind: 'chat',
      kindLabel: 'Direct chat',
      title: chat.title ?? 'Task',
      projectLabel: chat.projectName ?? chat.projectSlug ?? 'No project',
      agentLabel: chat.agentName ?? chat.agentSlug ?? 'Agent not reported',
      modelLabel: chat.model ?? 'Model not reported',
      updatedAt: Math.max(
        0,
        ...(chat.messages ?? []).map((message: any) => message.timestamp ?? 0),
      ),
      lifecycleLabel: chat.status === 'sending' ? 'Running' : 'Recent',
    }));
  return {
    useOpenChats: () => map(Object.entries(fixtures.chats) as [string, any][]),
    useOpenWorkChats: () =>
      map(
        (
          Object.entries({
            ...fixtures.chats,
            ...(fixtures.continueDecoy ? CONTINUE_DECOY : {}),
          }) as [string, any][]
        ).filter(([, chat]) => activeChatHasWork(chat)),
      ),
    openChatsStore: {
      focus: vi.fn(),
      registerNavigation: ({ focus }: any) => {
        openChatsStore.focus = focus;
        return vi.fn();
      },
    },
  };
});

// What the bell counts; nothing waits there in this file.
vi.mock('../hooks/useScopedAttention', () => ({
  useScopedAttention: () => ({ attention: { items: [] }, query: {} }),
}));

// Home's figures have their own tests; their usage and automation reads have
// not answered here.
vi.mock('@kontourai/station-sdk/usage-rollup-query', () => ({
  fetchUsageRollup: vi.fn(),
  useUsageRollupQuery: () => ({ fetchStatus: 'idle' }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useApiQuery: () => ({ fetchStatus: 'idle' }),
  useNotificationsQuery: () => ({ data: [] }),
  useSchedulerJobs: () => ({ data: [] }),
  // The first-run start asks whether Station can record a default for new chats.
  useNewChatDefaultCapability: () => ({ data: false }),
  useGitStatusQuery: () => ({ data: undefined, isLoading: false }),
  useSessionInventoryQuery: () => ({ data: undefined, isLoading: false }),
  // #4695: a live Session row reads its agent-reported plan; none here.
  useOrchestrationSessionActivityQuery: () => ({ data: undefined }),
  // #4519: the connected Station has no managed policy.
  useManagedPolicyStatusQuery: () => ({ data: { state: 'none' } }),
  // Home's start composer reads Feature Previews (the visual-skills ⋯).
  useFeaturePreviewsQuery: () => ({ data: [] }),
  // "Needs you" can put off what the bell lists; the preview above is off.
  useSnoozeAttentionItemMutation: () => ({ mutate: vi.fn() }),
  useUnsnoozeAttentionItemMutation: () => ({ mutate: vi.fn() }),
  useSnoozeNotificationMutation: () => ({ mutate: vi.fn() }),
  // The start composer's Enable (a server create); no test here enables.
  useMaterializeEngineAgentMutation: () => ({ mutateAsync: vi.fn() }),
  // The composer's "Runs on" control reads where this caller may run work;
  // no other Station is listed here, so it stays plain text.
  useSshEnvironmentsQuery: () => ({
    data: fixtures.sshEnvironments,
    isSuccess: true,
    isError: false,
  }),
  usePeerCredentialsQuery: () => ({
    data: [],
    isSuccess: true,
    isError: false,
  }),
  // archive#3122: Home resolves its Workspace Pane renderer through
  // the shared selector, which reads the MCP-app host capability from config.
  // Undefined data is the real pre-load shape, and Home's built-in renderer
  // declares no MCP capability, so no selection here depends on it.
  useConfigQuery: () => ({ data: undefined, error: null }),
  // archive#3391: Home resolves a work item's model id against this catalog so
  // its rows name a model the way the New Chat cards do. Empty here — these
  // tests supply labels through their own fixtures, and an empty catalog is
  // the honest "this Station knows no models" case rather than a stub name.
  useModelPickerCatalogQuery: () => ({
    data: {
      agentConnections: [],
      modelConnections: [],
      excluded: { agents: 0, models: 0 },
    },
  }),
  useConversationInventoryQuery: () => ({
    data: fixtures.conversationInventory,
    isError: false,
    isLoading: false,
    refetch: fixtures.inventoryRefetch,
  }),
  useAcknowledgeConversationMutation: () => ({ mutate: vi.fn() }),
  useProjectsQuery: (config?: {
    requestScope?: { authorityKey: string } | undefined;
    requireRequestScope?: boolean;
  }) => {
    const byAuthority = fixtures.projectsByAuthority as Record<
      string,
      Array<{ id: string; slug: string; name: string }>
    >;
    const data = config?.requestScope
      ? (byAuthority[config.requestScope.authorityKey] ?? fixtures.projects)
      : undefined;
    return {
      data,
      isLoading: fixtures.projectsLoading,
      isSuccess: data !== undefined && !fixtures.projectsLoading,
    };
  },
  useProjectRunLocationsQuery: () => ({
    data: undefined,
    isLoading: true,
    isSuccess: false,
  }),
  dispatchOrchestrationCommandWithReceipt: fixtures.discardDraft,
  useOrchestrationSessionsQuery: () => ({
    data: fixtures.sessions,
    isError: fixtures.sessionsError,
    isLoading: fixtures.sessionsLoading,
    refetch: fixtures.sessionsRefetch,
  }),
  useTasksQuery: () => ({
    data: fixtures.tasks,
    isError: fixtures.tasksError,
    isLoading: fixtures.tasksLoading,
    refetch: fixtures.tasksRefetch,
  }),
  // archive#1097: pending by default (`data: undefined`) — proves the local
  // list above never waits on this.
  useRemoteSessionsQuery: () => ({
    data: fixtures.remoteSessionsResult,
    error: fixtures.remoteSessionsError,
    isError: fixtures.remoteSessionsError !== null,
    refetch: fixtures.remoteSessionsRefetch,
  }),
  // Home mounts StarterWorkCard whenever first run is `completed`, which every
  // test here is. The card's own states belong to
  // `components/home/__tests__/StarterWorkCard.test.tsx`; here it is settled on
  // `unbound`, its steady no-starter-yet shape. Deliberately not the pending
  // shape: that renders a skeleton carrying `role="status"`, which would make
  // this file's two "no false empty state while a lane loads" tests ambiguous
  // against the lane skeleton they actually assert on.
  useStarterWorkQuery: () => ({
    data: { state: 'unbound' as const },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useStarterInspectionCandidateQuery: () => ({
    data: { state: 'missing' as const },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useStarterWorkObservationQuery: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useLaunchStarterInspectionMutation: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
  }),
  useLaunchScheduledCheckStarterMutation: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
  }),
  useTaskQuery: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  StationHttpError: (
    await importOriginal<typeof import('@kontourai/station-sdk/client')>()
  ).StationHttpError,
  // The failure translator a failed read's warning is keyed through.
  envelopeReasons: (
    await importOriginal<typeof import('@kontourai/station-sdk/client')>()
  ).envelopeReasons,
  // U1: the layouts read Home makes before routing a row to its Coding layout.
  listProjectLayouts: (_apiBase: string, slug: string) => {
    return (
      fixtures.listProjectLayouts(slug) ??
      Promise.resolve(fixtures.layoutsBySlug[slug] ?? [])
    );
  },
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  useAllActiveChats: () => fixtures.chats,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => fixtures.agents,
  useAgentsLoaded: () => fixtures.agentsLoaded,
}));
vi.mock('../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({
    developerToolsEnabled: fixtures.developerToolsEnabled,
    chatDockProjectSlug: fixtures.chatDockProjectSlug,
  }),
  // The start composer's project chip rebinds the dock through this.
  useDeviceSettingsActions: () => ({
    setDeviceSetting: fixtures.setDeviceSetting,
  }),
}));
// A home whose first run was never answered, as a fresh home reads: nothing
// about it may put a dialog, a card or a tour on Home.
vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => ({ firstRun: { status: 'pending' } }),
  useConfigSettled: () => true,
  useConfigActions: () => ({
    updateConfig: vi.fn(),
    recordFirstRunDecision: vi.fn(),
    isSaving: false,
  }),
}));
vi.mock('../hooks/useActiveStationName', () => ({
  useActiveStationName: () => undefined,
}));
vi.mock('../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({ data: { externalEngines: [] }, isLoading: false }),
}));
// What Station found is read through the SDK's engine queries, which
// `FoundEngines.test.tsx` owns. Home's own part is wiring: the lede it hands
// the composer and the two links it routes.
vi.mock('../components/home/FoundEngines', () => ({
  useFoundEngines: (_enabled: boolean, canStart: boolean) => {
    const rows = [
      { id: 'claude', name: 'Claude Code', step: 'add' },
      { id: 'codex', name: 'Codex', step: 'add' },
    ] as const;
    return { rows, lede: foundEnginesLede(rows, 'Test Host', canStart) };
  },
  FoundEngines: ({
    onAddProject,
    onConnectElse,
  }: {
    onAddProject: () => void;
    onConnectElse: () => void;
  }) => (
    <nav aria-label="Next steps">
      <button type="button" onClick={onAddProject}>
        Add a project
      </button>
      <button type="button" onClick={onConnectElse}>
        Connect something else
      </button>
    </nav>
  ),
}));
// The read about usage numbers reaches a real API base. Answered here.
vi.mock('../hooks/useUsageSharing', () => ({
  useUsageSharing: () => ({
    data: undefined,
    readError: false,
    settled: true,
    question: [],
    askedAgain: false,
    questionId: '',
  }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ selectedProject: null, setDockState: vi.fn() }),
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
// The selection model the start composer reads, as a double: the default
// Agent and Model are the fixtures', so a chip names what Start would send.
vi.mock('../hooks/useNewChatSelectionModel', () => ({
  useNewChatSelectionModel: (input: {
    selectedContext: string;
    revalidateSelection?: boolean;
  }) => {
    fixtures.selectionInputs.push(input);
    const agents = fixtures.defaultAgent
      ? [{ available: true, ...fixtures.defaultAgent }]
      : [];
    return {
      viewModel: {
        isGlobal: input.selectedContext === '__global__',
        selectedProject: undefined,
        contextOptions: [{ value: '__global__', label: 'No workspace' }],
        filteredContextOptions: [],
        currentContextOption:
          input.selectedContext === '__global__'
            ? { value: '__global__', label: 'No workspace', glyph: 'globe' }
            : { value: input.selectedContext, label: 'Station' },
        groups: [{ label: 'Agents', agents }],
        flatList: agents,
        scopedAgents: agents,
      },
      defaultSelection: {
        agent: agents[0],
        preferredAgent: undefined,
        effectiveModel: { label: fixtures.defaultModelLabel },
      },
      acpConnections: [],
      agentConnections: fixtures.engines,
      modelConnections: [],
      runtimeLoading: false,
      modelsLoading: false,
      runtimeFetching: false,
      modelsFetching: false,
      setupFetching: false,
      setupError: fixtures.setupError,
      refreshSetup: fixtures.refreshSetup,
      modelChoices: {},
      setModelChoices: () => undefined,
      modelChoiceKey: (agent: { slug: string }) => agent.slug,
      modelsForAgent: () => [],
      executionModelsForAgent: () => [],
      stillAnsweringFor: () => [],
      defaultEffectiveModelForAgent: () => ({
        id: undefined,
        label: fixtures.defaultModelLabel,
        source: 'agent default',
      }),
      selectedContextResolved: fixtures.selectedContextResolved,
    };
  },
}));
// This suite owns the built-in Home lanes. The Home-role hook's dedicated
// tests own its QueryClient-backed authority states; unresolved is the real
// fail-closed floor that keeps the built-in Home mounted.
vi.mock('../views/home/useWorkspaceHomeRole', () => ({
  useWorkspaceHomeRoleStatus: () => undefined,
  useRevokeWorkspaceHomeRole: () => vi.fn(),
}));

// The line itself is covered in `EngineSignInLine.test.tsx`.
vi.mock('../components/engine-sign-in/EngineSignInLine', () => ({
  EngineSignInLine: ({ engineName }: { engineName: string }) => (
    <span>{engineName} needs you to sign in.</span>
  ),
}));

/**
 * The name Home gives a `codex` session with no `displayTitle` and no
 * delegated task id — the shape most fixtures in this file use.
 *
 * archive#3227 A2: this was `'Codex task'`. Home built its own title whose
 * no-taskId fallback was `${agentLabel} task`; it now reads the canonical
 * `sessionTitle`, whose fallback is what every unnamed chat is called, in the
 * sessions list and the detail pane too. Pinned as one
 * constant so a future title change has to be made once, deliberately, rather
 * than pass by updating whichever assertion went red first.
 */
const UNNAMED_SESSION_TITLE = 'New chat';

/** What "Your projects" offers to go on with, in its first row. */
function queryLastWork() {
  return document.querySelector<HTMLElement>('.home-projects__last');
}
function lastWork(): HTMLElement {
  const row = queryLastWork();
  if (!row) throw new Error('No Project offers work to go on with');
  return row;
}

// Durable Tasks are worded by a derivation Home loads once Tasks arrive
// (`home-task-status-loader.test.tsx` covers that wait); these tests read
// the loaded wording.
beforeAll(async () => {
  await loadHomeTaskStatus();
});

describe('HomeView', () => {
  test.each(['ready', 'closed'] as const)(
    'an idle delegation with %s transport is Finished until its result is read',
    async (transportStatus) => {
      const endedAt = '2026-11-18T20:00:00Z';
      vi.useFakeTimers({ now: new Date('2026-11-18T20:01:00Z') });
      const conversationId = 'task:directory-delegation';
      const title = 'Directory delegation proof';
      fixtures.sessions = [
        {
          threadId: conversationId,
          conversationId,
          provider: 'codex',
          assignedAgentSlug: 'codex-agent',
          displayTitle: title,
          status: transportStatus,
          lifecycleState: 'idle',
          hasActiveTurn: false,
          createdAt: '2026-11-18T19:59:00Z',
          updatedAt: endedAt,
          lifecycleChangedAt: endedAt,
          delegation: { taskId: conversationId },
          isLoaded: true,
          isPersisted: true,
          answerability: { answerable: true },
          eventCount: 4,
        },
      ];
      const inventory: ConversationListItem = {
        id: conversationId,
        title,
        source: 'runtime',
        agentSlug: agentId('codex-agent'),
        createdAt: '2026-11-18T19:59:00Z',
        updatedAt: endedAt,
        lifecycleState: 'idle',
        lifecycleChangedAt: endedAt,
        messageCount: 2,
        mutable: false,
        answerability: { answerable: true },
        readState: { version: 19, seenVersion: 0, unread: true },
      };
      fixtures.conversationInventory = [inventory];
      const first = await renderHomeView({ onNavigate: vi.fn() });
      expect(
        within(screen.getByRole('region', { name: 'Finished 1' })).getByText(
          title,
        ),
      ).toBeTruthy();
      expect(queryLastWork()).toBeNull();

      first.unmount();
      fixtures.conversationInventory = [
        {
          ...inventory,
          acknowledgedAt: endedAt,
          readState: { version: 19, seenVersion: 19, unread: false },
        },
      ];
      await renderHomeView({ onNavigate: vi.fn() });
      expect(within(lastWork()).getByText(title)).toBeTruthy();
      expect(
        within(screen.getByRole('region', { name: 'Finished' })).queryByRole(
          'listitem',
        ),
      ).toBeNull();
    },
  );

  test('a built-in Home render error offers kernel recovery actions', async () => {
    const enterSafeMode = vi.fn();
    const onNavigate = vi.fn();
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const lanes = vi
      .spyOn(homeLanes, 'useHomeWorkLanes')
      .mockImplementation(() => {
        throw new Error('injected real Home render failure');
      });
    try {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <RequiredSlotRecoveryKernel enterSafeMode={enterSafeMode}>
            <HomeView continuation={null} onNavigate={onNavigate} />
          </RequiredSlotRecoveryKernel>
        </QueryClientProvider>,
      );
      const failure = screen.getByRole('region', { name: 'Home unavailable' });
      expect(
        within(failure).getByText(/injected real Home render failure/),
      ).toBeTruthy();
      fireEvent.click(
        within(failure).getByRole('button', { name: 'Close Home' }),
      );
      expect(
        within(failure).getByRole('button', { name: 'Retry' }),
      ).toBeTruthy();
      expect(enterSafeMode).not.toHaveBeenCalled();
      expect(onNavigate).not.toHaveBeenCalled();
    } finally {
      lanes.mockRestore();
      consoleError.mockRestore();
    }
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    resetStartChoicesForTests();
    showSurface.mockClear();
    showSurfacePage.mockClear();
    fixtures.projects = [{ id: 'p1', slug: 'station', name: 'Station' }];
    fixtures.chatDockProjectSlug = null;
    fixtures.selectedContextResolved = true;
    fixtures.selectionInputs = [];
    fixtures.sessions = [];
    fixtures.conversationInventory = [];
    fixtures.tasks = [];
    fixtures.chats = {};
    fixtures.continueDecoy = false;
    fixtures.agents = [
      { slug: 'codex-agent', name: 'Codex', model: 'gpt-5.3-codex' },
    ];
    fixtures.agentsLoaded = true;
    fixtures.projectsLoading = false;
    fixtures.developerToolsEnabled = false;
    fixtures.sessionsError = false;
    fixtures.sessionsLoading = false;
    fixtures.tasksError = false;
    fixtures.tasksLoading = false;
    fixtures.defaultAgent = { slug: 'codex-agent', name: 'Codex' };
    fixtures.engines = [];
    fixtures.defaultModelLabel = 'gpt-5.3-codex';
    fixtures.sessionsRefetch.mockClear();
    fixtures.discardDraft.mockClear();
    fixtures.tasksRefetch.mockClear();
    fixtures.inventoryRefetch.mockClear();
    fixtures.remoteSessionsResult = undefined;
    fixtures.setupError = null;
    fixtures.refreshSetup.mockClear();
  });

  test('the box says that the Agent’s engine needs a sign-in, and stops once it is there', async () => {
    fixtures.defaultAgent = {
      slug: 'codex-agent',
      name: 'Codex',
      execution: { agentConnectionId: 'codex' },
      // As Station answers while its engine is signed out.
      available: false,
      unavailableReason: 'Codex is not signed in.',
    };
    const codex = {
      id: 'codex',
      name: 'Codex',
      enabled: true,
      config: { signInNeeded: true },
      prerequisites: [],
    };
    fixtures.engines = [codex];
    const props = { continuation: null, onNavigate: vi.fn() };
    const { unmount } = await renderHomeView(props);
    expect(await screen.findByText('Codex needs you to sign in.')).toBeTruthy();
    // One way to fix it, not two: the setup card stays away.
    expect(
      screen.queryByRole('region', { name: 'Set up an engine' }),
    ).toBeNull();
    expect(
      screen.queryByRole('status', { name: 'Loading setup options' }),
    ).toBeNull();
    unmount();
    fixtures.defaultAgent = {
      ...fixtures.defaultAgent,
      available: true,
    } as never;
    // The engine refused a login it had: Station lets the Agent try again.
    fixtures.engines = [{ ...codex, config: { signInRefused: true } }];
    const refused = await renderHomeView(props);
    expect(await screen.findByText('Codex needs you to sign in.')).toBeTruthy();
    refused.unmount();
    fixtures.engines = [{ ...codex, config: {} }];
    await renderHomeView(props);
    expect(screen.queryByText('Codex needs you to sign in.')).toBeNull();
  });

  test('a failed setup read says what happened in plain words and retries', async () => {
    // What Chromium's Response.json() rejects with when a proxy answers with
    // an HTML page: the composer used to print this sentence verbatim.
    fixtures.setupError = new SyntaxError(
      `Failed to execute 'json' on 'Response': Unexpected token '<', "<!DOCTYPE "... is not valid JSON`,
    );
    await renderHomeView({ onNavigate: vi.fn() });
    const alert = screen
      .getAllByRole('alert')
      .find((node) => node.classList.contains('start-composer__alert'));
    expect(alert?.textContent).toContain(
      'Station sent a response this app could not read.',
    );
    expect(alert?.textContent).not.toContain('DOCTYPE');
    fireEvent.click(
      within(alert as HTMLElement).getByRole('button', { name: 'Retry' }),
    );
    expect(fixtures.refreshSetup).toHaveBeenCalledTimes(1);
  });

  test('a retry that fails again keeps the plain sentence and its retry', async () => {
    const parse = new SyntaxError(
      `Failed to execute 'json' on 'Response': Unexpected token '<', "<!DOCTYPE "... is not valid JSON`,
    );
    fixtures.setupError = parse;
    // refreshSetup rethrows the same query error (throwOnError).
    fixtures.refreshSetup.mockRejectedValueOnce(parse);
    await renderHomeView({ onNavigate: vi.fn() });
    const alert = () =>
      screen
        .getAllByRole('alert')
        .find((node) => node.classList.contains('start-composer__alert'));
    fireEvent.click(
      within(alert() as HTMLElement).getByRole('button', { name: 'Retry' }),
    );
    await waitFor(() => expect(fixtures.refreshSetup).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    await Promise.resolve();
    expect(alert()?.textContent).not.toContain('DOCTYPE');
    expect(
      within(alert() as HTMLElement).getByRole('button', { name: 'Retry' }),
    ).toBeTruthy();
  });

  test('shows guided start/open actions with a concrete selected identity', async () => {
    const onNavigate = vi.fn();
    const newChat = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener('station:open-new-chat', newChat, { once: true });
    await renderHomeView({ onNavigate });

    expect(
      screen.getByRole('textbox', { name: 'What would you like done?' }),
    ).toBeTruthy();
    fireEvent.change(
      screen.getByRole('textbox', { name: 'What would you like done?' }),
      { target: { value: 'Help me plan my day' } },
    );
    expect(screen.queryByText(/Default Model/i)).toBeNull();
    // The Agent chip names what Start sends, and Start sends exactly it.
    expect(
      screen.getByRole('button', {
        name: /^Codex · gpt-5.3-codex/,
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(newChat).toHaveBeenCalledTimes(1);
    expect(newChat.mock.calls[0][0]).toMatchObject({
      detail: {
        startWithDefault: true,
        initialPrompt: 'Help me plan my day',
        selection: { context: '__global__', agentSlug: 'codex-agent' },
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /New Project/i }));
    expect(onNavigate).toHaveBeenCalledWith({ type: 'project-new' });
  });

  describe('Start while the Station cannot be reached', () => {
    const WAITS = 'Starts when Station is ready';
    const KEPT = 'Not started. Your message is kept.';
    const MESSAGE = 'Help me plan my day';
    const MINUTE = 60_000;
    let started: Array<Partial<NewChatIntent & BackgroundStart>> = [];
    let warm = false;
    const recheck = vi.fn();
    const opened = (event: Event) => {
      event.preventDefault();
      started.push((event as CustomEvent<NewChatIntent>).detail);
    };
    beforeEach(async () => {
      started = [];
      recheck.mockClear();
      if (!warm) {
        // What says it and goes on is loaded after the first view, once.
        await renderHomeView({ onNavigate: vi.fn() });
        act(() => publishStationReachability(false));
        fireEvent.change(box(), { target: { value: MESSAGE } });
        fireEvent.click(screen.getByRole('button', { name: 'Start' }));
        await screen.findByText(WAITS, undefined, { timeout: 15_000 });
        cleanup();
        act(() => publishStationReachability(true));
        resetWaitingStartsForTests();
        closeWindowForTests();
        warm = true;
      }
      vi.useFakeTimers({ shouldAdvanceTime: true });
      window.addEventListener('station:open-new-chat', opened);
    }, 20_000);
    afterEach(() => {
      // A Start that still waits must not go on into the next test.
      cleanup();
      vi.useRealTimers();
      window.removeEventListener('station:open-new-chat', opened);
      act(() => publishStationReachability(true));
    });
    const box = () =>
      screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: 'What would you like done?',
      });
    const pass = (ms: number) =>
      act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const back = () => act(() => publishStationReachability(true, recheck));
    const press = async () => {
      const page = await renderHomeView({ onNavigate: vi.fn() });
      act(() => publishStationReachability(false, recheck));
      fireEvent.change(box(), { target: { value: MESSAGE } });
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
      return page;
    };

    test('it starts by itself, once, when the Station is back after a minute', async () => {
      await press();
      expect(recheck).toHaveBeenCalledTimes(1);
      await pass(MINUTE);
      expect(started).toHaveLength(0);
      expect(screen.getAllByText(WAITS)).toHaveLength(1);
      expect(box().value).toBe(MESSAGE);
      back();
      await pass(MINUTE);
      expect(started).toHaveLength(1);
      expect(started[0]?.initialPrompt).toBe(MESSAGE);
      act(() => started[0]?.onClosed?.('started'));
      expect(box().value).toBe('');
      // The next outage has nothing left to start.
      act(() => publishStationReachability(false, recheck));
      back();
      await pass(MINUTE);
      expect(started).toHaveLength(1);
    });

    test('presses during the outage and right after it make one chat', async () => {
      await press();
      const form = screen.getByRole('form', { name: 'Start work' });
      fireEvent.submit(form);
      await pass(2_000);
      fireEvent.keyDown(box(), { key: 'Enter', metaKey: true });
      back();
      fireEvent.submit(form);
      fireEvent.keyDown(box(), { key: 'Enter', metaKey: true });
      await pass(MINUTE);
      expect(started).toHaveLength(1);
    });

    test.each([
      [
        'another text',
        () => fireEvent.change(box(), { target: { value: 'Something else' } }),
      ],
      [
        'Cancel',
        () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })),
      ],
    ])('%s ends the waiting', async (_name, stop) => {
      await press();
      await pass(2_000);
      stop();
      expect(screen.queryByText(WAITS)).toBeNull();
      expect(box().value).not.toBe('');
      back();
      await pass(MINUTE);
      expect(started).toHaveLength(0);
    });

    test('left for another page, it starts there without a move, once', async () => {
      const client = new QueryClient();
      const app = (home: boolean) => (
        <QueryClientProvider client={client}>
          {home ? (
            <HomeView continuation={null} onNavigate={vi.fn()} />
          ) : (
            <h1>Tasks</h1>
          )}
          <WaitingStarts />
        </QueryClientProvider>
      );
      onTestFinished(onBackgroundStart((detail) => void started.push(detail)));
      const view = render(app(true));
      await settleBoard();
      act(() => publishStationReachability(false, recheck));
      fireEvent.change(box(), { target: { value: MESSAGE } });
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
      view.rerender(app(false));
      await pass(MINUTE);
      expect(started).toHaveLength(0);
      back();
      // Its code is loaded now, in real time.
      await vi.waitFor(() => expect(started).toHaveLength(1), 10_000);
      await pass(MINUTE);
      expect(started).toHaveLength(1);
      expect(started[0]?.start?.selection.initialMessage).toBe(MESSAGE);
      expect(started[0]?.startWithDefault).toBeUndefined();
      expect(screen.getByRole('heading', { name: 'Tasks' })).toBeTruthy();
    });

    test.each([
      ['5 seconds before', -5_000, 1],
      ['just before', -100, 1],
      ['in the same moment', 0, 0],
      ['just after', 100, 0],
    ])(
      'back %s the end of the ten minutes starts it once or not at all',
      async (_when, offset, times) => {
        await press();
        await pass(10 * MINUTE + offset);
        back();
        await pass(MINUTE);
        expect(started).toHaveLength(times);
        expect(Boolean(screen.queryByText(KEPT))).toBe(!times);
      },
    );

    test('a device without a network says that it is the one', async () => {
      act(() => onlineManager.setOnline(false));
      try {
        await press();
        await pass(2_000);
        expect(
          screen.getByText('You’re offline. Starts when you’re back online.'),
        ).toBeTruthy();
      } finally {
        act(() => onlineManager.setOnline(true));
      }
    });

    test('after ten minutes the message stays and waits for the person', async () => {
      await press();
      await pass(10 * MINUTE);
      expect(screen.getByText(KEPT)).toBeTruthy();
      back();
      await pass(MINUTE);
      expect(started).toHaveLength(0);
      expect(box().value).toBe(MESSAGE);
      fireEvent.click(screen.getByRole('button', { name: 'Start now' }));
      await pass(MINUTE);
      expect(started).toHaveLength(1);
    });
  });

  test('claims nothing about Agents while they load, and Start waits', async () => {
    fixtures.agents = [];
    fixtures.agentsLoaded = false;
    fixtures.defaultAgent = undefined;
    await renderHomeView({ onNavigate: vi.fn() });
    expect(
      screen.getByRole('textbox', { name: 'What would you like done?' }),
    ).toBeTruthy();
    expect(screen.queryByText('No agent is ready yet')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start' })).toHaveProperty(
      'disabled',
      true,
    );
    expect(
      screen.queryByRole('button', { name: /Connect an AI app/i }),
    ).toBeNull();
  });

  test('work that takes too long says so and is asked for again by itself', async () => {
    vi.useFakeTimers();
    fixtures.sessionsLoading = true;
    await renderHomeView({ onNavigate: vi.fn() });
    expect(screen.queryByText('Nothing needs you')).toBeNull();

    act(() => vi.advanceTimersByTime(8_000));
    expect(
      screen.getByText(/^Your work is taking longer than expected/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Retry|Refresh/ })).toBeNull();
    fixtures.sessionsRefetch.mockClear();
    act(() => vi.advanceTimersByTime(5_000));
    expect(fixtures.sessionsRefetch).toHaveBeenCalledTimes(1);
    expect(fixtures.tasksRefetch).toHaveBeenCalledTimes(1);
    expect(fixtures.inventoryRefetch).toHaveBeenCalledTimes(1);
  });

  // #1582 B9: a chat created and never typed into is not work. It produced a
  // row naming "New chat" that a reload erased, because
  // Home read the same unfiltered selection the inboxes do. Home takes
  // `useOpenWorkChats`; swapping it back for `useOpenChats` reddens this.
  test('a chat nothing has been put into is not offered to go on with', async () => {
    fixtures.chats = {
      'claude:1788672912443': {
        agentSlug: 'codex-agent',
        agentName: 'Codex',
        title: 'New chat',
      },
    };
    await renderHomeView({ onNavigate: vi.fn() });
    expect(queryLastWork()).toBeNull();
  });

  test('the same chat is offered once its first turn promotes it', async () => {
    // The discriminating pair: identical fixture but for the conversation id
    // the first successful turn assigns, so the absence above is the predicate
    // and not an empty Home.
    fixtures.chats = {
      'claude:1788672912443': {
        conversationId: 'conversation-1',
        agentSlug: 'codex-agent',
        agentName: 'Codex',
        title: 'New chat',
      },
    };
    await renderHomeView({ onNavigate: vi.fn() });
    expect(lastWork().textContent).toContain('New chat');
  });

  /**
   * U1 (design round 2026-10): a chat opened from Home lands where it
   * lives. A project with a Coding layout centres the chat there; the chat
   * is still focused first (the same shared action as every other row), and
   * a project with no Coding layout, or no project, stays in the dock.
   */
  test.each([
    'current selection',
    'cold focus',
    'unrelated presentation update',
    'another route',
    'away and back',
    'cleared chat selection',
    'later pointer input',
    'later keyboard input',
    'another Home action',
    'unmounted Home',
    'retired authority',
    'absent authority',
  ] as const)('a delayed Home Coding layout honors %s', async (selection) => {
    navigationStore.navigate('/', { chat: 'previous-thread', dock: null });
    const previousAuthority = authorityRef.current;
    let authorityCurrent = true;
    authorityRef.current = {
      apiBase: 'http://station.test',
      authorityKey: 'home-continuation-authority',
      isCurrent: () => authorityCurrent,
    };
    if (selection === 'absent authority') authorityRef.current = undefined;
    let resolveLayouts!: (
      layouts: Array<{ slug: string; type: string }>,
    ) => void;
    const layouts = new Promise<Array<{ slug: string; type: string }>>(
      (resolve) => {
        resolveLayouts = resolve;
      },
    );
    fixtures.listProjectLayouts.mockReturnValueOnce(layouts);
    fixtures.continueDecoy = true;
    fixtures.layoutsBySlug = {
      station: [
        { slug: 'tasks', type: 'tasks' },
        { slug: 'coding', type: 'coding' },
      ],
    };
    fixtures.listProjectLayouts.mockClear();
    fixtures.sessions = [
      {
        threadId: 'coding-thread',
        provider: 'claude',
        model: 'claude-sonnet-4',
        status: 'ready',
        assignedAgentSlug: 'codex-agent',
        projectSlug: 'station',
        displayTitle: 'Lives in Coding',
        createdAt: '2026-07-14T00:00:00Z',
        updatedAt: '2026-07-14T01:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 2,
        lifecycleState: 'idle',
        hasActiveTurn: false,
      },
    ];
    const focus = vi.fn();
    if (selection !== 'cold focus') {
      focus.mockImplementationOnce(() => {
        navigationStore.updateParams({ chat: 'coding-thread', dock: 'open' });
      });
    }
    const unregister = openChatsStore.registerNavigation({
      focus,
    });
    const onNavigate = vi.fn();
    const home = await renderHomeView({ onNavigate });
    const inProjects = within(
      screen.getByRole('region', { name: 'Your projects' }),
    );
    if (selection === 'absent authority') {
      // Without access the Projects are not known, so none offers its work.
      expect(inProjects.queryByText('Lives in Coding')).toBeNull();
      expect(inProjects.queryByText('No projects yet')).toBeNull();
      unregister();
      home.unmount();
      authorityRef.current = previousAuthority;
      navigationStore.navigate('/', { chat: null, dock: null, fontSize: null });
      return;
    }
    // The row itself, by keyboard: Enter on the focused row is a click.
    const row = inProjects.getByRole('button', { name: /^Lives in Coding\b/ });
    row.focus();
    fireEvent.click(row);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus.mock.calls[0]?.[0]).toMatchObject({
      conversationId: 'coding-thread',
      agentSlug: 'codex-agent',
    });
    expect(fixtures.listProjectLayouts).toHaveBeenCalledWith('station');
    expect(onNavigate).not.toHaveBeenCalled();
    try {
      await act(async () => {
        if (selection === 'another route' || selection === 'away and back') {
          navigationStore.navigate('/settings');
          if (selection === 'away and back') navigationStore.navigate('/');
        } else if (selection === 'cleared chat selection') {
          navigationStore.updateParams({ chat: null });
        } else if (selection === 'cold focus') {
          navigationStore.updateParams({ chat: 'coding-thread' });
          navigationStore.updateParams({ dock: 'open' });
        } else if (selection === 'unrelated presentation update') {
          navigationStore.updateParams({ fontSize: '16' });
        } else if (selection === 'later pointer input') {
          fireEvent.pointerDown(row);
        } else if (selection === 'later keyboard input') {
          fireEvent.keyDown(row, { key: 'Tab' });
        } else if (selection === 'another Home action') {
          fireEvent.click(screen.getByRole('button', { name: /^Newest work/ }));
          expect(focus).toHaveBeenLastCalledWith({
            sessionId: 'continue-decoy',
          });
        } else if (selection === 'unmounted Home') {
          home.unmount();
        } else if (selection === 'retired authority') {
          authorityCurrent = false;
        }
        resolveLayouts(fixtures.layoutsBySlug.station);
        await layouts;
      });
      if (
        selection === 'current selection' ||
        selection === 'cold focus' ||
        selection === 'unrelated presentation update'
      ) {
        expect(onNavigate).toHaveBeenCalledExactlyOnceWith({
          type: 'layout',
          projectSlug: 'station',
          layoutSlug: 'coding',
        });
      } else {
        expect(onNavigate).not.toHaveBeenCalled();
      }
    } finally {
      unregister();
      home.unmount();
      authorityRef.current = previousAuthority;
      navigationStore.navigate('/', { chat: null, dock: null, fontSize: null });
    }
  });

  test('a row whose project has no Coding layout stays in the dock', async () => {
    fixtures.continueDecoy = true;
    fixtures.layoutsBySlug = { station: [{ slug: 'tasks', type: 'tasks' }] };
    fixtures.sessions = [
      {
        threadId: 'dock-thread',
        provider: 'claude',
        model: 'claude-sonnet-4',
        status: 'ready',
        assignedAgentSlug: 'codex-agent',
        projectSlug: 'station',
        displayTitle: 'Stays in the dock',
        createdAt: '2026-07-14T00:00:00Z',
        updatedAt: '2026-07-14T01:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 2,
        lifecycleState: 'idle',
        hasActiveTurn: false,
      },
    ];
    const focus = vi.fn();
    const unregister = openChatsStore.registerNavigation({
      focus,
    });
    const onNavigate = vi.fn();
    await renderHomeView({ onNavigate });
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Your projects' })).getByRole(
        'button',
        { name: /^Stays in the dock\b/ },
      ),
    );
    expect(focus).toHaveBeenCalledTimes(1);
    // The lookup settles with no layout: nothing routes.
    await waitFor(() =>
      expect(fixtures.listProjectLayouts).toHaveBeenCalledWith('station'),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onNavigate).not.toHaveBeenCalled();
    unregister();
  });

  test('orders real timestamps and focuses an active chat continuation', async () => {
    fixtures.sessions = [
      {
        threadId: 'older-thread',
        provider: 'claude',
        model: 'claude-sonnet-4',
        status: 'ready',
        createdAt: '2026-07-11T00:00:00Z',
        updatedAt: '2026-07-11T01:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 2,
      },
    ];
    fixtures.chats = {
      newest: {
        title: 'Task-first home',
        agentSlug: 'codex-agent',
        agentName: 'Codex',
        model: 'gpt-5.3-codex',
        projectName: 'Station',
        messages: [
          {
            role: 'user',
            content: 'ship it',
            timestamp: Date.parse('2026-07-12T00:00:00Z'),
          },
        ],
      },
    };
    const focus = vi.fn();
    const unregister = openChatsStore.registerNavigation({
      focus,
    });
    await renderHomeView({ onNavigate: vi.fn() });
    const continueButton = lastWork();
    expect(continueButton.textContent).toContain('Task-first home');
    fireEvent.click(continueButton);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith({ sessionId: 'newest' });
    unregister();
  });

  // #3312: with work on the page the start composer is the compact one, and
  // its Agent chip names the Agent and Model Start will run on: the default
  // selection (`useNewChatSelectionModel`) for the context the start path
  // opens in (Home's own project pick), so changing that selection changes
  // the chip.
  const workSession = () => ({
    threadId: 'work-thread',
    provider: 'codex',
    status: 'ready',
    createdAt: '2026-07-13T00:00:00Z',
    updatedAt: '2026-07-13T00:00:00Z',
    isLoaded: true,
    isPersisted: true,
    answerability: { answerable: true },
    eventCount: 3,
  });
  test.each([
    ['gpt-5.3-codex', 'Codex · gpt-5.3-codex', 'Codex · gpt-5.3-codex'],
    ['gpt-5.4', 'Codex · gpt-5.4', 'Codex · gpt-5.4'],
    ['Model not reported', 'Codex', 'Codex'],
  ])(
    'the compact start composer names the default selection (%s) on Agent & model',
    async (modelLabel, expected, accessibleName) => {
      fixtures.defaultModelLabel = modelLabel;
      fixtures.sessions = [workSession()];
      await renderHomeView({ onNavigate: vi.fn() });
      const form = screen.getByRole('form', { name: 'Start work' });
      expect(form.classList.contains('start-composer--compact')).toBe(true);
      expect(
        within(form)
          .getByTestId('run-setup-trigger')
          .querySelector('.composer-choice__value')?.textContent,
      ).toBe(expected);
      expect(
        within(form)
          .getByTestId('run-setup-trigger')
          .getAttribute('aria-label'),
      ).toContain(accessibleName);
    },
  );

  test('with no Agent to offer the chip asks for one and Start still goes (first run)', async () => {
    fixtures.defaultAgent = undefined;
    fixtures.sessions = [workSession()];
    const newChat = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener('station:open-new-chat', newChat, { once: true });
    await renderHomeView({ onNavigate: vi.fn() });
    const form = screen.getByRole('form', { name: 'Start work' });
    expect(
      within(form).getByRole('button', {
        name: /^Choose agent/,
      }),
    ).toBeTruthy();
    fireEvent.change(
      within(form).getByRole('textbox', { name: 'What would you like done?' }),
      { target: { value: 'Help me' } },
    );
    fireEvent.click(within(form).getByRole('button', { name: 'Start' }));
    // No Agent is pinned: the dock's automatic start prepares one.
    expect(newChat.mock.calls[0][0]).toHaveProperty('detail.selection', {
      context: '__global__',
    });
  });

  // #3312 review HIGH: Home resolves its identity in the context Start opens
  // in. That is the project picked in Home's own chip, never the dock's
  // remembered binding, which opening any project rebinds silently.
  // `revalidateSelection` matches the input `NewChatModal` passes for a
  // `startWithDefault` request.
  test.each([
    ['a project picked on Home', 'station', null, 'station'],
    ['nothing picked on Home', undefined, null, '__global__'],
    [
      'nothing picked on Home, the dock remembers a project',
      undefined,
      'station',
      '__global__',
    ],
    ['a pick that is gone', 'deleted', null, '__global__'],
    [
      'a pick that differs from what the dock remembers',
      '__global__',
      'station',
      '__global__',
    ],
  ])(
    'Home resolves its start identity in the context Start opens in: %s',
    async (_name, picked, binding, expected) => {
      fixtures.projects = [
        {
          id: 'p1',
          slug: 'station',
          name: 'Station',
          workingDirectory: '/work/station',
        } as any,
      ];
      fixtures.chatDockProjectSlug = binding;
      seedHomeStartProjectForTests(picked);
      await renderHomeView({ onNavigate: vi.fn() });
      expect(fixtures.selectionInputs.length).toBeGreaterThan(0);
      for (const input of fixtures.selectionInputs) {
        expect(input.selectedContext).toBe(expected);
        expect(input.revalidateSelection).toBe(true);
      }
    },
  );

  test('names no Agent while the start context is unresolved: a skeleton chip, and Start waits', async () => {
    fixtures.selectedContextResolved = false;
    fixtures.sessions = [workSession()];
    await renderHomeView({ onNavigate: vi.fn() });
    const form = screen.getByRole('form', { name: 'Start work' });
    expect(within(form).queryByRole('button', { name: /^Agent:/ })).toBeNull();
    expect(
      within(form).getByRole('status', {
        name: 'Checking which Agent will start',
      }),
    ).toBeTruthy();
    fireEvent.change(
      within(form).getByRole('textbox', { name: 'What would you like done?' }),
      { target: { value: 'Help me' } },
    );
    const opened = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener('station:open-new-chat', opened);
    onTestFinished(() =>
      window.removeEventListener('station:open-new-chat', opened),
    );
    fireEvent.click(within(form).getByRole('button', { name: 'Start' }));
    expect(
      await within(form).findByText('Starts when Station is ready', undefined, {
        timeout: 3_000,
      }),
    ).toBeTruthy();
    expect(opened).not.toHaveBeenCalled();
  });

  test('uses honest identity fallbacks and selects exact orchestration continuation', async () => {
    fixtures.agents = [];
    fixtures.defaultAgent = undefined;
    fixtures.defaultModelLabel = 'Model not reported';
    fixtures.sessions = [
      {
        threadId: 'unmapped-thread',
        provider: '',
        status: 'running',
        lifecycleState: 'running',
        hasActiveTurn: true,
        createdAt: '2026-07-13T00:00:00Z',
        updatedAt: '2026-07-13T00:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 0,
      },
    ];
    const onNavigate = vi.fn();
    await renderHomeView({ onNavigate });
    expect(screen.getAllByText(/Agent not reported/).length).toBeGreaterThan(0);
    fireEvent.click(lastWork());
    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'unmapped-thread',
    });
    expect(onNavigate).not.toHaveBeenCalled();
  });

  // #2310 review M3: the newest session is a Draft (nothing ever sent). Home
  // must continue the most recent WORK, not an empty session.
  test('work to go on with skips a newer Draft', async () => {
    fixtures.agents = [];
    fixtures.defaultAgent = undefined;
    fixtures.defaultModelLabel = 'Model not reported';
    const base = {
      provider: '',
      status: 'ready' as const,
      isLoaded: true,
      isPersisted: true,
      answerability: { answerable: true as const },
      eventCount: 0,
      hasActiveTurn: false,
    };
    fixtures.sessions = [
      {
        ...base,
        threadId: 'worked-thread',
        lifecycleState: 'running',
        draft: false,
        createdAt: '2026-07-13T00:00:00Z',
        updatedAt: '2026-07-13T00:00:00Z',
      },
      {
        ...base,
        threadId: 'draft-thread',
        lifecycleState: 'queued',
        draft: true,
        createdAt: '2026-07-14T00:00:00Z',
        updatedAt: '2026-07-14T00:00:00Z',
      },
    ];
    await renderHomeView({ onNavigate: vi.fn() });
    fireEvent.click(lastWork());
    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'worked-thread',
    });
  });

  // archive#1297: an orchestration row Station CAN rehydrate (a real
  // `agentSlug`, not `read-only-attached`) should reopen into the chat
  // overlay via the shared focus action instead of always jumping to the
  // Sessions view — the third divergent destination the issue flagged.
  test('rehydrates a rehydratable orchestration continuation instead of navigating to Sessions', async () => {
    fixtures.sessions = [
      {
        threadId: 'rehydratable-thread',
        provider: 'claude',
        model: 'claude-sonnet-4',
        status: 'ready',
        assignedAgentSlug: 'codex-agent',
        projectSlug: 'station',
        controlMode: 'station-owned',
        createdAt: '2026-07-13T00:00:00Z',
        updatedAt: '2026-07-13T00:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 0,
      },
    ];
    const onNavigate = vi.fn();
    const focus = vi.fn();
    const unregister = openChatsStore.registerNavigation({
      focus,
    });
    await renderHomeView({ onNavigate });

    fireEvent.click(lastWork());

    expect(onNavigate).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledTimes(1);
    const detail = focus.mock.calls[0][0];
    expect(detail).toEqual({
      conversationId: 'rehydratable-thread',
      agentSlug: 'codex-agent',
      projectSlug: 'station',
      projectName: 'station',
      threadId: 'rehydratable-thread',
      model: 'claude-sonnet-4',
    });
    unregister();
  });

  // A `read-only-attached` session cannot be answered here (archive#1297), so
  // Home does not offer to continue it; the chat list opens it.
  test('a session this Station cannot answer in is not offered to go on with', async () => {
    fixtures.sessions = [
      {
        threadId: 'attached-thread',
        provider: 'claude',
        model: 'claude-sonnet-4',
        status: 'ready',
        assignedAgentSlug: 'codex-agent',
        controlMode: 'read-only-attached',
        createdAt: '2026-07-13T00:00:00Z',
        updatedAt: '2026-07-13T00:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 0,
      },
    ];
    await renderHomeView({ onNavigate: vi.fn() });
    expect(queryLastWork()).toBeNull();
  });

  // A delegated task running on a PAIRED Station: this Station holds only its
  // lifecycle record, whose agent slug and conversation id are the peer's.
  // Continuing it opens the Activity detail (where its request can be
  // answered on the paired Station), never a local chat on the peer's ids.
  test('opens a paired-Station record in Activity instead of rehydrating a chat', async () => {
    fixtures.sessions = [peerRecordSummary() as never];
    const onNavigate = vi.fn();
    const focus = vi.fn();
    const unregister = openChatsStore.registerNavigation({
      focus,
    });
    await renderHomeView({ onNavigate });

    fireEvent.click(lastWork());

    expect(focus).not.toHaveBeenCalled();
    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'peer-delegation:abc',
    });
    expect(onNavigate).not.toHaveBeenCalled();
    unregister();
  });

  test.each(['sessionsLoading', 'tasksLoading'] as const)(
    'never says nothing waits while %s',
    async (loading) => {
      fixtures[loading] = true;
      await renderHomeView({ onNavigate: vi.fn() });
      expect(screen.queryByText('Nothing needs you')).toBeNull();
    },
  );

  test.each(['sessions', 'tasks', 'conversationInventory'] as const)(
    'an answer for %s that is not a list leaves Home standing and claims nothing',
    async (read) => {
      fixtures[read] = {} as never;
      await renderHomeView({ onNavigate: vi.fn() });
      expect(screen.getByRole('form', { name: 'Start work' })).toBeTruthy();
      expect(
        screen.getByRole('region', { name: 'Your projects' }),
      ).toBeTruthy();
      expect(screen.queryByText('Nothing needs you')).toBeNull();
    },
  );

  test('a confirmed empty Station leads with its first conversation, what Station found, and two plain links', async () => {
    fixtures.projects = [];
    const onNavigate = vi.fn();
    await renderHomeView({ onNavigate });
    expect(
      screen.getByRole('heading', { name: 'Start your first conversation' }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole('textbox', { name: 'What would you like done?' }),
    ).toHaveLength(1);
    // The default Agent can already run, even though both engines are suggestions.
    expect(
      screen.getByRole('form', { name: 'Start work' }).textContent,
    ).toContain(
      'Station found two coding engines on Test Host. Ready to chat.',
    );
    // The numbered setup cards are gone; so is the wizard's re-entry card.
    expect(screen.queryByText(/Choose your AI/)).toBeNull();
    expect(screen.queryByText(/Add a Project, if you need one/)).toBeNull();
    expect(screen.queryByRole('button', { name: /New Project/ })).toBeNull();
    expect(screen.queryByText('Finish setup')).toBeNull();
    // The machine is named in the lede and the header: no "Runs on" row when
    // nothing else can be chosen, and the project picker sits in the composer bar.
    expect(screen.queryByText(/^Runs on /)).toBeNull();
    expect(
      screen.queryByRole('button', { name: /this chat.s folder/ }),
    ).toBeNull();
    expect(
      screen
        .getByRole('form', { name: 'Start work' })
        .querySelector('.start-composer__tools .start-composer__project'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a project' }));
    expect(onNavigate).toHaveBeenLastCalledWith({ type: 'project-new' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Connect something else' }),
    );
    expect(onNavigate).toHaveBeenLastCalledWith({
      type: 'connections-engines',
    });
  });

  test('a Home with work keeps its "Runs on" row', async () => {
    await renderHomeView({ onNavigate: vi.fn() });
    expect(screen.getByText(/^Runs on /)).toBeTruthy();
  });

  test('a fresh home never opens a dialog or leaves Home on its own', async () => {
    fixtures.projects = [];
    const onNavigate = vi.fn();
    await renderHomeView({ onNavigate });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  test('a blocked Task is open at its Project, also when chats cannot be read', async () => {
    fixtures.sessionsError = true;
    fixtures.tasks = [
      {
        id: 'task/durable',
        projectId: 'station',
        title: 'Durable local work',
        description: '',
        priority: 'normal',
        status: 'blocked',
        createdBy: 'user',
        createdAt: '2026-07-13T00:00:00Z',
        updatedAt: '2026-07-14T00:00:00Z',
      },
    ];
    await renderHomeView({ onNavigate: vi.fn() });
    const tasks = within(
      screen.getByRole('region', { name: 'Your projects' }),
    ).getByRole('link', { name: /1 Task open/ });
    expect(tasks.getAttribute('href')).toBe('/projects/station/layouts/tasks');
    // It asks this person nothing.
    expect(screen.queryByRole('region', { name: 'Needs you 1' })).toBeNull();
  });

  test('uses only exact persisted session correlations to open durable Tasks', async () => {
    fixtures.tasks = [
      {
        id: 'task-1',
        projectId: 'station',
        title: 'Persisted task',
        description: '',
        priority: 'normal',
        status: 'in_progress',
        createdBy: 'user',
        createdAt: '2026-07-13T00:00:00Z',
        updatedAt: '2026-07-15T00:00:00Z',
        sessionId: 'exact-session',
      },
    ];
    fixtures.chats = {
      local: {
        conversationId: 'exact-session',
        title: 'Raw correlated chat',
        messages: [{ timestamp: Date.parse('2026-07-16T00:00:00Z') }],
      },
    };
    fixtures.sessions = [
      {
        threadId: 'exact-session',
        provider: 'codex',
        status: 'ready',
        createdAt: '2026-07-13T00:00:00Z',
        updatedAt: '2026-07-16T00:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 1,
      },
    ];
    const onNavigate = vi.fn();

    await renderHomeView({ onNavigate });

    expect(screen.queryByText('Raw correlated chat')).toBeNull();
    // Shown once, under the one thing it is.
    expect(screen.getAllByText('Persisted task')).toHaveLength(1);
    fireEvent.click(lastWork());
    expect(onNavigate).toHaveBeenCalledWith({ type: 'task', taskId: 'task-1' });
  });
});

describe('HomeView remote-session read augmentation (station#1097)', () => {
  const REMOTE_SESSION = {
    threadId: 'remote-thread-1',
    provider: 'codex',
    status: 'ready',
    lifecycleState: 'running',
    hasActiveTurn: true,
    createdAt: '2026-07-28T14:00:00Z',
    updatedAt: '2026-07-28T14:00:00Z',
    isLoaded: true,
    isPersisted: true,
    answerability: { answerable: true },
    eventCount: 1,
  };
  const OTHER_REMOTE_SESSION = {
    threadId: 'remote-thread-2',
    provider: 'claude',
    status: 'ready',
    lifecycleState: 'completed',
    createdAt: '2026-07-27T14:00:00Z',
    updatedAt: '2026-07-27T14:00:00Z',
    isLoaded: true,
    isPersisted: true,
    answerability: { answerable: true },
    eventCount: 1,
  };

  beforeEach(() => {
    showSurface.mockClear();
    fixtures.sessions = [];
    fixtures.tasks = [];
    fixtures.chats = {};
    fixtures.continueDecoy = false;
    fixtures.remoteSessionsError = null;
    fixtures.sshEnvironments = [];
    fixtures.remoteSessionsRefetch.mockClear();
    fixtures.remoteSessionsResult = undefined;
  });

  test('AC1: running work of another Station is listed with its name, and only work from here is offered to go on with', async () => {
    fixtures.sessions = [
      {
        threadId: 'local-thread',
        provider: 'codex',
        status: 'ready',
        lifecycleState: 'idle',
        hasActiveTurn: false,
        createdAt: '2026-07-28T13:00:00Z',
        updatedAt: '2026-07-28T13:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 1,
      },
    ];
    fixtures.remoteSessionsResult = {
      environments: [
        {
          environmentId: 'env-a',
          environmentName: 'Home media',
          sessions: [REMOTE_SESSION],
        },
        {
          environmentId: 'env-b',
          environmentName: 'Office box',
          sessions: [OTHER_REMOTE_SESSION],
        },
      ],
      unavailable: [],
    };
    await renderHomeView({ onNavigate: vi.fn() });
    const working = within(
      screen.getByRole('region', { name: 'Working now 1' }),
    );
    expect(working.getByText(/Home media/)).toBeTruthy();
    // What ended elsewhere is the chat list's.
    expect(screen.queryByText(/Office box/)).toBeNull();
    // The remote work is newer; it cannot be continued from here.
    fireEvent.click(lastWork());
    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'local-thread',
    });
  });

  test('AC1: pressing work of another Station leads nowhere, and it is not offered to go on with', async () => {
    fixtures.remoteSessionsResult = {
      environments: [
        {
          environmentId: 'env-a',
          environmentName: 'Home media',
          sessions: [REMOTE_SESSION],
        },
      ],
      unavailable: [],
    };
    const onNavigate = vi.fn();
    const focus = vi.fn();
    const unregister = openChatsStore.registerNavigation({ focus });
    await renderHomeView({ onNavigate });
    expect(queryLastWork()).toBeNull();
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Working now 1' })).getByText(
        UNNAMED_SESSION_TITLE,
      ),
    );
    // Work opens through Activity or a chat focus, never onNavigate, so every
    // way to open has to stay silent.
    expect(onNavigate).not.toHaveBeenCalled();
    expect(showSurface).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    unregister();
  });

  test('AC2: work from here is listed while the remote read is still pending', async () => {
    fixtures.sessions = [
      {
        threadId: 'local-thread',
        provider: 'codex',
        status: 'ready',
        lifecycleState: 'idle',
        hasActiveTurn: false,
        createdAt: '2026-07-28T13:00:00Z',
        updatedAt: '2026-07-28T13:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 1,
      },
    ];
    fixtures.remoteSessionsResult = undefined;
    await renderHomeView({ onNavigate: vi.fn() });
    expect(within(lastWork()).getByText(UNNAMED_SESSION_TITLE)).toBeTruthy();
    expect(screen.getByText('Nothing needs you')).toBeTruthy();
  });

  test.each([
    [401, 'Sign in to see work elsewhere', 0],
    [403, 'No access to work elsewhere', 0],
    [503, 'Work elsewhere didn’t load · Trying again', 1],
  ])(
    'a remote read that answers %s is said beside work from here, and asked again only if that can help',
    async (status, words, tries) => {
      vi.useFakeTimers({ now: Date.parse('2026-07-28T14:01:00Z') });
      try {
        fixtures.sessions = [REMOTE_SESSION];
        fixtures.sshEnvironments = [BUILD_BOX];
        fixtures.remoteSessionsError = new StationHttpError(status, undefined, {
          code: 'insufficient_scope',
        });
        await renderHomeView({ onNavigate: vi.fn() });
        expect(
          within(screen.getByRole('region', { name: 'Needs you' })).getByRole(
            'status',
          ).textContent,
        ).toBe(words);
        expect(
          screen.getByRole('region', { name: 'Working now 1' }),
        ).toBeTruthy();
        act(() => vi.advanceTimersByTime(5_000));
        expect(fixtures.remoteSessionsRefetch).toHaveBeenCalledTimes(tries);
        expect(
          screen.queryByRole('button', { name: /Retry|Refresh/ }),
        ).toBeNull();
      } finally {
        fixtures.sshEnvironments = [];
        vi.useRealTimers();
      }
    },
  );

  test.each([
    ["the Station's own computer", 'http://localhost:4100', false, true],
    ['another computer', 'https://station.example', false, false],
    ['a phone', 'http://127.0.0.1:4100', true, false],
  ])(
    'says how to see work elsewhere only where it works: %s',
    async (_name, apiBase, mobile, helps) => {
      platformRef.apiBase = apiBase;
      platformRef.mobile = mobile;
      fixtures.sshEnvironments = [BUILD_BOX];
      fixtures.remoteSessionsError = new StationHttpError(403);
      try {
        await renderHomeView({ onNavigate: vi.fn() });
        expect(screen.getByText('No access to work elsewhere')).toBeTruthy();
        const help = screen.queryByRole('button', { name: /work elsewhere/ });
        expect(Boolean(help)).toBe(helps);
        if (!help) return;
        fireEvent.click(help);
        expect(
          screen.getByText(
            'Run “station open” on this computer to see work on your other Stations.',
          ),
        ).toBeTruthy();
      } finally {
        fixtures.sshEnvironments = [];
      }
    },
  );

  test.each([
    ['none is set up', []],
    ['it is not known yet', undefined],
  ])('says nothing about other computers when %s', async (_name, computers) => {
    fixtures.sshEnvironments = computers;
    fixtures.remoteSessionsError = new StationHttpError(403);
    try {
      await renderHomeView({ onNavigate: vi.fn() });
      expect(screen.queryByText(/work elsewhere/)).toBeNull();
    } finally {
      fixtures.sshEnvironments = [];
    }
  });

  test('AC2/R3: a Station that is away is named beside work from here', async () => {
    fixtures.sessions = [
      {
        threadId: 'local-thread',
        provider: 'codex',
        status: 'ready',
        lifecycleState: 'idle',
        hasActiveTurn: false,
        createdAt: '2026-07-28T13:00:00Z',
        updatedAt: '2026-07-28T13:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 1,
      },
    ];
    fixtures.remoteSessionsResult = {
      environments: [],
      unavailable: [{ environmentId: 'env-a', environmentName: 'Home media' }],
    };
    await renderHomeView({ onNavigate: vi.fn() });
    expect(within(lastWork()).getByText(UNNAMED_SESSION_TITLE)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/^Home media can’t be reached/)).toBeTruthy();
  });
});

describe('Home project data follows the host authority (#481 slice A)', () => {
  test('a colliding slug resolves to the ACTIVE authority project after a switch, and to nothing without one', async () => {
    const { useHomeViewModel } = await import('../views/home/useHomeViewModel');
    fixtures.projectsByAuthority = {
      'authority-a': [{ id: 'home-a-id', slug: 'station', name: 'Home A' }],
      'authority-b': [{ id: 'home-b-id', slug: 'station', name: 'Home B' }],
    };
    authorityRef.current = {
      apiBase: 'http://station.test',
      authorityKey: 'authority-a',
      isCurrent: () => true,
    };
    // The model reads the query cache for a row's project layouts (U1).
    const queryClient = new QueryClient();
    const { result, rerender } = renderHook(() => useHomeViewModel(vi.fn()), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    expect(result.current.projects).toEqual([
      { id: 'home-a-id', slug: 'station', name: 'Home A' },
    ]);

    authorityRef.current = {
      apiBase: 'http://station.test',
      authorityKey: 'authority-b',
      isCurrent: () => true,
    };
    rerender();
    await waitFor(() => {
      expect(result.current.projects).toEqual([
        { id: 'home-b-id', slug: 'station', name: 'Home B' },
      ]);
    });

    // Missing authority: fail closed. No ambient data from either home.
    authorityRef.current = undefined;
    rerender();
    await waitFor(() => {
      expect(result.current.projects).toEqual([]);
    });
  });
});
