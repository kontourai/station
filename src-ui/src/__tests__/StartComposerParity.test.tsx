// @vitest-environment jsdom
/**
 * One way to start a chat (owner, 2026-10): Home's composer and the dock's
 * draft are the SAME component over the SAME selection model and memory.
 * These mount both at once over the real `useNewChatSelectionModel` (only
 * the server reads are doubles) and pin what the owner decided:
 *
 * - both render the shared `StartComposer` and open on the same selection;
 * - a chip change on one surface is remembered and drives the next start on
 *   the other;
 * - the project chip rebinds the dock, so both surfaces open on it.
 */

import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { StrictMode, useState } from 'react';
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
import { publishDockNewChatDraftOpen } from '../components/chat-dock/dockNewChatDraftPresence';
import { StartComposer } from '../components/chat-start/StartComposer';
import { conversationConnection } from '../components/conversation/__tests__/fixtures';
import {
  publishHomeEngineAsk,
  useHomeEngineAsk,
} from '../components/home/homeEngineAsk';
import type { Newcomer } from '../components/home/StartSuggestion';
import { displayableProjectIcon } from '../components/icons/ProjectIcon';
import { projectAccents } from '../components/project-sidebar/projectAccent';
import type { AgentData } from '../contexts/AgentsContext';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import type { ProjectMetadata } from '../contexts/ProjectsContext';
import * as regionModel from '../contexts/RegionModelContext';
import {
  buildLastChosenModelBindingKey,
  trackLastChosenModel,
} from '../hooks/lastChosenModel';
import { publishStationReachability } from '../hooks/useOwnFailure';
import * as speech from '../hooks/useSTT';
import * as selectionHooks from '../hooks/useStartSelection';
import {
  resetStartChoicesForTests,
  seedHomeStartProjectForTests,
} from '../hooks/useStartSelection';
import {
  type BackgroundStart,
  onBackgroundStart,
} from '../lib/background-start';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { closeWindowForTests } from '../lib/kept-text';
import type { NewChatIntent } from '../lib/newChatIntent';
import { resetWaitingStartsForTests } from '../lib/waiting-start';
import { DEFAULT_DEVICE_REGION_ARRANGEMENT } from '../regions/region-model';
import { MODEL_NOT_REPORTED } from '../utils/modelCapabilities';

/** jsdom runs `history.back()` as chained 0ms tasks; let queued ones land. */
async function flushHistory() {
  for (let turn = 0; turn < 4; turn += 1)
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

function render(ui: Parameters<typeof renderView>[0]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  // As a wrapper, so that it is still there after `rerender`.
  return renderView(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

vi.mock('../contexts/AccountPreferencesContext', () => ({
  useAccountPreferences: () => ({
    status: 'account',
    saving: false,
    data: {
      schemaVersion: 1,
      values: {
        interactiveApprovalModes: { claude: 'never', codex: 'never' },
        interactiveApprovalDefault: state.approvalDefault,
      },
    },
  }),
}));
vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => ({ defaultApprovalMode: 'auto' }),
}));

const stationResolver = vi.hoisted(() => ({
  current: null as ReturnType<
    typeof import('../connections/StationConnectionsContext').useStationConnectionsOptional
  >,
}));
vi.mock('../connections/StationConnectionsContext', () => ({
  useStationConnectionsOptional: () => stationResolver.current,
}));

const state = vi.hoisted(() => {
  const requestAuthority = { epoch: 0 };
  return {
    /** App config as `useConfig` serves it; absent unless a test sets it. */
    config: undefined as Record<string, unknown> | undefined,
    inventory: [] as { id: string }[],
    dockOpen: false,
    dockMaximized: false,
    setDockState: vi.fn(),
    navigate: vi.fn(),
    /** The setup guidance arrives but cannot draw itself. */
    setupFails: false,
    /** The chat the dock shows (`?chat=`), or null for an empty dock. */
    activeChat: null as string | null,
    requestAuthority,
    requestScope: {
      apiBase: 'http://station.test',
      authorityKey: 'parity-authority',
      isCurrent: () => requestAuthority.epoch === 0,
    },
    /** `POST /config/new-chat-default`. */
    recordDefault: vi.fn(),
    /** The dock, asked to say when the draft's first message is in. */
    firstSend: vi.fn(),
    agents: [] as unknown[],
    agentUpdatedAt: 0,
    retryAgents: vi.fn(async () => ({})),
    agentRead: 'ready' as
      | 'ready'
      | 'pending'
      | 'failed'
      | 'refreshing'
      | 'reconciling'
      | 'placeholder',
    projects: [] as unknown[],
    projectsLoading: false,
    projectsError: false,
    agentConnections: [] as unknown[],
    acpConnections: [] as unknown[],
    approvalDefault: undefined as 'ask' | 'never' | undefined,
    /** `GET /api/projects/run-locations`; undefined until it answers. */
    runLocations: undefined as Record<string, unknown> | undefined,
    /** `GET /api/environments/peers`, as this caller may read it. */
    peers: [] as unknown[],
    /** `GET /api/projects/:slug/chat-defaults`, by slug. */
    chatDefaults: {} as Record<string, unknown>,
    catalogState: undefined as 'reconciling' | undefined,
    liveChatDefaults: false,
    /** What the device reports about this Station (its host name). */
    device: undefined as { hostName?: string } | undefined,
    /** `GET /api/environments/ssh`: saved Stations besides this one. */
    environments: [] as unknown[],
    /** `GET /api/feature-previews`: visual skills on unless a test says not. */
    featurePreviews: [] as Array<{ id: string; enabled: boolean }>,
  };
});

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => state.requestScope,
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => state.device,
}));
const sdk = await vi.importActual<typeof import('@kontourai/station-sdk')>(
  '@kontourai/station-sdk',
);

vi.mock('@kontourai/station-sdk', () => ({
  useQueryClient: () => sdk.useQueryClient(),
  // #5401: no host records a default here by itself.
  useNewChatDefaultCapability: () => ({ data: false }),
  useRecordNewChatDefaultMutation: () => ({ mutate: state.recordDefault }),
  useEngineConnectionsQuery: () => ({ data: undefined, isFetching: false }),
  useConversationInventoryQuery: () => ({ data: state.inventory }),
  useFeaturePreviewsQuery: () => ({ data: state.featurePreviews }),
  useSshEnvironmentsQuery: () => ({
    data: state.environments,
    isSuccess: true,
    isError: false,
  }),
  usePeerCredentialsQuery: () => ({
    data: state.peers,
    refetch: async () => ({ isSuccess: true, data: state.peers }),
    isSuccess: true,
    isError: false,
  }),
  useAgentsQuery: () => ({
    data: state.agentRead === 'pending' ? undefined : state.agents,
    isSuccess: !['pending', 'failed'].includes(state.agentRead),
    isFetching: ['pending', 'refreshing'].includes(state.agentRead),
    fetchStatus: ['pending', 'refreshing'].includes(state.agentRead)
      ? 'fetching'
      : 'idle',
    isPlaceholderData: state.agentRead === 'placeholder',
    catalogState:
      state.agentRead === 'reconciling' ? 'reconciling' : state.catalogState,
    error:
      state.agentRead === 'failed' ? new Error('Agents unavailable') : null,
    dataUpdatedAt: state.agentRead === 'pending' ? 0 : state.agentUpdatedAt,
    refetch: state.retryAgents,
  }),
  // The error shape is the real one: no data, not loading, not success.
  useProjectRunLocationsQuery: () => ({
    data: state.runLocations,
    isFetching: false,
    error: null,
    refetch: async () => ({}),
  }),
  useProjectsQuery: () => ({
    data:
      state.projectsLoading || state.projectsError ? undefined : state.projects,
    isLoading: state.projectsLoading,
    isFetching: false,
    isSuccess: !state.projectsLoading && !state.projectsError,
    isError: state.projectsError,
    error: state.projectsError ? new Error('projects unavailable') : null,
    refetch: async () => ({}),
  }),
  useProjectQuery: () => ({
    data: {},
    isFetching: false,
    isSuccess: true,
    error: null,
    refetch: async () => ({}),
  }),
  useProjectChatDefaultsQuery: (
    slug: string,
    options: Parameters<typeof sdk.useProjectChatDefaultsQuery>[1],
  ) => {
    const query = sdk.useProjectChatDefaultsQuery(slug, {
      ...options,
      enabled: state.liveChatDefaults && options?.enabled,
    });
    return state.liveChatDefaults
      ? query
      : {
          data: state.chatDefaults[slug],
          isFetching: false,
          isPending: false,
          refetch: async () => ({}),
        };
  },
  useModelPickerCatalogQuery: () => ({
    data: { agentConnections: state.agentConnections, modelConnections: [] },
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: async () => ({}),
  }),
  useACPConnectionsQuery: () => ({
    data: state.acpConnections,
    isFetching: false,
    error: null,
    refetch: async () => ({}),
  }),
  useProjectLayoutQuery: () => ({ data: undefined }),
  useSkillExperienceInventoryQuery: () => ({
    data: { experiences: [], diagnostics: [] },
    isPending: false,
    error: null,
    refetch: vi.fn(),
  }),
  useMaterializeEngineAgentMutation: () => ({ mutateAsync: vi.fn() }),
  telemetry: { track: vi.fn() },
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => state.config }));
// The caller's server-reported grant: this Station's operator.
vi.mock('@kontourai/station-sdk/authority-observation', () => ({
  getAuthorityObservation: async () => ({
    schemaVersion: 'station.authority-observation/v1',
    environmentId: 'env-parity',
    principal: { kind: 'human', id: 'owner' },
    grant: { kind: 'operator' },
  }),
}));
// The shared Agent & model picker opens from Start and the dock; its own UI
// has its own tests, so here it is only the choice it makes.
vi.mock(
  '../components/agent-model/AgentModelPicker',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../components/agent-model/AgentModelPicker')
    >()),
    AgentModelPicker: ({
      onSelect,
      onRuntimeOptionChange,
      reset,
    }: {
      onSelect: (
        choice: { agentSlug: string; model: { id: string; name: string } },
        options: { keepOpen: boolean },
      ) => void;
      onRuntimeOptionChange: (key: string, value: string) => void;
      reset?: { onReset: () => void };
    }) => (
      <>
        <button
          type="button"
          onClick={() =>
            onSelect(
              { agentSlug: 'claude', model: { id: 'sonnet', name: 'Sonnet' } },
              { keepOpen: false },
            )
          }
        >
          Choose Sonnet
        </button>
        <button
          type="button"
          onClick={() => onRuntimeOptionChange('effort', 'high')}
        >
          Set effort high
        </button>
        <button type="button" onClick={() => reset?.onReset()}>
          Use default
        </button>
      </>
    ),
  }),
);
// The Model picker's own UI has its own tests; here it is the choice it makes.
vi.mock('../components/session/SessionModelPicker', () => ({
  SessionModelPicker: ({
    onSelect,
    onReset,
    onRuntimeOptionChange,
    onClose,
  }: {
    onSelect: (model: { id: string; name: string }) => void;
    onReset: () => void;
    onRuntimeOptionChange: (key: string, value: string) => void;
    onClose: () => void;
  }) => (
    <>
      <button
        type="button"
        onClick={() => {
          onSelect({ id: 'sonnet', name: 'Sonnet' });
          onClose();
        }}
      >
        Choose Sonnet
      </button>
      <button
        type="button"
        onClick={() => onRuntimeOptionChange('effort', 'high')}
      >
        Set effort high
      </button>
      <button
        type="button"
        onClick={() => {
          onReset();
          onClose();
        }}
      >
        Use default
      </button>
    </>
  ),
}));
const firstView = vi.hoisted(() => ({ painted: vi.fn() }));
vi.mock('../components/chat-start/ChatSetupHelper', async (importOriginal) => {
  const { ChatSetupHelper } =
    await importOriginal<
      typeof import('../components/chat-start/ChatSetupHelper')
    >();
  return {
    ChatSetupHelper: (props: Parameters<typeof ChatSetupHelper>[0]) => {
      if (state.setupFails) throw new Error('The setup guidance is broken');
      return <ChatSetupHelper {...props} />;
    },
  };
});
vi.mock('../app-shell/after-home-paint', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../app-shell/after-home-paint')>();
  return {
    ...actual,
    markHomeStartPainted: () => {
      firstView.painted();
      actual.markHomeStartPainted();
    },
  };
});
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    isDockOpen: state.dockOpen,
    isDockMaximized: state.dockMaximized,
    activeChat: state.activeChat,
    selectedProject: null,
    selectedProjectLayout: null,
    setDockState: state.setDockState,
    navigate: state.navigate,
  }),
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
// Whether this person may sign the engine in: no answer, which is not a no.
vi.mock('@kontourai/station-sdk/engine-accounts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useEngineAccountsQuery: () => ({
    data: undefined,
    error: null,
    refetch: async () => ({}),
  }),
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  activeChatsStore: { getSnapshot: () => ({}) },
}));

const {
  HomeStartComposer,
  reloadHeldHomeDraftsForTests,
  resetHeldHomeDraftsForTests,
} = await import('../components/home/HomeStartComposer');
const { default: WaitingStarts } = await import(
  '../components/home/WaitingStarts'
);
const { NewChatModal } = await import('../components/modals/NewChatModal');

const CLAUDE = {
  slug: 'claude',
  name: 'Claude',
  available: true,
  model: 'opus',
  modelOptions: [
    { id: 'opus', name: 'Opus' },
    { id: 'sonnet', name: 'Sonnet' },
  ],
} as unknown as AgentData;
const MUSE = {
  slug: 'muse',
  name: 'Muse Code',
  available: false,
  unavailableReason:
    "Agent 'muse' has no authored Agent definition, so Station cannot start new sessions.",
  unavailableFix: { kind: 'unknown' },
} as unknown as AgentData;
const CODEX = {
  slug: 'codex',
  name: 'Codex',
  available: true,
  model: 'gpt-5.4',
  modelOptions: [{ id: 'gpt-5.4', name: 'GPT-5.4' }],
} as unknown as AgentData;
const STATION = {
  id: 'p1',
  slug: 'station',
  name: 'Station',
  workingDirectory: '/work/station',
} as ProjectMetadata;

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
  Element.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => {
  // Two Agents are ready, and the person settled on one long ago.
  state.config = { newChatDefault: { agent: 'claude', reason: 'chosen' } };
  state.inventory = [];
  state.dockOpen = false;
  state.dockMaximized = false;
  state.requestAuthority.epoch = 0;
  state.requestScope = {
    apiBase: 'http://station.test',
    authorityKey: 'parity-authority',
    isCurrent: () => state.requestAuthority.epoch === 0,
  };
  state.activeChat = null;
  publishDockNewChatDraftOpen(false);
  publishHomeEngineAsk(undefined);
  resetStartChoicesForTests();
  localStorage.clear();
  sessionStorage.clear();
  deviceSettingsStore.set('chatDockProjectSlug', null);
  state.agents = [CLAUDE, CODEX];
  state.agentRead = 'ready';
  state.agentUpdatedAt = Date.now();
  state.retryAgents.mockClear();
  state.projects = [STATION];
  state.projectsLoading = false;
  state.projectsError = false;
  state.agentConnections = [];
  state.acpConnections = [];
  state.approvalDefault = undefined;
  state.runLocations = undefined;
  state.peers = [];
  stationResolver.current = null;
  state.chatDefaults = {};
  state.catalogState = undefined;
  state.liveChatDefaults = false;
  state.device = undefined;
  state.environments = [];
  state.featurePreviews = [{ id: 'visual-skills', enabled: true }];
  resetHeldHomeDraftsForTests();
  resetWaitingStartsForTests();
  closeWindowForTests();
  state.setDockState.mockClear();
  state.navigate.mockClear();
});
// Every dock listener a test adds, removed even when the test fails, so a
// later test's "no dock" is real.
const dockListeners: Array<(event: Event) => void> = [];
const realAdd = window.addEventListener.bind(window);
window.addEventListener = ((type: string, listener: never, options?: never) => {
  if (type === 'station:open-new-chat') dockListeners.push(listener);
  return realAdd(type, listener, options);
}) as typeof window.addEventListener;
afterEach(async () => {
  cleanup();
  // An open draft folds its history layer on unmount; let that land.
  await flushHistory();
  for (const listener of dockListeners.splice(0))
    window.removeEventListener('station:open-new-chat', listener);
});

/**
 * The dock is bound to `slug` and Home's own chip picked it too, under the
 * Station access `renderBoth` renders (`ns-1`).
 */
function rememberProject(slug: string) {
  deviceSettingsStore.set('chatDockProjectSlug', slug);
  seedHomeStartProjectForTests(slug, 'ns-1');
}

/** Home alone, under the Station access `namespace`. */
function renderHomeUnder(namespace: string) {
  return render(
    <AuthorityPersistenceContext.Provider
      value={{
        status: 'verified',
        namespace,
        observation: observed(namespace),
      }}
    >
      <div data-testid="home">
        <HomeStartComposer />
      </div>
    </AuthorityPersistenceContext.Provider>,
  );
}

/** One person for each namespace, on one Station. */
const observed = (person: string): AuthorityObservation => ({
  schemaVersion: 'station.authority-observation/v1',
  environmentId: 'home',
  principal: { kind: 'human', id: person },
  grant: { kind: 'operator' },
});

/** Picks `slug` (a context value) in `root`'s project chip. */
async function pickProject(root: HTMLElement, slug: string) {
  fireEvent.click(projectChip(root));
  const menu = await screen.findByRole(
    'dialog',
    { name: 'Choose project' },
    { timeout: 15_000 },
  );
  fireEvent.click(
    menu.querySelector<HTMLButtonElement>(`[data-context-value="${slug}"]`)!,
  );
}

function renderBoth(
  projectSlug?: string,
  options: {
    only?: 'home' | 'dock';
    automatic?: boolean;
    dockActive?: boolean;
    noEngine?: boolean;
  } = {},
) {
  const dockSelect = vi.fn();
  const remoteStart = vi.fn();
  const starts: CustomEvent[] = [];
  // A dock that takes the intent, as ChatDock does.
  const listener = (event: Event) => {
    event.preventDefault();
    starts.push(event as CustomEvent);
  };
  window.addEventListener('station:open-new-chat', listener);
  const tree = () => (
    <AuthorityPersistenceContext.Provider
      value={{
        status: 'verified',
        namespace: 'ns-1',
        observation: observed('ns-1'),
      }}
    >
      {options.only !== 'dock' && (
        <div data-testid="home">
          <HomeStartComposer
            projectSlug={projectSlug}
            firstSession={options.noEngine}
            chooseEngineFirst={options.noEngine}
          />
        </div>
      )}
      {options.only !== 'home' && (
        <div data-testid="dock">
          <NewChatModal
            startSurface
            historyActive={options.dockActive}
            startWithDefault={options.automatic}
            initialPrompt={options.automatic ? 'Keep this message' : undefined}
            agents={state.agents as AgentData[]}
            projects={state.projects as ProjectMetadata[]}
            activeProjectSlug={deviceSettingsStore.get('chatDockProjectSlug')}
            projectBindable
            // As ChatDock passes it: the sidebar's colours over the whole list.
            projectAccentBySlug={projectAccents(
              (state.projects as ProjectMetadata[]).map(({ slug }) => slug),
            )}
            projectRunLocations={state.runLocations as any}
            projectIconBySlug={
              new Map(
                (state.projects as ProjectMetadata[]).flatMap(
                  ({ slug, icon }) => {
                    const shown = displayableProjectIcon(icon);
                    return shown ? [[slug, shown] as const] : [];
                  },
                ),
              )
            }
            onSelect={dockSelect}
            onConversationStarted={options.noEngine ? remoteStart : undefined}
            onFirstSend={state.firstSend}
            onClose={vi.fn()}
          />
        </div>
      )}
    </AuthorityPersistenceContext.Provider>
  );
  const view = render(tree());
  return {
    view,
    /** Reads `state` again, as a new answer from Station does. */
    rerender: () => view.rerender(tree()),
    dockSelect,
    remoteStart,
    starts,
    home: () => within(screen.getByTestId('home')),
    dock: () => screen.getByRole('region', { name: 'New chat' }),
    cleanupListener: () =>
      window.removeEventListener('station:open-new-chat', listener),
  };
}

const formOf = (root: HTMLElement) =>
  within(root).getByRole('form', { name: 'Start work' });
function setupOf(root: HTMLElement) {
  const trigger = within(formOf(root)).getByTestId('run-setup-trigger');
  if (trigger.getAttribute('aria-expanded') !== 'true')
    fireEvent.click(trigger);
  return document.getElementById(trigger.getAttribute('aria-controls')!)!;
}
const agentChip = (root: HTMLElement) =>
  within(setupOf(root)).getByRole('button', { name: /^Agent:/ });
const projectChip = (root: HTMLElement) =>
  within(formOf(root)).getByRole('button', { name: /^Project:/ });

function HomeWithDockToggle() {
  const [, update] = useState(state.dockOpen);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          state.dockOpen = !state.dockOpen;
          update(state.dockOpen);
        }}
      >
        Toggle dock
      </button>
      <HomeStartComposer />
    </>
  );
}

function useDraftMic(words: {
  finish: (text: string) => void;
}): speech.UseSTTResult {
  const [transcript, setTranscript] = useState<string | null>('');
  return {
    supported: true,
    state: transcript === null ? 'listening' : 'idle',
    transcript: transcript ?? '',
    startListening: () => {
      words.finish = setTranscript;
      setTranscript(null);
    },
    stopListening: vi.fn(),
    cancelListening: vi.fn(),
  };
}

test('opening directly into a chat leaves no pending Home mic and closing the dock restores dictation', async () => {
  state.dockOpen = true;
  state.activeChat = 'chat-1';
  const startListening = vi.fn();
  const mic = vi.spyOn(speech, 'useOptionalSTT').mockReturnValue({
    supported: true,
    state: 'idle',
    transcript: '',
    startListening,
    stopListening: vi.fn(),
    cancelListening: vi.fn(),
  });
  try {
    const { container } = render(<HomeWithDockToggle />);
    expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
    expect(
      container.querySelector('.start-composer__tools .skeleton'),
    ).toBeNull();
    expect(screen.queryByTestId('voice-orb')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle dock' }));
    const button = await screen.findByRole('button', {
      name: 'Dictate message',
    });
    expect(startListening).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(startListening).toHaveBeenCalledOnce();
  } finally {
    mic.mockRestore();
  }
});

test('words dictated on Home join what was typed there, even once a chat covers it', async () => {
  const heard = {
    supported: true,
    state: 'listening' as const,
    transcript: '',
    startListening: vi.fn(),
    stopListening: vi.fn(),
    cancelListening: vi.fn(),
  };
  const mic = vi
    .spyOn(speech, 'useOptionalSTT')
    .mockImplementation(() => ({ ...heard }));
  try {
    state.activeChat = 'chat-1';
    render(<HomeWithDockToggle />);
    await screen.findByRole('button', { name: 'Discard recording' });
    fireEvent.change(
      screen.getByRole('textbox', { name: 'What would you like done?' }),
      { target: { value: 'Review' } },
    );
    Object.assign(heard, { state: 'idle', transcript: 'the release notes' });
    fireEvent.click(screen.getByRole('button', { name: 'Toggle dock' }));
    expect(screen.queryByTestId('voice-orb')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle dock' }));
    expect(screen.getByDisplayValue('Review the release notes')).toBeTruthy();
  } finally {
    mic.mockRestore();
  }
});

test.each([
  ['terminal', true],
  ['chat', false],
] as const)(
  'with %s in front of an open chat, Home offers its own box: %s',
  (occupant, offered) => {
    state.dockOpen = true;
    state.activeChat = 'chat-1';
    const regions = structuredClone(DEFAULT_DEVICE_REGION_ARRANGEMENT);
    regions.bottom = {
      ...regions.bottom,
      visible: true,
      panes: ['chat', 'terminal'],
      occupant,
    };
    const model = vi
      .spyOn(regionModel, 'useRegionModelOptional')
      .mockReturnValue({ regions } as unknown as ReturnType<
        typeof regionModel.useRegionModelOptional
      >);
    try {
      render(<HomeWithDockToggle />);
      expect(screen.queryByRole('form', { name: 'Start work' }) !== null).toBe(
        offered,
      );
    } finally {
      model.mockRestore();
    }
  },
);

test('Home yields its start surface to an open dock showing a chat and restores the held draft', () => {
  state.activeChat = 'chat-1';
  render(<HomeWithDockToggle />);
  fireEvent.change(
    screen.getByRole('textbox', { name: 'What would you like done?' }),
    {
      target: { value: 'Keep my Home draft' },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Toggle dock' }));
  expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Toggle dock' }));
  expect(
    (
      screen.getByRole('textbox', {
        name: 'What would you like done?',
      }) as HTMLTextAreaElement
    ).value,
  ).toBe('Keep my Home draft');
});

const openFleet = (detail = {}) =>
  fireEvent(
    window,
    new CustomEvent('station:manage-fleet', { cancelable: true, detail }),
  );

test('returning Home restores only the oldest draft and keeps the next available', () => {
  window.sessionStorage.setItem(
    'station-home-held-drafts-v2:"ns-1"',
    JSON.stringify(['First draft', 'Second draft']),
  );
  reloadHeldHomeDraftsForTests();
  renderHomeUnder('ns-1');
  expect(screen.getByDisplayValue('First draft')).toBeTruthy();
  expect(
    screen.getByRole('group', { name: 'Earlier draft' }).textContent,
  ).toContain('Second draft');
});

test('visiting Fleet keeps a hidden Home draft without replacing an active chat', () => {
  state.activeChat = 'chat-1';
  const home = render(
    <AuthorityPersistenceContext.Provider
      value={{
        status: 'verified',
        namespace: 'ns-1',
        observation: observed('ns-1'),
      }}
    >
      <HomeWithDockToggle />
    </AuthorityPersistenceContext.Provider>,
  );
  fireEvent.change(
    screen.getByRole('textbox', { name: 'What would you like done?' }),
    {
      target: { value: 'Keep this private draft' },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Toggle dock' }));
  expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
  expect(openFleet()).toBe(true);
  home.unmount();
  state.dockOpen = false;
  state.dockMaximized = false;
  const other = renderHomeUnder('ns-2');
  expect(screen.queryByDisplayValue('Keep this private draft')).toBeNull();
  other.unmount();
  renderHomeUnder('ns-1');
  expect(screen.getByDisplayValue('Keep this private draft')).toBeTruthy();
});

test.each(['projectsLoading', 'projectsError'] as const)(
  'Fleet keeps a draft in its remembered Project during %s',
  (read) => {
    rememberProject('station');
    state[read] = true;
    const ui = renderBoth(undefined, { only: 'home' });
    fireEvent.change(
      ui.home().getByRole('textbox', { name: 'What would you like done?' }),
      {
        target: { value: 'Run in my Project' },
      },
    );
    const request = {};
    expect(openFleet(request)).toBe(false);
    expect(request).toEqual({ blocked: 'project' });
    expect(ui.starts).toHaveLength(0);
    expect(ui.home().getByDisplayValue('Run in my Project')).toBeTruthy();
    ui.cleanupListener();
  },
);

test('the Station menu takes an unsent Home draft to Fleet without submitting it', () => {
  state.featurePreviews = [{ id: 'station-fleet-dashboard', enabled: true }];
  const ui = renderBoth();
  expect(openFleet()).toBe(true);
  fireEvent.change(
    ui.home().getByRole('textbox', { name: 'What would you like done?' }),
    { target: { value: 'Review my draft' } },
  );
  expect(openFleet()).toBe(false);
  expect(ui.starts.at(-1)?.detail).toMatchObject({
    initialPrompt: 'Review my draft',
    handoff: { kind: 'fleet' },
  });
  expect(ui.starts.at(-1)?.detail.startWithDefault).not.toBe(true);
  ui.cleanupListener();
});

test('Private memory moves the Home draft to the picker without starting it', async () => {
  state.featurePreviews = [{ id: 'private-memory', enabled: true }];
  const ui = renderBoth();
  fireEvent.change(
    ui.home().getByRole('textbox', { name: 'What would you like done?' }),
    { target: { value: 'Personal prompt' } },
  );
  fireEvent.click(
    ui.home().getByRole('button', { name: 'More start options' }),
  );
  fireEvent.click(
    await screen.findByRole('menuitem', { name: 'Private memory' }),
  );
  expect(ui.starts.at(-1)?.detail).toMatchObject({
    initialPrompt: 'Personal prompt',
    handoff: { kind: 'memory' },
  });
  expect(ui.starts.at(-1)?.detail.startWithDefault).not.toBe(true);
  ui.cleanupListener();
});
test('ordinary Home and dock starts have the same model and Start controls with the preview off', () => {
  const { dock } = renderBoth();
  for (const root of [screen.getByTestId('home'), dock()]) {
    const form = formOf(root);
    const setup = within(setupOf(root));
    expect(setup.getByRole('button', { name: /^Agent & model:/ })).toBeTruthy();
    expect(setup.queryByRole('button', { name: 'Add model' })).toBeNull();
    expect(form.querySelector('.start-composer__model-row')).toBeNull();
    expect(within(form).getByRole('button', { name: /^Start$/ })).toBeTruthy();
  }
});

test('Home keeps its start surface beside an open dock with no chat in it', () => {
  render(<HomeWithDockToggle />);
  fireEvent.click(screen.getByRole('button', { name: 'Toggle dock' }));
  expect(state.dockOpen).toBe(true);
  const box = screen.getByRole('textbox', {
    name: 'What would you like done?',
  });
  expect(box.closest('[hidden]')).toBeNull();
  expect(screen.getByRole('form', { name: 'Start work' })).toBeTruthy();
});

// …and steps aside again for the dock's own New chat draft opened from that
// empty dock, so the page never shows two start composers.
test('Home yields to a New chat draft opened in an empty dock, and returns when it closes', () => {
  render(<HomeWithDockToggle />);
  fireEvent.click(screen.getByRole('button', { name: 'Toggle dock' }));
  expect(screen.getByRole('form', { name: 'Start work' })).toBeTruthy();
  act(() => publishDockNewChatDraftOpen(true));
  expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
  act(() => publishDockNewChatDraftOpen(false));
  expect(screen.getByRole('form', { name: 'Start work' })).toBeTruthy();
});

test('a draft can choose an unavailable profile to configure another execution Station', async () => {
  state.agents = [{ ...CLAUDE, available: false }];
  const { dock, dockSelect } = renderBoth();
  // It is the saved default, so both boxes name it and say what it needs.
  expect(agentChip(dock()).getAttribute('aria-label')).toMatch(
    /^Agent: Claude.*, needs setup/,
  );
  fireEvent.click(agentChip(dock()));
  await screen.findByRole('textbox', { name: 'Search agents' });
  const row = document.querySelector<HTMLButtonElement>(
    'button[data-agent-slug="claude"]',
  );
  expect(row?.disabled).toBe(false);
  fireEvent.click(row!);
  expect(agentChip(dock()).textContent).toContain('Claude');
  expect(dockSelect).not.toHaveBeenCalled();
});

test.each(['home', 'dock'] as const)(
  'on %s the remote model choice replaces local setup without starting the draft',
  async (surface) => {
    state.agents = [
      {
        ...CLAUDE,
        available: false,
        definitionFingerprint: 'profile-v1',
        unavailableFix: { kind: 'model-connection' },
      },
    ];
    state.environments = [
      {
        profile: {
          id: 'ssh-1',
          environmentId: 'lab',
          name: 'Workshop',
          verifiedProjectPath: true,
        },
        state: { phase: 'connected' },
      },
    ];
    sdk.setClientCredentialResolver(() => ({
      origin: state.requestScope.apiBase,
      requestAuthority: state.requestScope,
    }));
    vi.stubGlobal('fetch', async (url: string) => {
      expect(url).toBe(
        'http://station.test/api/orchestration/delegations/options',
      );
      return Response.json({
        success: true,
        data: {
          environment: { id: 'lab' },
          targets: [
            {
              id: 'claude',
              definitionFingerprint: 'profile-v1',
              engineId: 'claude',
              ready: true,
              executionReady: true,
              executionDefault: true,
              models: [
                { id: 'opus', name: 'Opus' },
                { id: 'sonnet', name: 'Sonnet' },
              ],
            },
          ],
        },
      });
    });
    try {
      const ui = renderBoth(undefined, { only: surface });
      const root = surface === 'home' ? screen.getByTestId('home') : ui.dock();
      const field = within(formOf(root)).getByRole<HTMLTextAreaElement>(
        'textbox',
        { name: 'What would you like done?' },
      );
      fireEvent.change(field, { target: { value: 'Keep this draft' } });
      fireEvent.click(agentChip(root));
      // The menu also offers a separate Connect Claude action.
      const agentRow = await waitFor(() => {
        const rows = document.querySelectorAll<HTMLButtonElement>(
          'button[data-agent-slug="claude"]',
        );
        expect(rows).toHaveLength(1);
        return rows[0];
      });
      fireEvent.click(agentRow);
      const close = screen.queryByRole('button', { name: 'Close settings' });
      if (close) fireEvent.click(close);
      const setup = await within(root).findByRole(
        'region',
        { name: 'Set up an engine' },
        { timeout: 15000 },
      );
      fireEvent.click(
        await within(formOf(root)).findByRole('button', {
          name: /Runs on .*Choose where/,
        }),
      );
      fireEvent.click(await screen.findByRole('button', { name: /Workshop/ }));
      await waitFor(() => expect(setup.isConnected).toBe(false));
      await waitFor(() =>
        expect(
          within(formOf(root))
            .getByTestId('run-setup-trigger')
            .getAttribute('aria-label'),
        ).toContain('Claude · Choose a model'),
      );
      expect(
        within(root).queryByRole('region', { name: 'Set up an engine' }),
      ).toBeNull();
      expect(
        within(formOf(root)).getByRole<HTMLButtonElement>('button', {
          name: 'Start',
        }).disabled,
      ).toBe(true);
      expect(field.value).toBe('Keep this draft');
      expect(ui.starts).toHaveLength(0);
      expect(ui.dockSelect).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      sdk.setClientCredentialResolver(undefined);
    }
  },
);

describe('a first chat with no engine here', () => {
  const receiver = {
    environmentId: 'receiver',
    label: 'Workshop',
    apiBase: 'https://receiver.test',
    scope: 'orchestration:operate',
    readiness: { status: 'online', checkedAt: 1 },
  };
  beforeEach(() => {
    state.config = {};
    state.agents = [
      {
        ...CLAUDE,
        available: false,
        definitionFingerprint: 'profile-v1',
        unavailableFix: { kind: 'model-connection' },
      },
    ];
    state.featurePreviews = [{ id: 'paired-station-chats', enabled: true }];
    state.peers = [receiver];
  });

  test.each(['home', 'dock'] as const)(
    'on %s a connected Station waits for a choice and a matching remote model before Start',
    async (surface) => {
      const connection = {
        ...conversationConnection('relay'),
        requestScope: state.requestScope,
        targetApiBase:
          'http://station.test/api/environments/peers/receiver/chat-api',
      };
      stationResolver.current = {
        ready: true,
        remoteEnabled: true,
        scope: state.requestScope,
        otherStations: () => [],
        resolve: async () => ({ connection, release: () => {} }),
      };
      sdk.setClientCredentialResolver(() => ({
        origin: state.requestScope.apiBase,
        requestAuthority: state.requestScope,
      }));
      let resolveModels!: (response: Response) => void;
      const models = new Promise<Response>((resolve) => {
        resolveModels = resolve;
      });
      const read = vi.fn(async (url: string) => {
        if (url.startsWith(`${connection.targetApiBase}/api/projects`))
          return Response.json({ success: true, data: [] });
        expect(url).toBe(
          'http://station.test/api/orchestration/delegations/options',
        );
        return models;
      });
      vi.stubGlobal('fetch', read);
      try {
        if (surface === 'dock') publishHomeEngineAsk('choose');
        const ui = renderBoth(undefined, { only: surface, noEngine: true });
        const root =
          surface === 'home' ? screen.getByTestId('home') : ui.dock();
        const form = within(formOf(root));
        const button = () =>
          form.getByRole<HTMLButtonElement>('button', { name: 'Start' });
        const field = form.getByRole<HTMLTextAreaElement>('textbox', {
          name: 'What would you like done?',
        });
        fireEvent.change(field, { target: { value: 'Keep this draft' } });
        const offer = await form.findByRole('button', { name: 'Use Workshop' });
        expect(
          form.getByRole('button', { name: 'Choose an engine' }),
        ).toBeTruthy();
        expect(form.getByTestId('run-setup-trigger')).toBeTruthy();
        expect(button().disabled).toBe(true);
        expect(read).not.toHaveBeenCalled();
        fireEvent.click(offer);
        const search = await screen.findByRole('textbox', {
          name: 'Search agents',
        });
        fireEvent.keyDown(search, { key: 'Enter' });
        await form.findByRole('button', { name: /Runs on Workshop/ });
        await form.findByText('Checking models on Workshop…');
        if (surface === 'dock')
          fireEvent.click(
            await within(root).findByRole('button', {
              name: 'start without a project',
            }),
          );
        expect(button().disabled).toBe(true);
        expect(field.value).toBe('Keep this draft');
        resolveModels(
          Response.json({
            success: true,
            data: {
              environment: { id: 'receiver' },
              targets: [
                {
                  id: 'claude',
                  definitionFingerprint: 'profile-v1',
                  engineId: 'claude',
                  ready: true,
                  executionReady: true,
                  executionDefault: true,
                  models: [{ id: 'opus', name: 'Opus' }],
                },
              ],
            },
          }),
        );
        await waitFor(() => expect(button().disabled).toBe(false));
        expect(ui.starts).toHaveLength(0);
        expect(ui.remoteStart).not.toHaveBeenCalled();
        expect(field.value).toBe('Keep this draft');
        fireEvent.click(button());
        if (surface === 'home') {
          expect(ui.starts.at(-1)?.detail).toMatchObject({
            initialPrompt: 'Keep this draft',
            selection: {
              agentSlug: 'claude',
              model: {
                environmentId: 'receiver',
                executionAgentId: 'claude',
                modelId: 'opus',
              },
            },
          });
        } else {
          expect(ui.remoteStart).toHaveBeenCalledWith(
            expect.objectContaining({ slug: 'claude' }),
            expect.objectContaining({
              connection,
              model: 'opus',
              text: 'Keep this draft',
            }),
          );
        }
        expect(ui.dockSelect).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
        sdk.setClientCredentialResolver(undefined);
      }
    },
  );
  test('the last check catches a disconnect and keeps the draft here', async () => {
    publishHomeEngineAsk('choose');
    const ui = renderBoth(undefined, { only: 'dock', noEngine: true });
    const form = within(formOf(ui.dock()));
    const field = form.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'What would you like done?',
    });
    fireEvent.change(field, { target: { value: 'Stay here' } });
    const offer = await form.findByRole('button', { name: 'Use Workshop' });
    state.peers = [];
    fireEvent.click(offer);
    await within(ui.dock()).findByText(/Workshop isn’t connected/);
    expect(field.value).toBe('Stay here');
    expect(screen.queryByRole('textbox', { name: 'Search agents' })).toBeNull();
    expect(ui.remoteStart).not.toHaveBeenCalled();
  });
  test('only connected Stations with permission are offered, behind the preview', async () => {
    state.peers = [
      receiver,
      { ...receiver, environmentId: 'second', label: 'Library' },
      {
        ...receiver,
        environmentId: 'away',
        label: 'Garage',
        readiness: { status: 'recovering' },
      },
      {
        ...receiver,
        environmentId: 'read',
        label: 'Office',
        scope: 'orchestration:read',
      },
    ];
    const ui = renderBoth(undefined, { only: 'home', noEngine: true });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Use another Station' }),
    );
    const list = within(
      await screen.findByRole('dialog', { name: 'Where this work runs' }),
    );
    expect(list.queryByRole('button', { name: /Garage|Office/ })).toBeNull();
    expect(list.getByRole('button', { name: /Workshop/ })).toBeTruthy();
    const library = list.getByRole('button', { name: /Library/ });
    state.peers = [receiver];
    fireEvent.click(library);
    await screen.findByText(/Library isn’t connected/);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Use Workshop' })).toBeTruthy();
    state.featurePreviews = [];
    ui.rerender();
    expect(screen.queryByRole('button', { name: 'Use Workshop' })).toBeNull();
    expect(screen.getByText('Choose an engine above to start')).toBeTruthy();
  });
});

describe('an Agent that is not set up is never selected for you', () => {
  const remember = (slug: string) =>
    localStorage.setItem(
      'station.newChat.lastAgentByContext',
      JSON.stringify({ [JSON.stringify(['ns-1', '__global__'])]: slug }),
    );
  const remembered = () =>
    JSON.parse(
      localStorage.getItem('station.newChat.lastAgentByContext') ?? '{}',
    )[JSON.stringify(['ns-1', '__global__'])];

  test('the Agent used last stays while it cannot start, with what it needs, also beside one that can', async () => {
    state.agents = [MUSE, CLAUDE];
    remember('muse');
    const { dock } = renderBoth();
    for (const box of [screen.getByTestId('home'), dock()]) {
      expect(agentChip(box).textContent).toContain('Muse Code');
      await within(box).findByRole(
        'region',
        { name: 'Set up an engine' },
        { timeout: 15_000 },
      );
    }
  }, 30_000);

  test('picking an Agent that cannot start shows it in this tab but does not remember it', async () => {
    state.agents = [CLAUDE, MUSE];
    const { dock } = renderBoth();
    fireEvent.click(agentChip(dock()));
    await screen.findAllByRole('button', { name: /Muse Code/ });
    const rows = document.querySelectorAll<HTMLButtonElement>(
      'button[data-agent-slug="muse"]',
    );
    expect(rows).toHaveLength(1);
    fireEvent.click(rows[0]);
    expect(agentChip(dock()).textContent).toContain('Muse Code');
    expect(remembered()).toBeUndefined();
  });

  test('Home shows no setup card when nothing can start: its Start prepares one', async () => {
    state.agents = [MUSE];
    const { home, dock } = renderBoth();
    await within(dock()).findByRole(
      'region',
      { name: 'Set up an engine' },
      { timeout: 15_000 },
    );
    expect(
      home().queryByRole('region', { name: 'Set up an engine' }),
    ).toBeNull();
  }, 30_000);

  test('Home beside an open New chat still counts as the first view', async () => {
    // The engines' marks on Home's cards wait for it: without it they stayed
    // empty for 30 seconds.
    state.agents = [MUSE];
    state.dockOpen = true;
    publishDockNewChatDraftOpen(true);
    firstView.painted.mockClear();
    render(<HomeStartComposer firstSession chooseEngineFirst />);
    expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
    await waitFor(() => expect(firstView.painted).toHaveBeenCalled());
  });

  test.each([
    ['choose', 'Choose an engine on Home to start'],
    ['add', 'Add an engine on Home to start'],
  ] as const)(
    'while Home in view asks to %s an engine, the dock asks nothing and says where',
    async (ask, words) => {
      state.agents = [MUSE];
      publishHomeEngineAsk(ask);
      const { dock } = renderBoth(undefined, { only: 'dock' });
      expect(await within(dock()).findByText(words)).toBeTruthy();
      expect(
        within(dock()).queryByRole('region', { name: 'Set up an engine' }),
      ).toBeNull();
      // Home leaves, or stops asking: the dock asks itself again.
      act(() => publishHomeEngineAsk(undefined));
      await within(dock()).findByRole(
        'region',
        { name: 'Set up an engine' },
        { timeout: 15_000 },
      );
      expect(within(dock()).queryByText(words)).toBeNull();
    },
    30_000,
  );

  test('Home says that it asks only while its cards are in view', () => {
    const asked: Array<string | undefined> = [];
    function Dock() {
      asked.push(useHomeEngineAsk());
      return null;
    }
    const home = (on: boolean) => (
      <>
        <Dock />
        {on && <HomeStartComposer firstSession chooseEngineFirst />}
      </>
    );
    state.agents = [MUSE];
    state.dockOpen = true;
    const client = new QueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const view = renderView(home(true), { wrapper });
    expect(asked.at(-1)).toBe('choose');
    // A full-screen dock covers them.
    state.dockMaximized = true;
    view.rerender(home(true));
    expect(asked.at(-1)).toBeUndefined();
    state.dockMaximized = false;
    view.rerender(home(true));
    expect(asked.at(-1)).toBe('choose');
    view.rerender(home(false));
    expect(asked.at(-1)).toBeUndefined();
  });

  const MUSE_AWAY = "Muse Code isn't available right now.";
  const typeIn = (box: HTMLElement, value: string) => {
    const field = within(formOf(box)).getByRole<HTMLTextAreaElement>(
      'textbox',
      { name: 'What would you like done?' },
    );
    fireEvent.change(field, { target: { value } });
    return field;
  };
  const startOf = (box: HTMLElement) =>
    within(formOf(box)).getByRole<HTMLButtonElement>('button', {
      name: 'Start',
    });
  /** Muse Code is ready, and this is how the person came to count on it. */
  const settle = {
    picked: async (box: HTMLElement) => {
      fireEvent.click(agentChip(box));
      const menu = await screen.findByRole(
        'dialog',
        { name: 'Choose agent' },
        { timeout: 15_000 },
      );
      fireEvent.click(
        menu.querySelector<HTMLButtonElement>('[data-agent-slug="muse"]')!,
      );
      await flushHistory();
    },
    'used last': async () => {},
    'the saved default': async () => {},
  };

  describe.each(['home', 'dock'] as const)(
    'in the %s box, a message goes to no other Agent than the one it names',
    (surface) => {
      test.each(
        (['picked', 'used last', 'the saved default'] as const).flatMap((by) =>
          (['cannot start', 'is not in the list'] as const).map(
            (fault) => [by, fault] as const,
          ),
        ),
      )(
        'the one %s %s: it stays named, Start asks, and nothing is sent',
        async (by, fault) => {
          state.agents = [CODEX, CLAUDE, { ...MUSE, available: true }];
          state.config =
            by === 'the saved default'
              ? { newChatDefault: { agent: 'muse', reason: 'chosen' } }
              : {};
          if (by === 'used last') remember('muse');
          const ui = renderBoth(undefined, { only: surface });
          const box = () =>
            surface === 'home' ? screen.getByTestId('home') : ui.dock();
          const sent = () => ui.starts.length + ui.dockSelect.mock.calls.length;
          try {
            await settle[by](box());
            expect(agentChip(box()).textContent).toContain('Muse Code');
            expect(box().textContent).not.toContain(MUSE_AWAY);

            state.agents = fault === 'cannot start' ? [CLAUDE, MUSE] : [CLAUDE];
            ui.rerender();
            expect(
              within(box()).getByText(
                by === 'the saved default' && fault === 'is not in the list'
                  ? "Muse Code isn't available any more."
                  : MUSE_AWAY,
              ),
            ).toBeTruthy();
            expect(agentChip(box()).textContent).toContain('Muse Code');

            const field = typeIn(box(), 'Tidy the notes');
            expect(startOf(box()).disabled).toBe(false);
            fireEvent.click(startOf(box()));
            const menu = await screen.findByRole(
              'dialog',
              { name: 'Choose agent' },
              { timeout: 15_000 },
            );
            expect(within(menu).getByText('Who should do this?')).toBeTruthy();
            expect(
              within(menu).getByText('Your message is kept.'),
            ).toBeTruthy();
            expect(sent()).toBe(0);
            expect(field.value).toBe('Tidy the notes');

            // The only one that can do it stands first: two presses in all.
            const [first] =
              menu.querySelectorAll<HTMLButtonElement>('[data-agent-slug]');
            expect(first.dataset.agentSlug).toBe('claude');
            fireEvent.click(first);
            await flushHistory();
            expect(agentChip(box()).textContent).toContain('Claude');
            expect(box().textContent).not.toContain("isn't available");
            expect(sent()).toBe(0);
            fireEvent.click(startOf(box()));
            await waitFor(() => expect(sent()).toBe(1));
            if (surface === 'home')
              expect(ui.starts[0].detail.selection.agentSlug).toBe('claude');
            else expect(ui.dockSelect.mock.calls[0][0].slug).toBe('claude');
          } finally {
            ui.cleanupListener();
          }
        },
        30_000,
      );

      test('the line goes by itself once the Agent is back', () => {
        state.config = {};
        remember('muse');
        state.agents = [CLAUDE];
        const ui = renderBoth(undefined, { only: surface });
        const box = () =>
          surface === 'home' ? screen.getByTestId('home') : ui.dock();
        expect(within(box()).getByText(MUSE_AWAY)).toBeTruthy();
        state.agents = [CLAUDE, { ...MUSE, available: true }];
        ui.rerender();
        expect(box().textContent).not.toContain(MUSE_AWAY);
        expect(agentChip(box()).textContent).toContain('Muse Code');
        ui.cleanupListener();
      });

      test('while Station updates its Agents nobody is unavailable: the name stays and Start waits', () => {
        state.config = {};
        remember('muse');
        state.agents = [CLAUDE];
        state.catalogState = 'reconciling';
        const ui = renderBoth(undefined, { only: surface });
        const box = () =>
          surface === 'home' ? screen.getByTestId('home') : ui.dock();
        const field = typeIn(box(), 'Tidy the notes');
        expect(agentChip(box()).textContent).toContain('Muse Code');
        expect(box().textContent).not.toContain('available right now');
        fireEvent.keyDown(field, { key: 'Enter' });
        expect(ui.starts.length + ui.dockSelect.mock.calls.length).toBe(0);
        expect(
          screen.queryByRole('dialog', { name: 'Choose agent' }),
        ).toBeNull();
        ui.cleanupListener();
      });

      test('a message keeps the Agent it was begun for; an empty box takes the saved default', () => {
        state.config = {
          newChatDefault: { agent: 'claude', reason: 'chosen' },
        };
        remember('muse');
        state.agents = [CLAUDE, { ...MUSE, available: true }];
        const ui = renderBoth(undefined, { only: surface });
        const box = () =>
          surface === 'home' ? screen.getByTestId('home') : ui.dock();
        typeIn(box(), 'Tidy the notes');
        state.agents = [CLAUDE];
        ui.rerender();
        expect(agentChip(box()).textContent).toContain('Muse Code');
        expect(within(box()).getByText(MUSE_AWAY)).toBeTruthy();

        typeIn(box(), '');
        expect(agentChip(box()).textContent).toContain('Claude');
        expect(box().textContent).not.toContain('available right now');
        ui.cleanupListener();
      });
    },
  );

  test('in a Project, the Agent used last there counts the same', () => {
    rememberProject('station');
    state.config = {};
    state.chatDefaults = {
      station: { lastAgent: 'muse', approvalMode: {}, model: { lastUsed: [] } },
    };
    state.agents = [CLAUDE, MUSE];
    const ui = renderBoth();
    for (const box of [screen.getByTestId('home'), ui.dock()]) {
      expect(agentChip(box).textContent).toContain('Muse Code');
      expect(within(box).getByText(MUSE_AWAY)).toBeTruthy();
    }
    ui.cleanupListener();
  });

  test('in a Project, one picked in this tab stays when the list loses it', async () => {
    // Nothing else remembers a pick made in a Project.
    rememberProject('station');
    state.config = {};
    state.agents = [CLAUDE, { ...MUSE, available: true }];
    const ui = renderBoth(undefined, { only: 'dock' });
    await settle.picked(ui.dock());
    state.agents = [CLAUDE];
    ui.rerender();
    expect(agentChip(ui.dock()).textContent).toContain('Muse Code');
    expect(within(ui.dock()).getByText(MUSE_AWAY)).toBeTruthy();
    typeIn(ui.dock(), 'Tidy the notes');
    fireEvent.click(startOf(ui.dock()));
    await screen.findByRole('dialog', { name: 'Choose agent' });
    expect(ui.dockSelect).not.toHaveBeenCalled();
    ui.cleanupListener();
  }, 30_000);

  test('a start without a box sends nothing when the Agent used last is not there', async () => {
    state.config = {};
    remember('muse');
    state.agents = [CLAUDE];
    const ui = renderBoth(undefined, { only: 'dock', automatic: true });
    const field = await within(ui.dock()).findByRole<HTMLTextAreaElement>(
      'textbox',
      { name: 'What would you like done?' },
    );
    expect(field.value).toBe('Keep this message');
    expect(within(ui.dock()).getByText(MUSE_AWAY)).toBeTruthy();
    expect(ui.dockSelect).not.toHaveBeenCalled();
    ui.cleanupListener();
  });

  test('when only the sign-in is missing, the box says that and nothing else', async () => {
    state.config = { newChatDefault: { agent: 'claude', reason: 'chosen' } };
    state.agentConnections = [
      {
        id: 'claude',
        kind: 'agent',
        type: 'claude',
        name: 'Claude Code',
        enabled: true,
        config: { signInNeeded: true },
        status: 'missing_prerequisites',
        prerequisites: [],
        capabilities: ['agent-runtime'],
      },
    ];
    state.agents = [
      {
        ...CLAUDE,
        available: false,
        unavailableReason: 'Claude Code is not signed in.',
        execution: { agentConnectionId: 'claude' },
      },
      CODEX,
    ];
    const ui = renderBoth();
    for (const box of [screen.getByTestId('home'), ui.dock()]) {
      await within(box).findByText(
        'Claude Code needs you to sign in.',
        undefined,
        { timeout: 15_000 },
      );
      expect(
        within(box).getByRole('button', { name: 'Sign in to Claude Code' }),
      ).toBeTruthy();
      expect(box.textContent).not.toContain('available right now');
      expect(
        within(box).queryByRole('region', { name: 'Set up an engine' }),
      ).toBeNull();
      expect(
        within(box).queryByRole('status', { name: 'Loading setup options' }),
      ).toBeNull();
    }
    ui.cleanupListener();
  }, 30_000);

  test('a saved default that cannot start stays in both boxes with what it needs, and nothing goes to the Agent that can', async () => {
    state.config = { newChatDefault: { agent: 'muse', reason: 'chosen' } };
    state.agents = [CLAUDE, MUSE];
    const { dock, home, starts, dockSelect, cleanupListener } = renderBoth();
    try {
      for (const box of [screen.getByTestId('home'), dock()]) {
        expect(agentChip(box).textContent).toContain('Muse Code');
        await within(box).findByRole(
          'region',
          { name: 'Set up an engine' },
          { timeout: 15_000 },
        );
      }
      const form = home().getByRole('form', { name: 'Start work' });
      const field = within(form).getByRole('textbox', {
        name: 'What would you like done?',
      });
      fireEvent.change(field, { target: { value: 'Tidy the notes' } });
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(starts).toHaveLength(0);
      expect(dockSelect).not.toHaveBeenCalled();
    } finally {
      cleanupListener();
    }
  }, 30_000);

  const updating = {
    ...CLAUDE,
    available: false,
    unavailableReason: 'Station is updating its agents.',
    unavailableFix: { kind: 'none' },
  } as unknown as AgentData;
  const looking = (box: HTMLElement) =>
    within(box).queryByRole('status', {
      name: 'Checking Claude Code…',
    });

  const missing = /no longer available|isn’t here|isn't available/;
  test('the remembered Agent waits for a slow list and survives a failed read and a Station restart', () => {
    state.config = {};
    remember('codex');
    state.agents = [];
    state.agentRead = 'pending';
    const ui = renderBoth();
    try {
      const boxes = [screen.getByTestId('home'), ui.dock()];
      const field = within(formOf(boxes[0])).getByRole<HTMLTextAreaElement>(
        'textbox',
        { name: 'What would you like done?' },
      );
      fireEvent.change(field, { target: { value: 'Keep my draft' } });
      const quiet = () => {
        expect(screen.queryAllByText(missing)).toHaveLength(0);
        expect(remembered()).toBe('codex');
        expect(field.value).toBe('Keep my draft');
        for (const box of boxes)
          expect(
            within(box).queryByRole('status', { name: 'Checking Codex…' }),
          ).toBeTruthy();
      };
      quiet();
      state.agentRead = 'failed';
      ui.rerender();
      expect(screen.queryAllByText(missing)).toHaveLength(0);
      for (const box of boxes) {
        expect(within(box).queryByRole('alert')).toBeNull();
        fireEvent.click(
          within(formOf(box)).getByRole('button', {
            name: 'Retry loading agents',
          }),
        );
      }
      expect(state.retryAgents).toHaveBeenCalledTimes(2);
      act(() => publishStationReachability(false));
      quiet();
      expect(screen.queryAllByRole('alert')).toHaveLength(0);
      act(() => publishStationReachability(true));
      for (const read of [
        'placeholder',
        'refreshing',
        'reconciling',
      ] as const) {
        state.agentRead = read;
        ui.rerender();
        quiet();
      }
      act(() => publishStationReachability(false));
      state.agentRead = 'ready';
      ui.rerender();
      quiet();
      act(() => publishStationReachability(true));
      quiet();
      state.agentRead = 'refreshing';
      ui.rerender();
      quiet();
      state.agents = [CLAUDE, CODEX];
      state.agentUpdatedAt++;
      state.agentRead = 'ready';
      ui.rerender();
      expect(screen.queryAllByText(missing)).toHaveLength(0);
      for (const box of boxes)
        expect(agentChip(box).textContent).toContain('Codex');
      expect(field.value).toBe('Keep my draft');
    } finally {
      act(() => publishStationReachability(true));
      ui.cleanupListener();
    }
  });

  test('an Agent is only called gone by a list from now, in one sentence, and stays named', () => {
    state.config = {};
    remember('writer');
    // As a window opens with the list it had before.
    state.agentUpdatedAt = performance.timeOrigin - 1;
    const ui = renderBoth();
    const boxes = [screen.getByTestId('home'), ui.dock()];
    const said = () =>
      boxes.map((box) => within(box).queryAllByText(missing).length);
    try {
      expect(said()).toEqual([0, 0]);
      state.agentUpdatedAt = Date.now();
      ui.rerender();
      for (const box of boxes)
        expect(
          within(box).getByText(
            "The agent you used last isn't available right now.",
          ),
        ).toBeTruthy();
      expect(said()).toEqual([1, 1]);
      // Read again, it is still gone: nothing flickers.
      state.agentRead = 'refreshing';
      ui.rerender();
      expect(said()).toEqual([1, 1]);
      state.agentRead = 'ready';
      state.agents = [
        ...state.agents,
        { ...CODEX, slug: 'writer', name: 'Writer' } as typeof CODEX,
      ];
      ui.rerender();
      expect(said()).toEqual([0, 0]);
      for (const box of boxes)
        expect(agentChip(box).textContent).toContain('Writer');
    } finally {
      ui.cleanupListener();
    }
  });

  test('while Station updates its Agents, both boxes say what they look at and start nothing, until the default is back', async () => {
    state.config = { newChatDefault: { agent: 'claude', reason: 'chosen' } };
    state.agents = [updating, MUSE];
    const ui = renderBoth();
    try {
      const boxes = () => [screen.getByTestId('home'), ui.dock()];
      const form = () => ui.home().getByRole('form', { name: 'Start work' });
      const field = within(form()).getByRole('textbox', {
        name: 'What would you like done?',
      });
      fireEvent.change(field, { target: { value: 'Tidy the notes' } });
      for (const box of boxes()) {
        expect(looking(box)).toBeTruthy();
        expect(box.textContent).not.toContain('Muse Code');
        expect(
          within(box).queryByRole('region', { name: 'Set up an engine' }),
        ).toBeNull();
      }
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(ui.starts).toHaveLength(0);

      state.agents = [CLAUDE, MUSE];
      ui.rerender();
      for (const box of boxes()) {
        expect(looking(box)).toBeNull();
        expect(agentChip(box).textContent).toContain('Claude');
      }
      // Enter counted: it goes now, once, to the one it was pressed for.
      await waitFor(() => expect(ui.starts).toHaveLength(1));
      expect(ui.starts[0].detail.selection.agentSlug).toBe('claude');
      expect(ui.dockSelect).not.toHaveBeenCalled();
    } finally {
      ui.cleanupListener();
    }
  });

  test('an Agent that is ready can still be picked while the saved default is on its way, stays picked, and is never taken by itself', async () => {
    state.config = { newChatDefault: { agent: 'claude', reason: 'chosen' } };
    state.agents = [updating, CODEX];
    const ui = renderBoth();
    for (const box of [screen.getByTestId('home'), ui.dock()]) {
      expect(looking(box)).toBeNull();
      expect(agentChip(box).textContent).toContain('Claude');
      expect(box.textContent).not.toContain('Codex');
    }

    fireEvent.click(agentChip(ui.dock()));
    const search = await screen.findByRole('textbox', {
      name: 'Search agents',
    });
    fireEvent.change(search, { target: { value: 'claude' } });
    expect(looking(ui.dock())).toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        'button[data-agent-slug="codex"]',
      )!,
    );
    const boxes = () => [screen.getByTestId('home'), ui.dock()];
    for (const box of boxes())
      expect(agentChip(box).textContent).toContain('Codex');

    // The default is back: the person's pick stays.
    state.agents = [CLAUDE, CODEX];
    ui.rerender();
    for (const box of boxes())
      expect(agentChip(box).textContent).toContain('Codex');
    ui.cleanupListener();
  });

  test('a start that would use the saved default by itself opens the draft instead, with the message kept', async () => {
    state.config = { newChatDefault: { agent: 'muse', reason: 'chosen' } };
    state.agents = [CLAUDE, MUSE];
    const ui = renderBoth(undefined, { only: 'dock', automatic: true });
    const field = await within(ui.dock()).findByRole<HTMLTextAreaElement>(
      'textbox',
      {
        name: 'What would you like done?',
      },
    );
    expect(field.value).toBe('Keep this message');
    expect(agentChip(ui.dock()).textContent).toContain('Muse Code');
    expect(ui.dockSelect).not.toHaveBeenCalled();
  });

  test('a stale default that Station recorded by itself is passed over: nothing is missing, and Start still prepares one', async () => {
    // #5401: it names an Agent this Station no longer has, and nothing can
    // start. It must read as "nothing chosen", as with no record at all, not
    // as a missing Agent that blocks Start.
    state.config = {
      newChatDefault: { agent: 'deleted-agent', reason: 'first-signed-in' },
    };
    state.agents = [MUSE];
    const { home, starts, cleanupListener } = renderBoth();
    try {
      const form = home().getByRole('form', { name: 'Start work' });
      fireEvent.change(
        within(form).getByRole('textbox', {
          name: 'What would you like done?',
        }),
        { target: { value: 'Tidy the notes' } },
      );
      expect(home().queryByText(missing)).toBeNull();
      const start = within(form).getByRole('button', { name: 'Start' });
      await waitFor(() => expect(start.hasAttribute('disabled')).toBe(false));
      fireEvent.click(start);
      await waitFor(() => expect(starts).toHaveLength(1));
    } finally {
      cleanupListener();
    }
  }, 30_000);

  test('when nothing can start, setup is one compact card with the reason folded away', async () => {
    state.agents = [MUSE];
    const { dock } = renderBoth();
    const card = await within(dock()).findByRole(
      'region',
      { name: 'Set up an engine' },
      { timeout: 15_000 },
    );
    expect(within(card).getByText('Not set up')).toBeTruthy();
    const reason = within(card).getByText(/no authored Agent definition/);
    expect(reason.closest('details')?.open).toBe(false);
    expect(
      within(card).getByRole('button', { name: 'Set up an engine' }),
    ).toBeTruthy();
  }, 30_000);

  test.each(['home', 'dock'] as const)(
    'setup guidance that fails in the %s offers Retry, which brings it back',
    async (surface) => {
      const report = vi.spyOn(console, 'error').mockImplementation(() => {});
      state.setupFails = true;
      try {
        state.agents = [
          surface === 'dock'
            ? MUSE
            : {
                ...CLAUDE,
                available: false,
                unavailableReason: 'Connect a Model',
                unavailableFix: { kind: 'model-connection' },
              },
        ];
        renderBoth(undefined, { only: surface });
        if (surface === 'home') {
          fireEvent.click(agentChip(document.body));
          await screen.findAllByRole('button', { name: /Claude/ });
          fireEvent.click(
            document.querySelector<HTMLButtonElement>(
              'button[data-agent-slug="claude"]',
            )!,
          );
        }
        expect(
          await screen.findByText(
            "Couldn't open the setup options.",
            {},
            { timeout: 15_000 },
          ),
        ).toBeTruthy();
        expect(screen.queryByText(/Trying again/)).toBeNull();
        state.setupFails = false;
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(
          await screen.findByRole('button', {
            name: surface === 'dock' ? 'Set up an engine' : /^Connect Claude/,
          }),
        ).toBeTruthy();
        expect(
          screen.queryByText("Couldn't open the setup options."),
        ).toBeNull();
      } finally {
        state.setupFails = false;
        report.mockRestore();
      }
    },
    30_000,
  );
});

describe('a Project’s new-chat defaults preselect the composer', () => {
  const CLAUDE_APP = {
    ...CLAUDE,
    engineConnectionType: 'claude',
    execution: { agentConnectionId: 'claude' },
  };
  const claudeConnection = (models?: Array<{ id: string; name: string }>) => ({
    id: 'claude',
    name: 'Claude',
    type: 'claude',
    kind: 'agent',
    config: {},
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    ...(models
      ? {
          runtimeCatalog: {
            source: 'live',
            models: models.map((model) => ({ ...model, originalId: model.id })),
            builtInModels: [],
          },
        }
      : {}),
  });
  const lastUsed = (selection: 'fixed' | 'last-used', modelId: string) => ({
    version: 'station.project-chat-defaults/v1',
    projectSlug: 'station',
    model: {
      selection,
      lastUsed: [
        { agentSlug: 'claude', modelId, startedAt: '2026-10-20T10:00:00Z' },
      ],
    },
    approvalMode: {
      selection,
      lastUsed: { approvalMode: 'auto', startedAt: '2026-10-20T10:00:00Z' },
      resolved:
        selection === 'last-used'
          ? { approvalMode: 'auto', source: 'last-used' }
          : { source: 'none' },
    },
  });
  const startInDock = (dock: HTMLElement) => {
    fireEvent.change(
      within(formOf(dock)).getByRole('textbox', {
        name: 'What would you like done?',
      }),
      { target: { value: 'Pick up where I left off' } },
    );
    fireEvent.click(
      within(formOf(dock)).getByRole('button', { name: 'Start' }),
    );
  };

  beforeEach(() => {
    state.agents = [CLAUDE_APP];
    deviceSettingsStore.set('chatDockProjectSlug', 'station');
  });

  const worktreeReason =
    'This Project’s current branch has no commit yet. Make a first commit to start in a separate copy.';

  test.each([
    ['home', 'window focus'],
    ['dock', 'polling'],
  ] as const)(
    'a mounted %s composer updates Start after a first commit via %s',
    async (surface, trigger) => {
      rememberProject('station');
      state.agentConnections = [claudeConnection()];
      state.liveChatDefaults = true;
      let worktreeBase = 'no-commits';
      const fetchDefaults = vi.fn(async (url: string) => {
        expect(url).toBe(
          `${state.requestScope.apiBase}/api/projects/station/chat-defaults`,
        );
        return Response.json({
          success: true,
          data: { ...lastUsed('fixed', 'fixture-model'), worktreeBase },
        });
      });
      sdk.setClientCredentialResolver(() => ({
        origin: state.requestScope.apiBase,
        requestAuthority: state.requestScope,
      }));
      vi.stubGlobal('fetch', fetchDefaults);
      const visibility = vi
        .spyOn(document, 'visibilityState', 'get')
        .mockReturnValue('visible');
      try {
        const ui = renderBoth(undefined, { only: surface });
        const composer = surface === 'home' ? ui.home() : within(ui.dock());
        const field = await composer.findByRole('textbox', {
          name: 'What would you like done?',
        });
        fireEvent.change(field, { target: { value: 'Keep this message' } });
        const button = composer.getByRole<HTMLButtonElement>('button', {
          name: 'Start',
        });
        await composer.findByText(/Make a first commit/);
        expect(button.disabled).toBe(true);
        expect(fetchDefaults).toHaveBeenCalledTimes(1);

        worktreeBase = 'commit';
        if (trigger === 'window focus') {
          fireEvent.focus(window);
        }
        await waitFor(() => expect(button.disabled).toBe(false), {
          timeout: surface === 'home' ? 700 : 4_000,
        });
        expect(composer.getByRole('button', { name: 'Start' })).toBe(button);
        expect(composer.queryByText(worktreeReason)).toBeNull();
        expect(fetchDefaults).toHaveBeenCalledTimes(2);
        if (trigger === 'window focus') {
          fireEvent.focus(window);
        } else {
          await act(() => new Promise((done) => setTimeout(done, 2_100)));
        }
        expect(fetchDefaults).toHaveBeenCalledTimes(2);
      } finally {
        cleanup();
        visibility.mockRestore();
        sdk.setClientCredentialResolver(undefined);
        vi.unstubAllGlobals();
      }
    },
    7_000,
  );

  test.each(['another Station', 'hidden Home', 'collapsed dock'] as const)(
    'a blocked Project read does not refresh from %s',
    async (surface) => {
      rememberProject('station');
      state.agentConnections = [claudeConnection()];
      state.liveChatDefaults = true;
      if (surface === 'another Station') {
        state.projects = [
          { ...STATION, defaultEnvironment: { kind: 'saved', id: 'other' } },
        ];
      } else if (surface === 'hidden Home') {
        state.dockOpen = true;
        state.activeChat = 'existing';
      }
      const fetchDefaults = vi.fn(async () =>
        Response.json({
          success: true,
          data: {
            ...lastUsed('fixed', 'fixture-model'),
            worktreeBase: 'no-commits',
          },
        }),
      );
      sdk.setClientCredentialResolver(() => ({
        origin: state.requestScope.apiBase,
        requestAuthority: state.requestScope,
      }));
      vi.stubGlobal('fetch', fetchDefaults);
      const visibility = vi
        .spyOn(document, 'visibilityState', 'get')
        .mockReturnValue('visible');
      try {
        renderBoth(undefined, {
          only: surface === 'collapsed dock' ? 'dock' : 'home',
          dockActive: false,
        });
        await waitFor(() => expect(fetchDefaults).toHaveBeenCalledTimes(1));
        await act(() => new Promise((done) => setTimeout(done, 50)));
        fireEvent.focus(window);
        await act(() => new Promise((done) => setTimeout(done, 2_100)));
        expect(fetchDefaults).toHaveBeenCalledTimes(1);
      } finally {
        cleanup();
        visibility.mockRestore();
        sdk.setClientCredentialResolver(undefined);
        vi.unstubAllGlobals();
      }
    },
  );

  test('an automatic dock start with no commit leaves the message in an open draft', async () => {
    rememberProject('station');
    state.agentConnections = [claudeConnection()];
    state.chatDefaults = {
      station: {
        ...lastUsed('fixed', 'fixture-model'),
        worktreeBase: 'no-commits',
      },
    };
    const ui = renderBoth(undefined, { only: 'dock', automatic: true });
    const composer = within(ui.dock());
    const field = await composer.findByRole<HTMLTextAreaElement>('textbox', {
      name: 'What would you like done?',
    });
    expect(field.value).toBe('Keep this message');
    expect(
      composer.getByRole<HTMLButtonElement>('button', { name: 'Start' })
        .disabled,
    ).toBe(true);
    expect(ui.dockSelect).not.toHaveBeenCalled();
  });

  test.each([
    ['no-commits', worktreeReason],
    [
      'jj',
      'Separate copies don’t work with jj yet. Choose “Work in the folder” in the Project’s settings.',
    ],
  ])(
    'a worktree Project with %s disables Start in Home and the dock and blocks Enter',
    async (worktreeBase, reason) => {
      rememberProject('station');
      state.agentConnections = [claudeConnection()];
      state.chatDefaults = {
        station: {
          ...lastUsed('fixed', 'fixture-model'),
          worktreeBase,
        },
      };
      const ui = renderBoth();
      for (const composer of [ui.home(), within(ui.dock())]) {
        const field = await composer.findByRole('textbox', {
          name: 'What would you like done?',
        });
        fireEvent.change(field, { target: { value: 'Read the project' } });
        const button = composer.getByRole<HTMLButtonElement>('button', {
          name: 'Start',
        });
        expect(button.disabled).toBe(true);
        expect(composer.getByText(reason).getAttribute('role')).toBe('status');
        expect(
          composer.getByRole('button', {
            name: 'Start',
            description: reason,
          }),
        ).toBe(button);
        expect(
          composer.getByRole('group', { name: 'Chat setup' }),
        ).toBeTruthy();
        fireEvent.click(button);
        expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
      }
      expect(ui.starts).toHaveLength(0);
      expect(ui.dockSelect).not.toHaveBeenCalled();
    },
  );

  test.each(['commit', 'unchecked', undefined])(
    'a worktree base of %s keeps the existing Start behavior',
    async (worktreeBase) => {
      rememberProject('station');
      state.agentConnections = [claudeConnection()];
      state.chatDefaults = {
        station: { ...lastUsed('fixed', 'fixture-model'), worktreeBase },
      };
      const ui = renderBoth();
      const field = await ui.home().findByRole('textbox', {
        name: 'What would you like done?',
      });
      fireEvent.change(field, { target: { value: 'Read the project' } });
      fireEvent.keyDown(field, { key: 'Enter' });
      startInDock(ui.dock());
      expect(ui.starts).toHaveLength(1);
      expect(ui.dockSelect).toHaveBeenCalledTimes(1);
    },
  );

  test('last-used opens on the model and approval mode the last chat here started with', async () => {
    state.agentConnections = [claudeConnection()];
    state.chatDefaults = { station: lastUsed('last-used', 'sonnet') };
    const ui = renderBoth();
    const dock = ui.dock();
    const model = await within(setupOf(dock)).findByRole('button', {
      name: 'Agent & model: Claude, Sonnet',
    });
    expect(model.getAttribute('title')).toBe(
      'The model your last chat in this project started with.',
    );
    // The Project layer replaces the account default (Full access here).
    expect(within(setupOf(dock)).getByText('Auto')).toBeTruthy();
    startInDock(dock);
    expect(ui.dockSelect).toHaveBeenCalledTimes(1);
    expect(ui.dockSelect.mock.calls[0][1]).toBe('station');
    expect(ui.dockSelect.mock.calls[0][4]).toBe('sonnet');
    expect(ui.dockSelect.mock.calls[0][5]).toBe('project last used');
    ui.cleanupListener();
  });

  test('fixed ignores the history and keeps the existing defaults', async () => {
    state.agentConnections = [claudeConnection()];
    state.chatDefaults = { station: lastUsed('fixed', 'sonnet') };
    const ui = renderBoth();
    const dock = ui.dock();
    const model = await within(setupOf(dock)).findByRole('button', {
      name: 'Agent & model: Claude, Opus',
    });
    expect(model.getAttribute('title')).toBeNull();
    expect(within(setupOf(dock)).getByText('Full access')).toBeTruthy();
    startInDock(dock);
    expect(ui.dockSelect.mock.calls[0][4]).toBe('opus');
    ui.cleanupListener();
  });

  test('a Station with no Project layer here keeps the personal default; an unread answer says set at start', async () => {
    state.agentConnections = [claudeConnection()];
    // `null`: the route answered 404/501 (no Project layer applies).
    state.chatDefaults = { station: null };
    const ui = renderBoth();
    expect(
      await within(setupOf(ui.dock())).findByText('Full access'),
    ).toBeTruthy();
    ui.cleanupListener();
    cleanup();
    // No answer at all (loading or failed): never a guessed mode.
    state.chatDefaults = {};
    const unread = renderBoth();
    expect(
      await within(setupOf(unread.dock())).findByText('Set at start'),
    ).toBeTruthy();
    unread.cleanupListener();
  });

  test('a last-used model no longer offered falls back and says so', async () => {
    state.agentConnections = [
      claudeConnection([
        { id: 'opus', name: 'Opus' },
        { id: 'sonnet', name: 'Sonnet' },
      ]),
    ];
    state.chatDefaults = { station: lastUsed('last-used', 'claude-opus-4-1') };
    const ui = renderBoth();
    const dock = ui.dock();
    const model = await within(setupOf(dock)).findByRole('button', {
      name: 'Agent & model: Claude, Opus',
    });
    expect(model.getAttribute('title')).toBe(
      'Your last model in this project (Claude Opus 4.1) is no longer offered, so this chat starts on the Agent default model.',
    );
    startInDock(dock);
    expect(ui.dockSelect.mock.calls[0][4]).toBe('opus');
    ui.cleanupListener();
  });
});

describe('a first job for somebody new', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const newcomer = {
    workItems: [],
    unreadPending: false,
  } as unknown as Newcomer;
  const mine = [
    { id: 'mine', kind: 'orchestration' },
  ] as unknown as Newcomer['workItems'];
  const home = (extra: Partial<Newcomer> = {}) => (
    <AuthorityPersistenceContext.Provider
      value={{ status: 'verified', namespace: 'ns-1', observation: null }}
    >
      <div data-testid="home">
        <HomeStartComposer compact newcomer={{ ...newcomer, ...extra }} />
      </div>
    </AuthorityPersistenceContext.Provider>
  );
  const field = () =>
    screen.getByRole('textbox', {
      name: 'What would you like done?',
    }) as HTMLTextAreaElement;
  const job = (text: string) =>
    screen.findByRole(
      'button',
      { name: `Use suggestion: ${text}` },
      { timeout: 15_000 },
    );
  const noJob = () =>
    expect(
      screen.queryByRole('button', { name: /^Use suggestion/ }),
    ).toBeNull();
  /** The agent has been looked for, so Start answers to the message. */
  const settled = async () => {
    fireEvent.change(field(), { target: { value: 'A' } });
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.change(field(), { target: { value: '' } });
  };

  test('at rest the box says in the Agent’s place that it cannot start, and leads to the sentence', async () => {
    state.config = { newChatDefault: { agent: 'muse', reason: 'chosen' } };
    state.agents = [CLAUDE, MUSE];
    render(home());
    const form = screen.getByRole('form', { name: 'Start work' });
    const words = { name: "Muse Code isn't available" };
    fireEvent.click(await screen.findByRole('button', words));
    expect(form.hasAttribute('data-open')).toBe(true);
    expect(
      screen.getByText("Muse Code isn't available right now."),
    ).toBeTruthy();
    // The Agent has its place back, and a phone gets no keyboard for this.
    expect(screen.queryByRole('button', words)).toBeNull();
    expect(form.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.tagName).toBe('BUTTON');
    noJob();
  });

  test('fills the box, leaves the cursor at the end and starts nothing', async () => {
    const started = vi.fn();
    window.addEventListener('station:open-new-chat', started);
    render(home());
    const text = 'Plan a small app for this weekend';
    fireEvent.click(await job(text));
    expect(field().value).toBe(text);
    expect(document.activeElement).toBe(field());
    expect(field().selectionStart).toBe(text.length);
    expect(started).not.toHaveBeenCalled();
    noJob();
    // Right takes it only from an empty box, and Tab never does.
    fireEvent.change(field(), { target: { value: '' } });
    await job(text);
    fireEvent.keyDown(field(), { key: 'Tab' });
    expect(field().value).toBe('');
    fireEvent.keyDown(field(), { key: 'ArrowRight' });
    expect(field().value).toBe(text);
    fireEvent.change(field(), { target: { value: 'My own' } });
    fireEvent.keyDown(field(), { key: 'ArrowRight' });
    expect(field().value).toBe('My own');
    window.removeEventListener('station:open-new-chat', started);
  });

  test('fits the Project whose folder the chat runs in', async () => {
    render(home());
    await job('Plan a small app for this weekend');
    await pickProject(screen.getByTestId('home'), 'station');
    await job('Explain what this project does');
  });

  test('is gone with the first chat of their own', async () => {
    const { rerender } = render(home({ unreadPending: true }));
    await settled();
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    // Whether there is one is not known yet.
    noJob();
    const task = { id: 'task', kind: 'task' } as Newcomer['workItems'][number];
    const nightly = { ...mine[0], id: 'nightly' };
    rerender(
      home({
        workItems: [task, nightly],
        workFacts: new Map([['nightly', { startedByAutomation: true }]]),
      }),
    );
    // Neither a Task nor an automation's chat is one.
    await job('Plan a small app for this weekend');
    rerender(home({ workItems: mine }));
    noJob();
    // An older one is only in the inventory.
    rerender(home());
    await job('Plan a small app for this weekend');
    state.inventory = [{ id: 'long ago' }];
    rerender(home());
    noJob();
  });

  test('says nothing while no agent can start', async () => {
    state.agents = [];
    render(home());
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    noJob();
  });
});

describe('Home and the dock start the same way', () => {
  test('editing a nonempty Home message does not repeat setup selection', async () => {
    const selection = vi.spyOn(selectionHooks, 'useStartSelection');
    try {
      render(<HomeStartComposer />);
      const startButton = () =>
        screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement;
      const input = screen.getByRole('textbox', {
        name: 'What would you like done?',
      }) as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: 'A' } });
      await waitFor(() => expect(startButton().disabled).toBe(false));
      expect(selection).toHaveBeenCalled();
      selection.mockClear();
      for (const letter of ' draft!!') {
        fireEvent.change(input, { target: { value: input.value + letter } });
      }
      expect(input.value).toBe('A draft!!');
      const repeated = selection.mock.calls.length;
      fireEvent.change(input, { target: { value: '' } });
      expect(startButton().disabled).toBe(true);
      expect(selection.mock.calls.length).toBeGreaterThan(repeated);
      expect(repeated).toBe(0);
    } finally {
      selection.mockRestore();
    }
  });

  test('startup permissions show the saved account default and name its source before Start', async () => {
    state.agents = [
      {
        ...CLAUDE,
        engineConnectionType: 'claude',
        execution: { agentConnectionId: 'claude' },
      },
    ];
    state.agentConnections = [
      {
        id: 'claude',
        name: 'Claude',
        type: 'claude',
        kind: 'agent',
        config: {},
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
      },
    ];
    const ui = renderBoth();
    expect(
      await within(setupOf(screen.getByTestId('home'))).findByText(
        'Full access',
      ),
    ).toBeTruthy();
    expect(
      await within(setupOf(ui.dock())).findByText('Full access'),
    ).toBeTruthy();
  });

  test('Home and the dock show the account-wide default for a Station-handled ACP engine', async () => {
    state.approvalDefault = 'ask';
    state.agents = [
      {
        ...CLAUDE,
        engineConnectionType: 'acp',
        execution: { agentConnectionId: 'custom-acp' },
      },
    ];
    state.agentConnections = [
      {
        id: 'custom-acp',
        name: 'Custom ACP',
        type: 'acp',
        kind: 'agent',
        config: {},
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
      },
    ];
    state.acpConnections = [
      {
        id: 'custom-acp',
        command: 'kiro-cli',
        stationApprovalRequests: true,
      },
    ];
    const ui = renderBoth();
    for (const root of [screen.getByTestId('home'), ui.dock()]) {
      const permissions = await within(setupOf(root)).findByRole('button', {
        name: /^Permissions: Ask.*account default/,
      });
      expect(permissions).toBeTruthy();
    }
    ui.cleanupListener();
  });

  test('the Permissions chip picks this start’s mode, and the start carries it', async () => {
    state.agents = [
      {
        ...CLAUDE,
        engineConnectionType: 'claude',
        execution: { agentConnectionId: 'claude' },
      },
    ];
    state.agentConnections = [
      {
        id: 'claude',
        name: 'Claude',
        type: 'claude',
        kind: 'agent',
        config: {},
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
      },
    ];
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    const typeAndStart = async (root: HTMLElement) => {
      fireEvent.change(
        within(formOf(root)).getByRole('textbox', {
          name: 'What would you like done?',
        }),
        { target: { value: 'Go' } },
      );
      await waitFor(() =>
        expect(
          within(formOf(root)).getByRole('button', { name: 'Start' }),
        ).not.toHaveProperty('disabled', true),
      );
      fireEvent.click(
        within(formOf(root)).getByRole('button', { name: 'Start' }),
      );
    };

    // Home: Ask, chosen in the picker, is what the start sends.
    fireEvent.click(
      await within(setupOf(home)).findByRole('button', {
        name: /^Permissions: Full access/,
      }),
    );
    fireEvent.click(await screen.findByRole('radio', { name: /^Ask first/ }));
    expect(
      await within(setupOf(home)).findByRole('button', {
        name: /^Permissions: Ask first\. Chosen for this chat/,
      }),
    ).toBeTruthy();
    await typeAndStart(home);
    expect(ui.starts.at(-1)!.detail.selection).toMatchObject({
      agentSlug: 'claude',
      approvalMode: 'ask',
    });

    // Default delegates to engine settings and explains the unknown startup mode.
    fireEvent.click(
      within(setupOf(home)).getByRole('button', { name: /^Permissions: Ask/ }),
    );
    fireEvent.click(await screen.findByRole('radio', { name: /^Default/ }));
    const engineDefault = await within(setupOf(home)).findByRole('button', {
      name: /^Permissions: Default/,
    });
    expect(within(engineDefault).getByText('Permissions')).toBeTruthy();
    expect(within(engineDefault).getByText('Default')).toBeTruthy();
    fireEvent.click(engineDefault);
    expect(
      await screen.findByText(
        'Uses the engine’s saved permissions; confirmed after startup.',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close mode picker' }));

    // The dock: full access takes its confirmation, then reaches onSelect.
    fireEvent.click(
      within(setupOf(ui.dock())).getByRole('button', {
        name: /^Permissions: /,
      }),
    );
    fireEvent.click(await screen.findByRole('radio', { name: /^Auto/ }));
    fireEvent.click(
      within(setupOf(ui.dock())).getByRole('button', {
        name: /^Permissions: Auto/,
      }),
    );
    fireEvent.click(await screen.findByRole('radio', { name: /^Full access/ }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Enable full access' }),
    );
    await typeAndStart(ui.dock());
    await waitFor(() => expect(ui.dockSelect).toHaveBeenCalled());
    expect(ui.dockSelect.mock.calls.at(-1)![18]).toBe('never');
    ui.cleanupListener();
  }, 30_000);

  test('a Project page fixes its start context independently of the ambient dock', () => {
    const ui = renderBoth('station');
    const home = screen.getByTestId('home');
    expect((projectChip(home) as HTMLButtonElement).disabled).toBe(true);
    expect(projectChip(home).textContent).toContain('Station');
    expect(projectChip(ui.dock()).getAttribute('aria-label')).toBe(
      'Project: No project',
    );
    expect(
      within(setupOf(home)).getByRole('button', {
        name: 'Agent & model: Claude, Opus',
      }),
    ).toBeTruthy();
    fireEvent.change(
      within(formOf(home)).getByRole('textbox', {
        name: 'What would you like done?',
      }),
      {
        target: { value: 'Work in this Project' },
      },
    );
    fireEvent.click(
      within(formOf(home)).getByRole('button', { name: 'Start' }),
    );
    expect(ui.starts.at(-1)?.detail.selection).toMatchObject({
      context: 'station',
      agentSlug: 'claude',
    });
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBeNull();
    ui.cleanupListener();
  });

  test('a missing fixed Project refuses a start instead of switching to No workspace', () => {
    const ui = renderBoth('missing-project');
    const form = formOf(screen.getByTestId('home'));
    fireEvent.change(
      within(form).getByRole('textbox', { name: 'What would you like done?' }),
      {
        target: { value: 'Keep this Project' },
      },
    );
    expect(
      (within(form).getByRole('button', { name: 'Start' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.submit(form);
    expect(ui.starts).toHaveLength(0);
    expect(
      projectChip(screen.getByTestId('home')).getAttribute('aria-label'),
    ).toBe('Project: missing-project');
    ui.cleanupListener();
  });

  test.each(['home', 'dock'] as const)(
    'on %s, tapping Runs on opens the Station choice with another Station to run on',
    async (surface) => {
      state.featurePreviews.push({
        id: 'station-fleet-dashboard',
        enabled: true,
      });
      state.peers = [
        {
          environmentId: 'env-attic-media',
          apiBase: 'https://attic-media.example.ts.net',
          label: 'attic-media',
          scope: 'orchestration:read orchestration:operate',
        },
      ];
      const ui = renderBoth();
      const root = surface === 'home' ? screen.getByTestId('home') : ui.dock();
      fireEvent.change(
        within(formOf(root)).getByRole('textbox', {
          name: 'What would you like done?',
        }),
        { target: { value: 'Keep my draft' } },
      );
      fireEvent.click(
        await within(formOf(root)).findByRole('button', {
          name: 'Runs on this Station. Choose where this work runs',
        }),
      );
      const menu = await screen.findByRole('dialog', {
        name: 'Where this work runs',
      });
      expect(
        within(menu).getByRole('button', { name: /attic-media/ }),
      ).toBeTruthy();
      const manage = within(menu).getByRole('button', { name: 'Manage fleet' });
      if (surface === 'home') {
        fireEvent.click(manage);
        expect(ui.starts.at(-1)?.detail).toMatchObject({
          initialPrompt: 'Keep my draft',
          handoff: { kind: 'fleet' },
        });
        expect(ui.starts.at(-1)?.detail.startWithDefault).not.toBe(true);
      }
      ui.cleanupListener();
    },
  );

  test('both render the shared composer and open on the same selection', () => {
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    const dock = ui.dock();
    for (const root of [home, dock]) {
      expect(formOf(root).classList.contains('start-composer')).toBe(true);
      expect(
        within(formOf(root)).getByRole('button', { name: 'Start' }),
      ).toBeTruthy();
    }
    expect(agentChip(home).getAttribute('aria-label')).toBe(
      agentChip(dock).getAttribute('aria-label'),
    );
    expect(agentChip(home).getAttribute('aria-label')).toBe(
      'Agent: Claude · Opus',
    );
    expect(projectChip(home).getAttribute('aria-label')).toBe(
      projectChip(dock).getAttribute('aria-label'),
    );
    ui.cleanupListener();
  });

  test('with the dock bound to a project Home still starts in No project', async () => {
    // Opening a project rebinds the dock silently; the chip on Home says No
    // project, and so does the chat Start sends.
    deviceSettingsStore.set('chatDockProjectSlug', 'station');
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    const dock = ui.dock();
    expect(projectChip(home).getAttribute('aria-label')).toBe(
      'Project: No project',
    );
    expect(projectChip(dock).getAttribute('aria-label')).toBe(
      'Project: Station',
    );
    fireEvent.change(
      within(formOf(home)).getByRole('textbox', {
        name: 'What would you like done?',
      }),
      { target: { value: 'Hello' } },
    );
    const start = within(formOf(home)).getByRole('button', { name: 'Start' });
    await waitFor(() =>
      expect((start as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(start);
    expect(ui.starts.at(-1)?.detail.selection).toMatchObject({
      context: '__global__',
    });
    expect(ui.starts.at(-1)?.detail.selection.context).not.toBe('station');
    // Starting did not rewrite what the dock remembers.
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('station');
    ui.cleanupListener();
  });

  test('an Agent chosen in the dock is remembered and is what Home starts next', async () => {
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    const dock = ui.dock();
    fireEvent.click(agentChip(dock));
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose agent' },
      { timeout: 15_000 },
    );
    fireEvent.click(
      menu.querySelector<HTMLButtonElement>('button[data-agent-slug="codex"]')!,
    );
    // Home re-derives from the remembered choice while it stays mounted.
    await waitFor(() =>
      expect(agentChip(home).getAttribute('aria-label')).toBe(
        'Agent: Codex · GPT 5.4',
      ),
    );
    fireEvent.change(
      within(formOf(home)).getByRole('textbox', {
        name: 'What would you like done?',
      }),
      { target: { value: 'Ship it' } },
    );
    fireEvent.click(
      within(formOf(home)).getByRole('button', { name: 'Start' }),
    );
    const start = ui.starts.at(-1)!;
    expect(start.detail.startWithDefault).toBe(true);
    expect(start.detail.selection).toMatchObject({
      context: '__global__',
      agentSlug: 'codex',
    });
    expect(ui.dockSelect).not.toHaveBeenCalled();
    ui.cleanupListener();
  });

  test('an Agent chosen on Home is remembered and is what the dock starts next', async () => {
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    fireEvent.click(agentChip(home));
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose agent' },
      { timeout: 15_000 },
    );
    fireEvent.click(
      menu.querySelector<HTMLButtonElement>('button[data-agent-slug="codex"]')!,
    );
    await waitFor(() =>
      expect(agentChip(ui.dock()).getAttribute('aria-label')).toBe(
        'Agent: Codex · GPT 5.4',
      ),
    );
    const dock = ui.dock();
    fireEvent.change(
      within(formOf(dock)).getByRole('textbox', {
        name: 'What would you like done?',
      }),
      { target: { value: 'Ship it' } },
    );
    fireEvent.click(
      within(formOf(dock)).getByRole('button', { name: 'Start' }),
    );
    expect(ui.dockSelect).toHaveBeenCalledTimes(1);
    expect(ui.dockSelect.mock.calls[0][0].slug).toBe('codex');
    ui.cleanupListener();
  });

  test('while the Station is away Start keeps the message, and asks who should do it once it answers', async () => {
    state.config = {};
    const ui = renderBoth(undefined, { only: 'home' });
    const home = screen.getByTestId('home');
    act(() => publishStationReachability(false, vi.fn()));
    try {
      const field = within(formOf(home)).getByRole<HTMLTextAreaElement>(
        'textbox',
        { name: 'What would you like done?' },
      );
      fireEvent.change(field, { target: { value: 'Ship it' } });
      fireEvent.click(
        within(formOf(home)).getByRole('button', { name: 'Start' }),
      );
      expect(
        await screen.findByText('Starts when Station is ready'),
      ).toBeTruthy();
      expect(screen.queryByRole('dialog', { name: 'Choose agent' })).toBeNull();
      act(() => publishStationReachability(true));
      const menu = await screen.findByRole(
        'dialog',
        { name: 'Choose agent' },
        { timeout: 15_000 },
      );
      expect(within(menu).getByText('Who should do this?')).toBeTruthy();
      expect(ui.starts).toHaveLength(0);
      expect(field.value).toBe('Ship it');
    } finally {
      act(() => publishStationReachability(true));
      ui.cleanupListener();
    }
  });

  test('with several ready and no default, Start asks, keeps the message, and saves the answer once it is in', async () => {
    state.config = {};
    state.recordDefault.mockReset();
    const ui = renderBoth(undefined, { only: 'home' });
    const home = screen.getByTestId('home');
    const field = () =>
      within(formOf(home)).getByRole('textbox', {
        name: 'What would you like done?',
      }) as HTMLTextAreaElement;
    const start = () =>
      within(formOf(home)).getByRole('button', { name: 'Start' });
    fireEvent.change(field(), { target: { value: 'Ship it' } });
    fireEvent.click(start());
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose agent' },
      { timeout: 15_000 },
    );
    expect(ui.starts).toHaveLength(0);
    expect(field().value).toBe('Ship it');
    expect(within(menu).getByText('Who should do this?')).toBeTruthy();
    expect(within(menu).getByText('Your message is kept.')).toBeTruthy();

    fireEvent.click(
      menu.querySelector<HTMLButtonElement>('button[data-agent-slug="codex"]')!,
    );
    fireEvent.click(start());
    expect(ui.starts).toHaveLength(1);
    const { detail } = ui.starts[0]!;
    expect(detail.selection.agentSlug).toBe('codex');
    act(() => detail.onClosed('started'));
    expect(state.recordDefault).not.toHaveBeenCalled();
    act(() => detail.onBoundStart('verified'));
    expect(state.recordDefault).toHaveBeenCalledExactlyOnceWith({
      agent: 'codex',
      reason: 'chosen',
    });
    ui.cleanupListener();
  });

  test('the dock’s draft asks the same and saves its answer by the same rule', async () => {
    state.config = {};
    state.recordDefault.mockReset();
    state.firstSend.mockReset();
    const ui = renderBoth(undefined, { only: 'dock' });
    const start = () =>
      within(formOf(ui.dock())).getByRole('button', { name: 'Start' });
    fireEvent.change(
      within(formOf(ui.dock())).getByRole('textbox', {
        name: 'What would you like done?',
      }),
      { target: { value: 'Ship it' } },
    );
    fireEvent.click(start());
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose agent' },
      { timeout: 15_000 },
    );
    expect(within(menu).getByText('Who should do this?')).toBeTruthy();
    expect(ui.dockSelect).not.toHaveBeenCalled();
    fireEvent.click(
      menu.querySelector<HTMLButtonElement>('button[data-agent-slug="codex"]')!,
    );
    fireEvent.click(start());
    expect(ui.dockSelect).toHaveBeenCalledTimes(1);
    const report = state.firstSend.mock.calls.at(-1)![0];
    act(() => report('refused'));
    expect(state.recordDefault).not.toHaveBeenCalled();
    act(() => report('verified'));
    expect(state.recordDefault).toHaveBeenCalledExactlyOnceWith({
      agent: 'codex',
      reason: 'chosen',
    });
    ui.cleanupListener();
  });

  // Review finding: after a pick on Home, a later pick in the dock must
  // still move Home's chip; the remembered choice is the chip.
  test('a pick on Home does not pin Home against a later pick in the dock', async () => {
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    const pick = async (root: HTMLElement, slug: string) => {
      fireEvent.click(agentChip(root));
      const menu = await screen.findByRole(
        'dialog',
        { name: 'Choose agent' },
        { timeout: 15_000 },
      );
      fireEvent.click(
        menu.querySelector<HTMLButtonElement>(
          `button[data-agent-slug="${slug}"]`,
        )!,
      );
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: 'Choose agent' }),
        ).toBeNull(),
      );
    };
    await pick(home, 'codex');
    await pick(ui.dock(), 'claude');
    await waitFor(() =>
      expect(agentChip(home).getAttribute('aria-label')).toBe(
        'Agent: Claude · Opus',
      ),
    );
    expect(agentChip(ui.dock()).getAttribute('aria-label')).toBe(
      'Agent: Claude · Opus',
    );
    ui.cleanupListener();
  }, 30_000);

  describe('the list of Agents changes while somebody is typing', () => {
    const NEW = { ...CODEX, slug: 'muse', name: 'Muse' } as AgentData;
    /** Home, a message half written, and what Start hands over. */
    const typing = async () => {
      const client = new QueryClient();
      const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const home = () => (
        <AuthorityPersistenceContext.Provider
          value={{ status: 'verified', namespace: 'ns-1', observation: null }}
        >
          <div data-testid="home">
            <HomeStartComposer />
          </div>
        </AuthorityPersistenceContext.Provider>
      );
      const taken: CustomEvent[] = [];
      window.addEventListener('station:open-new-chat', (event) => {
        event.preventDefault();
        taken.push(event as CustomEvent);
      });
      const view = renderView(home(), { wrapper });
      const form = () => within(formOf(screen.getByTestId('home')));
      const field = form().getByRole('textbox', {
        name: 'What would you like done?',
      }) as HTMLTextAreaElement;
      return {
        field,
        taken,
        /** Closed, so that reading it takes the focus from nobody. */
        shown: () =>
          form().getByTestId('run-setup-trigger').getAttribute('aria-label'),
        write: () => {
          field.focus();
          fireEvent.change(field, { target: { value: 'Keep typing' } });
        },
        list: (agents: AgentData[]) => {
          state.agents = agents;
          view.rerender(home());
        },
        start: async () => {
          const button = form().getByRole('button', {
            name: 'Start',
          }) as HTMLButtonElement;
          await waitFor(() => expect(button.disabled).toBe(false));
          fireEvent.click(button);
        },
      };
    };

    test('nothing chosen: the text and the cursor stay, and Start goes to the Agent that is shown', async () => {
      state.config = {};
      state.agents = [CLAUDE];
      const box = await typing();
      expect(box.shown()).toMatch(/^Claude · Opus/);
      box.write();
      box.list([CODEX]);
      await waitFor(() => expect(box.shown()).toMatch(/^Codex · /));
      expect(box.field.isConnected).toBe(true);
      expect(document.activeElement).toBe(box.field);
      expect(box.field.value).toBe('Keep typing');
      await box.start();
      expect(box.taken).toHaveLength(1);
      expect(box.taken[0]?.detail).toMatchObject({
        initialPrompt: 'Keep typing',
        selection: { agentSlug: 'codex' },
      });
    });

    test('an Agent the person chose stays chosen when others come and go', async () => {
      const box = await typing();
      const home = screen.getByTestId('home');
      fireEvent.click(agentChip(home));
      const menu = await screen.findByRole(
        'dialog',
        { name: 'Choose agent' },
        { timeout: 15_000 },
      );
      fireEvent.click(menu.querySelector('button[data-agent-slug="codex"]')!);
      await waitFor(() => expect(box.shown()).toMatch(/^Codex · /));
      box.write();
      // The settled default is still there, first, and a new one joins.
      box.list([CLAUDE, NEW, CODEX]);
      expect(box.shown()).toMatch(/^Codex · /);
      box.list([NEW, CODEX]);
      expect(box.shown()).toMatch(/^Codex · /);
      expect(box.field.value).toBe('Keep typing');
      await box.start();
      expect(box.taken.at(-1)?.detail.selection.agentSlug).toBe('codex');
    });
  });

  test('a Model chosen in the dock is remembered and is what Home names next', async () => {
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    fireEvent.click(agentChip(ui.dock()));
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose agent' },
      { timeout: 15_000 },
    );
    fireEvent.click(within(menu).getByRole('button', { name: /^Model: Opus/ }));
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Choose Sonnet' },
        { timeout: 15_000 },
      ),
    );
    await waitFor(() =>
      expect(agentChip(home).getAttribute('aria-label')).toMatch(
        /^Agent: Claude · [Ss]onnet$/,
      ),
    );
    expect(agentChip(ui.dock()).getAttribute('aria-label')).toMatch(
      /^Agent: Claude · [Ss]onnet$/,
    );
    ui.cleanupListener();
  }, 30_000);

  async function openModelPicker(root: HTMLElement) {
    fireEvent.click(agentChip(root));
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose agent' },
      { timeout: 15_000 },
    );
    // Claude's row's own Model control, whatever Model it names now.
    const row = menu
      .querySelector('button[data-agent-slug="claude"]')!
      .closest<HTMLElement>('.new-chat-modal__agent-row')!;
    fireEvent.click(within(row).getByRole('button', { name: /^Model: / }));
    return screen.findByRole(
      'button',
      { name: 'Choose Sonnet' },
      { timeout: 15_000 },
    );
  }

  // Delta review: a Reset on one surface is a Reset on the other.
  test('a Model Reset in the dock returns both chips to the default', async () => {
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    fireEvent.click(await openModelPicker(home));
    await waitFor(() =>
      expect(agentChip(ui.dock()).getAttribute('aria-label')).toBe(
        'Agent: Claude · Sonnet',
      ),
    );
    await openModelPicker(ui.dock());
    fireEvent.click(screen.getByRole('button', { name: 'Use default' }));
    await waitFor(() =>
      expect(agentChip(home).getAttribute('aria-label')).toBe(
        'Agent: Claude · Opus',
      ),
    );
    expect(agentChip(ui.dock()).getAttribute('aria-label')).toBe(
      'Agent: Claude · Opus',
    );
    ui.cleanupListener();
  }, 30_000);

  // Delta review: a runtime option set on either surface is the option the
  // start sends, from either surface.
  test('a runtime option set in the dock is what Home starts with', async () => {
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    await openModelPicker(ui.dock());
    fireEvent.click(screen.getByRole('button', { name: 'Set effort high' }));
    fireEvent.change(
      within(formOf(home)).getByRole('textbox', {
        name: 'What would you like done?',
      }),
      { target: { value: 'Go' } },
    );
    await waitFor(() =>
      expect(
        within(formOf(home)).getByRole('button', { name: 'Start' }),
      ).not.toHaveProperty('disabled', true),
    );
    fireEvent.click(
      within(formOf(home)).getByRole('button', { name: 'Start' }),
    );
    expect(ui.starts.at(-1)!.detail.selection).toMatchObject({
      agentSlug: 'claude',
      model: { providerOptions: { effort: 'high' } },
    });
    ui.cleanupListener();
  }, 30_000);

  // Delta review: another chat's accepted turn writes the remembered Model;
  // it must not override a Model chosen on a chip in this tab.
  test("another chat's accepted turn does not override a chosen Model", async () => {
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    fireEvent.click(await openModelPicker(ui.dock()));
    await waitFor(() =>
      expect(agentChip(home).getAttribute('aria-label')).toBe(
        'Agent: Claude · Sonnet',
      ),
    );
    act(() =>
      trackLastChosenModel(buildLastChosenModelBindingKey(CLAUDE), 'opus'),
    );
    expect(agentChip(home).getAttribute('aria-label')).toBe(
      'Agent: Claude · Sonnet',
    );
    expect(agentChip(ui.dock()).getAttribute('aria-label')).toBe(
      'Agent: Claude · Sonnet',
    );
    ui.cleanupListener();
  }, 30_000);

  test("Home's project pick stays when the dock is rebound elsewhere", async () => {
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    fireEvent.click(projectChip(home));
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose project' },
      { timeout: 15_000 },
    );
    fireEvent.click(
      menu.querySelector<HTMLButtonElement>('[data-context-value="station"]')!,
    );
    await waitFor(() =>
      expect(projectChip(home).getAttribute('aria-label')).toBe(
        'Project: Station',
      ),
    );
    // Navigating into another project rebinds the dock; the chip the person
    // chose on Home does not move under them.
    act(() => deviceSettingsStore.set('chatDockProjectSlug', null));
    expect(projectChip(home).getAttribute('aria-label')).toBe(
      'Project: Station',
    );
    ui.cleanupListener();
  }, 30_000);

  // Home's pick is Home's own: the dock never follows it, in either
  // direction (a project picked on Home, or No project declining the one
  // the dock remembers).
  test("Home's project pick writes nothing the dock reads", async () => {
    deviceSettingsStore.set('chatDockProjectSlug', 'notes');
    state.projects = [
      STATION,
      { id: 'p2', slug: 'notes', name: 'Notes', workingDirectory: '/w/n' },
    ];
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    await pickProject(home, 'station');
    await waitFor(() =>
      expect(projectChip(home).getAttribute('aria-label')).toBe(
        'Project: Station',
      ),
    );
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('notes');
    await pickProject(home, '__global__');
    await waitFor(() =>
      expect(projectChip(home).getAttribute('aria-label')).toBe(
        'Project: No project',
      ),
    );
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('notes');
    expect(projectChip(ui.dock()).getAttribute('aria-label')).toBe(
      'Project: Notes',
    );
    ui.cleanupListener();
  }, 30_000);

  test("the dock's project chip rebinds the dock, and No workspace clears the binding", async () => {
    const ui = renderBoth();
    const dock = ui.dock();
    await pickProject(dock, 'station');
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('station');
    await waitFor(() =>
      expect(projectChip(dock).getAttribute('aria-label')).toBe(
        'Project: Station',
      ),
    );
    await pickProject(dock, '__global__');
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBeNull();
    // Home did not follow either choice.
    expect(
      projectChip(screen.getByTestId('home')).getAttribute('aria-label'),
    ).toBe('Project: No project');
    ui.cleanupListener();
  }, 30_000);

  // Leaving Home unmounts its composer; navigating into a project rebinds
  // the dock. Neither moves the project the person picked on Home.
  test('a Home pick holds across navigation within the tab', async () => {
    state.projects = [
      STATION,
      { id: 'p2', slug: 'notes', name: 'Notes', workingDirectory: '/w/n' },
    ];
    renderHomeUnder('ns-1');
    await pickProject(screen.getByTestId('home'), 'station');
    await waitFor(() =>
      expect(
        projectChip(screen.getByTestId('home')).getAttribute('aria-label'),
      ).toBe('Project: Station'),
    );
    cleanup();
    act(() => deviceSettingsStore.set('chatDockProjectSlug', 'notes'));
    renderHomeUnder('ns-1');
    expect(
      projectChip(screen.getByTestId('home')).getAttribute('aria-label'),
    ).toBe('Project: Station');
  }, 30_000);

  // Like the Agent choices beside it, a pick belongs to the Station access
  // it was made under: switching Station in the same tab does not carry it.
  test('a Home pick does not carry into another Station access in the same tab', async () => {
    renderHomeUnder('ns-1');
    await pickProject(screen.getByTestId('home'), 'station');
    await waitFor(() =>
      expect(
        projectChip(screen.getByTestId('home')).getAttribute('aria-label'),
      ).toBe('Project: Station'),
    );
    cleanup();
    renderHomeUnder('ns-2');
    expect(
      projectChip(screen.getByTestId('home')).getAttribute('aria-label'),
    ).toBe('Project: No project');
    cleanup();
    renderHomeUnder('ns-1');
    expect(
      projectChip(screen.getByTestId('home')).getAttribute('aria-label'),
    ).toBe('Project: Station');
  }, 30_000);

  // #3350 item 1, on Home: the dock names a project the list has not loaded.
  test('Home holds its chips while the bound project list loads, and Start waits for it', async () => {
    rememberProject('station');
    state.projectsLoading = true;
    const started = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener('station:open-new-chat', started);
    const home = () => (
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'ns-1',
          observation: observed('ns-1'),
        }}
      >
        <HomeStartComposer />
      </AuthorityPersistenceContext.Provider>
    );
    const view = render(home());
    const form = screen.getByRole('form', { name: 'Start work' });
    fireEvent.change(
      within(form).getByRole('textbox', { name: 'What would you like done?' }),
      { target: { value: 'Wait' } },
    );
    expect(within(form).queryByRole('button', { name: /^Agent:/ })).toBeNull();
    expect(
      within(form).getByRole('status', {
        name: 'Checking which project the chat starts in',
      }),
    ).toBeTruthy();
    // The press counts, but nothing starts in a Project nobody has read yet.
    fireEvent.click(within(form).getByRole('button', { name: 'Start' }));
    expect(
      within(form).getByRole('button', { name: 'Starting…' }),
    ).toBeTruthy();
    expect(started).not.toHaveBeenCalled();
    state.projectsLoading = false;
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        {home()}
      </QueryClientProvider>,
    );
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    window.removeEventListener('station:open-new-chat', started);
  });

  test('a setup action on Home hands the draft to the dock with the prompt and choices', async () => {
    state.agents = [
      {
        ...CLAUDE,
        available: false,
        unavailableReason: 'Connect a Model',
        unavailableFix: { kind: 'model-connection' },
      },
    ];
    const starts: CustomEvent[] = [];
    const listener = (event: Event) => {
      event.preventDefault();
      starts.push(event as CustomEvent);
    };
    window.addEventListener('station:open-new-chat', listener);
    render(
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'ns-1',
          observation: observed('ns-1'),
        }}
      >
        <HomeStartComposer />
      </AuthorityPersistenceContext.Provider>,
    );
    const form = screen.getByRole('form', { name: 'Start work' });
    fireEvent.change(
      within(form).getByRole('textbox', { name: 'What would you like done?' }),
      { target: { value: 'Keep this' } },
    );
    // Home offers setup only for an Agent picked from the menu.
    fireEvent.click(agentChip(document.body));
    await screen.findAllByRole('button', { name: /Claude/ });
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        'button[data-agent-slug="claude"]',
      )!,
    );
    // The setup guidance is a lazy chunk; a cold transform can be slow.
    const connect = await screen.findByRole(
      'button',
      { name: /^Connect Claude/ },
      { timeout: 15_000 },
    );
    fireEvent.click(connect);
    const handoff = starts.at(-1)!;
    expect(handoff.detail).toMatchObject({
      initialPrompt: 'Keep this',
      selection: { context: '__global__', agentSlug: 'claude' },
      handoff: { kind: 'repair', agentSlug: 'claude', route: 'models' },
    });
    expect(handoff.detail.startWithDefault).not.toBe(true);
    // Visible: the draft says where it went, and Home no longer holds it.
    expect(
      screen.getByText(/moved to the chat dock/).closest('[role="status"]'),
    ).toBeTruthy();
    expect(
      (
        within(form).getByRole('textbox', {
          name: 'What would you like done?',
        }) as HTMLTextAreaElement
      ).value,
    ).toBe('');
    window.removeEventListener('station:open-new-chat', listener);
  }, 30_000);

  // Second review: a project with no folder is a real start context (the
  // server runs it in the home folder; the seeded `default` project is one).
  // Both surfaces offer it, name it the same, say where it runs, and
  // remember it across remounts.
  test('a project with no folder can be chosen, reads the same on both surfaces, and is remembered', async () => {
    state.projects = [
      STATION,
      { id: 'p2', slug: 'notes', name: 'Notes', workingDirectory: '' },
    ];
    const first = renderBoth();
    fireEvent.click(projectChip(screen.getByTestId('home')));
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose project' },
      { timeout: 15_000 },
    );
    const notes = menu.querySelector<HTMLButtonElement>(
      '[data-context-value="notes"]',
    )!;
    expect(notes.disabled).toBe(false);
    expect(
      notes
        .querySelector('.new-chat-modal__no-cwd-badge')
        ?.getAttribute('title'),
    ).toBe('Runs in your home folder (~)');
    fireEvent.click(notes);
    await waitFor(() =>
      expect(
        projectChip(screen.getByTestId('home')).getAttribute('aria-label'),
      ).toBe('Project: Notes'),
    );
    expect(projectChip(screen.getByTestId('home')).getAttribute('title')).toBe(
      'Runs in your home folder (~)',
    );
    // The dock remembers its own choice (Home's is not written to it).
    await pickProject(first.dock(), 'notes');
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('notes');
    first.cleanupListener();
    cleanup();
    // Remounted: Home keeps its pick for the tab and the dock reads its
    // binding, and both name it the same way.
    const second = renderBoth();
    for (const root of [screen.getByTestId('home'), second.dock()]) {
      expect(projectChip(root).getAttribute('aria-label')).toBe(
        'Project: Notes',
      );
      expect(projectChip(root).getAttribute('title')).toBe(
        'Runs in your home folder (~)',
      );
    }
    second.cleanupListener();
  }, 30_000);

  // Round-3 FI-1: the folderless hint follows the chosen Agent on BOTH
  // surfaces. An ACP engine with no folder of its own runs a folderless
  // project in a private Station-managed workspace, never home.
  test('with an ACP engine and no folder anywhere, both surfaces say a folderless project runs in a private folder', async () => {
    state.agents = [
      {
        slug: 'gemini',
        name: 'Gemini',
        available: true,
        engineConnectionType: 'acp',
        execution: { agentConnectionId: 'gemini-acp' },
      } as unknown as AgentData,
    ];
    // A ready ACP connection with no Working Directory of its own.
    state.agentConnections = [
      {
        id: 'gemini-acp',
        name: 'Gemini',
        type: 'acp',
        kind: 'agent',
        config: {},
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
      },
    ];
    state.projects = [
      STATION,
      { id: 'p2', slug: 'notes', name: 'Notes', workingDirectory: '' },
    ];
    const ui = renderBoth();
    const managed = 'Runs in a private folder Station makes for this chat';
    // Chosen on Home; the choice is shared, so the dock reads it too.
    fireEvent.click(agentChip(screen.getByTestId('home')));
    const agents = await screen.findByRole(
      'dialog',
      { name: 'Choose agent' },
      { timeout: 15_000 },
    );
    fireEvent.click(
      agents.querySelector<HTMLButtonElement>(
        'button[data-agent-slug="gemini"]',
      )!,
    );
    for (const root of [screen.getByTestId('home'), ui.dock()]) {
      await waitFor(() =>
        expect(agentChip(root).getAttribute('aria-label')).toMatch(
          /^Agent: Gemini/,
        ),
      );
      fireEvent.click(projectChip(root));
      const menu = await screen.findByRole(
        'dialog',
        { name: 'Choose project' },
        { timeout: 15_000 },
      );
      const badge = menu
        .querySelector('[data-context-value="notes"]')
        ?.querySelector('.new-chat-modal__no-cwd-badge');
      expect(badge?.textContent).toBe('No folder');
      expect(badge?.getAttribute('title')).toBe(managed);
      fireEvent.keyDown(menu, { key: 'Escape' });
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: 'Choose project' }),
        ).toBeNull(),
      );
    }
    ui.cleanupListener();
  }, 30_000);

  // Review FI-B: an errored project list is not a loaded one. Home must not
  // resolve the dock's bound project to No project and start there.
  test('an errored project list holds Home rather than starting in No project', async () => {
    rememberProject('station');
    state.projectsError = true;
    const taken: CustomEvent[] = [];
    window.addEventListener('station:open-new-chat', (event) => {
      event.preventDefault();
      taken.push(event as CustomEvent);
    });
    render(
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'ns-1',
          observation: observed('ns-1'),
        }}
      >
        <HomeStartComposer />
      </AuthorityPersistenceContext.Provider>,
    );
    const form = screen.getByRole('form', { name: 'Start work' });
    fireEvent.change(
      within(form).getByRole('textbox', { name: 'What would you like done?' }),
      { target: { value: 'Go' } },
    );
    expect(
      within(form).queryByRole('button', {
        name: 'Project: No project',
      }),
    ).toBeNull();
    const startButton = within(form).getByRole('button', {
      name: 'Start',
    }) as HTMLButtonElement;
    // The press waits for the read that failed, and says so.
    fireEvent.click(startButton);
    expect(
      await within(form).findByText('Starts when Station is ready', undefined, {
        timeout: 3_000,
      }),
    ).toBeTruthy();
    expect(taken).toEqual([]);
  });

  // Review HIGH-1/HIGH-2: Home's draft is never lost.
  // Review L5: a folderless project is what both surfaces actually send.
  test('a folderless project is the sent target on both surfaces', async () => {
    state.projects = [
      STATION,
      { id: 'p2', slug: 'notes', name: 'Notes', workingDirectory: '' },
    ];
    rememberProject('notes');
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    await waitFor(() =>
      expect(projectChip(home).getAttribute('aria-label')).toBe(
        'Project: Notes',
      ),
    );
    fireEvent.change(
      within(formOf(home)).getByRole('textbox', {
        name: 'What would you like done?',
      }),
      { target: { value: 'Ship it' } },
    );
    await waitFor(() =>
      expect(
        (
          within(formOf(home)).getByRole('button', {
            name: 'Start',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(
      within(formOf(home)).getByRole('button', { name: 'Start' }),
    );
    expect(ui.starts.at(-1)!.detail.selection.context).toBe('notes');
    const dock = ui.dock();
    fireEvent.change(
      within(formOf(dock)).getByRole('textbox', {
        name: 'What would you like done?',
      }),
      { target: { value: 'Ship it' } },
    );
    fireEvent.click(
      within(formOf(dock)).getByRole('button', { name: 'Start' }),
    );
    await waitFor(() => expect(ui.dockSelect).toHaveBeenCalledTimes(1));
    expect(ui.dockSelect.mock.calls[0][1]).toBe('notes');
    ui.cleanupListener();
  }, 30_000);

  describe('Copy link to this draft (Prompt links preview)', () => {
    const copied: string[] = [];
    beforeEach(() => {
      copied.length = 0;
      state.featurePreviews = [{ id: 'prompt-links', enabled: true }];
      vi.stubGlobal('navigator', {
        ...navigator,
        clipboard: {
          writeText: async (text: string) => {
            copied.push(text);
          },
        },
      });
    });
    afterEach(() => vi.unstubAllGlobals());

    async function copyLinkFrom(form: HTMLElement) {
      fireEvent.click(
        within(form).getByRole('button', { name: 'More start options' }),
      );
      const row = await screen.findByRole('menuitem', {
        name: 'Copy link to this draft',
      });
      fireEvent.click(row);
      return row;
    }

    test('Home and New Chat both offer it, and each link reads back as its own draft', async () => {
      const ui = renderBoth();
      const surfaces = [
        ['Home request', formOf(screen.getByTestId('home'))],
        ['Dock request', formOf(ui.dock())],
      ] as const;
      for (const [text, form] of surfaces) {
        const field = within(form).getByRole('textbox', {
          name: 'What would you like done?',
        });
        fireEvent.change(field, { target: { value: 'Earlier draft' } });
        fireEvent.change(field, { target: { value: text } });
        await copyLinkFrom(form);
        await waitFor(() => expect(copied).toHaveLength(1));
        const url = new URL(copied.pop()!);
        expect(url.origin).toBe(window.location.origin);
        expect(url.search).toBe('');
        expect(new URLSearchParams(url.hash.slice(1)).get('prompt')).toBe(text);
        // Nothing was started by copying.
        expect(ui.starts).toHaveLength(0);
        expect(ui.dockSelect).not.toHaveBeenCalled();
      }
      ui.cleanupListener();
    }, 30_000);

    test('a draft opened the way a link opens it starts nothing and remembers nothing', async () => {
      const onSelect = vi.fn();
      const stored = () =>
        JSON.stringify([
          Object.entries(localStorage).sort(),
          Object.entries(sessionStorage).sort(),
          deviceSettingsStore.get('chatDockProjectSlug'),
        ]);
      const before = stored();
      render(
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'ns-1',
            observation: observed('ns-1'),
          }}
        >
          <NewChatModal
            startSurface
            agents={state.agents as AgentData[]}
            projects={state.projects as ProjectMetadata[]}
            activeProjectSlug={null}
            projectBindable
            projectAccentBySlug={projectAccents([STATION.slug])}
            projectIconBySlug={new Map()}
            initialPrompt="From a link"
            startSelection={{ context: STATION.slug }}
            onSelect={onSelect}
            onClose={vi.fn()}
          />
        </AuthorityPersistenceContext.Provider>,
      );
      const form = formOf(screen.getByRole('region', { name: 'New chat' }));
      const field = within(form).getByRole('textbox', {
        name: 'What would you like done?',
      }) as HTMLTextAreaElement;
      await waitFor(() => expect(field.value).toBe('From a link'));
      // The link's Project is the draft's Project.
      await waitFor(() =>
        expect(
          projectChip(screen.getByRole('region', { name: 'New chat' }))
            .textContent,
        ).toContain(STATION.name),
      );
      await act(async () => {});
      expect(onSelect).not.toHaveBeenCalled();
      // Nothing the person would find changed next time: no remembered Agent,
      // Project or dock binding was written by opening the draft.
      expect(stored()).toBe(before);
    }, 30_000);

    test('an empty draft cannot be copied, and the row says why', async () => {
      const ui = renderBoth();
      const row = await copyLinkFrom(formOf(screen.getByTestId('home')));
      expect(row.getAttribute('aria-disabled')).toBe('true');
      expect(
        document.getElementById(row.getAttribute('aria-describedby')!)
          ?.textContent,
      ).toBe('Write the request first');
      expect(copied).toEqual([]);
      ui.cleanupListener();
    });

    test('with the preview off, neither composer has the row', async () => {
      state.featurePreviews = [];
      const ui = renderBoth();
      // Home keeps its ⋯ for visual skills, without the link row.
      const home = formOf(screen.getByTestId('home'));
      fireEvent.click(
        within(home).getByRole('button', { name: 'More start options' }),
      );
      await screen.findByText('Use a visual skill');
      expect(
        screen.queryByRole('menuitem', { name: 'Copy link to this draft' }),
      ).toBeNull();
      // With no visual skill installed, the dock has nothing for a ⋯.
      expect(
        within(formOf(ui.dock())).queryByRole('button', {
          name: 'More start options',
        }),
      ).toBeNull();
      ui.cleanupListener();
    });
  });

  describe("Home's draft survives every way a start or hand-off can end", () => {
    function renderHome(
      namespace: string | null = 'ns-1',
      status: 'verified' | 'unavailable' = 'verified',
    ) {
      return render(
        <AuthorityPersistenceContext.Provider
          value={{ status, namespace, observation: null }}
        >
          <HomeStartComposer />
        </AuthorityPersistenceContext.Provider>,
      );
    }
    const field = () =>
      screen.getByRole('textbox', {
        name: 'What would you like done?',
      }) as HTMLTextAreaElement;
    const startButton = () =>
      screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement;

    async function handOffSkills() {
      fireEvent.click(
        screen.getByRole('button', { name: 'More start options' }),
      );
      fireEvent.click(
        await screen.findByRole('menuitem', { name: 'Use a visual skill' }),
      );
    }

    test('with no chat dock open, Start keeps the message and says so', async () => {
      renderHome();
      fireEvent.change(field(), { target: { value: 'Keep this' } });
      await waitFor(() => expect(startButton().disabled).toBe(false));
      fireEvent.click(startButton());
      expect(field().value).toBe('Keep this');
      expect(
        (
          await screen.findByText(/No chat dock is open/, undefined, {
            timeout: 3_000,
          })
        ).closest('[role=status]'),
      ).toBeTruthy();
      // Not left "Starting…": nothing took the start.
      expect(startButton().getAttribute('aria-busy')).not.toBe('true');
      expect(startButton().textContent).toBe('Start');
    });

    test('Start delivers the original message once when the dock finishes mounting', async () => {
      renderHome();
      fireEvent.change(field(), { target: { value: 'Keep this' } });
      await waitFor(() => expect(startButton().disabled).toBe(false));
      fireEvent.click(startButton());

      const accepted: CustomEvent[] = [];
      window.addEventListener('station:open-new-chat', (event) => {
        event.preventDefault();
        accepted.push(event as CustomEvent);
      });

      await waitFor(() => expect(accepted).toHaveLength(1));
      expect(accepted[0]?.detail).toMatchObject({
        startWithDefault: true,
        initialPrompt: 'Keep this',
      });
      expect(field().value).toBe('Keep this');
      expect(screen.queryByText(/No chat dock is open/)).toBeNull();

      act(() => accepted[0]?.detail.onClosed('started'));
      expect(field().value).toBe('');
      expect(accepted).toHaveLength(1);
    });

    test('with no chat dock open, a hand-off keeps the message and says so', async () => {
      renderHome();
      fireEvent.change(field(), { target: { value: 'Keep this' } });
      await handOffSkills();
      const refusal = await screen.findByText(
        /No chat dock is open/,
        undefined,
        { timeout: 3_000 },
      );
      expect(refusal.closest('[role=status]')).toBeTruthy();
      expect(field().value).toBe('Keep this');
    });

    test('a hand-off dismissed in the dock brings the message back', async () => {
      const taken: CustomEvent[] = [];
      const dock = (event: Event) => {
        event.preventDefault();
        taken.push(event as CustomEvent);
      };
      window.addEventListener('station:open-new-chat', dock);
      renderHome();
      fireEvent.change(field(), { target: { value: 'Keep this' } });
      await handOffSkills();
      expect(field().value).toBe('');
      expect(
        screen.getByText(/moved to the chat dock/).closest('[role="status"]'),
      ).toBeTruthy();
      act(() => taken.at(-1)!.detail.onClosed('dismissed'));
      expect(field().value).toBe('Keep this');
      window.removeEventListener('station:open-new-chat', dock);
    });

    test('a hand-off dismissed after Home unmounted (setup left the page) comes back on the next Home', async () => {
      const taken: CustomEvent[] = [];
      const dock = (event: Event) => {
        event.preventDefault();
        taken.push(event as CustomEvent);
      };
      window.addEventListener('station:open-new-chat', dock);
      const first = renderHome();
      fireEvent.change(field(), { target: { value: 'Survive the trip' } });
      await handOffSkills();
      first.unmount();
      act(() => taken.at(-1)!.detail.onClosed('dismissed'));
      renderHome();
      expect(field().value).toBe('Survive the trip');
      window.removeEventListener('station:open-new-chat', dock);
    });

    // Second review F1: text typed after a hand-off is never overwritten by
    // the draft that comes back; that one waits behind an action.
    test('a returning draft never overwrites what was typed meanwhile', async () => {
      const taken: CustomEvent[] = [];
      window.addEventListener('station:open-new-chat', (event) => {
        event.preventDefault();
        taken.push(event as CustomEvent);
      });
      renderHome();
      fireEvent.change(field(), { target: { value: 'Old draft' } });
      await handOffSkills();
      fireEvent.change(field(), { target: { value: 'Brand new work' } });
      act(() => taken.at(-1)!.detail.onClosed('dismissed', 'Old draft'));
      expect(field().value).toBe('Brand new work');
      // The earlier draft is offered, and restoring it swaps the two, so
      // neither text is lost.
      fireEvent.click(
        screen.getByRole('button', { name: 'Restore your earlier draft' }),
      );
      expect(field().value).toBe('Old draft');
      expect(
        screen.getByRole('group', { name: 'Earlier draft' }).textContent,
      ).toContain('Brand new work');
      fireEvent.click(screen.getByRole('button', { name: 'Discard it' }));
      expect(screen.queryByRole('group', { name: 'Earlier draft' })).toBeNull();
      expect(field().value).toBe('Old draft');
    });

    test.each([
      { target: 'different authority', sameAuthority: false, timing: 'before' },
      { target: 'different authority', sameAuthority: false, timing: 'late' },
      { target: 'same authority', sameAuthority: true, timing: 'before' },
      { target: 'same authority', sameAuthority: true, timing: 'late' },
    ] as const)(
      'held draft ownership on $target remount with $timing dismissal',
      async ({ target, sameAuthority, timing }) => {
        const taken: NewChatIntent[] = [];
        const accept = (event: Event) => {
          event.preventDefault();
          taken.push((event as CustomEvent<NewChatIntent>).detail);
        };
        const activate = (namespace: string) => {
          const epoch = ++state.requestAuthority.epoch;
          state.requestScope = {
            apiBase: 'http://station.test',
            authorityKey: `${namespace}:activation:${epoch}`,
            isCurrent: () => state.requestAuthority.epoch === epoch,
          };
        };
        let mounted: ReturnType<typeof renderHome> | undefined;
        window.addEventListener('station:open-new-chat', accept);
        try {
          activate('authority-A');
          const scopeA = state.requestScope;
          mounted = renderHome('authority-A');
          fireEvent.change(field(), {
            target: { value: 'A_PRIVATE_ORIGINAL' },
          });
          await handOffSkills();
          expect(taken).toHaveLength(1);
          const handoff = taken[0];
          if (!handoff?.onClosed)
            throw new Error('Accepted Home handoff did not provide onClosed');
          const returnA = handoff.onClosed;
          expect(handoff.initialPrompt).toBe('A_PRIVATE_ORIGINAL');
          expect(handoff.handoff).toEqual({ kind: 'skills' });
          expect(field().value).toBe('');
          fireEvent.change(field(), {
            target: { value: 'A_NEW_UNSENT' },
          });
          expect(field().value).toBe('A_NEW_UNSENT');
          if (timing === 'before') {
            act(() => returnA('dismissed', 'A_DOCK_EDITED'));
            expect(field().value).toBe('A_NEW_UNSENT');
            expect(
              screen.getByRole('group', { name: 'Earlier draft' }).textContent,
            ).toContain('A_DOCK_EDITED');
          }
          mounted.unmount();
          mounted = undefined;
          const namespace = sameAuthority ? 'authority-A' : 'authority-B';
          activate(namespace);
          expect(scopeA.isCurrent()).toBe(false);
          expect(state.requestScope.isCurrent()).toBe(true);
          mounted = renderHome(namespace);
          await waitFor(() =>
            expect(
              screen.getByRole('form', { name: 'Start work' }),
            ).toBeTruthy(),
          );
          await waitFor(() =>
            expect(
              screen.getByRole('button', { name: 'Claude · Opus' }),
            ).toBeTruthy(),
          );
          if (timing === 'late') {
            // What was typed before Home was left is there again (its writer's).
            expect(field().value).toBe(sameAuthority ? 'A_NEW_UNSENT' : '');
            act(() => returnA('dismissed', 'A_DOCK_EDITED'));
          }
          console.info(
            `[Home authority reproduction] ${target}/${timing}: accepted A handoff; ${timing === 'before' ? 'A held before remount' : 'A callback delivered after target mount'}; target form and Agent ready`,
          );
          // Neither text of A is lost: the later one is in the box.
          const bothOfA = () => {
            expect(field().value).toBe('A_NEW_UNSENT');
            expect(
              screen.getByRole('group', { name: 'Earlier draft' }).textContent,
            ).toContain('A_DOCK_EDITED');
          };
          if (sameAuthority) {
            bothOfA();
            console.info(
              `[Home authority reproduction] same-authority/${timing}: preserved A_DOCK_EDITED`,
            );
            return;
          }
          expect(field().value).toBe('');
          expect(
            screen.queryByRole('group', { name: 'Earlier draft' }),
          ).toBeNull();
          expect(
            screen.queryByText(/A_PRIVATE_ORIGINAL|A_DOCK_EDITED|A_NEW_UNSENT/),
          ).toBeNull();
          expect(taken).toHaveLength(1);
          fireEvent.change(field(), { target: { value: 'B_ONLY_NEW' } });
          await waitFor(() => expect(startButton().disabled).toBe(false));
          fireEvent.click(startButton());
          expect(taken).toHaveLength(2);
          expect(taken[1]?.initialPrompt).toBe('B_ONLY_NEW');
          mounted.unmount();
          mounted = undefined;
          activate('authority-A');
          mounted = renderHome('authority-A');
          bothOfA();
        } finally {
          mounted?.unmount();
          window.removeEventListener('station:open-new-chat', accept);
        }
      },
    );

    // Second review F2: a second hand-off while the first dock draft is
    // open dismisses the first (synchronously, inside the dispatch). The
    // first comes back; the second leaves the field; neither is lost.
    test('a second hand-off while the first is open loses neither draft', async () => {
      const taken: CustomEvent[] = [];
      window.addEventListener('station:open-new-chat', (event) => {
        event.preventDefault();
        // As the dock does: a new request dismisses the open one first.
        taken
          .at(-1)
          ?.detail.onClosed?.('dismissed', taken.at(-1)?.detail.initialPrompt);
        taken.push(event as CustomEvent);
      });
      renderHome();
      fireEvent.change(field(), { target: { value: 'Draft A' } });
      await handOffSkills();
      expect(field().value).toBe('');
      fireEvent.change(field(), { target: { value: 'Draft B' } });
      await handOffSkills();
      // B went to the dock; A came back to the now-empty field.
      expect(taken.at(-1)!.detail.initialPrompt).toBe('Draft B');
      await waitFor(() => expect(field().value).toBe('Draft A'));
    });

    test('Start while a hand-off draft is open loses neither text', async () => {
      const taken: CustomEvent[] = [];
      window.addEventListener('station:open-new-chat', (event) => {
        event.preventDefault();
        taken
          .at(-1)
          ?.detail.onClosed?.('dismissed', taken.at(-1)?.detail.initialPrompt);
        taken.push(event as CustomEvent);
      });
      renderHome();
      fireEvent.change(field(), { target: { value: 'Draft A' } });
      await handOffSkills();
      fireEvent.change(field(), { target: { value: 'Start this' } });
      await waitFor(() => expect(startButton().disabled).toBe(false));
      fireEvent.click(startButton());
      // A came back while "Start this" was in the field: it waits.
      expect(field().value).toBe('Start this');
      expect(
        screen.getByRole('group', { name: 'Earlier draft' }).textContent,
      ).toContain('Draft A');
      act(() => taken.at(-1)!.detail.onClosed('started'));
      // The started text leaves the field and A takes it back.
      expect(field().value).toBe('Draft A');
      expect(screen.queryByRole('group', { name: 'Earlier draft' })).toBeNull();
    });

    // A dock that, like useChatDockOverlays, dismisses the open request
    // (with its draft) inside the dispatch, before taking the new one.
    function dismissingDock() {
      const taken: CustomEvent[] = [];
      const closed = new Set<CustomEvent>();
      window.addEventListener('station:open-new-chat', (event) => {
        event.preventDefault();
        const prev = taken.at(-1);
        if (prev && !closed.has(prev)) {
          closed.add(prev);
          prev.detail.onClosed?.('dismissed', prev.detail.initialPrompt);
        }
        taken.push(event as CustomEvent);
      });
      return { taken, closed };
    }
    const earlier = () =>
      screen.queryByRole('group', { name: 'Earlier draft' });

    // Review round 3 H1: a hand-off from the EMPTY field dismisses A in the
    // dock; A comes back during the dispatch and the emptying must not
    // overwrite it.
    test('a hand-off from an empty field brings the open draft back, not blank', async () => {
      dismissingDock();
      renderHome();
      fireEvent.change(field(), { target: { value: 'Draft A' } });
      await handOffSkills();
      expect(field().value).toBe('');
      await handOffSkills();
      expect(field().value).toBe('Draft A');
    });

    test('a draft returned while a chat hides Home waits behind the newer message', async () => {
      const { taken, closed } = dismissingDock();
      state.activeChat = 'chat-1';
      render(<HomeWithDockToggle />);
      fireEvent.change(field(), { target: { value: 'Earlier' } });
      await handOffSkills();
      fireEvent.change(field(), { target: { value: 'New' } });
      fireEvent.change(field(), { target: { value: 'New work' } });
      const toggle = screen.getByRole('button', { name: 'Toggle dock' });
      fireEvent.click(toggle);
      expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
      const draft = taken.at(-1)!;
      closed.add(draft);
      act(() => draft.detail.onClosed('dismissed', 'Earlier, edited in dock'));
      expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
      fireEvent.click(toggle);
      expect(field().value).toBe('New work');
      const restore = () =>
        fireEvent.click(
          screen.getByRole('button', { name: 'Restore your earlier draft' }),
        );
      restore();
      expect(field().value).toBe('Earlier, edited in dock');
      restore();
      expect(field().value).toBe('New work');
    });

    // Review round 3 M1: a dismissed Start whose field moved on keeps the
    // dock's draft behind Restore.
    test('a dismissed Start while new text was typed holds the dock draft', async () => {
      const { taken, closed } = dismissingDock();
      renderHome();
      fireEvent.change(field(), { target: { value: 'Start A' } });
      await waitFor(() => expect(startButton().disabled).toBe(false));
      fireEvent.click(startButton());
      fireEvent.change(field(), { target: { value: 'Typed B' } });
      const last = taken.at(-1)!;
      closed.add(last);
      act(() => last.detail.onClosed('dismissed', 'Start A, edited in dock'));
      expect(field().value).toBe('Typed B');
      expect(earlier()?.textContent).toContain('Start A, edited in dock');
    });

    test('a Start dismissed after Home unmounted comes back on the next Home', async () => {
      const { taken, closed } = dismissingDock();
      const first = renderHome();
      fireEvent.change(field(), { target: { value: 'Start A' } });
      await waitFor(() => expect(startButton().disabled).toBe(false));
      fireEvent.click(startButton());
      first.unmount();
      const last = taken.at(-1)!;
      closed.add(last);
      act(() => last.detail.onClosed('dismissed', 'Start A, edited in dock'));
      renderHome();
      expect(field().value).toBe('Start A, edited in dock');
    });

    test('a dismissed Start with the field untouched takes the dock edits', async () => {
      const { taken, closed } = dismissingDock();
      renderHome();
      fireEvent.change(field(), { target: { value: 'Start A' } });
      await waitFor(() => expect(startButton().disabled).toBe(false));
      fireEvent.click(startButton());
      const last = taken.at(-1)!;
      closed.add(last);
      act(() => last.detail.onClosed('dismissed', 'Start A, edited in dock'));
      expect(field().value).toBe('Start A, edited in dock');
      expect(earlier()).toBeNull();
    });

    test('Restore swaps back and forth without losing either text', async () => {
      const { taken, closed } = dismissingDock();
      renderHome();
      fireEvent.change(field(), { target: { value: 'A' } });
      await handOffSkills();
      fireEvent.change(field(), { target: { value: 'B' } });
      const last = taken.at(-1)!;
      closed.add(last);
      act(() => last.detail.onClosed('dismissed', 'A2'));
      const restore = () =>
        fireEvent.click(
          screen.getByRole('button', { name: 'Restore your earlier draft' }),
        );
      restore();
      expect(field().value).toBe('A2');
      expect(earlier()?.textContent).toContain('B');
      restore();
      expect(field().value).toBe('B');
      expect(earlier()?.textContent).toContain('A2');
    });

    test('A then B handed off: A returns to the field, B waits when dismissed', async () => {
      const { taken } = dismissingDock();
      renderHome();
      fireEvent.change(field(), { target: { value: 'A' } });
      await handOffSkills();
      fireEvent.change(field(), { target: { value: 'B' } });
      await handOffSkills();
      expect(field().value).toBe('A');
      act(() => taken.at(-1)!.detail.onClosed('dismissed', 'B'));
      expect(field().value).toBe('A');
      expect(earlier()?.textContent).toContain('B');
    });

    test.each(['concurrent', 'remounted'] as const)(
      'an unverified Home keeps held drafts out of a %s instance',
      async (destination) => {
        const taken: NewChatIntent[] = [];
        const accept = (event: Event) => {
          event.preventDefault();
          taken.push((event as CustomEvent<NewChatIntent>).detail);
        };
        const durableHomeRows = () =>
          Object.keys(window.sessionStorage).filter((key) =>
            key.startsWith('station-home-held-drafts-v2:'),
          );
        let origin: ReturnType<typeof renderHome> | undefined;
        let other: ReturnType<typeof renderHome> | undefined;
        window.addEventListener('station:open-new-chat', accept);
        try {
          origin = renderHome(null, 'unavailable');
          const home = within(origin.container);
          const message = () =>
            home.getByRole('textbox', { name: 'What would you like done?' });
          expect(home.getByRole('form', { name: 'Start work' })).toBeTruthy();
          await home.findByRole('button', { name: 'Claude · Opus' });
          expect(durableHomeRows()).toEqual([]);
          fireEvent.change(message(), {
            target: { value: 'UNVERIFIED_ORIGINAL' },
          });
          await handOffSkills();
          expect(taken).toHaveLength(1);
          const handoff = taken[0];
          if (!handoff?.onClosed)
            throw new Error('Accepted Home handoff did not provide onClosed');
          expect(handoff.initialPrompt).toBe('UNVERIFIED_ORIGINAL');
          expect(handoff.handoff).toEqual({ kind: 'skills' });
          expect(message()).toHaveProperty('value', '');
          fireEvent.change(message(), { target: { value: 'NEWER_WORK' } });
          // Injected return is a Home-store precondition, not dock delivery proof.
          act(() => handoff.onClosed?.('dismissed', 'UNVERIFIED_DOCK_EDITED'));
          expect(message()).toHaveProperty('value', 'NEWER_WORK');
          expect(
            home.getByRole('group', { name: 'Earlier draft' }).textContent,
          ).toContain('UNVERIFIED_DOCK_EDITED');
          fireEvent.click(
            home.getByRole('button', { name: 'Restore your earlier draft' }),
          );
          expect(message()).toHaveProperty('value', 'UNVERIFIED_DOCK_EDITED');
          expect(
            home.getByRole('group', { name: 'Earlier draft' }).textContent,
          ).toContain('NEWER_WORK');
          expect(durableHomeRows()).toEqual([]);
          if (destination === 'remounted') {
            origin.unmount();
            origin = undefined;
          }
          other = renderHome(null, 'unavailable');
          const next = within(other.container);
          expect(next.getByRole('form', { name: 'Start work' })).toBeTruthy();
          await next.findByRole('button', { name: 'Claude · Opus' });
          expect(
            next.getByRole('textbox', { name: 'What would you like done?' }),
          ).toHaveProperty('value', '');
          expect(
            next.queryByRole('group', { name: 'Earlier draft' }),
          ).toBeNull();
          expect(
            next.queryByText(
              /UNVERIFIED_ORIGINAL|UNVERIFIED_DOCK_EDITED|NEWER_WORK/,
            ),
          ).toBeNull();
          expect(durableHomeRows()).toEqual([]);
          if (destination === 'concurrent') {
            expect(message()).toHaveProperty('value', 'UNVERIFIED_DOCK_EDITED');
            expect(
              home.getByRole('group', { name: 'Earlier draft' }).textContent,
            ).toContain('NEWER_WORK');
          }
        } finally {
          other?.unmount();
          origin?.unmount();
          window.removeEventListener('station:open-new-chat', accept);
        }
      },
    );

    test('unowned legacy held drafts stay preserved without restoring into a verified Home', async () => {
      const legacyRaw = '[ "LEGACY_UNOWNED_DRAFT" ]';
      window.sessionStorage.setItem('station-home-held-drafts-v1', legacyRaw);
      reloadHeldHomeDraftsForTests();
      const taken: NewChatIntent[] = [];
      const accept = (event: Event) => {
        event.preventDefault();
        taken.push((event as CustomEvent<NewChatIntent>).detail);
      };
      let mounted: ReturnType<typeof renderHome> | undefined;
      window.addEventListener('station:open-new-chat', accept);
      try {
        mounted = renderHome();
        expect(screen.getByRole('form', { name: 'Start work' })).toBeTruthy();
        expect(
          screen.getByRole('button', { name: 'Claude · Opus' }),
        ).toBeTruthy();
        console.info(
          '[Home legacy reproduction] verified Home form and Agent ready; legacy bytes seeded only for fresh-document setup',
        );
        expect(field().value).toBe('');
        expect(earlier()).toBeNull();
        expect(screen.queryByText('LEGACY_UNOWNED_DRAFT')).toBeNull();
        expect(
          window.sessionStorage.getItem('station-home-held-drafts-v1'),
        ).toBe(legacyRaw);
        fireEvent.change(field(), { target: { value: 'OWNED_NEW_DRAFT' } });
        await handOffSkills();
        expect(taken).toHaveLength(1);
        const handoff = taken[0];
        if (!handoff?.onClosed)
          throw new Error(
            'Accepted owned Home handoff did not provide onClosed',
          );
        expect(handoff.initialPrompt).toBe('OWNED_NEW_DRAFT');
        expect(handoff.handoff).toEqual({ kind: 'skills' });
        expect(field().value).toBe('');
        expect(
          window.sessionStorage.getItem('station-home-held-drafts-v1'),
        ).toBe(legacyRaw);
        fireEvent.change(field(), { target: { value: 'CURRENT_NEW_DRAFT' } });
        act(() => handoff.onClosed?.('dismissed', 'OWNED_DOCK_EDITED'));
        expect(field().value).toBe('CURRENT_NEW_DRAFT');
        expect(earlier()?.textContent).toContain('OWNED_DOCK_EDITED');
        expect(
          window.sessionStorage.getItem('station-home-held-drafts-v1'),
        ).toBe(legacyRaw);
        fireEvent.click(
          screen.getByRole('button', { name: 'Restore your earlier draft' }),
        );
        expect(field().value).toBe('OWNED_DOCK_EDITED');
        expect(earlier()?.textContent).toContain('CURRENT_NEW_DRAFT');
        expect(
          window.sessionStorage.getItem('station-home-held-drafts-v1'),
        ).toBe(legacyRaw);
        fireEvent.click(screen.getByRole('button', { name: 'Discard it' }));
        expect(earlier()).toBeNull();
        expect(field().value).toBe('OWNED_DOCK_EDITED');
        expect(
          window.sessionStorage.getItem('station-home-held-drafts-v1'),
        ).toBe(legacyRaw);
      } finally {
        mounted?.unmount();
        window.removeEventListener('station:open-new-chat', accept);
      }
    });

    // Review round 3 L1: a reload keeps held drafts (this tab's storage).
    test('a held draft survives a reload and comes back on the next Home', async () => {
      const { taken } = dismissingDock();
      const first = renderHome();
      fireEvent.change(field(), { target: { value: 'Before reload' } });
      await handOffSkills();
      first.unmount();
      act(() => taken.at(-1)!.detail.onClosed('dismissed', 'Before reload'));
      expect(
        window.sessionStorage.getItem('station-home-held-drafts-v2:"ns-1"'),
      ).toBe(JSON.stringify(['Before reload']));
      reloadHeldHomeDraftsForTests();
      renderHome();
      expect(field().value).toBe('Before reload');
      expect(
        window.sessionStorage.getItem('station-home-held-drafts-v2:"ns-1"'),
      ).toBeNull();
    });

    // Round-3 L-b: a failed write must not leave the older list behind, or
    // a reload brings back a draft already restored or discarded.
    test('a failed storage write leaves no stale list to restore on reload', () => {
      window.sessionStorage.setItem(
        'station-home-held-drafts-v2:"ns-1"',
        JSON.stringify(['Old', 'Older']),
      );
      reloadHeldHomeDraftsForTests();
      const setItem = vi
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation(() => {
          throw new Error('QuotaExceededError');
        });
      try {
        renderHome();
        // 'Old' went into the field; writing ['Older'] failed.
        expect(field().value).toBe('Old');
        expect(earlier()?.textContent).toContain('Older');
        expect(setItem).toHaveBeenCalled();
        expect(
          window.sessionStorage.getItem('station-home-held-drafts-v2:"ns-1"'),
        ).toBeNull();
      } finally {
        setItem.mockRestore();
      }
    });

    test('unreadable stored drafts are ignored, not restored', () => {
      window.sessionStorage.setItem(
        'station-home-held-drafts-v2:"ns-1"',
        JSON.stringify([1, { text: 'x' }]),
      );
      reloadHeldHomeDraftsForTests();
      renderHome();
      expect(field().value).toBe('');
      expect(earlier()).toBeNull();
    });

    // Review round 3 L2: focus never falls to the page when the group goes,
    // and a draft arriving while someone types is announced.
    test.each(['Restore your earlier draft', 'Discard it'])(
      '%s on the last earlier draft puts focus in the text box',
      async (action) => {
        const { taken, closed } = dismissingDock();
        renderHome();
        fireEvent.change(field(), { target: { value: 'Old' } });
        await handOffSkills();
        fireEvent.change(field(), { target: { value: 'New' } });
        const last = taken.at(-1)!;
        closed.add(last);
        act(() => last.detail.onClosed('dismissed', 'Old'));
        // Cleared since: Restore has nothing to swap back, so the group goes.
        fireEvent.change(field(), { target: { value: '' } });
        const button = screen.getByRole('button', { name: action });
        button.focus();
        fireEvent.click(button);
        expect(earlier()).toBeNull();
        expect(document.activeElement).toBe(field());
      },
    );

    test('a draft that comes back while typing is announced politely', async () => {
      const { taken, closed } = dismissingDock();
      const { container } = renderHome();
      fireEvent.change(field(), { target: { value: 'Old' } });
      await handOffSkills();
      fireEvent.change(field(), { target: { value: 'Typing now' } });
      const live = container.querySelector('[aria-live="polite"]');
      expect(live?.textContent).toBe('');
      const last = taken.at(-1)!;
      closed.add(last);
      act(() => last.detail.onClosed('dismissed', 'Old'));
      expect(live?.textContent).toMatch(/earlier draft came back/);
      fireEvent.click(screen.getByRole('button', { name: 'Discard it' }));
      expect(live?.textContent).toBe('');
    });

    // Only the text that was sent leaves the field: words typed while the
    // start was pending stay.
    test('text typed while a start is pending survives the start', async () => {
      const { taken } = dismissingDock();
      renderHome();
      fireEvent.change(field(), { target: { value: 'First' } });
      await waitFor(() => expect(startButton().disabled).toBe(false));
      fireEvent.change(field(), { target: { value: 'First, ready to send' } });
      fireEvent.click(startButton());
      expect(taken.at(-1)!.detail.initialPrompt).toBe('First, ready to send');
      fireEvent.change(field(), { target: { value: 'First, and then more' } });
      fireEvent.change(field(), {
        target: { value: 'First, and then more while waiting' },
      });
      act(() => taken.at(-1)!.detail.onClosed('started'));
      expect(field().value).toBe('First, and then more while waiting');
    });

    test('late dictation joins the latest edit before send and while a start is pending', async () => {
      const { taken } = dismissingDock();
      const words = {
        finish: (_text: string) => {
          throw new Error('Dictation has not started');
        },
      };
      const mic = vi
        .spyOn(speech, 'useOptionalSTT')
        .mockImplementation(useDraftMic.bind(null, words));
      try {
        renderHome();
        const dictate = () =>
          screen.findByRole('button', { name: 'Dictate message' });
        fireEvent.change(field(), { target: { value: 'Review' } });
        fireEvent.click(await dictate());
        expect(
          screen.getByRole('button', { name: 'Discard recording' }),
        ).toBeTruthy();
        fireEvent.change(field(), { target: { value: 'Review the latest' } });
        act(() => words.finish('changes'));
        expect(field().value).toBe('Review the latest changes');
        fireEvent.click(startButton());
        expect(taken.at(-1)!.detail.initialPrompt).toBe(
          'Review the latest changes',
        );
        fireEvent.click(await dictate());
        expect(
          screen.getByRole('button', { name: 'Discard recording' }),
        ).toBeTruthy();
        fireEvent.change(field(), { target: { value: 'Next, check' } });
        act(() => words.finish('the tests'));
        act(() => taken.at(-1)!.detail.onClosed('started'));
        expect(field().value).toBe('Next, check the tests');
      } finally {
        mic.mockRestore();
      }
    });

    // Second review F3: what comes back is the dock's edited text, not the
    // text Home sent.
    test('a dismissed hand-off brings back the text as edited in the dock', async () => {
      const taken: CustomEvent[] = [];
      window.addEventListener('station:open-new-chat', (event) => {
        event.preventDefault();
        taken.push(event as CustomEvent);
      });
      renderHome();
      fireEvent.change(field(), { target: { value: 'Sent from Home' } });
      await handOffSkills();
      act(() =>
        taken.at(-1)!.detail.onClosed('dismissed', 'Sent from Home, edited'),
      );
      expect(field().value).toBe('Sent from Home, edited');
    });

    test('a started chat clears the field; a dismissed start keeps it', async () => {
      const taken: CustomEvent[] = [];
      const dock = (event: Event) => {
        event.preventDefault();
        taken.push(event as CustomEvent);
      };
      window.addEventListener('station:open-new-chat', dock);
      renderHome();
      fireEvent.change(field(), { target: { value: 'First' } });
      await waitFor(() => expect(startButton().disabled).toBe(false));
      fireEvent.click(startButton());
      act(() => taken.at(-1)!.detail.onClosed('dismissed'));
      expect(field().value).toBe('First');
      fireEvent.click(startButton());
      act(() => taken.at(-1)!.detail.onClosed('started'));
      expect(field().value).toBe('');
      window.removeEventListener('station:open-new-chat', dock);
    });
  });
});

test("the dock's draft reports its text as it changes, so a dismissal can return it", () => {
  const onDraftChange = vi.fn();
  render(
    <AuthorityPersistenceContext.Provider
      value={{
        status: 'verified',
        namespace: 'ns-1',
        observation: observed('ns-1'),
      }}
    >
      <NewChatModal
        projectIconBySlug={new Map()}
        startSurface
        agents={state.agents as AgentData[]}
        projects={state.projects as ProjectMetadata[]}
        activeProjectSlug={deviceSettingsStore.get('chatDockProjectSlug')}
        projectBindable
        initialPrompt="From Home"
        onDraftChange={onDraftChange}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />
    </AuthorityPersistenceContext.Provider>,
  );
  const dock = screen.getByRole('region', { name: 'New chat' });
  fireEvent.change(
    within(dock).getByRole('textbox', { name: 'What would you like done?' }),
    { target: { value: 'From Home, edited in the dock' } },
  );
  // The text, and whether the draft holds attachments (it holds none).
  expect(onDraftChange).toHaveBeenLastCalledWith(
    'From Home, edited in the dock',
    false,
  );
});

test("the dock's draft says which Project its chip chose, also the one the dock is on", async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'station');
  const onProjectChosen = vi.fn();
  render(
    <AuthorityPersistenceContext.Provider
      value={{ status: 'verified', namespace: 'ns-1', observation: null }}
    >
      <NewChatModal
        projectIconBySlug={new Map()}
        startSurface
        agents={state.agents as AgentData[]}
        projects={state.projects as ProjectMetadata[]}
        activeProjectSlug={null}
        projectBindable
        onProjectChosen={onProjectChosen}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />
    </AuthorityPersistenceContext.Provider>,
  );
  const dock = screen.getByRole('region', { name: 'New chat' });
  await pickProject(dock, 'station');
  expect(onProjectChosen).toHaveBeenLastCalledWith('station');
  await pickProject(dock, '__global__');
  expect(onProjectChosen).toHaveBeenLastCalledWith(undefined);
});

test('the phone project sheet traps Tab and Escape returns to the project button', async () => {
  const { default: userEvent } = await import('@testing-library/user-event');
  const { MOBILE_MEDIA_QUERY } = await import('../hooks/useIsMobile');
  const matchMedia = window.matchMedia;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      ...matchMedia(query),
      matches: query === MOBILE_MEDIA_QUERY,
    }),
  });
  const onClose = vi.fn();
  try {
    render(
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'ns-1',
          observation: observed('ns-1'),
        }}
      >
        <NewChatModal
          projectIconBySlug={new Map()}
          agents={state.agents as AgentData[]}
          projects={state.projects as ProjectMetadata[]}
          onSelect={vi.fn()}
          onClose={onClose}
        />
      </AuthorityPersistenceContext.Provider>,
    );
    const user = userEvent.setup();
    const opener = screen.getByRole('button', { name: /^Project:/ });
    await user.click(opener);
    const sheet = screen.getByRole('dialog', { name: 'Select project' });
    const filter = within(sheet).getByRole('textbox');
    const options = within(sheet).getAllByRole('button');
    const last = options.at(-1);
    expect(document.activeElement).toBe(sheet);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(last);
    await user.tab();
    expect(document.activeElement).toBe(filter);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(last);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Select project' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  } finally {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: matchMedia,
    });
  }
});

// The dock's New chat is a draft in the dock body, not a dialog over the
// page: no title bar or hero, no recent chats, one quiet line naming where
// Start runs, and the Project and Station controls in the chip row under the
// text. Home keeps its start box with the hero above it.
describe("the dock's New chat is a draft, not a dialog", () => {
  test('Home and New Chat put the Project in the heading and the Station below the composer', async () => {
    rememberProject('station');
    state.device = { hostName: 'Kontour' };
    const ui = renderBoth();
    const dock = ui.dock();
    expect(dock.tagName).toBe('SECTION');
    expect(screen.queryByRole('dialog')).toBeNull();
    for (const root of [dock, screen.getByTestId('home')]) {
      const heading = await within(root).findByRole('heading', {
        name: /What would you like to do.*Station/,
      });
      expect(heading.contains(projectChip(root))).toBe(true);
      const chips = within(formOf(root)).getByRole('group', {
        name: 'Chat setup',
      });
      expect(
        within(chips).queryByRole('button', { name: /^Project:/ }),
      ).toBeNull();
      expect(within(root).getByText('Runs on Kontour')).toBeTruthy();
    }
    expect(
      within(dock).queryByRole('button', { name: 'Close new chat' }),
    ).toBeNull();
  });

  test('the inline Project remains available while drafting', async () => {
    rememberProject('station');
    const dock = renderBoth().dock();
    const heading = await within(dock).findByRole('heading', {
      name: /What would you like to do.*Station/,
    });
    fireEvent.change(within(formOf(dock)).getByRole('textbox'), {
      target: { value: 'Tidy the sidebar' },
    });
    expect(heading.contains(projectChip(dock))).toBe(true);
    expect((projectChip(dock) as HTMLButtonElement).disabled).toBe(false);
  });

  // Like the dialog it replaced, the draft takes a history entry, so a
  // phone's Back dismisses it; leaving it returns focus to its opener.
  test('Back and Escape dismiss the draft, and focus returns to the control that opened it', async () => {
    const onClose = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'ns-1',
            observation: observed('ns-1'),
          }}
        >
          <button type="button" onClick={() => setOpen(true)}>
            Open draft
          </button>
          {open && (
            <NewChatModal
              projectIconBySlug={new Map()}
              startSurface
              agents={state.agents as AgentData[]}
              projects={state.projects as ProjectMetadata[]}
              onSelect={vi.fn()}
              onClose={() => {
                onClose();
                setOpen(false);
              }}
            />
          )}
        </AuthorityPersistenceContext.Provider>
      );
    }
    // As main.tsx renders the app: StrictMode replays effects, which must
    // not re-capture the draft's own text box as the place to return to.
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    const opener = screen.getByRole('button', { name: 'Open draft' });
    opener.focus();
    fireEvent.click(opener);
    const draft = screen.getByRole('region', { name: 'New chat' });
    fireEvent.keyDown(draft, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region', { name: 'New chat' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    await flushHistory();

    opener.focus();
    fireEvent.click(opener);
    screen.getByRole('region', { name: 'New chat' });
    act(() => window.history.back());
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'New chat' })).toBeNull(),
    );
    expect(onClose).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  // Out of view (a collapsed dock keeps it hidden) the draft gives up its Back
  // entry without travelling back, so nothing in flight is cancelled, and a
  // Back then does not discard it. Back in view, it takes an entry again.
  test('a draft out of view holds no Back entry and releases it without travelling back', async () => {
    const onClose = vi.fn();
    // One mounted draft whose visibility the test flips, as the dock does.
    let setInView: (inView: boolean) => void = () => undefined;
    function Harness() {
      const [historyActive, setHistoryActive] = useState(true);
      setInView = setHistoryActive;
      return (
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'ns-1',
            observation: observed('ns-1'),
          }}
        >
          <NewChatModal
            projectIconBySlug={new Map()}
            startSurface
            agents={state.agents as AgentData[]}
            projects={state.projects as ProjectMetadata[]}
            onSelect={vi.fn()}
            onClose={onClose}
            historyActive={historyActive}
          />
        </AuthorityPersistenceContext.Provider>
      );
    }
    render(<Harness />);
    await flushHistory();
    const back = vi.spyOn(window.history, 'back');
    act(() => setInView(false));
    await flushHistory();
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();

    act(() => window.history.back());
    await flushHistory();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: 'New chat' })).toBeTruthy();

    act(() => setInView(true));
    await flushHistory();
    act(() => window.history.back());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  // After Start the dock hands focus to the new chat's composer
  // (`requestComposerFocus`); the draft must not pull it back to its opener.
  test('a started draft does not return focus to the control that opened it', async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'ns-1',
            observation: observed('ns-1'),
          }}
        >
          <button type="button" onClick={() => setOpen(true)}>
            Open draft
          </button>
          {open && (
            <NewChatModal
              projectIconBySlug={new Map()}
              startSurface
              agents={state.agents as AgentData[]}
              projects={state.projects as ProjectMetadata[]}
              onSelect={() => setOpen(false)}
              onClose={() => setOpen(false)}
            />
          )}
        </AuthorityPersistenceContext.Provider>
      );
    }
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Open draft' });
    opener.focus();
    fireEvent.click(opener);
    const draft = screen.getByRole('region', { name: 'New chat' });
    fireEvent.change(
      within(draft).getByRole('textbox', { name: 'What would you like done?' }),
      { target: { value: 'Go' } },
    );
    const start = within(draft).getByRole('button', { name: 'Start' });
    await waitFor(() =>
      expect((start as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(start);
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'New chat' })).toBeNull(),
    );
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(document.activeElement).not.toBe(opener);
  });

  // The whole draft owns a dropped file: let go over the line (not the
  // composer), it joins the draft's files instead of the browser opening it.
  test('a file dropped on the draft outside the composer joins its files', async () => {
    const ui = renderBoth();
    const dock = ui.dock();
    const lead = await within(dock).findByRole('heading');
    const file = new File(['x'], 'notes.txt', { type: 'text/plain' });
    const dataTransfer = {
      types: ['Files'],
      files: [file],
      items: [{ kind: 'file', type: 'text/plain', getAsFile: () => file }],
    } as unknown as DataTransfer;
    fireEvent.dragEnter(lead, { dataTransfer, relatedTarget: null });
    const dropped = fireEvent.drop(lead, { dataTransfer });
    // Handled: the browser's default (open the file, leave the app) is off.
    expect(dropped).toBe(false);
    const list = await within(dock).findByRole('list', {
      name: 'Files for this chat',
    });
    expect(within(list).getByText('notes.txt')).toBeTruthy();
  });

  // A draft that takes no files (the fork's Agent list) still swallows the
  // drop and says why; the next drag clears that, so it never goes stale.
  test('a refused drop says why, and the next drag clears it', async () => {
    render(
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'ns-1',
          observation: observed('ns-1'),
        }}
      >
        <NewChatModal
          projectIconBySlug={new Map()}
          agents={state.agents as AgentData[]}
          projects={state.projects as ProjectMetadata[]}
          onSelect={vi.fn()}
          onClose={vi.fn()}
        />
      </AuthorityPersistenceContext.Provider>,
    );
    const draft = screen.getByRole('region', { name: 'New Chat' });
    const file = new File(['x'], 'notes.txt', { type: 'text/plain' });
    const dataTransfer = {
      types: ['Files'],
      files: [file],
      items: [{ kind: 'file', type: 'text/plain', getAsFile: () => file }],
    } as unknown as DataTransfer;
    expect(fireEvent.drop(draft, { dataTransfer })).toBe(false);
    expect((await within(draft).findByRole('alert')).textContent).toBe(
      'This draft cannot take files.',
    );
    fireEvent.dragEnter(draft, { dataTransfer, relatedTarget: null });
    expect(
      within(draft).queryByText('This draft cannot take files.'),
    ).toBeNull();
  });

  test('with no project the line uses the chip’s words and names no Station before the device answers; a second Station adds the Station control', async () => {
    state.environments = [
      {
        profile: {
          id: 'ssh-1',
          environmentId: 'env-lab',
          name: 'Lab box',
          verifiedProjectPath: true,
        },
        state: { phase: 'connected' },
      },
    ];
    const ui = renderBoth();
    const dock = ui.dock();
    // The device has not answered (undefined): no Station claim yet.
    expect(
      await within(dock).findByRole('heading', {
        name: 'What would you like to do?',
      }),
    ).toBeTruthy();
    expect(
      await within(dock).findByRole('button', {
        name: 'Runs on this Station. Choose where this work runs',
      }),
    ).toBeTruthy();
  });
});

// #3366 follow-up: the composer draws a project with `ProjectIcon` — the
// chosen icon, else the sidebar's colour — on the chip and in the menu, and
// never a stored value the contracts rule refuses.
describe('project icons in the start composer', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const iconProjects = [
    {
      id: 'p1',
      slug: 'pic',
      name: 'Pic',
      icon: PNG,
      workingDirectory: '/w/pic',
    },
    {
      id: 'p2',
      slug: 'emo',
      name: 'Emo',
      icon: '🧭',
      workingDirectory: '/w/emo',
    },
    { id: 'p3', slug: 'bare', name: 'Bare', workingDirectory: '/w/bare' },
    // A legacy stored link: neither surface may load it.
    {
      id: 'p4',
      slug: 'legacy',
      name: 'Legacy',
      icon: 'https://example.com/logo.png',
      workingDirectory: '/w/legacy',
    },
  ] as ProjectMetadata[];

  function markOf(root: Element) {
    return {
      img: root.querySelector('img')?.getAttribute('src') ?? null,
      glyph: root.querySelector('.brand-icon__glyph')?.textContent ?? null,
      dot: root.querySelector('[data-project-icon="dot"]') !== null,
    };
  }

  test.each([
    ['pic', { img: PNG, glyph: null, dot: false }],
    ['emo', { img: null, glyph: '🧭', dot: false }],
    ['bare', { img: null, glyph: null, dot: true }],
    ['legacy', { img: null, glyph: null, dot: true }],
  ])('the chip on both surfaces draws %s', async (slug, expected) => {
    state.projects = iconProjects;
    rememberProject(slug);
    const ui = renderBoth();
    for (const root of [screen.getByTestId('home'), ui.dock()]) {
      await waitFor(() => expect(markOf(projectChip(root))).toEqual(expected));
      const mark = projectChip(root).querySelector('.project-icon');
      expect(mark).toHaveProperty(
        'style.width',
        expected.dot ? '12px' : '18px',
      );
      expect(mark).toHaveProperty(
        'style.height',
        expected.dot ? '12px' : '18px',
      );
    }
    ui.cleanupListener();
  });

  test('the menu rows draw each project the way the chip does', async () => {
    state.projects = iconProjects;
    const ui = renderBoth();
    for (const root of [screen.getByTestId('home'), ui.dock()]) {
      fireEvent.click(projectChip(root));
      const menu = await screen.findByRole(
        'dialog',
        { name: 'Choose project' },
        { timeout: 15_000 },
      );
      const row = (slug: string) =>
        menu.querySelector(`[data-context-value="${slug}"]`)!;
      expect(markOf(row('pic'))).toEqual({ img: PNG, glyph: null, dot: false });
      expect(markOf(row('emo'))).toEqual({
        img: null,
        glyph: '🧭',
        dot: false,
      });
      expect(markOf(row('bare'))).toEqual({
        img: null,
        glyph: null,
        dot: true,
      });
      expect(markOf(row('legacy'))).toEqual({
        img: null,
        glyph: null,
        dot: true,
      });
      expect(menu.innerHTML).not.toContain('example.com');
      fireEvent.keyDown(menu, { key: 'Escape' });
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: 'Choose project' }),
        ).toBeNull(),
      );
    }
    ui.cleanupListener();
  }, 30_000);
});

// #3370: the hint states where the session start will really run, from the
// server's `runsAt`, on both surfaces.
describe('the run-location hint follows the server resolution (#3370)', () => {
  test('a folderless project bound to an executionRoot says it runs there, not home', async () => {
    state.projects = [
      STATION,
      {
        id: 'p2',
        slug: 'mono',
        name: 'Mono',
      },
    ] as ProjectMetadata[];
    state.runLocations = {
      mono: { kind: 'execution-root', path: '/work/mono/packages/app' },
    };
    rememberProject('mono');
    const ui = renderBoth();
    for (const root of [screen.getByTestId('home'), ui.dock()]) {
      await waitFor(() =>
        expect(projectChip(root).getAttribute('title')).toBe(
          'Runs in /work/mono/packages/app',
        ),
      );
      fireEvent.click(projectChip(root));
      const menu = await screen.findByRole(
        'dialog',
        { name: 'Choose project' },
        { timeout: 15_000 },
      );
      const mono = menu.querySelector('[data-context-value="mono"]')!;
      expect(mono.querySelector('.new-chat-modal__no-cwd-badge')).toBeNull();
      expect(
        mono
          .querySelector('.new-chat-modal__cwd-breadcrumb')
          ?.getAttribute('aria-label'),
      ).toBe('Working directory: /work/mono/packages/app');
      fireEvent.keyDown(menu, { key: 'Escape' });
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: 'Choose project' }),
        ).toBeNull(),
      );
    }
    ui.cleanupListener();
  }, 30_000);

  test('until the run-locations read answers, the composer names the stored folder; then the resolved one', async () => {
    state.projects = [
      {
        id: 'p2',
        slug: 'mono',
        name: 'Mono',
        workingDirectory: '/work/mono',
      },
    ] as ProjectMetadata[];
    rememberProject('mono');
    const before = renderBoth();
    for (const root of [screen.getByTestId('home'), before.dock()])
      await waitFor(() =>
        expect(projectChip(root).getAttribute('title')).toBe(
          'Runs in /work/mono',
        ),
      );
    before.cleanupListener();
    cleanup();

    state.runLocations = {
      mono: { kind: 'execution-root', path: '/work/mono/packages/app' },
    };
    const after = renderBoth();
    for (const root of [screen.getByTestId('home'), after.dock()])
      await waitFor(() =>
        expect(projectChip(root).getAttribute('title')).toBe(
          'Runs in /work/mono/packages/app',
        ),
      );
    after.cleanupListener();
  }, 30_000);

  test('a project whose folder was not checked is not marked as refused', async () => {
    const reason =
      'Station is still waiting on other project folders, so it did not check this one yet. Try again shortly.';
    state.projects = [
      {
        id: 'p2',
        slug: 'slow',
        name: 'Slow',
        workingDirectory: '/work/slow',
      },
    ] as ProjectMetadata[];
    state.runLocations = { slow: { kind: 'unchecked', reason } };
    rememberProject('slow');
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    await waitFor(() =>
      expect(projectChip(home).getAttribute('title')).toBe(
        'Runs in /work/slow (not checked yet)',
      ),
    );
    fireEvent.click(projectChip(home));
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose project' },
      { timeout: 15_000 },
    );
    const slow = menu.querySelector('[data-context-value="slow"]')!;
    const badges = [
      ...slow.querySelectorAll('.new-chat-modal__no-cwd-badge'),
    ].map((badge) => badge.textContent);
    expect(badges).toEqual(['Not checked']);
    expect(slow.textContent).not.toContain("Can't start");
    expect(
      slow
        .querySelector('.new-chat-modal__cwd-breadcrumb')
        ?.getAttribute('aria-label'),
    ).toBe('Working directory: /work/slow');
    ui.cleanupListener();
  }, 30_000);

  test('a project the server says cannot start names no folder', async () => {
    const reason =
      "Project 'gone' cannot start here (missing): its folder no longer exists.";
    state.projects = [
      {
        id: 'p2',
        slug: 'gone',
        name: 'Gone',
        workingDirectory: '/work/gone',
      },
    ] as ProjectMetadata[];
    state.runLocations = { gone: { kind: 'unavailable', reason } };
    rememberProject('gone');
    const ui = renderBoth();
    const home = screen.getByTestId('home');
    await waitFor(() =>
      expect(projectChip(home).getAttribute('title')).toBe(reason),
    );
    fireEvent.click(projectChip(home));
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose project' },
      { timeout: 15_000 },
    );
    const gone = menu.querySelector('[data-context-value="gone"]')!;
    expect(gone.querySelector('.new-chat-modal__cwd-breadcrumb')).toBeNull();
    expect(
      gone
        .querySelector('.new-chat-modal__no-cwd-badge')
        ?.getAttribute('title'),
    ).toBe(reason);
    expect(menu.querySelector('.start-menu__hint')?.textContent).toBe(reason);
    ui.cleanupListener();
  }, 30_000);
});

test('start setup exposes an execution override independently of approval state', () => {
  render(
    <StartComposer
      prompt=""
      onPromptChange={vi.fn()}
      agent={{
        status: 'ready',
        needsSetup: false,
        agent: {
          slug: 'profile',
          name: 'Writer',
          engineId: 'station-agent',
        } as AgentData,
        executionAgentId: 'other-engine',
      }}
      onOpenAgents={vi.fn()}
      project={{ status: 'ready', label: 'No project', isGlobal: true }}
      onOpenProject={vi.fn()}
      canStart={false}
      pending={false}
      onStart={vi.fn()}
    />,
  );
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(trigger.textContent).not.toContain('⚠');
  // The override mark is a drawn dot (#6559), not a text "·" that read as
  // stray punctuation; the accessible name carries the meaning.
  expect(
    trigger.querySelector('.composer-run-control__changed'),
  ).not.toBeNull();
  expect(trigger.getAttribute('aria-label')).toContain(
    'changed for this conversation',
  );
});

test('start setup names the requested effort on the trigger and the Model row', () => {
  render(
    <StartComposer
      prompt=""
      onPromptChange={vi.fn()}
      agent={{
        status: 'ready',
        needsSetup: false,
        agent: {
          slug: 'claude-code',
          name: 'Claude Code',
          engineId: 'claude',
        } as AgentData,
        modelLabel: 'Opus',
        effortLabel: 'High',
      }}
      onOpenAgents={vi.fn()}
      onOpenModel={vi.fn()}
      project={{ status: 'ready', label: 'No project', isGlobal: true }}
      onOpenProject={vi.fn()}
      canStart={false}
      pending={false}
      onStart={vi.fn()}
    />,
  );
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(
    trigger.querySelector('.composer-run-control__label')?.textContent,
  ).toBe('Claude Code · Opus · High');
  fireEvent.click(trigger);
  expect(
    screen.getByRole('button', {
      name: 'Agent & model: Claude Code, Opus, high effort',
    }),
  ).toBeTruthy();
});

test('start setup names the known Agent when its model is not reported', () => {
  render(
    <StartComposer
      prompt=""
      onPromptChange={vi.fn()}
      agent={{
        status: 'ready',
        needsSetup: false,
        agent: CLAUDE,
        modelLabel: MODEL_NOT_REPORTED,
      }}
      onOpenAgents={vi.fn()}
      onOpenModel={vi.fn()}
      project={{ status: 'ready', label: 'No project', isGlobal: true }}
      onOpenProject={vi.fn()}
      canStart={false}
      pending={false}
      onStart={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByTestId('run-setup-trigger'));
  const settings = within(screen.getByRole('dialog', { name: 'Run settings' }));
  expect(
    settings.getByRole('button', {
      name: 'Agent & model: Claude, Not reported',
    }).textContent,
  ).toContain('Not reported');
});

describe('a Start pressed before Station is ready goes on without its page', () => {
  const WAITS = 'Starts when Station is ready';
  type Shown = { home: boolean; namespace?: string };
  /** The app: Home or another page, and what goes on behind either. */
  function App({ home, namespace = 'ns-1' }: Shown) {
    return (
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace,
          observation: observed(namespace),
        }}
      >
        {home ? <HomeStartComposer /> : <h1>Tasks</h1>}
        <WaitingStarts />
      </AuthorityPersistenceContext.Provider>
    );
  }
  function open() {
    // A Project whose list has not been read: Station is not ready.
    rememberProject('station');
    state.projectsLoading = true;
    const taken: Array<Partial<NewChatIntent & BackgroundStart>> = [];
    const listener = (event: Event) => {
      event.preventDefault();
      taken.push((event as CustomEvent<NewChatIntent>).detail);
    };
    window.addEventListener('station:open-new-chat', listener);
    stops.push(onBackgroundStart((detail) => void taken.push(detail)));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const app = (shown: Shown) => (
      <QueryClientProvider client={client}>
        <App {...shown} />
      </QueryClientProvider>
    );
    const view = renderView(app({ home: true }));
    return {
      taken,
      show: (shown: Shown) => view.rerender(app(shown)),
      /** Everything Station had to say arrives. */
      answer: (shown: Shown) => {
        state.projectsLoading = false;
        view.rerender(app(shown));
      },
    };
  }
  const field = () =>
    screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'What would you like done?',
    });
  function press(text = 'List the free berths') {
    fireEvent.change(field(), { target: { value: text } });
    fireEvent.paste(field(), {
      clipboardData: {
        files: [new File(['plan'], 'berths.txt', { type: 'text/plain' })],
        items: [],
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  }
  const stops: Array<() => void> = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });
  // The part that goes on without the page is loaded after the first view.
  beforeAll(async () => {
    rememberProject('station');
    state.agents = [CLAUDE, CODEX];
    open();
    fireEvent.change(field(), { target: { value: 'Warm up' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await screen.findByText(WAITS, undefined, { timeout: 15_000 });
    cleanup();
    for (const stop of stops.splice(0)) stop();
  }, 20_000);
  const settle = () => act(() => new Promise((done) => setTimeout(done, 50)));

  test('it starts once, with its files, and moves nothing', async () => {
    const app = open();
    press();
    app.show({ home: false });
    await settle();
    expect(app.taken).toHaveLength(0);
    app.answer({ home: false });
    // Its code is loaded now, for the first time.
    await waitFor(() => expect(app.taken).toHaveLength(1), { timeout: 10_000 });
    const [intent] = app.taken;
    expect(intent.startWithDefault).toBeUndefined();
    expect(intent.start?.selection).toMatchObject({
      agent: { slug: 'claude' },
      initialMessage: 'List the free berths',
      sendInitialMessage: true,
    });
    expect(
      intent.start?.selection.initialFiles?.map(({ name }) => name),
    ).toEqual(['berths.txt']);
    // Nobody can start it again while the dock opens the chat.
    app.show({ home: true });
    await settle();
    expect(field().value).toBe('');
    act(() => intent.sender?.onOpened?.());
    await settle();
    expect(app.taken).toHaveLength(1);
    expect(state.setDockState).not.toHaveBeenCalled();
    expect(state.navigate).not.toHaveBeenCalled();
    expect(field().value).toBe('');
    expect(JSON.stringify({ ...localStorage })).not.toContain('free berths');
  });

  test('back on Home before that, the box still waits, with Cancel', async () => {
    const app = open();
    press();
    app.show({ home: false });
    await settle();
    app.show({ home: true });
    expect(
      await screen.findByText(WAITS, undefined, { timeout: 2_000 }),
    ).toBeTruthy();
    expect(field().value).toBe('List the free berths');
    expect(screen.getByText('berths.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    app.answer({ home: true });
    app.show({ home: false });
    await settle();
    expect(app.taken).toHaveLength(0);
  });

  test('back on Home, Station’s answer starts it once and shows the chat', async () => {
    const app = open();
    press();
    app.show({ home: false });
    await settle();
    app.show({ home: true });
    await settle();
    app.answer({ home: true });
    await waitFor(() => expect(app.taken).toHaveLength(1));
    expect(app.taken[0].startWithDefault).toBe(true);
    await settle();
    expect(app.taken).toHaveLength(1);
  });

  test('another chat opened over Home keeps its place', async () => {
    const app = open();
    press();
    await settle();
    state.dockOpen = true;
    state.activeChat = 'chat-7';
    app.answer({ home: true });
    await waitFor(() => expect(app.taken).toHaveLength(1));
    expect(app.taken[0].start).toBeTruthy();
    expect(state.setDockState).not.toHaveBeenCalled();
    act(() => app.taken[0].sender?.onOpened?.());
    state.dockOpen = false;
    app.show({ home: true });
    expect(field().value).toBe('');
  });

  test('a start that no chat came of is on Home again, and says so', async () => {
    const app = open();
    press();
    app.show({ home: false });
    app.answer({ home: false });
    await waitFor(() => expect(app.taken).toHaveLength(1));
    // Ready the moment the page was left: still no chat in front of them.
    expect(app.taken[0].start).toBeTruthy();
    act(() => app.taken[0].sender?.onResult('not-sent'));
    await settle();
    app.show({ home: true });
    await waitFor(() => expect(field().value).toBe('List the free berths'));
    expect(screen.getByText('berths.txt')).toBeTruthy();
    await settle();
    expect(app.taken).toHaveLength(1);
  });

  test('another Station gets neither the start nor the message', async () => {
    const app = open();
    press();
    app.show({ home: false });
    await settle();
    app.answer({ home: false, namespace: 'ns-2' });
    await settle();
    app.show({ home: true, namespace: 'ns-2' });
    await settle();
    expect(app.taken).toHaveLength(0);
    expect(field().value).toBe('');
    app.show({ home: false });
    app.show({ home: true });
    await waitFor(() => expect(field().value).toBe('List the free berths'));
    expect(screen.getByText('Not started. Your message is kept.')).toBeTruthy();
    expect(app.taken).toHaveLength(0);
  });

  test('after a reload it still goes where it was pressed for', async () => {
    const app = open();
    state.projectsLoading = false;
    app.show({ home: true });
    const form = formOf(document.body);
    fireEvent.click(agentChip(document.body));
    const menu = await screen.findByRole(
      'dialog',
      { name: 'Choose agent' },
      { timeout: 15_000 },
    );
    fireEvent.click(
      menu.querySelector<HTMLButtonElement>('button[data-agent-slug="codex"]')!,
    );
    act(() => publishStationReachability(false));
    press();
    await settle();
    expect(form.textContent).toContain('GPT 5.4');
    // The next window remembers no choice but the one with the message.
    cleanup();
    resetWaitingStartsForTests();
    closeWindowForTests();
    resetStartChoicesForTests();
    act(() => publishStationReachability(true));
    for (const key of Object.keys(localStorage))
      if (!key.startsWith('station-start-text:')) localStorage.removeItem(key);
    const taken: NewChatIntent[] = [];
    const listener = (event: Event) => {
      event.preventDefault();
      taken.push((event as CustomEvent<NewChatIntent>).detail);
    };
    window.addEventListener('station:open-new-chat', listener);
    renderHomeUnder('ns-1');
    await waitFor(() => expect(field().value).toBe('List the free berths'));
    await waitFor(() =>
      expect(projectChip(document.body).textContent).toContain('Station'),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Start without it' }),
    );
    await waitFor(() => expect(taken).toHaveLength(1));
    expect(taken[0].selection).toMatchObject({
      context: 'station',
      agentSlug: 'codex',
    });
  });

  /** After an outage Station reads its lists again. */
  const listReadAgain = () => {
    state.agentUpdatedAt = Date.now() + 1;
  };

  test('the Agent it was pressed for is gone: no other one gets the message', async () => {
    const app = open();
    state.projectsLoading = false;
    app.show({ home: true });
    act(() => publishStationReachability(false));
    press();
    state.agents = [CODEX];
    listReadAgain();
    act(() => publishStationReachability(true));
    app.show({ home: true });
    // Back at once, so the list may still open by itself.
    expect(
      await screen.findByRole('dialog', { name: 'Choose agent' }),
    ).toBeTruthy();
    expect(screen.getByText(/^Claude isn't available any more/)).toBeTruthy();
    await settle();
    expect(app.taken).toHaveLength(0);
    expect(field().value).toBe('List the free berths');
  });

  test('after a longer wait no list opens by itself: the box says who is missing', async () => {
    const app = open();
    state.projectsLoading = false;
    app.show({ home: true });
    act(() => publishStationReachability(false));
    press();
    await settle();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000);
    try {
      state.agents = [CODEX];
      listReadAgain();
      act(() => publishStationReachability(true));
      app.show({ home: true });
      await screen.findByText(/^Claude isn't available any more/);
      await settle();
      expect(screen.queryByRole('dialog', { name: 'Choose agent' })).toBeNull();
      expect(app.taken).toHaveLength(0);
      expect(field().value).toBe('List the free berths');
    } finally {
      now.mockRestore();
    }
    // The next press asks.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(
      await screen.findByRole('dialog', { name: 'Choose agent' }),
    ).toBeTruthy();
    expect(app.taken).toHaveLength(0);
  });

  test('no Agent is left at all: one sentence says it, on the box', async () => {
    const app = open();
    state.projectsLoading = false;
    app.show({ home: true });
    act(() => publishStationReachability(false));
    press();
    state.agents = [];
    listReadAgain();
    act(() => publishStationReachability(true));
    app.show({ home: true });
    const said = await screen.findAllByText(/^Claude isn't available any more/);
    expect(said).toHaveLength(1);
    expect(screen.queryByText(/previous Agent is no longer/)).toBeNull();
    await settle();
    expect(app.taken).toHaveLength(0);
  });

  test('a second window leaves a waiting message to the first', async () => {
    open();
    press();
    await settle();
    cleanup();
    resetWaitingStartsForTests();
    const key = Object.keys(localStorage).find((name) =>
      name.startsWith('station-start-text:v1:'),
    );
    if (!key) throw new Error('The first window kept nothing.');
    closeWindowForTests();
    const other = new BroadcastChannel('station-start-text');
    onTestFinished(() => other.close());
    const asked = vi.fn();
    other.onmessage = ({ data }) => {
      if (data.here) return;
      asked(data.key);
      other.postMessage({ key: data.key, here: true });
    };
    const app = open();
    app.answer({ home: true });
    await waitFor(() => expect(asked).toHaveBeenCalled());
    await act(() => new Promise((done) => setTimeout(done, 500)));
    expect(field().value).toBe('');
    expect(app.taken).toHaveLength(0);
    expect(localStorage.getItem(key)).toBeTruthy();
  });

  test('a closed window ends the wait and keeps the message', async () => {
    open();
    press();
    await settle();
    const kept = { ...localStorage };
    cleanup();
    // The next window: nothing of this page is left but its storage.
    resetWaitingStartsForTests();
    closeWindowForTests();
    localStorage.clear();
    for (const [key, value] of Object.entries(kept))
      localStorage.setItem(key, value as string);
    const app = open();
    app.answer({ home: true });
    await waitFor(() => expect(field().value).toBe('List the free berths'));
    // The file did not outlive its window, so nothing starts without it.
    const gone = 'Not started. “berths.txt” is no longer attached.';
    expect(await screen.findByText(gone)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    fireEvent.change(field(), { target: { value: 'List every berth' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await settle();
    expect(app.taken).toHaveLength(0);
    expect(screen.getByText(gone)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start without it' }));
    await waitFor(() => expect(app.taken).toHaveLength(1));
    expect(app.taken[0].initialPrompt).toBe('List every berth');
    await settle();
    expect(app.taken).toHaveLength(1);
  });
});

describe('what is typed to start a chat survives a reload', () => {
  const field = (root: HTMLElement = document.body) =>
    within(root).getByRole<HTMLTextAreaElement>('textbox', {
      name: 'What would you like done?',
    });
  const write = (value: string, root?: HTMLElement) =>
    fireEvent.change(field(root), { target: { value } });
  /** Longer than the pause after which it is written down. */
  const pause = () => act(() => new Promise((done) => setTimeout(done, 450)));
  /** The window is loaded again: only its storage is left. */
  const reload = async () => {
    await pause();
    cleanup();
    resetWaitingStartsForTests();
    closeWindowForTests();
    resetStartChoicesForTests();
  };
  const kept = () =>
    Object.keys(localStorage).filter((key) =>
      key.startsWith('station-start-text:v1:'),
    );
  const under = (namespace: string | null, box: React.ReactNode) => (
    <AuthorityPersistenceContext.Provider
      value={{
        status: namespace ? 'verified' : 'unavailable',
        namespace,
        observation: namespace ? observed(namespace) : null,
      }}
    >
      {box}
    </AuthorityPersistenceContext.Provider>
  );
  const newChat = (onSelect = vi.fn()) => (
    <NewChatModal
      startSurface
      agents={state.agents as AgentData[]}
      projects={state.projects as ProjectMetadata[]}
      projectBindable
      projectIconBySlug={new Map()}
      onSelect={onSelect}
      onClose={vi.fn()}
    />
  );
  const boxes = [
    ['Home', () => <HomeStartComposer />],
    ['New chat', () => newChat()],
  ] as const;
  // Loaded after the first view, for the first time here.
  const slow = { timeout: 10_000 };

  test.each(boxes)(
    '%s: the text is there again, without a word',
    async (_name, box) => {
      render(under('ns-1', box()));
      write('List the free berths');
      await waitFor(() => expect(kept()).toHaveLength(1), slow);
      write('List the free berths for Saturday');
      await reload();
      render(under('ns-1', box()));
      await waitFor(
        () => expect(field().value).toBe('List the free berths for Saturday'),
        slow,
      );
      await pause();
      expect(screen.queryByText(/Not started|no longer/)).toBeNull();
      expect(kept()).toHaveLength(1);
      // Deleted by hand: nothing comes back.
      write('');
      await reload();
      expect(kept()).toHaveLength(0);
    },
  );

  test.each(boxes)(
    '%s: somebody else finds an empty box, the writer finds the text',
    async (_name, box) => {
      render(under('ns-1', box()));
      write('Only for me');
      await waitFor(() => expect(kept()).toHaveLength(1), slow);
      await reload();
      render(under('ns-2', box()));
      await pause();
      expect(field().value).toBe('');
      await reload();
      render(under('ns-1', box()));
      await waitFor(() => expect(field().value).toBe('Only for me'), slow);
    },
  );

  test.each([
    ['at once', async () => {}],
    ['after a while', pause],
  ])(
    'signing in as somebody else without a reload empties the box, too (%s)',
    async (_, meanwhile) => {
      const view = render(under('ns-1', <HomeStartComposer />));
      write('Only for me');
      fireEvent.paste(field(), {
        clipboardData: { files: [new File(['a'], 'plan.md')], items: [] },
      });
      await waitFor(() => expect(kept()).toHaveLength(1), slow);
      const show = (namespace: string | null) =>
        view.rerender(
          <QueryClientProvider client={new QueryClient()}>
            {under(namespace, <HomeStartComposer />)}
          </QueryClientProvider>,
        );
      show(null);
      await meanwhile();
      show('ns-2');
      await waitFor(() => expect(field().value).toBe(''));
      await pause();
      expect(field().value).toBe('');
      expect(screen.queryByText('plan.md')).toBeNull();
      // Nothing of it was written down for the next person.
      expect(kept()).toHaveLength(1);
      show('ns-1');
      await waitFor(() => expect(field().value).toBe('Only for me'), slow);
      expect(screen.getByText('plan.md')).toBeTruthy();
    },
  );

  test('once its chat has started, a reload brings nothing back', async () => {
    const ui = renderBoth(undefined, { only: 'home' });
    write('Start this');
    await waitFor(() => expect(kept()).toHaveLength(1), slow);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    act(() => ui.starts.at(-1)!.detail.onClosed('started'));
    await reload();
    expect(kept()).toHaveLength(0);
    ui.cleanupListener();
  });

  test('a file that is gone is named, and only that', async () => {
    render(under('ns-1', <HomeStartComposer />));
    write('Check the plan');
    fireEvent.paste(field(), {
      clipboardData: { files: [new File(['a'], 'plan.md')], items: [] },
    });
    await waitFor(() => expect(kept()).toHaveLength(1), slow);
    await reload();
    render(under('ns-1', <HomeStartComposer />));
    expect(
      await screen.findByText(
        '“plan.md” is no longer attached.',
        undefined,
        slow,
      ),
    ).toBeTruthy();
    expect(field().value).toBe('Check the plan');
  });

  test('another window gets the last text only, and no older one after it', async () => {
    // Three windows, closed one after the other.
    for (const text of ['Monday', 'Tuesday', 'Wednesday']) {
      sessionStorage.clear();
      render(under('ns-1', <HomeStartComposer />));
      await pause();
      write(text);
      await pause();
      cleanup();
      resetWaitingStartsForTests();
      closeWindowForTests();
    }
    expect(kept().length).toBeGreaterThan(0);
    sessionStorage.clear();
    const ui = renderBoth(undefined, { only: 'home' });
    await waitFor(() => expect(field().value).toBe('Wednesday'), slow);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    act(() => ui.starts.at(-1)!.detail.onClosed('started'));
    ui.cleanupListener();
    // Home again in this window, and in a new one.
    cleanup();
    render(under('ns-1', <HomeStartComposer />));
    await pause();
    expect(field().value).toBe('');
    await reload();
    sessionStorage.clear();
    render(under('ns-1', <HomeStartComposer />));
    await pause();
    expect(field().value).toBe('');
  });

  test.each([
    ['a day', 25, 'another window', '', 1],
    ['a day', 25, 'the same tab', 'Written long ago', 1],
    ['a week', 24 * 8, 'another window', '', 0],
  ])(
    'older than %s (%i hours), in %s',
    async (_age, hours, window_, shown, left) => {
      render(under('ns-1', <HomeStartComposer />));
      write('Written long ago');
      await waitFor(() => expect(kept()).toHaveLength(1), slow);
      await reload();
      const [key] = kept();
      const old = JSON.parse(localStorage.getItem(key!)!);
      localStorage.setItem(
        key!,
        JSON.stringify({ ...old, at: Date.now() - hours * 3_600_000 }),
      );
      if (window_ === 'another window') sessionStorage.clear();
      render(under('ns-1', <HomeStartComposer />));
      await pause();
      expect(field().value).toBe(shown);
      expect(kept()).toHaveLength(left);
    },
  );

  test('a window that dies while it takes a text over leaves it there', async () => {
    render(under('ns-1', <HomeStartComposer />));
    write('Still there');
    await waitFor(() => expect(kept()).toHaveLength(1), slow);
    await reload();
    // At every moment of taking it over, the text is in the storage.
    render(under('ns-1', <HomeStartComposer />));
    for (let look = 0; look < 25 && field().value === ''; look += 1) {
      expect(
        kept().map((key) => JSON.parse(localStorage.getItem(key)!).text),
      ).toEqual(['Still there']);
      await act(() => new Promise((done) => setTimeout(done, 20)));
    }
    expect(field().value).toBe('Still there');
  });

  test('two windows that take the same text at once: one of them gets it', async () => {
    render(under('ns-1', <HomeStartComposer />));
    write('Only once');
    await waitFor(() => expect(kept()).toHaveLength(1), slow);
    await reload();
    sessionStorage.clear();
    const [key] = kept();
    const before = JSON.parse(localStorage.getItem(key!)!).by;
    render(under('ns-1', <HomeStartComposer />));
    // The other one writes its name right after ours.
    await waitFor(
      () => {
        const now = JSON.parse(localStorage.getItem(key!)!);
        expect(now.by).not.toBe(before);
        localStorage.setItem(
          key!,
          JSON.stringify({ ...now, by: 'the other window' }),
        );
      },
      { interval: 5, timeout: 2_000 },
    );
    await pause();
    expect(field().value).toBe('');
    expect(JSON.parse(localStorage.getItem(key!)!).by).toBe('the other window');
  });

  test.each(boxes)(
    '%s: a text the device has no room for says so until it fits',
    async (_name, box) => {
      const setItem = Storage.prototype.setItem;
      const full = vi
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation(function (this: Storage, key, value) {
          if (value.length > 50_000)
            throw new DOMException('no room', 'QuotaExceededError');
          setItem.call(this, key, value);
        });
      try {
        render(under('ns-1', box()));
        write('a line of the log '.repeat(4_000));
        await screen.findByText(/A reload would lose this text/, {}, slow);
        expect(kept()).toHaveLength(0);
        write('Only the last line');
        await waitFor(() => expect(kept()).toHaveLength(1), slow);
        await waitFor(() =>
          expect(screen.queryByText(/A reload would lose/)).toBeNull(),
        );
      } finally {
        full.mockRestore();
      }
    },
  );

  test.each(boxes)(
    '%s: a box that is built twice while the page loads has the text',
    async (_name, box) => {
      render(under('ns-1', box()));
      write('List the free berths');
      await waitFor(() => expect(kept()).toHaveLength(1), slow);
      await reload();
      // The first one goes at different moments: with and without the text.
      for (const shown of [false, true, true]) {
        const { unmount } = render(under('ns-1', box()));
        if (shown)
          await waitFor(
            () => expect(field().value).toBe('List the free berths'),
            slow,
          );
        unmount();
      }
      render(under('ns-1', box()));
      await waitFor(
        () => expect(field().value).toBe('List the free berths'),
        slow,
      );
      await pause();
      expect(kept()).toHaveLength(1);
    },
  );

  test('two boxes at once: the second one has the text when the first one goes', async () => {
    render(under('ns-1', newChat()));
    write('List the free berths');
    await waitFor(() => expect(kept()).toHaveLength(1), slow);
    await reload();
    const first = render(under('ns-1', newChat()));
    await waitFor(
      () => expect(field(first.container).value).toBe('List the free berths'),
      slow,
    );
    const second = render(under('ns-1', newChat()));
    await pause();
    expect(field(second.container).value).toBe('');
    first.unmount();
    await waitFor(
      () => expect(field(second.container).value).toBe('List the free berths'),
      slow,
    );
    expect(kept()).toHaveLength(1);
  });

  test('a text written for no Project is found on a Project’s page, not the other way round', async () => {
    const dock = (slug?: string) => (
      <NewChatModal
        startSurface
        activeProjectSlug={slug}
        agents={state.agents as AgentData[]}
        projects={state.projects as ProjectMetadata[]}
        projectBindable
        projectIconBySlug={new Map()}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const project = (state.projects as ProjectMetadata[])[0].slug;
    render(under('ns-1', dock()));
    write('Written for no Project');
    await waitFor(() => expect(kept()).toHaveLength(1), slow);
    await reload();
    render(under('ns-1', dock(project)));
    await waitFor(
      () => expect(field().value).toBe('Written for no Project'),
      slow,
    );
    await pause();
    expect(kept()).toHaveLength(1);
    expect(screen.getByText('No project')).toBeTruthy();
    // It was only shown there: back outside the Project it is where it was.
    await reload();
    render(under('ns-1', dock()));
    await waitFor(
      () => expect(field().value).toBe('Written for no Project'),
      slow,
    );
    expect(kept()).toHaveLength(1);
    // Deleted on the Project's page, it is gone in both.
    await reload();
    render(under('ns-1', dock(project)));
    await waitFor(
      () => expect(field().value).toBe('Written for no Project'),
      slow,
    );
    write('');
    await pause();
    expect(kept()).toHaveLength(0);
  });

  test('a window that said it goes away has its text back without asking around', async () => {
    render(under('ns-1', <HomeStartComposer />));
    write('Typed right before the reload');
    window.dispatchEvent(new Event('pagehide'));
    const [key] = kept();
    const left = localStorage.getItem(key)!;
    cleanup();
    // A real page is gone by now: it writes nothing more.
    localStorage.setItem(key, left);
    resetWaitingStartsForTests();
    closeWindowForTests();
    const asked = vi.fn();
    const other = new BroadcastChannel('station-start-text');
    other.onmessage = asked;
    render(under('ns-1', <HomeStartComposer />));
    await waitFor(
      () => expect(field().value).toBe('Typed right before the reload'),
      slow,
    );
    await pause();
    other.close();
    expect(asked).not.toHaveBeenCalled();
    // It has the text again: another window that asks gets an answer.
    expect(JSON.parse(localStorage.getItem(kept()[0])!).left).toBeUndefined();
  });

  test('tabs that are loaded again together get their own text back', async () => {
    render(under('ns-1', <HomeStartComposer />));
    write('First tab');
    await waitFor(() => expect(kept()).toHaveLength(1), slow);
    const first = { ...sessionStorage };
    await reload();
    sessionStorage.clear();
    // The second tab: the first one is still there and answers.
    const [key] = kept();
    const other = new BroadcastChannel('station-start-text');
    other.onmessage = ({ data }) => {
      if (!data.here && data.key === key)
        other.postMessage({ key, here: true });
    };
    render(under('ns-1', <HomeStartComposer />));
    await pause();
    expect(field().value).toBe('');
    write('Second tab');
    await waitFor(() => expect(kept()).toHaveLength(2), slow);
    await reload();
    // Both are loaded again, and nobody answers for either.
    other.close();
    sessionStorage.clear();
    for (const [name, value] of Object.entries(first))
      sessionStorage.setItem(name, String(value));
    render(under('ns-1', <HomeStartComposer />));
    await waitFor(() => expect(field().value).toBe('First tab'), slow);
    expect(kept()).toHaveLength(2);
  });

  test('going to another page and back keeps text and files', async () => {
    const page = (home: boolean) =>
      under('ns-1', home ? <HomeStartComposer /> : <h1>Tasks</h1>);
    const client = new QueryClient();
    const view = renderView(
      <QueryClientProvider client={client}>{page(true)}</QueryClientProvider>,
    );
    write('Check the plan');
    fireEvent.paste(field(), {
      clipboardData: { files: [new File(['a'], 'plan.md')], items: [] },
    });
    await waitFor(() => expect(kept()).toHaveLength(1), slow);
    const show = (home: boolean) =>
      view.rerender(
        <QueryClientProvider client={client}>{page(home)}</QueryClientProvider>,
      );
    show(false);
    show(true);
    await waitFor(() => expect(field().value).toBe('Check the plan'), slow);
    expect(screen.getByText('plan.md')).toBeTruthy();
    expect(screen.queryByText(/no longer attached/)).toBeNull();
  });
});
