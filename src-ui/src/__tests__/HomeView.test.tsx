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
  test,
  vi,
} from 'vitest';
import { RequiredSlotRecoveryKernel } from '../app-shell/RequiredSlotRenderRecovery';
import { foundEnginesLede } from '../components/home/found-engines';
import { activeChatsStore } from '../contexts/active-chats-store';
import { navigationStore } from '../contexts/navigation-store';
import { openChatsStore } from '../contexts/open-chats-store';
import { publishStationReachability } from '../hooks/useOwnFailure';
import {
  resetStartChoicesForTests,
  seedHomeStartProjectForTests,
} from '../hooks/useStartSelection';
import { writeSnooze } from '../utils/activity-snooze-store';
import { TERMINAL_LINGER_MS } from '../views/home/home-lane-model';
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
// Recent work loads after the composer paints. These tests read the list
// itself, so they start once that first view has already passed.
vi.mock('../app-shell/AfterFirstView', () => ({
  AfterFirstView: ({ children }: { children: ReactNode }) => children,
}));

import { phoneObservation } from '../../../tests/helpers/waiting-device';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { HomeView } from '../views/HomeView';

// #2312: Draft rows carry "Discard draft", a server mutation, so Home renders
// under the QueryClient production mounts it in.
async function settleRecentWork() {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const pendingRecentWork = () =>
    document.querySelector(
      'section[aria-busy="true"][aria-label="Recent work"]',
    );
  if (vi.isFakeTimers()) {
    expect(pendingRecentWork()).toBeNull();
    return;
  }
  await waitFor(() => {
    expect(pendingRecentWork()).toBeNull();
  });
}

async function renderHomeView(
  props: ComponentProps<typeof HomeView>,
  queryClient = new QueryClient(),
) {
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <HomeView {...props} />
    </QueryClientProvider>,
  );
  await settleRecentWork();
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
  observePicker: vi.fn(),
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

/**
 * The Continue card shows the newest work as the full row, and the list
 * beside it leaves that item out. A test of the LIST's behaviour (lanes,
 * snooze, chrome) turns this on so a newer chat takes the Continue card and
 * the item under test stays in the list.
 */
const CONTINUE_DECOY = {
  'continue-decoy': {
    title: 'Newest work in Continue',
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

vi.mock('@kontourai/station-sdk', () => ({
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
  useModelPickerCatalogQuery: (options?: { enabled?: boolean }) => {
    fixtures.observePicker(options);
    return {
      data: {
        agentConnections: [],
        modelConnections: [],
        excluded: { agents: 0, models: 0 },
      },
    };
  },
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
  useNavigation: () => ({ selectedProject: null }),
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
 * `sessionTitle`, whose fallback is the engine-named
 * `${displayProvider(session)} session` — the same string the sessions list
 * and the detail pane already showed for the same session. Pinned as one
 * constant so a future title change has to be made once, deliberately, rather
 * than pass by updating whichever assertion went red first.
 */
const CODEX_SESSION_TITLE = 'Codex session';

/**
 * The Continue card is the shared work row under a "Continue" label: these
 * read that row, never its twin in the lanes below.
 */
function queryContinue() {
  return screen.queryByRole('region', { name: 'Continue' });
}
function continueRow(): HTMLElement {
  const region = screen.getByRole('region', { name: 'Continue' });
  const row = region.querySelector<HTMLElement>('.chat-dock-inbox__item');
  if (!row) throw new Error('The Continue card has no work row');
  return row;
}

// Durable Tasks are worded by a derivation Home loads once Tasks arrive
// (`home-task-status-loader.test.tsx` covers that wait); these tests read
// the loaded wording.
beforeAll(async () => {
  await loadHomeTaskStatus();
  await import('../components/home/HomeRecentWorkSection');
});

describe('HomeView', () => {
  test.each(['ready', 'closed'] as const)(
    'shows an idle delegation with %s transport under Just finished until its result is read',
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
      const props = { continuation: null, onNavigate: vi.fn() };
      const first = await renderHomeView(props);
      expect(queryContinue()).toBeNull();
      expect(
        within(
          screen.getByRole('region', { name: /^Just finished/ }),
        ).getByText(title),
      ).toBeTruthy();

      first.unmount();
      fixtures.conversationInventory = [
        {
          ...inventory,
          acknowledgedAt: endedAt,
          readState: { version: 19, seenVersion: 19, unread: false },
        },
      ];
      await renderHomeView(props);
      expect(within(continueRow()).getByText(title)).toBeTruthy();
      expect(
        screen.queryByRole('region', { name: /^Just finished/ }),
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

  test.each([true, false])(
    'Home omits member turns and owner setup (shared Project: %s)',
    async (shared) => {
      if (!shared) {
        fixtures.projects = [];
        fixtures.agents = [];
      }
      fixtures.observePicker.mockClear();
      fixtures.setupError = new StationHttpError(403, 'station_owner_only');
      render(
        <QueryClientProvider client={new QueryClient()}>
          <AuthorityPersistenceContext.Provider
            value={{
              status: 'verified',
              namespace: 'member',
              observation: phoneObservation(
                'human:tailscale-serve:ben@example.test',
              ),
            }}
          >
            <HomeView continuation={null} onNavigate={vi.fn()} />
          </AuthorityPersistenceContext.Provider>
        </QueryClientProvider>,
      );
      await settleRecentWork();
      expect(fixtures.observePicker).toHaveBeenCalled();
      for (const [options] of fixtures.observePicker.mock.calls)
        expect(options?.enabled).toBe(false);
      expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'New Project' })).toBeNull();
      expect(screen.queryByText('Try again in a moment.')).toBeNull();
      expect(
        screen.getByText(
          shared
            ? 'You can use the Projects you’ve been added to.'
            : 'You haven’t been added to a Project yet. Ask the Station’s owner to add you.',
        ),
      ).toBeTruthy();
    },
  );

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
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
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
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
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
    await renderHomeView({ continuation: null, onNavigate });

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

  describe('while the Station cannot be reached', () => {
    const KEPT = 'Station is offline. Your message is kept.';
    const opened = vi.fn((event: Event) => event.preventDefault());
    const recheck = vi.fn();
    beforeEach(() => {
      opened.mockClear();
      recheck.mockClear();
      window.addEventListener('station:open-new-chat', opened);
    });
    afterEach(() => {
      window.removeEventListener('station:open-new-chat', opened);
      act(() => publishStationReachability(true));
    });
    const press = async () => {
      await renderHomeView({ continuation: null, onNavigate: vi.fn() });
      act(() => publishStationReachability(false, recheck));
      const field = screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: 'What would you like done?',
      });
      fireEvent.change(field, { target: { value: 'Help me plan my day' } });
      expect(screen.queryByText(KEPT)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
      return field;
    };

    test('Start keeps the message, says so once and asks for the Station again', async () => {
      const field = await press();
      expect(recheck).toHaveBeenCalledTimes(1);
      expect(opened).not.toHaveBeenCalled();
      expect(field.value).toBe('Help me plan my day');
      expect(screen.getAllByText(KEPT)).toHaveLength(1);
    });

    test('says how often it failed, and that the Station is back without sending', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const field = await press();
        act(() => void vi.advanceTimersByTime(3_000));
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(recheck).toHaveBeenCalledTimes(2);
        act(() => void vi.advanceTimersByTime(3_000));
        expect(screen.getByText('Tried 2 times.')).toBeTruthy();

        act(() => publishStationReachability(true));
        expect(
          screen.getByText('Connected again. You can press Start.'),
        ).toBeTruthy();
        expect(screen.queryByText(KEPT)).toBeNull();
        expect(field.value).toBe('Help me plan my day');
        expect(opened).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Start' }));
        expect(opened).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    test('starts the message once when the Station answers the press', async () => {
      await press();
      act(() => publishStationReachability(true));
      expect(opened).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(KEPT)).toBeNull();
    });

    test('typing puts the notice away', async () => {
      const field = await press();
      fireEvent.change(field, { target: { value: 'Something else' } });
      expect(screen.queryByText(KEPT)).toBeNull();
      act(() => publishStationReachability(true));
      expect(opened).not.toHaveBeenCalled();
    });

    test('says that this device is offline when it has no network', async () => {
      act(() => onlineManager.setOnline(false));
      try {
        await press();
        expect(
          screen.getByText("You're offline. Your message is kept."),
        ).toBeTruthy();
      } finally {
        act(() => onlineManager.setOnline(true));
      }
    });
  });

  test('Project creation advertises more than a folder and opens the shared flow', async () => {
    const onNavigate = vi.fn();
    await renderHomeView({ continuation: null, onNavigate });
    const entry = screen.getByRole('button', {
      name: /New Project.*Repository, folder, documents or tools/i,
    });
    fireEvent.click(entry);
    expect(onNavigate).toHaveBeenCalledWith({ type: 'project-new' });
  });

  test('a phone can open Project creation without advertising its unavailable folder picker', async () => {
    platformRef.mobile = true;
    const onNavigate = vi.fn();
    await renderHomeView({ continuation: null, onNavigate });
    const entry = screen.getByRole('button', {
      name: /New Project.*Repository, documents, tools or blank/i,
    });
    expect(entry.textContent).not.toContain('folder');
    fireEvent.click(entry);
    expect(onNavigate).toHaveBeenCalledWith({ type: 'project-new' });
  });

  test('renders shimmer cards while Home actions are unresolved instead of claiming an agent is absent', async () => {
    fixtures.agents = [];
    fixtures.agentsLoaded = false;
    fixtures.defaultAgent = undefined;
    const { container } = await renderHomeView({
      continuation: null,
      onNavigate: vi.fn(),
    });

    expect(
      screen.getByRole('status', { name: 'Finding available ways to help' }),
    ).toBeTruthy();
    // Where the cards will stand (Q3), not under the start form: the start
    // wrapper holds the form alone.
    const start = container.querySelector<HTMLElement>('.home-view__start');
    expect(start).toBeTruthy();
    expect(
      within(start!).queryByRole('status', {
        name: 'Finding available ways to help',
      }),
    ).toBeNull();
    expect(
      within(start!).getByRole('textbox', {
        name: 'What would you like done?',
      }),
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

  test('keeps retired starter cards off Home, including developer mode', async () => {
    const defaultHome = await renderHomeView({
      continuation: null,
      onNavigate: vi.fn(),
    });
    expect(screen.queryByText('Inspect an approval')).toBeNull();
    expect(screen.queryByText('Inspect review evidence')).toBeNull();
    expect(screen.queryByText('Run a scheduled readiness check')).toBeNull();
    defaultHome.unmount();

    fixtures.developerToolsEnabled = true;
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    expect(screen.queryByText('Inspect an approval')).toBeNull();
    expect(screen.queryByText('Inspect review evidence')).toBeNull();
    expect(screen.queryByText('Run a scheduled readiness check')).toBeNull();
    expect(screen.queryByText('Start your first task')).toBeNull();
  });

  test('degrades a still-pending recent-work lane to an actionable host-slow state', async () => {
    vi.useFakeTimers();
    fixtures.sessionsLoading = true;
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    expect(
      screen.getByRole('status', { name: 'Loading recent work' }),
    ).toBeTruthy();

    act(() => vi.advanceTimersByTime(8_000));
    expect(
      screen.getByText('Recent work is taking longer than expected'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fixtures.sessionsRefetch).toHaveBeenCalledTimes(1);
    expect(fixtures.tasksRefetch).toHaveBeenCalledTimes(1);
    expect(fixtures.inventoryRefetch).toHaveBeenCalledTimes(1);
  });

  // #1582 B9: a chat created and never typed into is not work. It produced a
  // Continue card naming "New chat" that a reload erased, because
  // Home read the same unfiltered selection the inboxes do. Home takes
  // `useOpenWorkChats`; swapping it back for `useOpenChats` reddens this.
  test('a chat nothing has been put into produces no continue-work card', async () => {
    fixtures.chats = {
      'claude:1788672912443': {
        agentSlug: 'codex-agent',
        agentName: 'Codex',
        title: 'New chat',
      },
    };
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    expect(queryContinue()).toBeNull();
  });

  test('the same chat produces the card once its first turn promotes it', async () => {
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
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    expect(continueRow().textContent).toContain('New chat');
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
    const home = await renderHomeView({ continuation: null, onNavigate });
    // The row itself, by keyboard: Enter on the focused row is a click.
    const row = within(
      screen.getByRole('region', { name: 'Recent work' }),
    ).getByRole('button', {
      name: /^Lives in Coding\b/,
    });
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
          fireEvent.click(continueRow());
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
    await renderHomeView({ continuation: null, onNavigate });
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Recent work' })).getByRole(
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
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    const continueButton = continueRow();
    expect(continueButton.textContent).toContain('Task-first home');
    expect(continueButton.textContent).toMatch(/Station\s+Codex/);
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
    ['gpt-5.3-codex', 'gpt-5.3-codex', 'Codex · gpt-5.3-codex'],
    ['gpt-5.4', 'gpt-5.4', 'Codex · gpt-5.4'],
    ['Model not reported', 'Codex', 'Codex'],
  ])(
    'the compact start composer names the default selection (%s) on Agent & model',
    async (modelLabel, expected, accessibleName) => {
      fixtures.defaultModelLabel = modelLabel;
      fixtures.sessions = [workSession()];
      await renderHomeView({ continuation: null, onNavigate: vi.fn() });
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

  // Second review: one item of work. Continue holds it, so there is no empty
  // Recent work region, and View Activity is still on the page.
  test('one item of work shows Continue with View Activity and no empty Recent work', async () => {
    fixtures.sessions = [workSession()];
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    expect(screen.queryByRole('region', { name: 'Recent work' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Continue' })).toBeTruthy();
    expect(continueRow().textContent).toContain(CODEX_SESSION_TITLE);
    expect(screen.queryByRole('button', { name: 'View Activity' })).toBeNull();
  });

  test('with no Agent to offer the chip asks for one and Start still goes (first run)', async () => {
    fixtures.defaultAgent = undefined;
    fixtures.sessions = [workSession()];
    const newChat = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener('station:open-new-chat', newChat, { once: true });
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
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
      await renderHomeView({ continuation: null, onNavigate: vi.fn() });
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
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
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
    expect(within(form).getByRole('button', { name: 'Start' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  test('uses honest identity fallbacks and selects exact orchestration continuation', async () => {
    fixtures.agents = [];
    fixtures.defaultAgent = undefined;
    fixtures.defaultModelLabel = 'Model not reported';
    fixtures.sessions = [
      {
        threadId: 'unmapped-thread',
        provider: '',
        status: 'ready',
        createdAt: '2026-07-13T00:00:00Z',
        updatedAt: '2026-07-13T00:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 0,
      },
    ];
    const onNavigate = vi.fn();
    await renderHomeView({ continuation: null, onNavigate });
    expect(screen.getAllByText('Agent not reported').length).toBeGreaterThan(0);
    fireEvent.click(continueRow());
    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'unmapped-thread',
    });
    expect(onNavigate).not.toHaveBeenCalled();
  });

  // #2310 review M3: the newest session is a Draft (nothing ever sent). The
  // card must continue the most recent WORK, not an empty session.
  test('the Continue card skips a newer Draft', async () => {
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
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    fireEvent.click(continueRow());
    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'worked-thread',
    });
  });

  // #2310 (verifier finding): the partition routes a Draft ONLY to `drafts`,
  // so if Home stopped rendering that section the row would vanish from Home
  // with every other test green. Render it and find the row inside it.
  test('Home lists a Draft under its own Drafts section, and not under a live lane', async () => {
    fixtures.continueDecoy = true;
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
      createdAt: '2026-07-14T00:00:00Z',
      updatedAt: '2026-07-14T00:00:00Z',
    };
    fixtures.sessions = [
      {
        ...base,
        threadId: 'worked-thread',
        displayTitle: 'Worked session title',
        lifecycleState: 'running',
        draft: false,
      },
      {
        ...base,
        threadId: 'draft-thread',
        displayTitle: 'Never prompted title',
        lifecycleState: 'queued',
        draft: true,
      },
    ];
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });

    // Folded by default behind the shared disclosure toggle (C13).
    const toggle = screen.getByRole('button', { name: 'Drafts · 1' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    const drafts = toggle.closest('section');
    expect(drafts).not.toBeNull();
    // A Draft untouched for a day sits behind the inner fold (#2312).
    fireEvent.click(
      within(drafts as HTMLElement).getByRole('button', {
        name: '1 older draft',
      }),
    );
    expect(
      within(drafts as HTMLElement).getByText('Never prompted title'),
    ).toBeTruthy();
    // The worked session has no turn in flight: it is Idle, not Running.
    const idle = screen.getByRole('region', { name: /^Idle/ });
    expect(within(idle).queryByText('Never prompted title')).toBeNull();
    expect(within(idle).getByText('Worked session title')).toBeTruthy();
    expect(screen.queryByRole('region', { name: /^Working/ })).toBeNull();
  });

  // #2312: a Draft is discarded by the SERVER (so every device agrees), from
  // the Drafts section, and Drafts untouched for a day fold under their own
  // disclosure instead of aging out of existence.
  test('Home discards a Draft through the server and folds day-old Drafts under "N older drafts"', async () => {
    fixtures.agents = [];
    fixtures.defaultAgent = undefined;
    fixtures.defaultModelLabel = 'Model not reported';
    const at = (ageMs: number) => new Date(Date.now() - ageMs).toISOString();
    const HOUR = 60 * 60 * 1000;
    const base = {
      provider: '',
      status: 'ready' as const,
      isLoaded: true,
      isPersisted: true,
      answerability: { answerable: true as const },
      eventCount: 0,
      hasActiveTurn: false,
      lifecycleState: 'queued',
    };
    fixtures.sessions = [
      {
        ...base,
        threadId: 'worked-thread',
        displayTitle: 'Worked session title',
        lifecycleState: 'running',
        draft: false,
        createdAt: at(HOUR),
        updatedAt: at(HOUR),
      },
      {
        ...base,
        threadId: 'fresh-draft',
        displayTitle: 'Fresh draft title',
        draft: true,
        createdAt: at(23 * HOUR),
        updatedAt: at(23 * HOUR),
      },
      {
        ...base,
        threadId: 'stale-draft',
        displayTitle: 'Stale draft title',
        draft: true,
        createdAt: at(25 * HOUR),
        updatedAt: at(25 * HOUR),
      },
    ];
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    // #2312 review: a dock tab open on the Draft closes with it.
    activeChatsStore.initChat('fresh-draft');
    await renderHomeView(
      { continuation: null, onNavigate: vi.fn() },
      queryClient,
    );

    const draftsToggle = screen.getByRole('button', { name: 'Drafts · 2' });
    fireEvent.click(draftsToggle);
    const drafts = draftsToggle.closest('section') as HTMLElement;
    const olderToggle = within(drafts).getByRole('button', {
      name: '1 older draft',
    });
    // The 25h Draft is folded, the 23h one is not.
    expect(olderToggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(drafts).queryByText('Stale draft title')).toBeNull();
    expect(within(drafts).getByText('Fresh draft title')).toBeTruthy();
    fireEvent.click(olderToggle);
    expect(within(drafts).getByText('Stale draft title')).toBeTruthy();
    // Only Drafts are discardable.
    expect(
      screen.queryByRole('button', {
        name: 'Discard draft Worked session title',
      }),
    ).toBeNull();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(
      within(drafts).getByRole('button', {
        name: 'Discard draft Fresh draft title',
      }),
    );
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    vi.useRealTimers();

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ['orchestration-sessions'],
      }),
    );
    expect(fixtures.discardDraft).toHaveBeenCalledTimes(1);
    expect(fixtures.discardDraft.mock.calls[0]?.[0]).toEqual({
      type: 'discardDraft',
      threadId: 'fresh-draft',
    });
    expect(
      activeChatsStore.getChatKeyForExecutionSession('fresh-draft'),
    ).toBeUndefined();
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
    await renderHomeView({ continuation: null, onNavigate });

    fireEvent.click(continueRow());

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

  // archive#1297: a `read-only-attached` session still can't be rehydrated
  // same Sessions fallback as before.
  test('still navigates to Sessions for a read-only-attached orchestration continuation', async () => {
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
    const onNavigate = vi.fn();
    await renderHomeView({ continuation: null, onNavigate });

    fireEvent.click(continueRow());

    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'attached-thread',
    });
    expect(onNavigate).not.toHaveBeenCalled();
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
    await renderHomeView({ continuation: null, onNavigate });

    fireEvent.click(continueRow());

    expect(focus).not.toHaveBeenCalled();
    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'peer-delegation:abc',
    });
    expect(onNavigate).not.toHaveBeenCalled();
    unregister();
  });

  test('does not show a false empty state while orchestration sessions load and Tasks are empty', async () => {
    fixtures.sessionsLoading = true;
    const { container } = await renderHomeView({
      continuation: null,
      onNavigate: vi.fn(),
    });
    expect(
      screen.getByRole('status', { name: 'Loading recent work' }),
    ).toBeTruthy();
    expect(container.querySelector('.skeleton-list')).toBeTruthy();
    expect(screen.queryByText('No recent tasks yet.')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Start your first chat' }),
    ).toBeNull();
  });

  test('does not show a false empty state while Tasks load and sessions are empty', async () => {
    fixtures.tasksLoading = true;
    const { container } = await renderHomeView({
      continuation: null,
      onNavigate: vi.fn(),
    });

    expect(
      screen.getByRole('status', { name: 'Loading recent work' }),
    ).toBeTruthy();
    expect(container.querySelector('.skeleton-list')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Start your first chat' }),
    ).toBeNull();
  });

  test('a confirmed empty Station leads with its first conversation, what Station found, and two plain links', async () => {
    fixtures.projects = [];
    const onNavigate = vi.fn();
    await renderHomeView({ continuation: null, onNavigate });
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
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    expect(screen.getByText(/^Runs on /)).toBeTruthy();
  });

  test('a fresh home never opens a dialog or leaves Home on its own', async () => {
    fixtures.projects = [];
    const onNavigate = vi.fn();
    await renderHomeView({ continuation: null, onNavigate });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  test('uses the canonical actionable empty state for first work', async () => {
    const { container } = await renderHomeView({
      continuation: null,
      onNavigate: vi.fn(),
    });

    expect(container.querySelector('.home-view__empty')).toBeNull();
    // One line (V6); the start form above it is the action.
    expect(container.querySelector('.empty.empty--compact')).toBeTruthy();
    expect(screen.getByText('Nothing here yet')).toBeTruthy();
  });

  /**
   * #1536 C2: three doors to one room. Home offered the "Start a chat"
   * action card, a "Start your first chat" button inside this empty state, and
   * the dock's own "Start a chat". The empty state now names the card instead
   * of being a third one.
   */
  test('the first-work empty state points at the start card rather than duplicating it', async () => {
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });

    expect(
      screen.queryByRole('button', { name: 'Start your first chat' }),
    ).toBeNull();
    expect(screen.getByText('Nothing here yet')).toBeTruthy();
    // The composer it defers to is the one that stays.
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
    expect(
      screen.getAllByRole('textbox', { name: 'What would you like done?' }),
    ).toHaveLength(1);
  });

  test('separates Running from terminal Just finished work with counts', async () => {
    fixtures.continueDecoy = true;
    const recentTerminalAt = new Date(Date.now() - 60_000).toISOString();
    fixtures.sessions = [
      {
        threadId: 'active-thread',
        provider: 'codex',
        status: 'ready',
        lifecycleState: 'running',
        hasActiveTurn: true,
        displayTitle: 'Keep working',
        cwd: '/Users/me/dev/github/kontourai/station',
        createdAt: '2026-07-30T00:00:00Z',
        updatedAt: '2026-07-30T00:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 1,
      },
      {
        threadId: 'failed-thread',
        provider: 'codex',
        status: 'closed',
        lifecycleState: 'failed',
        displayTitle: 'Repair the failed run',
        createdAt: recentTerminalAt,
        updatedAt: recentTerminalAt,
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 1,
      },
    ];

    await renderHomeView({ continuation: null, onNavigate: vi.fn() });

    const active = screen.getByRole('region', { name: 'Working · 1' });
    const recentlyFinished = screen.getByRole('region', {
      name: 'Just finished · 1',
    });
    expect(within(active).getByText('Keep working')).toBeTruthy();
    expect(
      within(active).getByText('Working', { selector: '.inbox-row__word' }),
    ).toBeTruthy();
    expect(
      within(recentlyFinished).getByText('Repair the failed run'),
    ).toBeTruthy();
    expect(within(recentlyFinished).getByText('Failed')).toBeTruthy();
    expect(within(active).queryByText('Repair the failed run')).toBeNull();
  });

  test('uses the canonical error state when either settled source cannot load and no work is available', async () => {
    fixtures.tasksError = true;
    const onNavigate = vi.fn();
    const { container } = await renderHomeView({
      continuation: null,
      onNavigate,
    });

    expect(container.querySelector('.home-view__empty')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fixtures.sessionsRefetch).toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  test('renders available durable work when sessions are unavailable', async () => {
    fixtures.sessionsError = true;
    fixtures.tasks = [
      {
        id: 'task/durable',
        projectId: 'station',
        title: 'Durable local work',
        description: '',
        priority: 'normal',
        status: 'todo',
        createdBy: 'user',
        createdAt: '2026-07-13T00:00:00Z',
        updatedAt: '2026-07-14T00:00:00Z',
      },
    ];
    const onNavigate = vi.fn();

    await renderHomeView({ continuation: null, onNavigate });

    // Shown once: in the Continue card, not again in the list below it.
    expect(screen.getAllByText('Durable local work')).toHaveLength(1);
    // The Continue row reads like every work row: no invented Agent, the
    // project, and the Task's own status rather than a session lifecycle.
    expect(continueRow().textContent).toContain('Durable local work');
    expect(continueRow().textContent).toMatch(/station/i);
    expect(continueRow().textContent).toContain('Task · To do');
    // The kind is said once: "Task · To do", then the project, not "Task ·
    // station" again.
    expect(continueRow().textContent?.match(/Task/g)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'View Activity' })).toBeNull();
    expect(onNavigate).not.toHaveBeenCalled();
    onNavigate.mockClear();
    fireEvent.click(continueRow());
    expect(onNavigate).toHaveBeenCalledWith({
      type: 'task',
      taskId: 'task/durable',
    });
  });

  test('uses only exact persisted session correlations to open durable Tasks', async () => {
    fixtures.tasks = [
      {
        id: 'task-1',
        projectId: 'station',
        title: 'Persisted task',
        description: '',
        priority: 'normal',
        status: 'running',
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

    await renderHomeView({ continuation: null, onNavigate });

    expect(screen.queryByText('Raw correlated chat')).toBeNull();
    // Shown once: the Continue card holds it, the list leaves it out.
    expect(screen.getAllByText('Persisted task')).toHaveLength(1);
    fireEvent.click(continueRow());
    expect(onNavigate).toHaveBeenCalledWith({ type: 'task', taskId: 'task-1' });
  });
});

describe('HomeView lane wiring (review finding: snooze/shelf/settled-tail interactions)', () => {
  const RUNNING_SESSION = {
    threadId: 'thread-snoozeme',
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
  const ITEM_TITLE = CODEX_SESSION_TITLE;

  beforeAll(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
        media: '',
        onchange: null,
      })),
    });
  });

  beforeEach(() => {
    localStorage.clear();
    fixtures.sessions = [RUNNING_SESSION];
  });

  /**
   * B5/C8 (design round 2026-10): a Home row shows no always-visible icon
   * buttons on a fine pointer. It takes the dock's hover chrome — the snooze
   * control over the time slot, revealed on hover/focus, and the hover card
   * for details — and keeps the 44px Details + one action only where there
   * is no hover to reveal them with.
   */
  test('a fine pointer gets the hover chrome: no Details button, snooze behind hover', async () => {
    fixtures.continueDecoy = true;
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    const recent = screen.getByRole('region', { name: 'Recent work' });
    const [row] = within(recent).getAllByTestId('inbox-row');
    expect(row.className).toContain('inbox-row--hover');
    expect(row.className).not.toContain('inbox-row--touch');
    expect(
      within(recent).queryByRole('button', {
        name: `Details for ${ITEM_TITLE}`,
      }),
    ).toBeNull();
    // The one row action is its ⋯ menu, which holds the snooze list, in the
    // hover slot.
    const actions = within(recent).getByRole('button', {
      name: `Actions for ${ITEM_TITLE}`,
    });
    expect(actions.getAttribute('aria-haspopup')).toBe('menu');
    expect(actions.closest('.inbox-row__actions')).not.toBeNull();
  });

  test('a coarse pointer opens Details and snooze choices from the row', async () => {
    fixtures.continueDecoy = true;
    const media = window.matchMedia as unknown as ReturnType<typeof vi.fn>;
    media.mockImplementation((query: string) => ({
      matches: query === '(pointer: coarse)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      media: query,
      onchange: null,
    }));
    try {
      await renderHomeView({ continuation: null, onNavigate: vi.fn() });
      const recent = screen.getByRole('region', { name: 'Recent work' });
      const [row] = within(recent).getAllByTestId('inbox-row');
      expect(row.className).toContain('inbox-row--touch');
      const open = within(row).getByRole('button', {
        name: new RegExp('^' + ITEM_TITLE),
      });
      expect(within(row).getAllByRole('button')).toHaveLength(1);
      fireEvent.contextMenu(open);
      const details = await screen.findByRole('dialog', {
        name: `Details for ${ITEM_TITLE}`,
      });
      expect(
        within(details).getByRole('button', { name: /^In 1 hour,/ }),
      ).toBeTruthy();
    } finally {
      media.mockImplementation(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
        media: '',
        onchange: null,
      }));
    }
  });

  test('snooze button opens the preset menu; selecting a preset moves the row to the snoozed shelf and persists the wake time', async () => {
    fixtures.continueDecoy = true;
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    const recent = screen.getByRole('region', { name: 'Recent work' });

    fireEvent.click(
      within(recent).getByRole('button', {
        name: `Actions for ${ITEM_TITLE}`,
      }),
    );

    const menu = await screen.findByRole('menu', {
      name: `Actions for ${ITEM_TITLE}`,
    });
    const clickedAt = Date.now();
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: /^In 1 hour,/ }),
    );

    // The row left the active lane for the snoozed shelf.
    expect(
      within(recent).queryByRole('button', {
        name: `Actions for ${ITEM_TITLE}`,
      }),
    ).toBeNull();
    expect(
      within(recent).getByRole('button', { name: 'Snoozed · 1' }),
    ).toBeTruthy();

    // `lanes.snooze` really was called with this item's id and the "In 1
    // hour" preset's wake time — observed through the real store boundary
    // (localStorage), not a mock of the hook itself.
    const stored = JSON.parse(
      localStorage.getItem('station.activity.snoozed') ?? '{}',
    );
    expect(stored[RUNNING_SESSION.threadId]).toBeGreaterThan(clickedAt);
    expect(
      Math.abs(stored[RUNNING_SESSION.threadId] - (clickedAt + 60 * 60 * 1000)),
    ).toBeLessThan(5000);
  });

  describe('with fake timers', () => {
    const NOW = Date.parse('2026-07-28T15:00:00-06:00');

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    test('shelf expand + wake: a pre-snoozed item shows its wake time and returns to active when woken', async () => {
      fixtures.continueDecoy = true;
      writeSnooze(RUNNING_SESSION.threadId, NOW + 60 * 60 * 1000, NOW);

      await renderHomeView({ continuation: null, onNavigate: vi.fn() });
      const recent = screen.getByRole('region', { name: 'Recent work' });

      expect(within(recent).queryByText(ITEM_TITLE)).toBeNull();
      fireEvent.click(
        within(recent).getByRole('button', { name: 'Snoozed · 1' }),
      );
      expect(within(recent).getByText(ITEM_TITLE)).toBeTruthy();
      expect(within(recent).getByText(/Wakes in 1h/)).toBeTruthy();

      fireEvent.click(
        within(recent).getByRole('button', { name: `Wake ${ITEM_TITLE}` }),
      );
      expect(
        within(recent).queryByRole('button', { name: 'Snoozed · 1' }),
      ).toBeNull();
      expect(within(recent).getByText(ITEM_TITLE)).toBeTruthy();
    });

    test('settled-tail "Show more" reveals items beyond the first page', async () => {
      fixtures.continueDecoy = true;
      fixtures.sessions = [];
      fixtures.tasks = Array.from({ length: 7 }, (_, index) => ({
        id: `task-${index + 1}`,
        projectId: 'station',
        title: `Completed ${index + 1}`,
        description: '',
        priority: 'normal',
        status: 'done',
        createdBy: 'user',
        createdAt: '2026-07-01T00:00:00Z',
        updatedAt: `2026-07-${String(20 - index).padStart(2, '0')}T00:00:00Z`,
      }));

      await renderHomeView({ continuation: null, onNavigate: vi.fn() });

      // Advance past the linger window so every item settles.
      act(() => {
        vi.advanceTimersByTime(TERMINAL_LINGER_MS + 60_000);
      });

      const earlier = screen.getByRole('region', {
        name: 'Earlier in Station',
      });
      for (let index = 1; index <= 5; index += 1) {
        expect(within(earlier).getByText(`Completed ${index}`)).toBeTruthy();
      }
      expect(within(earlier).queryByText('Completed 6')).toBeNull();
      expect(within(earlier).queryByText('Completed 7')).toBeNull();

      fireEvent.click(
        within(earlier).getByRole('button', { name: 'Show more' }),
      );

      for (let index = 1; index <= 7; index += 1) {
        expect(within(earlier).getByText(`Completed ${index}`)).toBeTruthy();
      }
      // One flat list, as on Activity (design round 2026-10, C2): the rows
      // span a week, and still the lane's only heading is "Earlier" — no
      // dated sub-headings — with the rows newest first.
      expect(
        within(earlier)
          .getAllByRole('heading')
          .map((heading) => heading.textContent),
      ).toEqual(['Earlier in Station']);
      expect(
        within(earlier)
          .getAllByText(/^Completed \d$/)
          .map((title) => title.textContent),
      ).toEqual(
        Array.from({ length: 7 }, (_, index) => `Completed ${index + 1}`),
      );
    });

    test('a settled failed row still says Failed', async () => {
      fixtures.continueDecoy = true;
      fixtures.sessions = [
        {
          threadId: 'settled-failed-thread',
          provider: 'codex',
          status: 'closed',
          lifecycleState: 'failed',
          displayTitle: 'Repair the settled failure',
          cwd: '/Users/me/dev/github/kontourai/station',
          createdAt: '2026-07-28T14:00:00Z',
          updatedAt: '2026-07-28T14:00:00Z',
          isLoaded: true,
          isPersisted: true,
          answerability: { answerable: true },
          eventCount: 1,
        },
      ];

      await renderHomeView({ continuation: null, onNavigate: vi.fn() });
      act(() => {
        vi.advanceTimersByTime(TERMINAL_LINGER_MS + 60_000);
      });

      const earlier = screen.getByRole('region', {
        name: 'Earlier in Station',
      });
      expect(
        within(earlier).getByText('Repair the settled failure'),
      ).toBeTruthy();
      expect(within(earlier).getByText('Failed')).toBeTruthy();
    });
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

  // a two-station fixture (local + two remote environments) shows a
  // merged list with a provenance badge, through the real component render
  // (mocked SDK data, real buildHomeWorkItems/HomeView pipeline).
  test('AC1: merges sessions from two connected remote environments into the list with environment badges', async () => {
    fixtures.sessions = [
      {
        threadId: 'local-thread',
        provider: 'codex',
        status: 'ready',
        lifecycleState: 'running',
        hasActiveTurn: true,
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

    const onNavigate = vi.fn();
    await renderHomeView({ continuation: null, onNavigate });
    const recent = screen.getByRole('region', { name: 'Recent work' });

    expect(within(recent).getByText('Station: Home media')).toBeTruthy();
    expect(within(recent).getByText('Office box')).toBeTruthy();
    // The local session's own row must still render, unmarked by any
    // machine: exactly two rows carry one.
    // The local session is the Continue card's, so the list holds the two
    // remote rows only (it is not shown twice).
    expect(within(recent).getAllByTestId('inbox-row')).toHaveLength(2);
    expect(
      recent.querySelectorAll(
        '.inbox-row__chip--remote, .inbox-row__slim-remote',
      ),
    ).toHaveLength(2);

    // archive#1097: REMOTE_SESSION (env-a, "Home
    // media") is the single most-recent item across every environment here
    // (14:00 vs. the local session's 13:00 and OTHER_REMOTE_SESSION's prior
    // day) — exactly the case that silently no-opped before the fix. The
    // primary CTA must skip past it to the most-recent item this Station can
    // actually continue: the local session.
    const continueButton = continueRow();
    expect(continueButton.textContent).toContain(CODEX_SESSION_TITLE);
    fireEvent.click(continueButton);
    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'local-thread',
    });
  });

  test("AC1: clicking a remote-session card does not navigate — it's a read-only card", async () => {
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
    const unregister = openChatsStore.registerNavigation({
      focus,
    });
    await renderHomeView({ continuation: null, onNavigate });
    const recent = screen.getByRole('region', { name: 'Recent work' });

    fireEvent.click(within(recent).getByText(CODEX_SESSION_TITLE));
    // Local cards open through Activity or a chat focus, never onNavigate,
    // so every open channel has to stay silent for the read-only card.
    expect(onNavigate).not.toHaveBeenCalled();
    expect(showSurface).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    unregister();
  });

  // archive#1097: when every visible item is a
  // read-only remote card (no local work at all), the primary CTA — which
  // can only ever continue a LOCAL item — must not render rather than
  // silently target a remote card that no-ops on click.
  test('AC1: the Continue card does not render when only remote sessions exist', async () => {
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
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });

    expect(queryContinue()).toBeNull();
  });

  // the local list renders synchronously (from `useOrchestrationSessionsQuery`
  // /`useTasksQuery` data) with the remote query still pending
  // (`useRemoteSessionsQuery` returning `data: undefined`, this suite's
  // default) — proving the remote read never blocks or delays it.
  test('AC2: the local list renders while the remote-session query is still pending', async () => {
    fixtures.continueDecoy = true;
    fixtures.sessions = [
      {
        threadId: 'local-thread',
        provider: 'codex',
        status: 'ready',
        lifecycleState: 'running',
        hasActiveTurn: true,
        createdAt: '2026-07-28T13:00:00Z',
        updatedAt: '2026-07-28T13:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 1,
      },
    ];
    fixtures.remoteSessionsResult = undefined; // still pending

    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    const recent = screen.getByRole('region', { name: 'Recent work' });

    expect(within(recent).getByText(CODEX_SESSION_TITLE)).toBeTruthy();
    expect(
      screen.queryByRole('status', { name: 'Loading recent work' }),
    ).toBeNull();
  });

  test.each([false, true])(
    'explains denied remote inventory alongside local work when present (%s)',
    async (hasLocalWork) => {
      fixtures.projects = [];
      fixtures.continueDecoy = hasLocalWork;
      fixtures.sshEnvironments = [BUILD_BOX];
      if (hasLocalWork) fixtures.sessions = [REMOTE_SESSION];
      fixtures.remoteSessionsError = new StationHttpError(403, undefined, {
        code: 'insufficient_scope',
      });
      await renderHomeView({ continuation: null, onNavigate: vi.fn() });

      const recent = within(
        screen.getByRole('region', { name: 'Recent work' }),
      );
      expect(recent.getByRole('alert').textContent).toContain(
        "This sign-in can't show work on other computers.",
      );
      expect(recent.queryByText('Nothing here yet')).toBeNull();
      expect(
        recent.queryByRole('button', { name: 'Retry remote work' }),
      ).toBeNull();
      expect(recent.queryAllByTestId('inbox-row')).toHaveLength(
        hasLocalWork ? 1 : 0,
      );
      expect(
        screen.queryAllByRole('heading', {
          name: 'Start your first conversation',
        }),
      ).toHaveLength(hasLocalWork ? 0 : 1);
    },
  );

  test.each([
    ["the Station's own computer", 'http://localhost:4100', false, true],
    ['another computer', 'https://station.example', false, false],
    ['a phone', 'http://127.0.0.1:4100', true, false],
  ])(
    'says how to see other Stations only where it works: %s',
    async (_name, apiBase, mobile, helps) => {
      platformRef.apiBase = apiBase;
      platformRef.mobile = mobile;
      fixtures.projects = [];
      fixtures.sshEnvironments = [BUILD_BOX];
      fixtures.remoteSessionsError = new StationHttpError(403);
      try {
        await renderHomeView({ continuation: null, onNavigate: vi.fn() });
        expect(screen.getByRole('alert').textContent).toContain(
          helps
            ? 'Run “station open” on this computer to see work on your other Stations.'
            : "This sign-in can't show work on other computers.",
        );
      } finally {
        fixtures.sshEnvironments = [];
      }
    },
  );

  test.each([
    ['none is set up', []],
    ['it is not known yet', undefined],
  ])('says nothing about other computers when %s', async (_name, computers) => {
    fixtures.projects = [];
    fixtures.sshEnvironments = computers;
    fixtures.remoteSessionsError = new StationHttpError(403);
    try {
      await renderHomeView({ continuation: null, onNavigate: vi.fn() });
      expect(screen.queryByText('Remote work unavailable')).toBeNull();
    } finally {
      fixtures.sshEnvironments = [];
    }
  });

  test('a temporary remote-inventory failure can be hidden until it changes; a refusal cannot', async () => {
    fixtures.projects = [];
    fixtures.remoteSessionsError = new StationHttpError(503);
    const hide = { name: 'Hide until it changes' };
    const ui = () => (
      <QueryClientProvider client={new QueryClient()}>
        <HiddenWarningsPreviewContext.Provider value={true}>
          <AuthorityPersistenceContext.Provider
            value={{
              status: 'verified',
              namespace: 'home-remote-test',
              observation: null,
            }}
          >
            <HomeView continuation={null} onNavigate={vi.fn()} />
          </AuthorityPersistenceContext.Provider>
        </HiddenWarningsPreviewContext.Provider>
      </QueryClientProvider>
    );
    try {
      const { rerender, unmount } = render(ui());
      await settleRecentWork();
      fireEvent.click(screen.getByRole('button', hide));
      expect(
        screen.queryByRole('button', { name: 'Retry remote work' }),
      ).toBeNull();
      rerender(ui());
      await settleRecentWork();
      expect(
        screen.queryByRole('button', { name: 'Retry remote work' }),
      ).toBeNull();
      unmount();

      fixtures.sshEnvironments = [BUILD_BOX];
      fixtures.remoteSessionsError = new StationHttpError(403, undefined, {
        code: 'insufficient_scope',
      });
      render(ui());
      await settleRecentWork();
      expect(screen.getByRole('alert').textContent).toContain(
        "This sign-in can't show work on other computers.",
      );
      expect(screen.queryByRole('button', hide)).toBeNull();
    } finally {
      localStorage.clear();
    }
  });

  test('can retry a temporary remote-inventory failure on a fresh Station', async () => {
    fixtures.projects = [];
    fixtures.remoteSessionsError = new StationHttpError(503);
    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    expect(
      screen.getByRole('heading', { name: 'Start your first conversation' }),
    ).toBeTruthy();
    expect(screen.queryByText('Nothing here yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry remote work' }));
    expect(fixtures.remoteSessionsRefetch).toHaveBeenCalledOnce();
  });

  // a remote fetch failure (a connected environment the server could
  // not reach in time) still never blocks the local list, and degrades to
  // an unobtrusive note rather than an error state.
  test('AC2/R3: an unreachable connected environment shows an unobtrusive note beside a normally-rendered local list', async () => {
    fixtures.continueDecoy = true;
    fixtures.sessions = [
      {
        threadId: 'local-thread',
        provider: 'codex',
        status: 'ready',
        lifecycleState: 'running',
        hasActiveTurn: true,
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

    await renderHomeView({ continuation: null, onNavigate: vi.fn() });
    const recent = screen.getByRole('region', { name: 'Recent work' });

    expect(within(recent).getByText(CODEX_SESSION_TITLE)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      within(recent).getByText(/Home media is unavailable right now/),
    ).toBeTruthy();
  });

  test('shows a pairing note and first-conversation guidance on a fresh Station', async () => {
    fixtures.projects = [];
    fixtures.remoteSessionsResult = {
      environments: [],
      unavailable: [],
      authenticationRequired: [
        {
          environmentId: 'env-auth',
          environmentName: 'Home media',
          action: 'provision_peer_credential',
        },
      ],
    };

    await renderHomeView({ continuation: null, onNavigate: vi.fn() });

    expect(
      screen.getByText(/Home media requires a peer credential/i),
    ).toBeTruthy();
    expect(
      screen.getByText(/Add or replace its pairing credential/i),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Start your first conversation' }),
    ).toBeTruthy();
    expect(screen.queryByText('Nothing here yet')).toBeNull();
  });

  // the local-first invariant — omitting/defaulting remote data
  // (this suite's baseline `remoteSessionsResult: undefined`, exercised
  // throughout the rest of this file's existing suite) never introduces any
  // remote-only markup.
  test('AC3: no remote-session markup appears when no remote environments are connected', async () => {
    fixtures.sessions = [
      {
        threadId: 'local-thread',
        provider: 'codex',
        status: 'ready',
        lifecycleState: 'running',
        hasActiveTurn: true,
        createdAt: '2026-07-28T13:00:00Z',
        updatedAt: '2026-07-28T13:00:00Z',
        isLoaded: true,
        isPersisted: true,
        answerability: { answerable: true },
        eventCount: 1,
      },
    ];
    fixtures.remoteSessionsResult = { environments: [], unavailable: [] };

    await renderHomeView({ continuation: null, onNavigate: vi.fn() });

    expect(
      document.querySelector(
        '.inbox-row__chip--remote, .inbox-row__slim-remote',
      ),
    ).toBeNull();
    expect(document.querySelector('.home-view__remote-note')).toBeNull();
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
