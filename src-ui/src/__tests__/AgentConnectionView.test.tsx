import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
/**
 * @vitest-environment jsdom
 */

import type { AuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { hostActionCopy } from '../components/host-action/host-action-copy';

const removeAcp = vi.hoisted(() => ({ mutate: vi.fn(), reset: vi.fn() }));

const operatorScope = {
  apiBase: 'https://operator.example.test',
  authorityKey: 'view-operator',
  isCurrent: () => true,
};
const operatorAuthority: AuthorityObservation = {
  schemaVersion: 'station.authority-observation/v1',
  environmentId: 'view-host',
  principal: { kind: 'human', id: 'human:local:operator' },
  grant: { kind: 'operator' },
};
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => operatorScope,
}));
let queryClient: QueryClient;
async function render(view: ReactElement) {
  const mounted = renderView(view, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  return mounted;
}
afterEach(() => {
  queryClient.clear();
  setClientCredentialResolver(undefined);
});

const save = vi.fn();
const clearMutate = vi.fn();
const applyMutate = vi.fn();
const enrollmentMutate = vi.fn();
const policyMutate = vi.fn();
const upsertMutate = vi.fn();
const deleteProfileMutate = vi.fn();
const resetMutate = vi.fn();
const importProfileMutate = vi.fn();
let saveFailure: Error | null = null;
/** What a successful save answers; null leaves the save unanswered. */
let saveResult: unknown = null;
const checkConnection = vi.fn();
let modelConnections: unknown[] = [];
/**
 * The device projection this page reads. `undefined` is the honest default --
 * it is what a server that has not answered yet returns, and `HostAction`
 * takes its host branch there, claiming nothing about a second machine. Each
 * test that cares sets it.
 */
let devicePresentation:
  | { deviceClass: 'host' | 'paired'; hostName: string }
  | undefined;
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => devicePresentation,
}));

/**
 * What `buildCliRuntimePrerequisites` ACTUALLY writes when the binary is
 * absent: TWO required prerequisites, the second named `<Engine> login` --
 * whose own description says the CLI must be installed BEFORE authentication
 * can be verified.
 *
 * Hand-written single-prerequisite fixtures are what let the missing-binary
 * case ship untested: no producer emits that shape, so the assertion could
 * not reach the branch it named.
 */
function museMissingBinaryConnection() {
  return {
    id: 'muse',
    kind: 'agent',
    type: 'muse',
    name: 'Muse Code',
    enabled: true,
    status: 'missing_prerequisites',
    capabilities: ['agent-runtime'],
    config: { executionClass: 'connected', providerLabel: 'Muse' },
    prerequisites: [
      {
        id: 'muse-cli',
        name: 'Muse Code CLI',
        description: 'Required to launch the Muse Code engine.',
        status: 'missing',
        category: 'required',
        installGuide: {
          steps: ['Install the Muse Code CLI and ensure `muse` is on PATH.'],
        },
      },
      {
        id: 'muse-auth',
        name: 'Muse Code login',
        description:
          'Muse Code CLI must be installed before authentication can be verified.',
        status: 'missing',
        category: 'required',
        installGuide: {
          steps: [
            'Install the Muse Code CLI and ensure `muse` is on PATH.',
            'Run `muse auth set --api-key-stdin` before starting Station.',
          ],
        },
      },
    ],
    setup: { state: 'available', detected: false, configured: false },
  };
}
let connectionQueryData: unknown = null;
/** Each engine-record read the view asked for, and whether it was enabled. */
let connectionReads: [unknown, boolean | undefined][] = [];
let appHomeProfileQueryData: unknown = null;
let credentialRecoveryQueryData: unknown = null;
let credentialRecoveryQueryError: Error | null = null;
const refetchCredentialRecovery = vi.fn();
let agentConnectionsQueryError: Error | null = null;
const refetchAgentConnections = vi.fn();
let importProfileMutationData: unknown = null;
let upsertMutationError: Error | null = null;
let deleteProfileMutationError: Error | null = null;
let enrollmentMutationError: Error | null = null;
let policyMutationError: Error | null = null;
let importProfileMutationError: Error | null = null;
let applyMutationError: Error | null = null;
const refetchEnrolment = vi.fn();

/**
 * archive#3981: the two engine reads are separate fixtures now so a test can
 * drive a state the hardcoded pair could not — a connection the `/agents`
 * inventory reports with `setup.state: 'available'`. Both default to exactly
 * what they were, so every existing case is unchanged.
 */
const DEFAULT_AGENT_CONNECTIONS: unknown[] = [
  {
    id: 'codex',
    kind: 'agent',
    type: 'codex',
    name: 'Codex',
    enabled: true,
    status: 'ready',
    description: 'Ready local Codex app.',
    capabilities: ['agent-runtime'],
    prerequisites: [],
    config: { executionClass: 'connected', providerLabel: 'Codex' },
    setup: { state: 'ready', detected: true, configured: false },
  },
  {
    id: 'station',
    kind: 'agent',
    type: 'station-agent',
    name: 'Station engine',
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    prerequisites: [],
    config: { engineId: 'station' },
    setup: { state: 'ready', detected: true, configured: false },
  },
];
const DEFAULT_AGENT_CATALOG: unknown[] = [
  {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    enabled: true,
    status: 'missing_prerequisites',
    description: 'Claude Code integration.',
    capabilities: ['agent-runtime'],
    prerequisites: [],
    config: { executionClass: 'connected', providerLabel: 'Claude' },
    setup: { state: 'available', detected: true, configured: false },
  },
];
let agentConnections: unknown[] = DEFAULT_AGENT_CONNECTIONS;
let agentCatalog: unknown[] = DEFAULT_AGENT_CATALOG;
/**
 * #592 slice 2: the merged Add-engine catalogue's second population. Empty
 * by default so every pre-existing native-only test is unchanged; tests that
 * exercise the ACP half set this explicitly.
 */
let acpRegistryEntries: unknown[] = [];
let acpRegistryPending = false;
let acpRegistryError: Error | null = null;
/**
 * The ACP bridge's live connection set — the projection that gates (and the
 * reconnect route 404s against) the detail header's Reconnect action. Empty
 * by default so non-ACP fixtures keep rendering without it.
 */
let acpBridgeConnections: unknown[] = [];
const reconnectMutate = vi.fn();
let reconnectMutationError: Error | null = null;

const acpCheck = vi.fn();
const acpInstall = vi.fn();
const startChat = vi.fn();
let unregisteredConnections: unknown[] = [];
vi.mock('../components/acp-connections/useStartChatWithEngine', () => ({
  useStartChatWithEngine: () => ({
    start: startChat,
    pending: false,
    notice: null,
  }),
}));

vi.mock('@kontourai/station-sdk', () => ({
  // The account overview names the host from the scope it reads accounts on.
  useDevicePresentation: () => devicePresentation,
  splitACPArgs: (value: string) => value.split(' ').filter(Boolean),
  joinACPArgs: (args: string[]) => args.join(' '),
  useCreateACPConnectionMutation: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useInstallACPConnectionRegistryEntryMutation: () => ({
    mutateAsync: acpInstall,
    isPending: false,
  }),
  useUpdateACPConnectionMutation: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useCheckACPConnectionMutation: () => ({
    mutateAsync: acpCheck,
    isPending: false,
  }),
  useDeleteACPConnectionMutation: () => ({
    ...removeAcp,
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  useSkillsQuery: () => ({
    data: [
      { name: 'pizza-skill', description: 'Bakes a pizza' },
      { name: 'salad-skill', description: 'Tosses a salad' },
    ],
  }),
  useEngineConnectionsQuery: () => ({
    isLoading: false,
    data: agentConnections,
    error: agentConnectionsQueryError,
    refetch: refetchAgentConnections,
  }),
  useAgentConnectionCatalogQuery: () => ({
    data: agentCatalog,
    refetch: vi.fn(),
  }),
  useAgentConnectionQuery: (id: unknown, config?: { enabled?: boolean }) => {
    connectionReads.push([id, config?.enabled]);
    return { data: connectionQueryData };
  },
  useSaveAgentConnectionMutation: (options: {
    onError?: (error: Error) => void;
    onSuccess?: (saved: unknown) => void;
  }) => ({
    mutate: (variables: unknown) => {
      save(variables);
      if (saveFailure) options.onError?.(saveFailure);
      else if (saveResult) options.onSuccess?.(saveResult);
    },
    isPending: false,
    variables: undefined,
  }),
  useDeleteAgentConnectionMutation: () => ({
    mutate: resetMutate,
    isPending: false,
  }),
  useTestAgentConnectionMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useSmokeAgentConnectionMutation: () => ({
    mutate: checkConnection,
    isPending: false,
  }),
  useModelConnectionsQuery: () => ({ data: modelConnections }),
  useReconnectACPConnectionMutation: (options: {
    onError?: (error: Error) => void;
  }) => ({
    mutate: (id: string) => {
      reconnectMutate(id);
      if (reconnectMutationError) options.onError?.(reconnectMutationError);
    },
    isPending: false,
  }),
  useAppHomeProfileQuery: () => ({ data: appHomeProfileQueryData }),
  useCredentialRecoveryQuery: () => ({
    data: credentialRecoveryQueryData,
    isLoading: false,
    isError: credentialRecoveryQueryError !== null,
    error: credentialRecoveryQueryError,
    refetch: refetchCredentialRecovery,
  }),
  useEnrolmentQuery: () => ({
    data: {
      authState: 'unknown',
      command: {
        command: 'codex',
        args: ['login'],
        env: {},
        description: 'Checks the credential entry with Codex itself.',
      },
    },
    error: null,
    isLoading: false,
    isFetching: false,
    refetch: refetchEnrolment,
  }),
  useUpsertCredentialProfileMutation: () => ({
    mutate: upsertMutate,
    isPending: false,
    error: upsertMutationError,
  }),
  useDeleteCredentialProfileMutation: () => ({
    mutate: deleteProfileMutate,
    isPending: false,
    error: deleteProfileMutationError,
  }),
  useSetCredentialProfileEnrollmentMutation: () => ({
    mutate: enrollmentMutate,
    isPending: false,
    error: enrollmentMutationError,
  }),
  useSetCredentialRecoveryAutomaticPolicyMutation: () => ({
    mutate: policyMutate,
    isPending: false,
    error: policyMutationError,
  }),
  useImportCredentialProfileSnapshotMutation: () => ({
    mutate: importProfileMutate,
    isPending: false,
    error: importProfileMutationError,
    data: importProfileMutationData,
  }),
  useApplyCredentialProfileMutation: () => ({
    mutate: applyMutate,
    isPending: false,
    error: applyMutationError,
    data: null,
  }),
  useImportAppHomeSnapshotMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
  useCreateSetupImportPreviewMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    data: null,
  }),
  useApplySetupImportMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    data: null,
  }),
  useClearAppHomeProfileMutation: () => ({
    mutate: clearMutate,
    isPending: false,
    error: null,
  }),
}));

vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({ navigate: vi.fn() });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

const checkOrder: string[] = [];
const refetchRegistry = vi.fn(async () => {
  checkOrder.push('refetch');
});
const recheckRegistry = vi.fn(
  async (): Promise<
    { status: 'rechecked'; entries: [] } | { status: 'not-permitted' }
  > => {
    checkOrder.push('recheck');
    return { status: 'rechecked', entries: [] };
  },
);
let publicRegistryStatus: unknown;
const refreshPublicRegistry = vi.fn(async () => ({
  status: 'refreshed' as const,
}));
vi.mock('../hooks/useACPConnections', () => ({
  refreshACPPublicRegistrySource: () => refreshPublicRegistry(),
  useACPPublicRegistrySource: () => ({
    data: publicRegistryStatus,
    refetch: vi.fn(),
  }),
  recheckACPConnectionRegistry: () => recheckRegistry(),
  useACPConnections: () => ({ data: acpBridgeConnections }),
  useUnregisteredACPConnections: () => ({ data: unregisteredConnections }),
  useACPConnectionProbeStatuses: () => ({ data: undefined }),
  useACPConnectionRegistry: () => ({
    data: acpRegistryEntries,
    isPending: acpRegistryPending,
    error: acpRegistryError,
    refetch: refetchRegistry,
    isFetching: false,
  }),
}));

import { AgentConnectionView } from '../views/AgentConnectionView';

describe('AgentConnectionView', () => {
  beforeEach(() => {
    acpRegistryPending = false;
    acpRegistryError = null;
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    setClientCredentialResolver(() => ({
      origin: operatorScope.apiBase,
      requestAuthority: operatorScope,
      transport: async (url) => {
        const path = new URL(String(url)).pathname;
        const reply = (data: unknown) =>
          new Response(JSON.stringify(data), {
            headers: { 'Content-Type': 'application/json' },
          });
        if (path === '/api/feature-previews')
          return reply({ success: true, data: [] });
        if (path.endsWith('/sign-in/attempt'))
          return reply({ success: true, data: null });
        if (path.endsWith('/sign-in'))
          return reply({
            success: true,
            data: {
              connectionId: path.split('/').at(-2),
              engineName: 'Command engine',
              status: {
                state: 'unauthenticated',
                source: 'refusal',
                checkable: false,
              },
              methods: [],
              credentials: [],
              allowed: { signIn: true, terminal: false },
            },
          });
        if (path.endsWith('/accounts'))
          return reply({
            success: true,
            data: {
              engine: path.includes('claude') ? 'claude' : 'codex',
              accounts: [],
              activeProfileRef: null,
            },
          });
        if (path.endsWith('/usage-rollup'))
          return reply({
            success: true,
            data: {
              window: { from: '2026-09-25', to: '2026-10-01' },
              rows: [],
              receipts: [],
              coverage: [],
            },
          });
        if (path.endsWith('/account-login'))
          return reply({ success: true, data: { login: null } });
        if (new URL(String(url)).pathname !== '/api/auth/authority')
          throw new Error('Unexpected authority fixture request');
        return new Response(JSON.stringify(operatorAuthority), {
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }));
    devicePresentation = undefined;
    resetMutate.mockClear();
    save.mockReset();
    clearMutate.mockReset();
    applyMutate.mockReset();
    enrollmentMutate.mockReset();
    policyMutate.mockReset();
    upsertMutate.mockReset();
    deleteProfileMutate.mockReset();
    importProfileMutate.mockReset();
    saveFailure = null;
    saveResult = null;
    agentConnections = DEFAULT_AGENT_CONNECTIONS;
    agentCatalog = DEFAULT_AGENT_CATALOG;
    acpRegistryEntries = [];
    publicRegistryStatus = undefined;
    acpBridgeConnections = [];
    unregisteredConnections = [];
    connectionReads = [];
    acpCheck.mockReset();
    acpInstall.mockReset();
    startChat.mockReset();
    reconnectMutate.mockReset();
    reconnectMutationError = null;
    connectionQueryData = null;
    appHomeProfileQueryData = null;
    credentialRecoveryQueryData = null;
    credentialRecoveryQueryError = null;
    refetchCredentialRecovery.mockReset();
    agentConnectionsQueryError = null;
    refetchAgentConnections.mockReset();
    importProfileMutationData = null;
    upsertMutationError = null;
    deleteProfileMutationError = null;
    enrollmentMutationError = null;
    policyMutationError = null;
    importProfileMutationError = null;
    applyMutationError = null;
    window.localStorage.clear();
  });

  // CI-R10: /connections/providers and /connections/engines both rendered the
  // H1 "Providers" and the breadcrumb CONNECTIONS / PROVIDERS, so four paths
  // produced one indistinguishable title. The engines route owns the noun the
  // redirect table already treats as canonical.
  /**
   * archive#3981, reported from an upgraded Nightly: engines detected and
   * ready, `Connections -> Engines` rendering zero rows, and `Add engine`
   * claiming every provider was already listed. No UI path existed to persist
   * a detected engine.
   *
   * The two surfaces read the same inventory and subtract it differently. The
   * list drops `setup.state === 'available'` rows (right: `available` means
   * supported-but-not-yet-added, so it is not a configured engine). The Add
   * catalogue then subtracts EVERY id in that same inventory — including the
   * rows the list just dropped — so an `available` engine is removed from
   * both, and the emptied catalogue asserts the opposite of what the reader
   * can see beside it.
   */
  test('an engine the list drops as not-yet-added is still offered in Add', async () => {
    agentConnections = [
      ...DEFAULT_AGENT_CONNECTIONS,
      {
        id: 'muse',
        kind: 'agent',
        type: 'muse',
        name: 'Muse',
        enabled: true,
        status: 'ready',
        description: 'Detected locally, not yet added.',
        capabilities: ['agent-runtime'],
        prerequisites: [],
        config: { executionClass: 'connected', providerLabel: 'Muse' },
        setup: { state: 'available', detected: true, configured: false },
      },
    ];
    agentCatalog = [
      ...DEFAULT_AGENT_CATALOG,
      {
        id: 'muse',
        kind: 'agent',
        type: 'muse',
        name: 'Muse',
        enabled: true,
        status: 'ready',
        description: 'Detected locally, not yet added.',
        capabilities: ['agent-runtime'],
        prerequisites: [],
        config: { executionClass: 'connected', providerLabel: 'Muse' },
        setup: { state: 'available', detected: true, configured: false },
      },
    ];

    const { rerender } = await render(
      <AgentConnectionView onNavigate={vi.fn()} />,
    );
    // Not a configured engine, so the list is right to omit it.
    expect(screen.queryByText('Muse')).toBeNull();

    rerender(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    //.which makes Add the only place it can be reached. Being absent from
    // both is the reported dead end.
    expect(screen.getByText('Muse')).toBeTruthy();
    expect(
      screen.queryByText('Every supported engine is already listed'),
    ).toBeNull();
  });

  test('the already-listed claim is reserved for a catalogue nothing is missing from', async () => {
    // Every catalogue entry really is a configured engine here, so the
    // sentence is true and must still render.
    agentConnections = [
      {
        id: 'claude',
        kind: 'agent',
        type: 'claude',
        name: 'Claude Code',
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
        prerequisites: [],
        config: { executionClass: 'connected', providerLabel: 'Claude' },
        setup: { state: 'ready', detected: true, configured: true },
      },
    ];

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    expect(
      screen.getByText('Every supported engine is already listed'),
    ).toBeTruthy();
    // #592 slice 2, review M4b: the manual escape hatch is not part of the
    // "supported engine" claim above — it must still be there, and usable,
    // when both catalog populations are exhausted.
    expect(screen.getByText('Custom engine')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Set up custom engine' }),
    ).toBeTruthy();
  });

  // #592 slice 2, review M4a: `hasCatalogEntries` reads
  // `connections.length > 0 || commandEntries.length > 0` — a rewrite that
  // silently dropped the `commandEntries` term (checking only the native
  // population) would still pass every OTHER test in this file, since none
  // of them exercises "native empty, ACP non-empty" on its own. This is the
  // one that would catch it.
  test('the empty-state claim requires both populations exhausted, not just the native one', async () => {
    agentCatalog = [];
    acpRegistryEntries = [
      {
        id: 'kiro',
        name: 'Kiro CLI',
        command: 'kiro',
        installed: false,
        detected: true,
      },
    ];

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    expect(
      screen.queryByText('Every supported engine is already listed'),
    ).toBeNull();
    expect(screen.getByText('Kiro CLI')).toBeTruthy();
  });

  test('titles the engines route Engines, not Providers', async () => {
    await render(<AgentConnectionView onNavigate={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Engines' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Providers' })).toBeNull();
    // The breadcrumb reads CONNECTIONS / ENGINES too; nothing on this route
    // says "Providers" any more.
    expect(screen.queryAllByText('Providers')).toHaveLength(0);
    expect(screen.getAllByText('Engines').length).toBeGreaterThan(1);
  });

  // archive#771 regression: `useEngineConnectionsQuery`'s isLoading was
  // consulted by `SplitPaneLayout`'s `loading` prop but its error was never
  // passed through, so a settled read failure rendered the same "no engines"
  // empty state as a host with none configured — no error, no retry.
  test('renders the engines list error state with retry when the connections query fails', async () => {
    agentConnections = [];
    agentConnectionsQueryError = new Error('engines unavailable');

    await render(<AgentConnectionView onNavigate={vi.fn()} />);

    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('engines unavailable')).toBeNull();
    expect(screen.queryByText('Codex')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchAgentConnections).toHaveBeenCalledTimes(1);
  });

  // The section frame owns this section's single add action and reaches the
  // catalogue by route (`/connections/engines/new`), not by an in-view button
  // so the route is what these two drive now.
  test('a connected ACP engine row draws its saved icon, not initials', async () => {
    agentConnections = [
      {
        id: 'kiro-kas',
        kind: 'agent',
        type: 'acp',
        name: 'Kiro (KAS)',
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
        prerequisites: [],
        // What connection-inspector projects for a saved built-in.
        config: { engineId: 'acp', icon: 'brand:kiro' },
        setup: { state: 'ready', detected: true, configured: true },
      },
    ];
    const { container } = await render(
      <AgentConnectionView onNavigate={vi.fn()} />,
    );
    expect(screen.getByText('Kiro (KAS)')).toBeTruthy();
    expect(container.querySelector('.brand-icon--kiro')).toBeTruthy();
    expect(screen.queryByText('KK')).toBeNull();
  });

  test('keeps available apps in Add and shows the Station engine returned by the API', async () => {
    const { rerender } = await render(
      <AgentConnectionView onNavigate={vi.fn()} />,
    );

    expect(screen.getByText('Codex')).toBeTruthy();
    expect(screen.queryByText('Claude Code')).toBeNull();
    expect(screen.getByText('Station engine')).toBeTruthy();

    rerender(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    expect(
      screen.getByRole('heading', { name: 'Choose an engine' }),
    ).toBeTruthy();
    expect(screen.getByText('Claude Code')).toBeTruthy();
    // #592 slice 2: the bespoke Detected/Available chip retired in favor of
    // the same ProviderReadiness vocabulary every other picker uses —
    // `setup.state: 'available', detected: true` reads "Found, not
    // connected" everywhere else on Connections.
    expect(screen.getByText('Found, not connected')).toBeTruthy();
    expect(screen.queryByText('Station engine')).toBeNull();

    // #592 slice 2 review M3: bare "Add" is ambiguous with more than one row
    // in the catalogue — the accessible name carries the engine's own name.
    // Choosing it opens its confirm step in place; nothing is saved yet.
    fireEvent.click(screen.getByRole('button', { name: 'Add Claude Code' }));
    expect(save).not.toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { name: 'Add Claude Code' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add Claude Code' }));
    expect(save).toHaveBeenCalledWith({
      connection: expect.objectContaining({ id: 'claude' }),
      isNew: false,
    });
  });

  // One journey: a native engine's confirm, Checking and result all stay in
  // the Add pane, and Ready offers a chat with that engine.
  test('a native engine added from the catalogue lands on its result in place and offers a chat', async () => {
    saveResult = {
      ...(DEFAULT_AGENT_CATALOG[0] as object),
      status: 'ready',
      prerequisites: [],
      setup: { state: 'ready', detected: true, configured: true },
    };
    const onNavigate = vi.fn();
    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={onNavigate} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add Claude Code' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Claude Code' }));

    expect(screen.getByRole('status').textContent).toContain('Ready');
    fireEvent.click(
      screen.getByRole('button', { name: 'Start a chat with Claude Code' }),
    );
    expect(startChat).toHaveBeenCalledWith('claude', 'Claude Code');
    // No route jump on the way: the result is in the add pane.
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onNavigate).toHaveBeenCalledWith({
      type: 'connections-engine-edit',
      id: 'claude',
    });
  });

  // A native row the catalogue labels "Setup required" still adds the engine
  // and opens it, where setup continues; a bare "Add" beside that label
  // promised a usable engine.
  test('a native row that still needs setup says Add and set up', async () => {
    // The exact shape the server writes for a missing Muse CLI.
    agentCatalog = [...DEFAULT_AGENT_CATALOG, museMissingBinaryConnection()];

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    expect(screen.getByText('Setup required')).toBeTruthy();
    // The found, ready-to-connect row keeps its plain Add.
    expect(
      screen.getByRole('button', { name: 'Add Claude Code' }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Add and set up Muse Code' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add Muse Code' }));
    expect(save).toHaveBeenCalledWith({
      connection: expect.objectContaining({ id: 'muse' }),
      isNew: false,
    });
  });

  // #592 slice 2, review M1: the catalog endpoint is not
  // registration-authoritative (`AgentConnectionView.tsx`'s own
  // `isAddedEngine` doc comment) — it can carry a row this Station already
  // treats as usable that the runtime inventory has no record of adding yet.
  // Before this fix, `availableAgentApps` only excluded rows already in
  // `addedIds`; it never required the catalog row's OWN `setup.state` to be
  // `'available'`, so a `'ready'` row rendered here beside an "Add" button.
  test('a catalog row that already reads ready is not offered as an Add choice', async () => {
    agentCatalog = [
      ...DEFAULT_AGENT_CATALOG,
      {
        id: 'already-ready',
        kind: 'agent',
        type: 'already-ready-runtime',
        name: 'Already Ready',
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
        prerequisites: [],
        config: { executionClass: 'connected' },
        // Reads 'ready' on the catalog's own copy — never in
        // `agentConnections`, so nothing in the runtime inventory says this
        // is added either.
        setup: { state: 'ready', detected: true, configured: true },
      },
    ];

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    expect(screen.getByText('Claude Code')).toBeTruthy();
    expect(screen.queryByText('Already Ready')).toBeNull();
    expect(screen.queryByRole('button', { name: /Already Ready/ })).toBeNull();
  });

  // #592 slice 2: the catalogue that used to live only inside the ACP add
  // modal (reached via a second "Add engine" button the ACP section owned)
  // is now this same list's second population, sharing its readiness
  // vocabulary and continuing into the existing ACP setup route rather than
  // a second catalogue.
  test('the merged catalogue offers both populations and opens an ACP choice on its confirm step in place', async () => {
    acpRegistryEntries = [
      {
        id: 'kiro',
        name: 'Kiro CLI',
        command: 'kiro',
        description: "Kiro's coding agent, run from its kiro-cli command.",
        installed: false,
        detected: true,
      },
      {
        id: 'opencode',
        name: 'OpenCode',
        command: 'opencode',
        description: 'The open-source OpenCode coding agent.',
        installed: false,
        detected: false,
      },
      // Already configured — must not reappear as an add choice.
      {
        id: 'configured-cli',
        name: 'Configured CLI',
        command: 'configured-cli',
        installed: true,
        detected: true,
      },
    ];
    const onNavigate = vi.fn();

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={onNavigate} />,
    );

    // Native population, unchanged.
    expect(screen.getByText('Claude Code')).toBeTruthy();
    // ACP population, sharing the same readiness vocabulary.
    expect(screen.getByText('Kiro CLI')).toBeTruthy();
    expect(screen.getAllByText('Found, not connected').length).toBeGreaterThan(
      0,
    );
    expect(screen.getByText('OpenCode')).toBeTruthy();
    expect(screen.getByText('Not installed')).toBeTruthy();
    expect(screen.queryByText('Configured CLI')).toBeNull();
    // The always-available manual escape hatch.
    expect(screen.getByText('Custom engine')).toBeTruthy();

    expect(
      screen.getByRole('button', { name: 'Set up OpenCode' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Check again for OpenCode' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Connect OpenCode' }),
    ).toBeNull();

    // #592 slice 2 review M3: bare "Connect" is ambiguous across rows — the
    // accessible name carries the engine's own name too. Choosing it opens
    // its confirm step in this pane: no route, no second catalogue.
    fireEvent.click(screen.getByRole('button', { name: 'Connect Kiro CLI' }));
    expect(onNavigate).not.toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { name: 'Connect Kiro CLI' }),
    ).toBeTruthy();
    expect(screen.getByText(/Saves a connection to Kiro CLI/)).toBeTruthy();
    expect(screen.queryByText('Custom engine')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Connect Kiro CLI' }));
    expect(acpInstall).toHaveBeenCalledWith('kiro');

    // Leaving while it checks cancels nothing and returns to the list.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onNavigate).toHaveBeenCalledWith({ type: 'connections-engines' });
  });

  test.each([undefined, 'antigravity'])(
    'engine setup %s waits for discovery and offers retry after a failed read',
    async (addChoiceId) => {
      acpRegistryEntries = [];
      acpRegistryPending = true;
      const mounted = await render(
        <AgentConnectionView
          selectedRuntimeId="new"
          addChoiceId={addChoiceId}
          onNavigate={vi.fn()}
        />,
      );
      expect(
        screen.queryByRole('heading', { name: 'Choose an engine' }),
      ).toBeNull();
      expect(screen.queryByText('Engine not found')).toBeNull();
      acpRegistryPending = false;
      acpRegistryError = new Error('Discovery failed');
      mounted.rerender(
        <AgentConnectionView
          selectedRuntimeId="new"
          addChoiceId={addChoiceId}
          onNavigate={vi.fn()}
        />,
      );
      expect(screen.getByText("Couldn't load engine setup")).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(refetchRegistry).toHaveBeenCalled();
      expect(acpInstall).not.toHaveBeenCalled();
    },
  );

  test('a missing engine setup target offers the catalog without substituting a custom command', async () => {
    acpRegistryEntries = [];
    agentCatalog = [];
    const onNavigate = vi.fn();
    await render(
      <AgentConnectionView
        selectedRuntimeId="new"
        addChoiceId="missing"
        onNavigate={onNavigate}
      />,
    );
    expect(screen.getByText('Engine not found')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Browse engines' }));
    expect(onNavigate).toHaveBeenCalledWith({ type: 'connections-engines' });
    expect(acpInstall).not.toHaveBeenCalled();
  });

  test('a deep link to one entry opens its confirm step in the same pane', async () => {
    acpRegistryEntries = [
      {
        id: 'kiro',
        name: 'Kiro CLI',
        command: 'kiro',
        installed: false,
        detected: true,
      },
    ];
    await render(
      <AgentConnectionView
        selectedRuntimeId="new"
        addChoiceId="kiro"
        onNavigate={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('heading', { name: 'Connect Kiro CLI' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(
      screen.getByRole('heading', { name: 'Choose an engine' }),
    ).toBeTruthy();
  });

  test('an undetected catalogue engine shows its host install recipe and re-checks on demand; a detected one does not', async () => {
    refetchRegistry.mockClear();
    acpRegistryEntries = [
      {
        id: 'goose',
        name: 'Goose',
        command: 'goose',
        installed: false,
        detected: false,
        install: {
          darwin: { command: 'brew install block-goose-cli' },
          linux: { command: 'curl -fsSL https://example.test/goose | bash' },
        },
        hostInstall: {
          command: 'brew install block-goose-cli',
          docsUrl: 'https://goose-docs.ai/docs/getting-started/installation',
        },
      },
      {
        id: 'kiro',
        name: 'Kiro CLI',
        command: 'kiro-cli',
        installed: false,
        detected: true,
        hostInstall: {
          command: 'curl -fsSL https://cli.kiro.dev/install | bash',
        },
      },
    ];

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    expect(screen.queryByTestId('engine-install-hint')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Set up Goose' }));
    const hints = screen.getAllByTestId('engine-install-hint');
    expect(hints).toHaveLength(1);
    const goose = screen.getByRole('group', { name: 'How to install Goose' });
    expect(
      within(goose).getByText('brew install block-goose-cli'),
    ).toBeTruthy();
    // The host's own recipe, not another platform's.
    expect(within(goose).queryByText(/example\.test/)).toBeNull();
    expect(
      within(goose)
        .getByRole('link', { name: 'Goose install guide' })
        .getAttribute('href'),
    ).toBe('https://goose-docs.ai/docs/getting-started/installation');
    expect(
      within(goose).getByRole('button', {
        name: 'Copy the Goose install command',
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('group', { name: 'How to install Kiro CLI' }),
    ).toBeNull();
    expect(screen.queryByText(/cli\.kiro\.dev/)).toBeNull();

    checkOrder.length = 0;
    fireEvent.click(
      within(goose).getByRole('button', { name: 'Check again for Goose' }),
    );
    // The server re-reads the login-shell PATH first, then the catalogue is read.
    await waitFor(() => expect(checkOrder).toEqual(['recheck', 'refetch']));
    // Built-in recipes carry no plugin attribution.
    expect(within(goose).queryByText(/Provided by/)).toBeNull();
  });

  test('a device without the operate scope is told why Check again could not re-check, and the list still refreshes', async () => {
    devicePresentation = { deviceClass: 'paired', hostName: 'studio-mac' };
    acpRegistryEntries = [
      {
        id: 'goose',
        name: 'Goose',
        command: 'goose',
        installed: false,
        detected: false,
        hostInstall: { command: 'brew install block-goose-cli' },
      },
    ];
    checkOrder.length = 0;
    recheckRegistry.mockImplementationOnce(async () => {
      checkOrder.push('recheck');
      return { status: 'not-permitted' };
    });

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Set up Goose' }));
    const goose = screen.getByRole('group', { name: 'How to install Goose' });
    fireEvent.click(
      within(goose).getByRole('button', { name: 'Check again for Goose' }),
    );

    await waitFor(() =>
      expect(
        within(goose).getByText(
          hostActionCopy('engine-recheck-not-permitted', devicePresentation),
        ),
      ).toBeTruthy(),
    );
    expect(checkOrder).toEqual(['recheck', 'refetch']);
  });

  test("a plugin's install command says which plugin provides it", async () => {
    acpRegistryEntries = [
      {
        id: 'acme-agent',
        name: 'Acme Agent',
        command: 'acme-agent',
        installed: false,
        detected: false,
        source: 'plugin',
        sourceName: 'acme-presets',
        hostInstall: { command: 'curl -fsSL https://acme.example/i | sh' },
      },
    ];

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Set up Acme Agent' }));
    const hint = screen.getByRole('group', {
      name: 'How to install Acme Agent',
    });
    expect(within(hint).getByText('Provided by acme-presets')).toBeTruthy();
  });

  test('on a paired device the install command names the host it has to run on', async () => {
    devicePresentation = { deviceClass: 'paired', hostName: 'studio-mac' };
    acpRegistryEntries = [
      {
        id: 'goose',
        name: 'Goose',
        command: 'goose',
        installed: false,
        detected: false,
        hostInstall: { command: 'brew install block-goose-cli' },
      },
    ];

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Set up Goose' }));
    const goose = screen.getByRole('group', { name: 'How to install Goose' });
    expect(
      within(goose).getByText(
        hostActionCopy('engine-install-command', devicePresentation),
      ),
    ).toBeTruthy();
    expect(
      within(goose).getByText('brew install block-goose-cli'),
    ).toBeTruthy();
    // HostAction's guidance replaces the host-side affordance, so the host's
    // own "this computer" wording is not on a paired screen.
    expect(
      goose.querySelector('[data-host-action="engine-install-command"]'),
    ).not.toBeNull();
    expect(
      within(goose).queryByText(
        hostActionCopy('engine-install-command', undefined),
      ),
    ).toBeNull();
  });

  test('the trailing custom entry opens the custom form in place', async () => {
    const onNavigate = vi.fn();

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={onNavigate} />,
    );

    expect(screen.getByText('Custom engine')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Set up custom engine' }),
    );
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Custom engine' })).toBeTruthy();
    expect(screen.getByLabelText('Command')).toBeTruthy();
  });

  test('reports Add catalog save failures in place', async () => {
    saveFailure = new Error('Could not add Claude Code');
    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add Claude Code' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Claude Code' }));

    expect(screen.getByRole('alert').textContent).toContain(
      'Try again in a moment.',
    );
    expect(screen.getByRole('alert').textContent).not.toContain(
      'Could not add Claude Code',
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  test.each([
    [
      'ready',
      false,
      'ready',
      [
        {
          id: 'claude-cli',
          name: 'Claude CLI',
          description: 'Claude executable available on PATH.',
          status: 'installed',
          category: 'required',
        },
      ],
      'Ready',
      null,
    ],
    [
      'configured',
      true,
      'missing_prerequisites',
      [
        {
          id: 'codex-cli',
          name: 'Codex CLI',
          description: 'Codex executable available on PATH.',
          status: 'installed',
          category: 'required',
        },
        {
          id: 'codex-auth',
          name: 'Codex sign-in',
          description: 'Sign in to Codex.',
          status: 'missing',
          category: 'required',
        },
      ],
      'Sign in required',
      'Sign in to Codex.',
    ],
    [
      'available',
      false,
      'missing_prerequisites',
      [
        {
          id: 'claude-cli',
          name: 'Claude CLI',
          description: 'Claude executable required on PATH.',
          status: 'missing',
          category: 'required',
        },
      ],
      'Setup required',
      'Claude executable required on PATH.',
    ],
  ] as const)(
    'projects the backend %s setup tuple into the provider detail',
    async (state, configured, status, prerequisites, readiness, detail) => {
      connectionQueryData = {
        id: 'claude',
        kind: 'agent',
        type: 'claude',
        name: 'Claude Code',
        enabled: true,
        status,
        capabilities: ['agent-runtime'],
        config: { executionClass: 'connected', providerLabel: 'Claude' },
        prerequisites,
        setup: {
          state,
          detected: state !== 'available',
          configured,
        },
      };

      await render(
        <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
      );

      expect(screen.getAllByText(readiness)).not.toHaveLength(0);
      if (detail) {
        expect(screen.getAllByText(detail)).not.toHaveLength(0);
      }
    },
  );

  /*
   * The shape `buildCliRuntimePrerequisites` ACTUALLY emits when the binary is
   * absent, byte for byte: TWO required prerequisites, the second of them
   * named `<Engine> login`.
   *
   * The table above only ever fed the one-prerequisite shape, which no
   * producer writes for this state -- so the missing-binary case was never
   * exercised, and the page shipped telling a user whose engine was not
   * installed to sign in. The negative assertion is the point of the test: a
   * remedy the user cannot perform must not be named, and it must not crowd
   * out the one they can.
   */
  test('a missing engine binary reports setup, never sign-in, even though the server also reports an unmet login prerequisite', async () => {
    connectionQueryData = museMissingBinaryConnection();
    await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    expect(screen.getAllByText('Setup required')).not.toHaveLength(0);
    expect(
      screen.getAllByText('Required to launch the Muse Code engine.'),
    ).not.toHaveLength(0);
    expect(screen.queryByText('Sign in required')).toBeNull();
    expect(screen.queryByText('Sign in to finish connecting.')).toBeNull();
  });

  /*
   * The page is a REMOTE ADMINISTRATION surface: every prerequisite on it is a
   * fact about the machine Station runs on, while the person reading may be
   * holding a phone. Before this, nothing here named that machine -- so a
   * correct observation ("Muse is not installed on desktop-win") was read as a
   * broken screen, and the remedy was a POSIX shell command for a Windows box
   * the reader was not sitting at.
   *
   * Compared against `hostActionCopy` rather than a transcribed sentence: the
   * map is the single source, so this asserts ADOPTION. Re-wording the map
   * must not fail this test; failing to go through the map must.
   */
  test('a paired device is told which machine the engine is missing from', async () => {
    devicePresentation = { deviceClass: 'paired', hostName: 'desktop-win' };
    connectionQueryData = museMissingBinaryConnection();

    await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    const expected = hostActionCopy('engine-missing', devicePresentation);
    expect(expected).toContain('desktop-win');
    expect(screen.getAllByText(expected)).not.toHaveLength(0);
  });

  test('on the host the same state names no second machine', async () => {
    devicePresentation = { deviceClass: 'host', hostName: 'desktop-win' };
    connectionQueryData = museMissingBinaryConnection();

    await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    // Branch 1: there is no second machine to name, so the page must not
    // start talking about one.
    expect(screen.queryByText(/desktop-win/)).toBeNull();
    expect(screen.getAllByText('Setup required')).not.toHaveLength(0);
  });

  /*
   * The rail used to be three static spans with the first hardcoded complete,
   * so it rendered identically for a working engine and a broken one. These
   * two cases differ ONLY in the engine's state, so they fail if the rail goes
   * back to being decoration.
   */
  test('the setup rail stops at Connect while a prerequisite blocks the engine', async () => {
    connectionQueryData = museMissingBinaryConnection();

    const { container } = await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    const steps = [
      ...container.querySelectorAll('.provider-detail__progress-step'),
    ];
    expect(steps.map((step) => step.textContent)).toEqual([
      'Choose',
      'Connect',
      'Ready',
    ]);
    const complete = steps.map((step) =>
      step.classList.contains('provider-detail__progress-step--complete'),
    );
    expect(complete).toEqual([true, false, false]);
    // Exactly one step is announced as current, and it is the first incomplete.
    const current = steps.filter(
      (step) => step.getAttribute('aria-current') === 'step',
    );
    expect(current).toHaveLength(1);
    expect(current[0]?.textContent).toBe('Connect');
  });

  test('a ready engine completes every step and announces none as current', async () => {
    connectionQueryData = {
      ...museMissingBinaryConnection(),
      status: 'ready',
      prerequisites: [
        {
          id: 'muse-cli',
          name: 'Muse Code CLI',
          description: 'Required to launch the Muse Code engine.',
          status: 'installed',
          category: 'required',
        },
      ],
      setup: { state: 'ready', detected: true, configured: true },
    };

    const { container } = await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    const steps = [
      ...container.querySelectorAll('.provider-detail__progress-step'),
    ];
    expect(
      steps.map((step) =>
        step.classList.contains('provider-detail__progress-step--complete'),
      ),
    ).toEqual([true, true, true]);
    expect(
      steps.filter((step) => step.getAttribute('aria-current') === 'step'),
    ).toHaveLength(0);
  });

  // #3162: the public registry's listings are their own group, never mixed
  // into Station's own engines, and an entry that cannot connect here stays
  // listed with its reason.
  test('lists public registry engines in their own group with publisher, version and availability', async () => {
    publicRegistryStatus = {
      enabled: true,
      origin: 'cache',
      fetchedAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
      checkedAt: new Date(Date.now() - 60_000).toISOString(),
      lastError: 'The registry could not be reached.',
      refreshing: false,
      refused: [],
    };
    acpRegistryEntries = [
      {
        id: 'goose',
        name: 'Goose',
        command: 'goose',
        installed: false,
        detected: true,
        source: 'core',
        publicRegistry: {
          id: 'goose',
          version: '1.55.0',
          publishers: ['Block'],
          distributions: ['binary'],
          binaryPlatforms: ['darwin-aarch64'],
        },
      },
      {
        id: 'stakpak',
        name: 'Stakpak',
        command: 'stakpak',
        args: ['acp'],
        installed: false,
        detected: true,
        source: 'registry',
        sourceName: 'Public agent registry',
        publicRegistry: {
          id: 'stakpak',
          version: '0.3.88',
          publishers: ['Stakpak Team'],
          distributions: ['binary'],
          binaryPlatforms: ['darwin-aarch64'],
          hostLaunch: { command: 'stakpak', args: ['acp'] },
        },
      },
      {
        id: 'gemini',
        name: 'Gemini CLI',
        command: '',
        installed: false,
        detected: false,
        source: 'registry',
        sourceName: 'Public agent registry',
        publicRegistry: {
          id: 'gemini',
          version: '0.65.0',
          publishers: ['Google'],
          websiteUrl: 'https://geminicli.com/docs',
          distributions: ['npx'],
          binaryPlatforms: [],
          packages: [
            {
              kind: 'npx',
              package: '@google/gemini-cli@0.65.0',
              args: ['--acp'],
            },
          ],
          unavailableReason:
            'Gemini CLI runs from the @google/gemini-cli@0.65.0 package, which Station would have to download and run (npx).',
        },
      },
    ];
    const onNavigate = vi.fn();

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={onNavigate} />,
    );

    const group = screen.getByRole('region', {
      name: 'From the public registry',
    });
    // Station's own catalogue keeps its built-in, with the listing's facts,
    // and the registry's engines appear only in their group.
    expect(within(group).queryByText('Goose')).toBeNull();
    expect(screen.getAllByText('Stakpak')).toHaveLength(1);
    expect(screen.getAllByText('Gemini CLI')).toHaveLength(1);
    expect(screen.getByText('By Block · version 1.55.0')).toBeTruthy();

    const stakpak = within(group).getByTestId('public-registry-entry-stakpak');
    expect(within(stakpak).getByText('Found')).toBeTruthy();
    expect(
      within(stakpak).getByText('By Stakpak Team · version 0.3.88'),
    ).toBeTruthy();

    const gemini = within(group).getByTestId('public-registry-entry-gemini');
    expect(within(gemini).getByText('Unavailable')).toBeTruthy();
    expect(
      within(gemini).getByText(
        /runs from the @google\/gemini-cli@0.65.0 package/,
      ),
    ).toBeTruthy();
    expect(within(gemini).queryByRole('button')).toBeNull();
    // Still inspectable: the listing's details are there to open.
    expect(within(gemini).getByText('About this listing')).toBeTruthy();
    expect(within(gemini).getByText('@google/gemini-cli@0.65.0')).toBeTruthy();
    // A link names the host it goes to.
    expect(
      within(gemini).getByRole('link', {
        name: 'Gemini CLI website (geminicli.com)',
      }),
    ).toBeTruthy();

    expect(
      within(group).getByText(
        'Offline copy, downloaded 3h ago. Registry checked 1m ago: The registry could not be reached.',
      ),
    ).toBeTruthy();
    // User copy names the engines and the registry, never the protocol.
    expect(group.textContent).not.toMatch(/\bACP\b/);
    fireEvent.click(
      within(stakpak).getByRole('button', { name: 'Review Stakpak' }),
    );
    expect(onNavigate).not.toHaveBeenCalled();
    expect(acpInstall).not.toHaveBeenCalled();
    const setup = screen.getByRole('region', { name: 'Engine setup' });
    expect(within(setup).getByText('stakpak acp')).toBeTruthy();
    await act(async () => {
      fireEvent.click(
        within(setup).getByRole('button', { name: 'Connect Stakpak' }),
      );
    });
    expect(acpInstall).toHaveBeenCalledWith({
      id: 'stakpak',
      confirmCommand: { command: 'stakpak', args: ['acp'] },
    });
  });

  test('an added engine whose public listing changed shows the update without applying it', async () => {
    acpBridgeConnections = [{ id: 'stakpak', name: 'Stakpak' }];
    connectionQueryData = {
      id: 'stakpak',
      kind: 'agent',
      type: 'acp',
      name: 'Stakpak',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'ready', detected: true, configured: true },
    };
    acpRegistryEntries = [
      {
        id: 'stakpak',
        name: 'Stakpak',
        command: 'stakpak',
        installed: true,
        source: 'registry',
        publicRegistry: {
          id: 'stakpak',
          version: '0.3.88',
          publishers: ['Stakpak Team'],
          distributions: ['binary'],
          binaryPlatforms: [],
          hostLaunch: { command: 'stakpak', args: ['acp'] },
          update: { version: '0.3.88', command: 'stakpak', args: ['acp'] },
        },
      },
    ];

    await render(
      <AgentConnectionView selectedRuntimeId="stakpak" onNavigate={vi.fn()} />,
    );

    expect(screen.getByRole('region', { name: 'Sign-in' })).toBeTruthy();
    expect(screen.getByText('Not signed in')).toBeTruthy();
    const notice = screen.getByTestId('public-registry-update');
    expect(notice.textContent).toContain(
      'The public registry now lists Stakpak version 0.3.88, run as stakpak acp.',
    );
    expect(notice.textContent).toContain('Your saved connection is unchanged');
    expect(save).not.toHaveBeenCalled();
  });

  // The refusal sentence (enriched-agents.ts) names the setup page as the
  // first path to the handshake retry — so the setup page has to actually
  // carry the action. The bridge's live connection set is the gate: it is
  // the same projection the reconnect route 404s against.
  test('an ACP-managed engine offers the handshake reconnect in place', async () => {
    acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
    connectionQueryData = {
      id: 'opencode',
      kind: 'agent',
      type: 'acp',
      name: 'OpenCode',
      enabled: true,
      status: 'degraded',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      // What `runtimeSetupState` writes for a saved engine that is not ready.
      setup: { state: 'configured', detected: true, configured: true },
    };

    await render(
      <AgentConnectionView selectedRuntimeId="opencode" onNavigate={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry check' }));
    expect(reconnectMutate).toHaveBeenCalledWith('opencode');
  });

  /** A turned-off Codex whose models were not listed because it is off. */
  const offCodex = (source: 'none' | 'live' = 'none') => ({
    id: 'codex',
    kind: 'agent',
    type: 'codex',
    name: 'Codex',
    enabled: false,
    status: 'disabled',
    capabilities: ['agent-runtime'],
    prerequisites: [],
    config: { engineId: 'codex' },
    setup: { state: 'configured', detected: true, configured: true },
    runtimeCatalog: {
      source,
      fetchedAt: null,
      reason:
        source === 'none'
          ? 'Station lists this engine’s models once it is turned on.'
          : null,
      models:
        source === 'live' ? [{ id: 'm1', name: 'M1', originalId: 'm1' }] : [],
      builtInModels: [],
    },
  });

  test('a turned-off engine says its models are listed when it is on, in all four places, and Refresh models is disabled', async () => {
    agentConnections = [offCodex(), ...DEFAULT_AGENT_CONNECTIONS.slice(1)];
    connectionQueryData = offCodex();
    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );

    // The list row, and the Models tile.
    expect(screen.getByText('Models listed when on')).toBeTruthy();
    expect(screen.getByText('Listed when on')).toBeTruthy();
    // Refresh is disabled and says why.
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh models' })
        .disabled,
    ).toBe(true);
    expect(
      screen.getByText('Turn this engine on to list its models.'),
    ).toBeTruthy();
    // Advanced: the catalogue value keeps the reason line, and the models help.
    fireEvent.click(screen.getByText('Advanced'));
    expect(screen.getByText('Not read while off')).toBeTruthy();
    expect(
      screen.getByText(
        'Station lists this engine’s models once it is turned on.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('Not listed while this engine is off.'),
    ).toBeTruthy();
    // Station's own engine row has no catalogue and says so; Codex's row does not.
    expect(screen.getAllByText('No model catalog')).toHaveLength(1);
    expect(screen.queryByText('No models reported.')).toBeNull();
  });

  test('the optional sign-in row Station reports for an off engine shows a neutral "Not checked" chip, and real errors keep their label', async () => {
    const off = {
      ...offCodex(),
      prerequisites: [
        {
          id: 'codex-cli',
          name: 'Codex CLI',
          description: 'Required to launch the Codex engine.',
          status: 'installed',
          category: 'required',
        },
        {
          id: 'codex-auth',
          name: 'Codex login',
          description:
            'Station checks the Codex sign-in once this engine is turned on.',
          status: 'error',
          category: 'optional',
        },
        {
          id: 'codex-extra',
          name: 'Codex extra',
          description: 'A required check that really failed.',
          status: 'error',
          category: 'required',
        },
      ],
    };
    agentConnections = [off, ...DEFAULT_AGENT_CONNECTIONS.slice(1)];
    connectionQueryData = off;
    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );
    fireEvent.click(screen.getByText('Advanced'));

    // The Prerequisites list only: a blocking row also shows in the notice.
    const list = screen.getByText('Prerequisites').closest('.editor-field');
    const chipOf = (name: string) =>
      Array.from(
        list?.querySelectorAll<HTMLElement>('.plugins__registry-name') ?? [],
      )
        .find((row) => row.textContent?.startsWith(name))
        ?.querySelectorAll<HTMLElement>('.plugins__cap');
    const login = chipOf('Codex login');
    expect(login?.[0]?.textContent).toBe('Optional');
    expect(login?.[1]?.textContent).toBe('Not checked');
    expect(login?.[1]?.className).not.toContain('plugins__cap--error');
    expect(login?.[1]?.className).not.toContain('plugins__cap--ok');
    // A required row in error keeps its label and the error style.
    const extra = chipOf('Codex extra');
    expect(extra?.[1]?.textContent).toBe('error');
    expect(extra?.[1]?.className).toContain('plugins__cap--error');
  });

  test('an engine that is on keeps its plain catalogue words and a working Refresh models', async () => {
    const on = { ...offCodex(), enabled: true, status: 'ready' };
    agentConnections = [on, ...DEFAULT_AGENT_CONNECTIONS.slice(1)];
    connectionQueryData = on;
    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );
    expect(screen.queryByText('Models listed when on')).toBeNull();
    expect(
      screen.queryByText('Turn this engine on to list its models.'),
    ).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh models' })
        .disabled,
    ).toBe(false);
  });

  // Opening a turned-off engine's page runs nothing: the sign-in panel there
  // does not check on its own (a check starts the engine's program).
  test('opening a turned-off, registered command engine posts no sign-in check', async () => {
    const posted: string[] = [];
    const reply = (data: unknown) =>
      new Response(JSON.stringify({ success: true, data }), {
        headers: { 'Content-Type': 'application/json' },
      });
    setClientCredentialResolver(() => ({
      origin: operatorScope.apiBase,
      requestAuthority: operatorScope,
      transport: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if ((init?.method ?? 'GET') === 'POST') posted.push(path);
        if (path === '/api/feature-previews') return reply([]);
        if (path.endsWith('/sign-in/attempt')) return reply(null);
        if (path.endsWith('/sign-in'))
          return reply({
            connectionId: 'opencode',
            engineName: 'OpenCode',
            // What the server answers for a connection that is off: no
            // methods and no error, because nothing was run.
            status: { state: 'unknown', source: 'none', checkable: true },
            credentials: [],
            allowed: { signIn: true, terminal: false },
          });
        return reply([]);
      },
    }));
    acpBridgeConnections = [
      { id: 'opencode', name: 'OpenCode', enabled: false },
    ];
    connectionQueryData = {
      id: 'opencode',
      kind: 'agent',
      type: 'acp',
      name: 'OpenCode',
      enabled: false,
      status: 'disabled',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'configured', detected: true, configured: true },
    };

    await render(
      <AgentConnectionView selectedRuntimeId="opencode" onNavigate={vi.fn()} />,
    );

    expect(
      await screen.findByRole('button', { name: 'Check again' }),
    ).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(posted.filter((path) => path.endsWith('/sign-in/check'))).toEqual(
      [],
    );
  });

  // A Ready engine has one check action. Retry check is the repair for a
  // failed check; beside Check connection it was a second button for the
  // same question.
  test('a Ready command engine offers Check connection, not Retry check', async () => {
    acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
    connectionQueryData = {
      id: 'opencode',
      kind: 'agent',
      type: 'acp',
      name: 'OpenCode',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'ready', detected: true, configured: true },
    };

    await render(
      <AgentConnectionView selectedRuntimeId="opencode" onNavigate={vi.fn()} />,
    );

    expect(
      screen.getByRole('button', { name: 'Check connection' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry check' })).toBeNull();
  });

  /** What GET /acp/connections/unregistered answers after a failed add. */
  const failedAdd = {
    id: 'lab',
    name: 'Lab Engine',
    command: '/opt/lab/engine',
    args: [],
    enabled: true,
    status: 'unavailable',
    modes: [],
    sessionId: null,
    mcpServers: [],
    currentModel: null,
    lastError: { phase: 'initialize', message: 'Timed out after 10000ms' },
  };

  test('a saved engine that never connected is listed on the Engines page and opens its repairs', async () => {
    unregisteredConnections = [failedAdd];
    const { rerender } = await render(
      <AgentConnectionView onNavigate={vi.fn()} />,
    );

    expect(screen.getByText('Lab Engine')).toBeTruthy();
    expect(screen.getByText('Not connected yet')).toBeTruthy();

    rerender(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );
    expect(screen.getByRole('heading', { name: 'Lab Engine' })).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('Timed out after 10000ms')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry check' })).toBeTruthy();
    // A custom engine (no catalogue entry names it) can be edited too.
    expect(screen.getByRole('button', { name: 'Edit setup' })).toBeTruthy();
  });

  test('a saved engine that never connected is not read as a registered engine', async () => {
    unregisteredConnections = [failedAdd];
    await render(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );
    expect(screen.getByRole('heading', { name: 'Lab Engine' })).toBeTruthy();
    expect(connectionReads.filter(([id]) => id === 'lab')).not.toEqual([]);
    expect(
      connectionReads.filter(([id, enabled]) => id === 'lab' && enabled),
    ).toEqual([]);
  });

  test('a successful repair keeps its Ready result until Done despite runtime registration', async () => {
    unregisteredConnections = [failedAdd];
    const connected = {
      ...failedAdd,
      status: 'available',
      lastError: undefined,
    };
    acpCheck.mockResolvedValue(connected);
    const { rerender } = await render(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );
    expect(
      screen.getByRole('button', { name: 'Sign in to Lab Engine' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry check' }));
    await waitFor(() => expect(acpCheck).toHaveBeenCalledWith('lab'));

    connectionQueryData = {
      id: 'lab',
      kind: 'agent',
      type: 'acp',
      name: 'Lab Engine',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'ready', detected: true, configured: true },
    };
    agentConnections = [connectionQueryData];
    acpBridgeConnections = [connected];
    unregisteredConnections = [];
    rerender(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );

    const setup = screen.getByRole('region', { name: 'Engine setup' });
    await waitFor(() =>
      expect(within(setup).getByRole('status').textContent).toContain('Ready'),
    );
    expect(
      within(setup).getByRole('button', {
        name: 'Start a chat with Lab Engine',
      }),
    ).toBeTruthy();
    fireEvent.click(within(setup).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('region', { name: 'Engine setup' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Check connection' }),
    ).toBeTruthy();
  });

  test('Add engine lists a saved engine that never connected, and Retry check runs in place', async () => {
    unregisteredConnections = [failedAdd];
    acpCheck.mockReturnValue(new Promise(() => {}));
    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    const catalogue = screen.getByRole('list', { name: 'Engines to add' });
    expect(within(catalogue).getByText('Lab Engine')).toBeTruthy();
    expect(within(catalogue).getByText('Not connected yet')).toBeTruthy();
    fireEvent.click(
      within(catalogue).getByRole('button', { name: 'Retry check Lab Engine' }),
    );

    await waitFor(() => expect(acpCheck).toHaveBeenCalledWith('lab'));
    expect(screen.getByRole('status').textContent).toContain(
      'Checking Lab Engine again.',
    );
  });

  test('an engine the ACP bridge does not manage offers no reconnect', async () => {
    connectionQueryData = {
      id: 'codex',
      kind: 'agent',
      type: 'codex',
      name: 'Codex',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: { executionClass: 'connected', providerLabel: 'Codex' },
      setup: { state: 'ready', detected: true, configured: false },
    };

    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );

    expect(screen.queryByRole('button', { name: 'Retry check' })).toBeNull();
  });

  test('a refused reconnect reports the engine observation in place', async () => {
    acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
    // The route's own words for a failed re-check (acp.ts).
    reconnectMutationError = new Error(
      'Could not check OpenCode. OpenCode closed the connection before it finished starting.',
    );
    connectionQueryData = {
      id: 'opencode',
      kind: 'agent',
      type: 'acp',
      name: 'OpenCode',
      enabled: true,
      status: 'degraded',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      // What `runtimeSetupState` writes for a saved engine that is not ready.
      setup: { state: 'configured', detected: true, configured: true },
    };

    await render(
      <AgentConnectionView selectedRuntimeId="opencode" onNavigate={vi.fn()} />,
    );

    refetchAgentConnections.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry check' }));
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    // The status beside it is re-read, so it does not keep claiming Ready.
    expect(refetchAgentConnections).toHaveBeenCalled();
  });

  /*
   * "Reset to defaults" is a DELETE that also unregisters the engine. It ran on
   * a single tap with no confirmation, while the less destructive "Clear this
   * app home" five fields away confirmed.
   */
  test('resetting an engine asks before it deletes', async () => {
    connectionQueryData = museMissingBinaryConnection();

    await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(resetMutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(resetMutate).toHaveBeenCalledTimes(1);
  });

  /*
   * A refetch overwrote the form unconditionally, so pressing the re-check
   * button -- or any background invalidation -- silently discarded whatever the
   * user had typed. Re-rendering with a NEW query object is exactly what the
   * effect keyed on.
   */
  test('refresh guidance follows unsaved edits through refetch and save recovery', async () => {
    connectionQueryData = museMissingBinaryConnection();

    const { rerender } = await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    const refresh = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Refresh models',
    });
    expect(refresh.disabled).toBe(false);
    expect(screen.queryByText('Save changes before refreshing.')).toBeNull();

    fireEvent.click(screen.getByText('Advanced'));
    const nameInput = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'My Muse' } });
    expect(nameInput.value).toBe('My Muse');
    expect(refresh.disabled).toBe(true);
    expect(screen.getByText('Save changes before refreshing.')).toBeTruthy();

    // A fresh object from the server, same connection: what an invalidation
    // produces.
    connectionQueryData = museMissingBinaryConnection();
    rerender(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
      'My Muse',
    );
    expect(refresh.disabled).toBe(true);
    expect(screen.getByText('Save changes before refreshing.')).toBeTruthy();

    saveFailure = new Error('The settings could not be saved.');
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(nameInput.value).toBe('My Muse');
    expect(refresh.disabled).toBe(true);
    expect(screen.getByText('Save changes before refreshing.')).toBeTruthy();

    saveFailure = null;
    saveResult = { ...museMissingBinaryConnection(), name: 'My Muse' };
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
    expect(save).toHaveBeenCalledTimes(2);
    expect(refresh.disabled).toBe(false);
    expect(screen.queryByText('Save changes before refreshing.')).toBeNull();
  });

  test('selecting another engine while dirty asks before navigating', async () => {
    const muse = {
      ...museMissingBinaryConnection(),
      setup: { state: 'ready', detected: true, configured: true },
    };
    agentConnections = [...DEFAULT_AGENT_CONNECTIONS, muse];
    connectionQueryData = muse;
    const onNavigate = vi.fn();

    await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={onNavigate} />,
    );

    fireEvent.click(screen.getByText('Advanced'));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'My Muse' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Codex/ }));

    expect(screen.getByText('Unsaved Changes')).toBeTruthy();
    expect(onNavigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onNavigate).toHaveBeenCalledWith({
      type: 'connections-engine-edit',
      id: 'codex',
    });
  });

  test('selecting a different engine re-seeds the form even after an edit', async () => {
    connectionQueryData = museMissingBinaryConnection();

    const { rerender } = await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    fireEvent.click(screen.getByText('Advanced'));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'My Muse' },
    });

    connectionQueryData = {
      ...museMissingBinaryConnection(),
      id: 'codex',
      name: 'Codex',
    };
    rerender(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );

    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
      'Codex',
    );
  });

  test('claude shows an accessible skills-materialization multiselect, off by default, that saves the selected ids', async () => {
    connectionQueryData = {
      id: 'claude',
      kind: 'agent',
      type: 'claude',
      name: 'Claude Code',
      enabled: true,
      status: 'ready',
      description: 'Claude Code integration.',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {
        executionClass: 'connected',
        providerLabel: 'Claude',
        provideSkills: [],
      },
      setup: { state: 'ready', detected: true, configured: false },
    };

    await render(
      <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
    );

    fireEvent.click(screen.getByText('Advanced'));
    expect(screen.getByText('Skills materialization')).toBeTruthy();
    const pizzaCheckbox = screen.getByRole('checkbox', {
      name: /pizza-skill/,
    });
    expect((pizzaCheckbox as HTMLInputElement).checked).toBe(false);

    fireEvent.click(pizzaCheckbox);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(save).toHaveBeenCalledWith({
      connection: expect.objectContaining({
        id: 'claude',
        config: expect.objectContaining({ provideSkills: ['pizza-skill'] }),
      }),
      isNew: false,
    });
  });

  // archive#896: codex joins claude in the app-home opt-in.
  test.each([
    {
      id: 'claude',
      name: 'Claude Code',
      description: 'Claude Code integration.',
      config: { providerLabel: 'Claude', provideSkills: [] },
    },
    {
      id: 'codex',
      name: 'Codex',
      description: 'Codex app-server engine.',
      config: { providerLabel: 'Codex' },
    },
  ])(
    '$id shows the app-home opt-in, off by default, that saves the toggle',
    async ({ id, name, description, config }) => {
      connectionQueryData = {
        id,
        kind: 'agent',
        type: id,
        name,
        enabled: true,
        status: 'ready',
        description,
        capabilities: ['agent-runtime'],
        prerequisites: [],
        config: { executionClass: 'connected', ...config, useAppHome: false },
        setup: { state: 'ready', detected: true, configured: false },
      };
      const importName = `Import a snapshot of your global ${name} settings`;

      await render(
        <AgentConnectionView selectedRuntimeId={id} onNavigate={vi.fn()} />,
      );

      fireEvent.click(screen.getByText('Advanced'));
      const appHomeCheckbox = screen.getByRole('checkbox', {
        name: /Run sessions in a Station-managed app home/,
      });
      expect((appHomeCheckbox as HTMLInputElement).checked).toBe(false);
      // Import stays hidden until the toggle is on — never a silent action.
      expect(screen.queryByRole('button', { name: importName })).toBeNull();

      fireEvent.click(appHomeCheckbox);
      expect(screen.getByRole('button', { name: importName })).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(save).toHaveBeenCalledWith({
        connection: expect.objectContaining({
          id,
          config: expect.objectContaining({ useAppHome: true }),
        }),
        isNew: false,
      });
    },
  );

  test('a configured home overrides the app-home opt-in and leaves an unused profile clearable', async () => {
    connectionQueryData = {
      id: 'claude',
      kind: 'agent',
      type: 'claude',
      name: 'Claude Code',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: { configHome: '  ~/.custom-claude  ', useAppHome: true },
      setup: { state: 'ready', detected: true, configured: false },
    };
    appHomeProfileQueryData = {
      profileDir: '/station/app-homes/claude',
      exists: true,
      seededFrom: 'empty',
      authState: 'unauthenticated',
      keychainAuthPossible: false,
      usage: { sizeBytes: 2048, entryCount: 3, truncated: false },
    };

    await render(
      <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
    );
    fireEvent.click(screen.getByText('Advanced'));

    const appHomeCheckbox = screen.getByRole<HTMLInputElement>('checkbox', {
      name: /Run sessions in a Station-managed app home/,
    });
    expect(appHomeCheckbox.checked).toBe(false);
    expect(appHomeCheckbox.disabled).toBe(true);
    expect(screen.getByText(/custom home is configured/)).toBeTruthy();
    expect(screen.queryByText(/custom-claude/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Import a snapshot/ }),
    ).toBeNull();
    expect(screen.getByText(/across 3 items/)).toBeTruthy();
    const clearButton = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Clear this app home',
    });
    expect(clearButton.disabled).toBe(false);
  });

  // archive#896: bounded profile GC — usage report + explicit clear.
  test('the app home clear action confirms before calling the clear mutation', async () => {
    connectionQueryData = {
      id: 'claude',
      kind: 'agent',
      type: 'claude',
      name: 'Claude Code',
      enabled: true,
      status: 'ready',
      description: 'Claude Code integration.',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {
        executionClass: 'connected',
        providerLabel: 'Claude',
        provideSkills: [],
        useAppHome: true,
      },
      setup: { state: 'ready', detected: true, configured: false },
    };
    appHomeProfileQueryData = {
      profileDir: '/station/app-homes/claude',
      exists: true,
      seededFrom: 'empty',
      authState: 'unauthenticated',
      keychainAuthPossible: false,
      usage: { sizeBytes: 2048, entryCount: 3, truncated: false },
    };

    await render(
      <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
    );

    fireEvent.click(screen.getByText('Advanced'));
    // Disabled while the toggle is on — must be turned off and saved first.
    const clearButton = screen.getByRole('button', {
      name: 'Clear this app home',
    });
    expect((clearButton as HTMLButtonElement).disabled).toBe(true);

    // Turn the toggle off (unsaved) to enable the clear action.
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: /Run sessions in a Station-managed app home/,
      }),
    );
    expect((clearButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(clearButton);
    // Never window.confirm — a ConfirmModal renders and calling the
    // mutation is gated on its own explicit confirm click.
    expect(clearMutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(clearMutate).toHaveBeenCalledWith('claude');
  });

  test('removing a connected ACP engine requires confirmation and names affected Agents', async () => {
    removeAcp.mutate.mockClear();
    connectionQueryData = {
      id: 'agy',
      kind: 'agent',
      type: 'acp',
      name: 'Antigravity',
      enabled: true,
      status: 'ready',
      capabilities: [],
      prerequisites: [],
      config: { icon: 'brand:antigravity' },
      setup: { state: 'ready', detected: true, configured: true },
    };
    acpBridgeConnections = [{ id: 'agy', name: 'Antigravity' }];
    await render(
      <AgentConnectionView
        selectedRuntimeId="agy"
        onNavigate={vi.fn()}
        agents={[
          {
            slug: agentId('drafting'),
            name: 'Drafting',
            execution: { agentConnectionId: engineConnectionId('agy') },
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Manage Antigravity' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove engine' }));
    const confirmation = screen.getByRole('alertdialog', {
      name: 'Remove engine',
    });
    expect(confirmation.textContent).toContain('Drafting');
    expect(removeAcp.mutate).not.toHaveBeenCalled();
    fireEvent.click(
      within(confirmation).getByRole('button', { name: 'Remove' }),
    );
    expect(removeAcp.mutate).toHaveBeenCalledWith('agy');
  });

  test('credential recovery is manual-first, safely exposes credential entry labels, and requires explicit enrollment', async () => {
    connectionQueryData = {
      id: 'claude',
      kind: 'agent',
      type: 'claude',
      name: 'Claude Code',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: { useAppHome: true },
      setup: { state: 'ready', detected: true, configured: false },
    };
    credentialRecoveryQueryData = {
      profiles: [{ ref: 'backup-profile', label: 'Backup account' }],
      group: { profileRefs: ['backup-profile'], enrolledProfileRefs: [] },
      policy: { automatic: false },
      application: {
        capability: 'restart_resume',
        activeProfileRef: 'primary-profile',
        outcome: 'adopted',
      },
    };
    importProfileMutationData = {
      outcome: 'completed',
      copied: ['settings.json', 'commands.json'],
      skipped: [{ path: 'credentials.json', reason: 'excluded' }],
      provenanceUpdated: true,
    };

    await render(
      <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
    );

    fireEvent.click(screen.getByText('Advanced'));
    expect(screen.getByRole('heading', { name: 'Accounts' })).toBeTruthy();
    expect(screen.getByText('Active: primary-profile')).toBeTruthy();
    const automatic = screen.getByRole('checkbox', {
      name: /Switch to a backup account when this one hits/,
    }) as HTMLInputElement;
    expect(automatic.checked).toBe(false);
    const enrollment = screen.getByRole('checkbox', {
      name: 'Use as backup',
    }) as HTMLInputElement;
    expect(enrollment.checked).toBe(false);

    fireEvent.click(enrollment);
    expect(enrollmentMutate).toHaveBeenCalledWith({
      id: 'claude',
      ref: 'backup-profile',
      enrolled: true,
    });
    fireEvent.click(automatic);
    expect(policyMutate).toHaveBeenCalledWith({
      id: 'claude',
      automatic: true,
    });

    // Every form control has an accessible label, and the profile ref is
    // displayed as an opaque handle rather than a filesystem location.
    expect(
      screen.getByRole('textbox', { name: 'Account reference' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('textbox', { name: 'Label for backup-profile' }),
    ).toBeTruthy();
    expect(
      screen.queryByText(/\.station\/app-homes\/backup-profile/),
    ).toBeNull();
    expect(
      screen.getByRole('status', {
        name: 'Import result',
      }).textContent,
    ).toContain(
      'Import finished: 2 items copied, 1 item skipped. This account is marked as imported.',
    );
    expect(screen.queryByText('settings.json')).toBeNull();
    expect(screen.queryByText('credentials.json')).toBeNull();

    const includeCredentials = screen.getByRole('checkbox', {
      name: 'Also copy sign-in credentials into the account',
    }) as HTMLInputElement;
    expect(includeCredentials.checked).toBe(false);
    fireEvent.click(
      screen.getByRole('button', { name: 'Import into Backup account' }),
    );
    expect(importProfileMutate).toHaveBeenCalledWith({
      id: 'claude',
      ref: 'backup-profile',
      includeCredentials: false,
    });
  });

  test('treats a legacy credential-recovery response as empty and fail-closed instead of crashing the route', async () => {
    connectionQueryData = {
      id: 'codex',
      kind: 'agent',
      type: 'codex',
      name: 'Codex',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: { useAppHome: true },
      setup: { state: 'ready', detected: true, configured: false },
    };
    credentialRecoveryQueryData = [];

    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );

    expect(screen.getByRole('heading', { name: 'Accounts' })).toBeTruthy();
    expect(screen.getByText('None added yet.')).toBeTruthy();
    expect(
      (
        screen.getByRole('checkbox', {
          name: /Switch to a backup account when this one hits/,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
  });

  // archive#771 regression: a settled credential-recovery error used to fall
  // through to the same management UI a genuinely-empty response renders
  // ("No credential entries added yet."), with no indication the read failed.
  test('renders an error state with retry when the credential-recovery query fails', async () => {
    connectionQueryData = {
      id: 'codex',
      kind: 'agent',
      type: 'codex',
      name: 'Codex',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: { useAppHome: true },
      setup: { state: 'ready', detected: true, configured: false },
    };
    credentialRecoveryQueryData = undefined;
    credentialRecoveryQueryError = new Error('credential recovery unavailable');

    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );

    expect(screen.getByText("Couldn't load accounts")).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('credential recovery unavailable')).toBeNull();
    expect(screen.queryByText('None added yet.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchCredentialRecovery).toHaveBeenCalledTimes(1);
  });

  // One gate: recovery is unsupported unless group, policy, and application
  // state are all present AND the capability is restart_resume. The enabled
  // path is 'manual apply explains its billable verification…' below.
  test.each([
    {
      state: 'application capability is missing',
      recovery: {
        profiles: [{ ref: 'backup-profile' }],
        group: { profileRefs: ['backup-profile'], enrolledProfileRefs: [] },
        policy: { automatic: false },
      },
    },
    {
      state: 'group and policy state are missing',
      recovery: {
        profiles: [{ ref: 'backup-profile' }],
        application: { capability: 'restart_resume' },
      },
    },
    {
      state: 'the capability is unsupported',
      recovery: {
        profiles: [{ ref: 'backup-profile' }],
        group: { profileRefs: ['backup-profile'], enrolledProfileRefs: [] },
        policy: { automatic: false },
        application: { capability: 'unsupported' },
      },
      explains: true,
    },
  ])(
    'keeps automatic recovery and manual apply disabled when $state',
    async ({ recovery, explains }) => {
      connectionQueryData = {
        id: 'codex',
        kind: 'agent',
        type: 'codex',
        name: 'Codex',
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
        prerequisites: [],
        config: { useAppHome: true },
        setup: { state: 'ready', detected: true, configured: false },
      };
      credentialRecoveryQueryData = recovery;

      await render(
        <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
      );

      expect(
        (
          screen.getByRole('checkbox', {
            name: /Switch to a backup account when this one hits/,
          }) as HTMLInputElement
        ).disabled,
      ).toBe(true);
      expect(
        (
          screen.getByRole('button', {
            name: 'Switch to this account',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      if (explains) {
        expect(
          screen.getByText("This engine can't switch accounts automatically."),
        ).toBeTruthy();
      }
    },
  );

  test('manual apply explains its billable verification and only runs after confirmation', async () => {
    connectionQueryData = {
      id: 'claude',
      kind: 'agent',
      type: 'claude',
      name: 'Claude Code',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: { useAppHome: true },
      setup: { state: 'ready', detected: true, configured: false },
    };
    credentialRecoveryQueryData = {
      profiles: [{ ref: 'backup-profile', label: 'Backup' }],
      group: { profileRefs: ['backup-profile'], enrolledProfileRefs: [] },
      policy: { automatic: false },
      application: { capability: 'restart_resume' },
    };

    await render(
      <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Switch to this account' }),
    );
    expect(applyMutate).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        /One engine turn checks this account first and may be billed/,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check and switch' }));
    expect(applyMutate).toHaveBeenCalledWith({
      id: 'claude',
      ref: 'backup-profile',
      confirmed: true,
    });
  });

  test.each([
    ['rolled_back', 'Account not changed. The switch was undone.'],
    [
      'failed',
      "Station couldn't confirm the switch. Check which account is active before trying again.",
    ],
    ['rejected', "Account not changed. The switch didn't finish."],
    ['unsupported', "Account not changed. The switch didn't finish."],
  ])(
    'a %s outcome is announced as failure with what is known',
    async (outcome, message) => {
      connectionQueryData = {
        id: 'claude',
        kind: 'agent',
        type: 'claude',
        name: 'Claude Code',
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
        prerequisites: [],
        config: { useAppHome: true },
        setup: { state: 'ready', detected: true, configured: false },
      };
      credentialRecoveryQueryData = {
        profiles: [],
        group: { profileRefs: [], enrolledProfileRefs: [] },
        policy: { automatic: false },
        application: { capability: 'restart_resume', outcome },
      };

      await render(
        <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
      );

      expect(screen.getByRole('alert').textContent).toContain(message);
    },
  );

  test('deduplicates safe feedback from simultaneous credential-profile mutation failures', async () => {
    connectionQueryData = {
      id: 'claude',
      kind: 'agent',
      type: 'claude',
      name: 'Claude Code',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: { useAppHome: false },
      setup: { state: 'ready', detected: true, configured: false },
    };
    credentialRecoveryQueryData = {
      profiles: [{ ref: 'backup-profile', label: 'Backup' }],
      group: { profileRefs: ['backup-profile'], enrolledProfileRefs: [] },
      policy: { automatic: false },
      application: { capability: 'restart_resume' },
    };
    upsertMutationError = new Error('Could not save profile');
    deleteProfileMutationError = new Error('Could not remove profile');
    enrollmentMutationError = new Error('Could not update enrollment');
    policyMutationError = new Error('Could not update policy');
    importProfileMutationError = new Error('Could not import profile');
    applyMutationError = new Error('Could not apply profile');

    await render(
      <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
    );

    const errorText = screen
      .getAllByRole('alert')
      .map((alert) => alert.textContent)
      .join(' ');
    expect(errorText).toContain('Try again in a moment.');
    for (const message of [
      'Could not save profile',
      'Could not remove profile',
      'Could not update enrollment',
      'Could not update policy',
      'Could not import profile',
      'Could not apply profile',
    ]) {
      expect(errorText).not.toContain(message);
    }
  });

  test.each([
    [
      { resume: 'same-session', fork: 'replay-seed', rewind: 'none' },
      { Resume: 'Yes', Branch: 'Copies the transcript only', Rewind: 'No' },
    ],
    [
      { resume: 'none', fork: 'native', rewind: 'in-place' },
      { Resume: 'No', Branch: 'Yes', Rewind: 'Yes' },
    ],
    [
      { resume: 'none', fork: 'none', rewind: 'none' },
      { Resume: 'No', Branch: 'No', Rewind: 'No' },
    ],
  ])(
    'renders continuity dimensions as a facts list',
    async (continuity, expected) => {
      connectionQueryData = {
        id: 'claude',
        kind: 'agent',
        type: 'claude',
        name: 'Claude Code',
        enabled: true,
        status: 'ready',
        capabilities: ['agent-runtime'],
        prerequisites: [],
        config: {},
        setup: { state: 'ready', detected: true, configured: false },
        continuity,
      };
      await render(
        <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
      );
      const field = screen.getByText('Continuity').parentElement!;
      const facts = Object.fromEntries(
        Array.from(field.querySelectorAll('dt')).map((term) => [
          term.textContent,
          term.nextElementSibling?.textContent,
        ]),
      );
      expect(facts).toEqual(expected);
    },
  );

  // The row's status is a badge from the one connection verdict; the
  // subtitle carries facts. A configured engine the server reports as
  // failing read "Setup required" in the subtitle before.
  test('engine rows show the verdict as a badge, not subtitle text', async () => {
    agentConnections = [
      ...DEFAULT_AGENT_CONNECTIONS,
      {
        id: 'muse',
        kind: 'agent',
        type: 'muse',
        name: 'Muse',
        enabled: true,
        status: 'error',
        capabilities: ['agent-runtime'],
        prerequisites: [],
        config: {},
        setup: { state: 'configured', detected: true, configured: true },
      },
    ];
    const { container } = await render(
      <AgentConnectionView onNavigate={vi.fn()} />,
    );
    const rowFor = (name: string) =>
      [...container.querySelectorAll('.split-pane__item')].find(
        (row) =>
          row.querySelector('.split-pane__item-name-text')?.textContent ===
          name,
      )!;
    const badge = (name: string) =>
      rowFor(name).querySelector('.resource-status__badge');
    expect(badge('Codex')?.textContent).toBe('Ready');
    expect(badge('Muse')?.textContent).toBe('Unreachable');
    expect(badge('Muse')?.classList.contains('status-pill--negative')).toBe(
      true,
    );
    for (const name of ['Codex', 'Muse']) {
      const subtitle =
        rowFor(name).querySelector('.split-pane__item-subtitle')?.textContent ??
        '';
      expect(subtitle).not.toMatch(/Ready|Unreachable|Setup required/);
    }
  });

  /** The detail's Status tile and Ready step. */
  const detailStatus = (container: HTMLElement) => ({
    tile: [...container.querySelectorAll('.provider-detail__summary > div')]
      .find((tile) => tile.textContent?.startsWith('Status'))
      ?.querySelector('strong')?.textContent,
    readyStep: [
      ...container.querySelectorAll('.provider-detail__progress-step'),
    ].find((step) => step.textContent === 'Ready'),
  });

  // The detail read the resolver directly, which put "Ready" on a degraded
  // engine the row (and dispatch) already refused.
  test('a degraded engine detail is not Ready anywhere on the page', async () => {
    const muse = {
      id: 'muse',
      kind: 'agent',
      type: 'muse',
      name: 'Muse',
      enabled: true,
      status: 'degraded',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'ready', detected: true, configured: true },
    };
    agentConnections = [...DEFAULT_AGENT_CONNECTIONS, muse];
    connectionQueryData = muse;
    const { container } = await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );
    const { tile, readyStep } = detailStatus(container);
    expect(tile).toBe('Limited');
    expect(
      readyStep?.classList.contains('provider-detail__progress-step--complete'),
    ).toBe(false);
    expect(
      container.querySelector('.provider-detail__notice strong')?.textContent,
    ).toBe('Limited');
  });

  test('a slow command engine shows Slow to answer on its row and detail', async () => {
    const opencode = {
      id: 'opencode',
      kind: 'agent',
      type: 'acp',
      name: 'OpenCode',
      enabled: true,
      status: 'degraded',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: { acpProbeStatus: 'slow' },
      setup: { state: 'configured', detected: false, configured: true },
    };
    agentConnections = [...DEFAULT_AGENT_CONNECTIONS, opencode];
    connectionQueryData = opencode;
    const { container } = await render(
      <AgentConnectionView selectedRuntimeId="opencode" onNavigate={vi.fn()} />,
    );
    expect(
      [...container.querySelectorAll('.resource-status__badge')].map(
        (badge) => badge.textContent,
      ),
    ).toContain('Slow to answer');
    expect(detailStatus(container).tile).toBe('Slow to answer');
  });

  test('a policy-refused engine reads Not allowed in its row and its detail', async () => {
    managedPolicy.summary = {
      organization: 'Acme',
      supportUrl: null,
      lockedSettings: [],
      limits: {},
      engines: { allowed: ['claude'], acpRegistryAgents: true, pinned: [] },
    };
    // The policy names engines by `config.engineId`, as the server writes it.
    const codex = {
      ...(DEFAULT_AGENT_CONNECTIONS[0] as Record<string, unknown>),
      config: { executionClass: 'connected', engineId: 'codex' },
    };
    agentConnections = [codex, DEFAULT_AGENT_CONNECTIONS[1]];
    connectionQueryData = codex;
    const { container } = await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );
    const row = [...container.querySelectorAll('.split-pane__item')].find(
      (item) =>
        item.querySelector('.split-pane__item-name-text')?.textContent ===
        'Codex',
    )!;
    expect(row.querySelector('.resource-status__badge')?.textContent).toBe(
      'Not allowed',
    );
    expect(detailStatus(container).tile).toBe('Not allowed');
  });

  // Retry check repairs a failed check; it cannot lift a policy refusal.
  test('a policy-refused engine that is otherwise ready offers no Retry check', async () => {
    managedPolicy.summary = {
      organization: 'Acme',
      supportUrl: null,
      lockedSettings: [],
      limits: {},
      engines: { allowed: ['claude'], acpRegistryAgents: true, pinned: [] },
    };
    acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
    const opencode = {
      id: 'opencode',
      kind: 'agent',
      type: 'acp',
      name: 'OpenCode',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: { engineId: 'acp' },
      setup: { state: 'ready', detected: true, configured: true },
    };
    agentConnections = [...DEFAULT_AGENT_CONNECTIONS, opencode];
    connectionQueryData = opencode;
    const { container } = await render(
      <AgentConnectionView selectedRuntimeId="opencode" onNavigate={vi.fn()} />,
    );
    expect(detailStatus(container).tile).toBe('Not allowed');
    expect(screen.queryByRole('button', { name: 'Retry check' })).toBeNull();
  });

  test('says continuity is not reported when the connection declares none', async () => {
    connectionQueryData = {
      id: 'claude',
      kind: 'agent',
      type: 'claude',
      name: 'Claude Code',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'ready', detected: true, configured: false },
    };
    await render(
      <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
    );
    expect(screen.getByText('Continuity').parentElement?.textContent).toContain(
      'Not reported',
    );
  });
});

test('guided proxy setup saves a reference and checks only saved settings', async () => {
  modelConnections = [
    {
      id: 'proxy-home',
      kind: 'model',
      type: 'openai-compat',
      name: 'home-media',
      enabled: true,
      config: { apiKeyConfigured: true },
      capabilities: ['llm'],
      status: 'ready',
      prerequisites: [],
    },
  ];
  connectionQueryData = {
    id: 'codex',
    kind: 'agent',
    type: 'codex',
    name: 'Codex',
    enabled: true,
    capabilities: ['agent-runtime'],
    status: 'ready',
    prerequisites: [],
    config: { defaultModel: 'gpt-6.1-sol' },
    runtimeCatalog: {
      source: 'live',
      models: [
        { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', originalId: 'gpt-6.1-sol' },
      ],
    },
  };
  await render(
    <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
  );
  expect(screen.getByRole('combobox', { name: 'Default model' })).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox', { name: 'Connect through' }), {
    target: { value: 'proxy-home' },
  });
  expect(
    (
      screen.getByRole('button', {
        name: 'Check connection',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      connection: expect.objectContaining({
        config: expect.objectContaining({ proxyConnectionId: 'proxy-home' }),
      }),
    }),
  );
  const stored = save.mock.calls.at(-1)?.[0];
  expect(stored.connection.config).not.toHaveProperty('apiKey');
  expect(stored.connection.config).not.toHaveProperty('env');
  modelConnections = [];
});

// Hoisted by Vitest; kept at the end so recorded fixture line numbers hold.
const managedPolicy = vi.hoisted(() => ({ summary: undefined as unknown }));
vi.mock('../contexts/ManagedPolicyContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../contexts/ManagedPolicyContext')
  >()),
  useManagedPolicySummary: () => managedPolicy.summary,
}));
afterEach(() => {
  managedPolicy.summary = undefined;
});

// The engine page mounts the native installer; its own states are tested
// where it lives, so here it is a marker that shows who it is mounted for.
vi.mock('../components/engine-install/NativeEngineInstall', () => ({
  NativeEngineInstall: ({ engineId }: { engineId: string }) => (
    <div data-testid="native-engine-install">{engineId}</div>
  ),
}));

const nativeEngine = (type: 'claude' | 'codex', proxy?: string) => ({
  id: type,
  kind: 'agent',
  type,
  name: type === 'claude' ? 'Claude Code' : 'Codex',
  enabled: true,
  capabilities: ['agent-runtime'],
  status: 'ready',
  prerequisites: [],
  config: proxy ? { proxyConnectionId: proxy } : {},
});

test.each(['claude', 'codex'] as const)(
  'the %s page mounts its own installer',
  async (type) => {
    connectionQueryData = nativeEngine(type);
    await render(
      <AgentConnectionView selectedRuntimeId={type} onNavigate={vi.fn()} />,
    );
    expect(screen.getByTestId('native-engine-install').textContent).toBe(type);
  },
);

test('an engine reached through a proxy connection is not offered an install on this computer', async () => {
  modelConnections = [
    {
      id: 'proxy-home',
      kind: 'model',
      type: 'openai-compat',
      name: 'home-media',
      enabled: true,
      config: { apiKeyConfigured: true },
      capabilities: ['llm'],
      status: 'ready',
      prerequisites: [],
    },
  ];
  connectionQueryData = nativeEngine('codex', 'proxy-home');
  await render(
    <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
  );
  expect(screen.queryByTestId('native-engine-install')).toBeNull();
  modelConnections = [];
});
