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
  cleanup,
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
const checkFormats = vi.fn(async () => ({ formats: {}, checkedAt: 'now' }));
const importProfileMutate = vi.fn();
let saveFailure: Error | null = null;
/** A save answer that arrives only when the test releases it, as a slow server's does. */
let holdSaveAnswer = false;
let heldSaveAnswer: (() => void) | null = null;
let latestSaveOptions: {
  onError?: (error: Error, variables: unknown) => void;
  onSuccess?: (saved: unknown) => void;
} | null = null;
/** What a successful save answers; null leaves the save unanswered. */
let saveResult: unknown = null;
const checkConnection = vi.fn();
let smokeData: unknown = null;
let smokeError: Error | null = null;
const connectAndMaterialize = vi.fn();
/** The one-click ACP add fails after the server saved the connection. */
let connectFailure: Error | null = null;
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
// The Details card names the default engine; which one is the default is the
// config's business, not this page's.
vi.mock('../hooks/useNewChatDefaultEngineId', () => ({
  useNewChatDefaultEngineId: () => undefined,
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => devicePresentation,
}));
// The engine page names itself in the Customize frame's header. There is no
// frame here, so the title it publishes is captured and drawn on demand.
const published = vi.hoisted(() => ({
  last: null as { title: unknown; subtitle?: unknown } | null,
}));
vi.mock('../views/CustomizeSectionFrame', () => ({
  useCustomizeDetailHeader: (detail: {
    title: unknown;
    subtitle?: unknown;
  }) => {
    published.last = detail;
  },
}));
/** The frame's one h1 and its subtitle, drawn from what the page published. */
function frameHeader() {
  const mounted = renderView(
    <>
      <h1>{published.last?.title as ReactNode}</h1>
      <p data-testid="frame-subtitle">
        {published.last?.subtitle as ReactNode}
      </p>
    </>,
  );
  return {
    heading: screen.getByRole('heading', { level: 1 }),
    subtitle: screen.getByTestId('frame-subtitle'),
    unmount: mounted.unmount,
  };
}
/** The title the page published, drawn as the frame draws it. */
function publishedTitle(): HTMLElement {
  const mounted = renderView(
    <div data-testid="published-title">
      {published.last?.title as ReactNode}
    </div>,
  );
  return mounted.getByTestId('published-title');
}
/**
 * Opens the engine page's Advanced section, once: it is closed by default and
 * mounts its fields (and their reads) only when opened.
 */
async function openAdvanced() {
  const toggle = screen.getByRole('button', { name: 'Advanced' });
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}
/** The Runs through card, by its heading. */
function runsThroughCard(): HTMLElement {
  return screen
    .getByRole('heading', { name: 'Runs through' })
    .closest('section') as HTMLElement;
}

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
/** What the engine-record read failed with, when it did; carries its status. */
let connectionQueryError: Error | null = null;
const refetchConnection = vi.fn();
/** The sign-in options read failed, until a sign-in check asks again. */
let signInMethodsError = false;
const signInChecks: string[] = [];
/** What the accounts read answers; null is no accounts. */
let accountsFixture: unknown = null;
const updateAcp = vi.fn();
/** What the ACP settings owner answers to a change; the effective switch. */
let updateAcpAnswer: unknown = null;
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
    mutate: (
      variables: unknown,
      options?: { onSuccess?: (data: unknown) => void },
    ) => {
      updateAcp(variables);
      // The change reaches the server before the answer, and the invalidation
      // then re-reads the engine: the record the page reads is the answer.
      const answer = updateAcpAnswer as {
        enabled?: boolean;
        name?: string;
      } | null;
      const record = connectionQueryData as {
        enabled?: boolean;
        name?: string;
      } | null;
      if (
        answer &&
        record &&
        (record.enabled !== answer.enabled || record.name !== answer.name)
      )
        connectionQueryData = {
          ...(connectionQueryData as object),
          enabled: answer.enabled,
          name: answer.name,
        };
      // The default model it carried is saved with the same request.
      const model = (
        variables as { updates?: { config?: { defaultModel?: string } } }
      ).updates?.config?.defaultModel;
      if (model !== undefined && record) {
        const saved = connectionQueryData as {
          config?: Record<string, unknown>;
        };
        connectionQueryData = {
          ...saved,
          config: { ...saved.config, defaultModel: model },
        };
      }
      options?.onSuccess?.(updateAcpAnswer);
    },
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
    // A read the view did not enable returns nothing, as the real query does.
    return {
      data: config?.enabled === false ? undefined : connectionQueryData,
      isLoading: false,
      error: config?.enabled === false ? null : connectionQueryError,
      refetch: refetchConnection,
    };
  },
  useSaveAgentConnectionMutation: (options: {
    onError?: (error: Error, variables: unknown) => void;
    onSuccess?: (saved: unknown) => void;
  }) => {
    latestSaveOptions = options;
    return {
      mutate: (variables: unknown) => {
        save(variables);
        if (saveFailure) {
          const failure = saveFailure;
          // A held answer arrives later, through the options of the latest
          // render, as a pending mutation's callbacks do.
          if (holdSaveAnswer)
            heldSaveAnswer = () =>
              latestSaveOptions?.onError?.(failure, variables);
          else options.onError?.(failure, variables);
        } else if (saveResult) options.onSuccess?.(saveResult);
      },
      isPending: false,
      variables: undefined,
    };
  },
  useConnectAndMaterializeEngineMutation: () => ({
    mutate: (
      id: string,
      options?: {
        onSuccess?: (data: unknown) => void;
        onError?: (error: Error) => void;
        onSettled?: () => void;
      },
    ) => {
      connectAndMaterialize(id);
      if (connectFailure) options?.onError?.(connectFailure);
      else options?.onSuccess?.({});
      options?.onSettled?.();
    },
    isPending: false,
  }),
  useDeleteAgentConnectionMutation: () => ({
    mutate: resetMutate,
    isPending: false,
  }),
  useTestAgentConnectionMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useSmokeAgentConnectionMutation: () => ({
    mutate: checkConnection,
    isPending: false,
    data: smokeData,
    error: smokeError,
  }),
  useModelConnectionsQuery: () => ({ data: modelConnections }),
  useCheckProviderFormatsMutation: () => ({
    mutateAsync: checkFormats,
    isPending: false,
  }),
  usePluginVisibilityQuery: () => ({ isSuccess: true }),
  ProviderFormatsUnsupportedError: class extends Error {},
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
    published.last = null;
    smokeData = null;
    smokeError = null;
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
        if (path.endsWith('/sign-in') || path.endsWith('/sign-in/check')) {
          if (path.endsWith('/sign-in/check')) {
            signInChecks.push(path);
            // The check asks the engine again: this time it lists its options.
            signInMethodsError = false;
          }
          return reply({
            success: true,
            data: {
              connectionId: path
                .split('/')
                .at(path.endsWith('/check') ? -3 : -2),
              engineName: 'Command engine',
              status: {
                state: 'unauthenticated',
                source: 'refusal',
                checkable: false,
              },
              methods: signInMethodsError ? undefined : [],
              ...(signInMethodsError
                ? { methodsError: 'handshake failed' }
                : {}),
              credentials: [],
              allowed: { signIn: true, terminal: false },
            },
          });
        }
        if (path.endsWith('/accounts') && accountsFixture)
          return reply({ success: true, data: accountsFixture });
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
    connectFailure = null;
    holdSaveAnswer = false;
    heldSaveAnswer = null;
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
    signInMethodsError = false;
    signInChecks.length = 0;
    connectionQueryData = null;
    connectionQueryError = null;
    refetchConnection.mockReset();
    accountsFixture = null;
    updateAcp.mockReset();
    updateAcpAnswer = null;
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

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    // Not a configured engine, so the Engines list omits it (see
    // EnginesPage.test), which makes Add the only place it can be reached.
    // Being absent from both is the reported dead end.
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
    expect(screen.getByRole('button', { name: 'Custom engine' })).toBeTruthy();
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

  test('keeps available apps in Add and leaves the Station engine out of it', async () => {
    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    expect(
      screen.getByRole('searchbox', { name: 'Find an engine' }),
    ).toBeTruthy();
    // An engine found on this computer is in its own group, ready to add.
    const found = screen
      .getByRole('heading', { name: /^Found on this computer/ })
      .closest('section') as HTMLElement;
    expect(within(found).getByText('Claude Code')).toBeTruthy();
    expect(screen.queryByText('Station engine')).toBeNull();
  });

  // The one-click add: a found engine is saved at once, and the page goes on to
  // the engine's own page.
  test('a found engine is added in one click, and its page opens', async () => {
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

    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Add Claude Code' }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({
      connection: expect.objectContaining({ id: 'claude' }),
      isNew: false,
    });
    expect(onNavigate).toHaveBeenCalledWith({
      type: 'connections-engine-edit',
      id: 'claude',
    });
  });

  // One journey for an engine to install: its confirm, Checking and result all
  // stay in the Add pane, and Ready offers a chat with that engine.
  test('a native engine set up from its own link lands on its result in place and offers a chat', async () => {
    saveResult = {
      ...(DEFAULT_AGENT_CATALOG[0] as object),
      status: 'ready',
      prerequisites: [],
      setup: { state: 'ready', detected: true, configured: true },
    };
    const onNavigate = vi.fn();
    await render(
      <AgentConnectionView
        selectedRuntimeId="new"
        addChoiceId="claude"
        onNavigate={onNavigate}
      />,
    );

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

  // A native engine that still needs setup is not a one-click add: it is one to
  // install, and its setup continues on its own step.
  test('a native row that still needs setup is one to install, not a one-click add', async () => {
    // The exact shape the server writes for a missing Muse CLI.
    agentCatalog = [...DEFAULT_AGENT_CATALOG, museMissingBinaryConnection()];

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    // The found, ready-to-connect row keeps its plain Add.
    expect(
      screen.getByRole('button', { name: 'Add Claude Code' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Muse Code' })).toBeNull();
    const install = screen
      .getByRole('heading', { name: /^Install one/ })
      .closest('section') as HTMLElement;
    expect(
      within(install).getByText('Required to launch the Muse Code engine.'),
    ).toBeTruthy();
    fireEvent.click(within(install).getByRole('button', { name: 'Muse Code' }));
    // Not on the computer yet: the same install review and re-check a
    // command-backed engine has, and no Add that would save its settings first.
    const header = frameHeader();
    expect(header.heading.textContent).toMatch(/Muse Code$/);
    // No installer is promised: this device may not be able to run one, and
    // the body says how to install it, once.
    expect(header.subtitle.textContent).toBe(
      'Not on the computer Station runs on yet.',
    );
    expect(header.subtitle.textContent).not.toMatch(/installer/);
    header.unmount();
    expect(
      screen.getByTestId('native-engine-install').getAttribute('data-add-step'),
    ).toBe('true');
    expect(screen.queryByRole('button', { name: 'Add Muse Code' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Add / })).toBeNull();
    // Back is the one way out, and nothing was saved.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: /^Install one/ })).toBeTruthy();
  });

  test('a native engine found while its step is open becomes its add confirmation, and adding it saves then', async () => {
    agentCatalog = [...DEFAULT_AGENT_CATALOG, museMissingBinaryConnection()];
    const view = await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );
    const install = screen
      .getByRole('heading', { name: /^Install one/ })
      .closest('section') as HTMLElement;
    fireEvent.click(within(install).getByRole('button', { name: 'Muse Code' }));
    expect(screen.queryByRole('button', { name: 'Add Muse Code' })).toBeNull();

    // A look for the program finds it: the catalogue's own copy says so.
    agentCatalog = [
      ...DEFAULT_AGENT_CATALOG,
      {
        ...museMissingBinaryConnection(),
        status: 'ready',
        prerequisites: [],
        setup: { state: 'available', detected: true, configured: false },
      },
    ];
    view.rerender(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: 'Add Muse Code' })).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Add Muse Code' }));
    expect(save).toHaveBeenCalledWith({
      connection: expect.objectContaining({ id: 'muse' }),
      isNew: false,
    });
    view.unmount();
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
  test('the merged catalogue offers both populations: a found engine is one click, one to install opens its setup in place', async () => {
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

    const found = screen
      .getByRole('heading', { name: /^Found on this computer/ })
      .closest('section') as HTMLElement;
    expect(within(found).getByText('Claude Code')).toBeTruthy();
    expect(within(found).getByText('Kiro CLI')).toBeTruthy();
    const install = screen
      .getByRole('heading', { name: /^Install one/ })
      .closest('section') as HTMLElement;
    expect(within(install).getByText('OpenCode')).toBeTruthy();
    expect(screen.queryByText('Configured CLI')).toBeNull();
    // The always-available manual escape hatch.
    expect(screen.getByText('Custom engine')).toBeTruthy();

    // A found engine adds in one click and its page opens.
    fireEvent.click(screen.getByRole('button', { name: 'Add Kiro CLI' }));
    expect(connectAndMaterialize).toHaveBeenCalledWith('kiro');
    expect(onNavigate).toHaveBeenCalledWith({
      type: 'connections-engine-edit',
      id: 'kiro',
    });

    // One to install opens its setup in this pane: no route, no second catalogue.
    onNavigate.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }));
    expect(onNavigate).not.toHaveBeenCalled();
    const opencode = frameHeader();
    expect(opencode.heading.textContent).toMatch(/OpenCode$/);
    opencode.unmount();
    expect(screen.queryByText('Custom engine')).toBeNull();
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
        screen.queryByRole('searchbox', { name: 'Find an engine' }),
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

    const kiro = frameHeader();
    expect(kiro.heading.textContent).toMatch(/Kiro CLI$/);
    expect(kiro.subtitle.textContent).toBe(
      'Review what adding this engine changes.',
    );
    kiro.unmount();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(
      screen.getByRole('searchbox', { name: 'Find an engine' }),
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
    fireEvent.click(screen.getByRole('button', { name: 'Goose' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Goose' }));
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

    fireEvent.click(screen.getByRole('button', { name: 'Acme Agent' }));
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

    fireEvent.click(screen.getByRole('button', { name: 'Goose' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Custom engine' }));
    expect(onNavigate).not.toHaveBeenCalled();
    const custom = frameHeader();
    expect(custom.heading.textContent).toBe('Custom engine');
    custom.unmount();
    expect(screen.getByLabelText('Command')).toBeTruthy();
  });

  // The server saves the connection before it probes the engine, so a failed
  // probe leaves a saved record. The catalogue is refreshed (the SDK's own
  // invalidation, tested there) and then shows exactly one repair for it.
  test('a one-click add that failed after the server saved it leaves one repair path: the saved item, and no second Add, without a reload', async () => {
    acpRegistryEntries = [
      {
        id: 'kiro',
        name: 'Kiro CLI',
        command: 'kiro',
        installed: false,
        detected: true,
      },
    ];
    const view = await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: 'Add Kiro CLI' })).toBeTruthy();

    connectFailure = new Error('Kiro did not connect');
    fireEvent.click(screen.getByRole('button', { name: 'Add Kiro CLI' }));
    expect(screen.getByRole('alert').textContent).toContain(
      "Kiro CLI couldn't be added.",
    );

    // The refreshed reads: the saved, never-connected record is now listed.
    unregisteredConnections = [
      {
        id: 'kiro',
        name: 'Kiro CLI',
        command: 'kiro',
        args: ['--acp'],
        enabled: true,
        status: 'unavailable',
        modes: [],
        sessionId: null,
        mcpServers: [],
        currentModel: null,
        lastError: { phase: 'initialize', message: 'Timed out after 10000ms' },
      },
    ];
    view.rerender(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );
    const saved = screen
      .getByRole('heading', { name: /^Not connected yet/ })
      .closest('section') as HTMLElement;
    expect(
      within(saved).getByRole('button', { name: 'Retry check Kiro CLI' }),
    ).toBeTruthy();
    // One repair for the id: no second Add anywhere, and no second Retry.
    expect(screen.queryByRole('button', { name: 'Add Kiro CLI' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    const found = screen
      .getByRole('heading', { name: /^Found on this computer/ })
      .closest('section') as HTMLElement;
    expect(within(found).queryByText('Kiro CLI')).toBeNull();
  });

  test('reports a one-click add that failed in place, and Retry adds it again', async () => {
    saveFailure = new Error('Could not add Claude Code');
    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add Claude Code' }));

    expect(screen.getByRole('alert').textContent).toContain(
      "Claude Code couldn't be added.",
    );
    expect(screen.getByRole('alert').textContent).toContain(
      'Try again in a moment.',
    );
    expect(screen.getByRole('alert').textContent).not.toContain(
      'Could not add Claude Code',
    );
    save.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(save).toHaveBeenCalledTimes(1);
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
      await openAdvanced();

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
    // start talking about one. (Details states where the sign-in lives, by the
    // computer's own name; nothing else does.)
    for (const named of screen.queryAllByText(/desktop-win/))
      expect(named.closest('dd')).not.toBeNull();
    expect(screen.getAllByText('Setup required')).not.toHaveLength(0);
  });

  /*
   * An existing engine's page has no setup wizard (Choose, Connect, Ready):
   * its state is one pill beside its name, the one its row on the Engines page
   * shows. These two cases differ only in the engine's state.
   */
  test('a blocked engine says so in one pill beside its name, with no setup steps', async () => {
    connectionQueryData = museMissingBinaryConnection();

    const { container } = await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    expect(
      screen.queryByRole('navigation', { name: 'Engine setup' }),
    ).toBeNull();
    expect(container.querySelector('.provider-detail__progress')).toBeNull();
    // The one pill is in the title the page publishes to the frame's header.
    const pills = publishedTitle().querySelectorAll('.status-pill');
    expect(pills).toHaveLength(1);
    expect(pills[0].textContent).toBe('Setup required');
  });

  test('a ready engine with no sign-in check is not called signed in', async () => {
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

    await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    expect(publishedTitle().querySelector('.status-pill')?.textContent).toBe(
      'Not checked',
    );
  });

  // #3162, D2: the public registry's listings are behind "Show N more", in
  // their own sub-group, never among the six; one that cannot run here counts
  // toward "can't run here" and says why.
  test('folds public registry engines behind Show more, counts those that cannot run here, and keeps them out of the six', async () => {
    const listed = (id: string, name: string) => ({
      id,
      name,
      command: id,
      installed: false,
      detected: false,
      source: 'core' as const,
    });
    acpRegistryEntries = [
      ...['a', 'b', 'c', 'd', 'e', 'f'].map((id) =>
        listed(`engine-${id}`, `Engine ${id.toUpperCase()}`),
      ),
      listed('engine-g', 'Engine G'),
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
          distributions: ['npx'],
          binaryPlatforms: [],
          unavailableReason:
            'Gemini CLI runs from the @google/gemini-cli@0.65.0 package, which Station would have to download and run (npx).',
        },
      },
    ];
    const onNavigate = vi.fn();

    await render(
      <AgentConnectionView selectedRuntimeId="new" onNavigate={onNavigate} />,
    );

    const install = screen
      .getByRole('heading', { name: /^Install one/ })
      .closest('section') as HTMLElement;
    // Six rows, and the registry's listings are not among them.
    const rows = () =>
      within(install).queryAllByRole('button', {
        name: /^(Engine |Stakpak|Gemini)/,
      });
    expect(rows().map((row) => row.textContent)).toEqual(
      ['A', 'B', 'C', 'D', 'E', 'F'].map((id) => `Engine ${id}`),
    );
    expect(screen.queryByText('Stakpak')).toBeNull();
    expect(screen.queryByText('Gemini CLI')).toBeNull();
    // One more built-in and two registry listings are folded; one cannot run.
    expect(screen.getByRole('button', { name: 'Show 3 more' })).toBeTruthy();
    expect(
      screen.getByText("· 1 can't run here, each with the reason"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    const group = screen
      .getByRole('heading', { name: /^From the public registry/ })
      .closest('section') as HTMLElement;
    expect(within(group).getByText('Stakpak')).toBeTruthy();
    expect(within(group).getByText('Gemini CLI')).toBeTruthy();
    expect(
      within(group).getByText(
        /runs from the @google\/gemini-cli@0.65.0 package/,
      ),
    ).toBeTruthy();
    // The unavailable listing cannot be chosen; the available one is reviewed
    // first, and nothing is installed or saved.
    expect(
      within(group).queryByRole('button', { name: 'Gemini CLI' }),
    ).toBeNull();
    fireEvent.click(within(group).getByRole('button', { name: 'Stakpak' }));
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

  // The registry's source line is one quiet line under its list, behind the
  // same "Show N more" that opens the list, and its button is a link like it.
  describe('the public registry source line', () => {
    const builtIn = (letter: string) => ({
      id: `engine-${letter}`,
      name: `Engine ${letter.toUpperCase()}`,
      command: `engine-${letter}`,
      installed: false,
      detected: false,
      source: 'core' as const,
    });
    const sevenBuiltIns = () =>
      ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(builtIn);
    const stakpakListing = {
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
        binaryPlatforms: [],
        hostLaunch: { command: 'stakpak', args: ['acp'] },
      },
    };
    const status = (over: Record<string, unknown> = {}) => ({
      enabled: true,
      origin: 'network',
      fetchedAt: new Date().toISOString(),
      checkedAt: new Date().toISOString(),
      lastError: null,
      refreshing: false,
      refused: [],
      ...over,
    });

    test('sits under the registry list, after its rows, as a quiet status line with a link-style Check registry', async () => {
      acpRegistryEntries = [...sevenBuiltIns(), stakpakListing];
      publicRegistryStatus = status();

      await render(
        <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
      );
      // Nothing of the registry shows before "Show N more" opens it.
      expect(screen.queryByText(/Registry checked/)).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Check registry' }),
      ).toBeNull();
      const showMore = screen.getByRole('button', { name: 'Show 2 more' });
      const showMoreClass = showMore.className;

      fireEvent.click(showMore);
      const group = screen
        .getByRole('heading', { name: /^From the public registry/ })
        .closest('section') as HTMLElement;
      const line = within(group).getByRole('status');
      expect(line.textContent).toContain('Registry checked');
      expect(line.className).toContain('engine-catalog__quiet');
      const list = group.querySelector('.page-group__list') as HTMLElement;
      expect(list.contains(line)).toBe(false);
      expect(
        list.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const check = within(line).getByRole('button', {
        name: 'Check registry',
      });
      expect(check.className).toBe(showMoreClass);

      refreshPublicRegistry.mockClear();
      fireEvent.click(check);
      await waitFor(() =>
        expect(refreshPublicRegistry).toHaveBeenCalledTimes(1),
      );
    });

    test('keeps a failed registry read visible while Show more is open, with no listing to show', async () => {
      acpRegistryEntries = sevenBuiltIns();
      publicRegistryStatus = status({
        origin: 'none',
        fetchedAt: null,
        lastError: 'getaddrinfo ENOTFOUND registry.example',
      });

      await render(
        <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
      );
      expect(
        screen.queryByRole('heading', { name: /^From the public registry/ }),
      ).toBeNull();
      expect(
        screen.queryByText(/Could not read the public registry/),
      ).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }));
      const group = screen
        .getByRole('heading', { name: /^From the public registry/ })
        .closest('section') as HTMLElement;
      expect(within(group).getByRole('status').textContent).toContain(
        'Could not read the public registry: getaddrinfo ENOTFOUND registry.example',
      );
      expect(
        within(group).getByRole('button', { name: 'Check registry' }),
      ).toBeTruthy();
    });

    test('is not drawn at all when Station does not read the registry and lists none of it', async () => {
      acpRegistryEntries = sevenBuiltIns();
      publicRegistryStatus = status({ enabled: false, origin: 'none' });

      await render(
        <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }));

      expect(
        screen.queryByRole('heading', { name: /^From the public registry/ }),
      ).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Check registry' }),
      ).toBeNull();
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

    // The sign-in is a titled section of the page, its state a pill in the
    // section's header, not a card of its own.
    expect(
      screen.getByRole('heading', { level: 2, name: 'Sign-in' }),
    ).toBeTruthy();
    expect(document.querySelector('.engine-sign-in--section')).toBeTruthy();
    expect(
      screen.getByText('Not signed in').closest('.status-pill--neutral'),
    ).toBeTruthy();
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

  describe('a failing ACP engine whose sign-in options could not be read', () => {
    const failing = () => ({
      id: 'opencode',
      kind: 'agent',
      type: 'acp',
      name: 'OpenCode',
      enabled: true,
      status: 'degraded',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'configured', detected: true, configured: true },
    });

    async function open() {
      signInMethodsError = true;
      acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
      connectionQueryData = failing();
      await render(
        <AgentConnectionView
          selectedRuntimeId="opencode"
          onNavigate={vi.fn()}
        />,
      );
    }

    test.each([
      {
        state: 'off',
        engine: { enabled: false, status: 'disabled' },
        shows: ['Check again'],
        hides: ['Retry check', 'Check connection'],
      },
      {
        state: 'ready',
        engine: {
          enabled: true,
          status: 'ready',
          setup: { state: 'ready', detected: true, configured: true },
        },
        shows: ['Check again', 'Check connection'],
        hides: ['Retry check'],
      },
      {
        state: 'failing',
        engine: { enabled: true, status: 'degraded' },
        shows: ['Retry check'],
        hides: ['Check again', 'Check connection'],
      },
    ])(
      'an $state engine offers one check, not two: $shows',
      async ({ engine, shows, hides }) => {
        acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
        connectionQueryData = { ...failing(), ...engine };
        await render(
          <AgentConnectionView
            selectedRuntimeId="opencode"
            onNavigate={vi.fn()}
          />,
        );
        await screen.findByRole('button', { name: shows[0] });
        for (const name of shows)
          expect(screen.getByRole('button', { name })).toBeTruthy();
        for (const name of hides)
          expect(screen.queryByRole('button', { name })).toBeNull();
      },
    );

    test('a failing engine page lists only Retry check among its checks, and not the message that Check connection sends', async () => {
      await open();
      await screen.findByRole('button', { name: 'Retry check' });
      const checks = screen
        .getAllByRole('button')
        .map((button) => (button.textContent ?? '').trim())
        .filter((label) => /check/i.test(label));
      expect(checks).toEqual(['Retry check']);
      expect(screen.queryByText(/Sends one short message/)).toBeNull();
    });

    test('points to Retry check, which is on the page, and offers no Check again beside it', async () => {
      await open();
      const line = await screen.findByText(/didn't list its sign-in options/);
      expect(line.textContent).toContain(
        'Choose Retry check to ask once more.',
      );
      expect(line.textContent).not.toContain('Check again');
      expect(screen.getByRole('button', { name: 'Retry check' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    });

    test('Retry check asks for the sign-in options again, not only the reconnect', async () => {
      await open();
      await screen.findByText(/didn't list its sign-in options/);
      const before = signInChecks.length;
      fireEvent.click(screen.getByRole('button', { name: 'Retry check' }));
      expect(reconnectMutate).toHaveBeenCalledWith('opencode');
      await waitFor(() => expect(signInChecks.length).toBeGreaterThan(before));
      await waitFor(() =>
        expect(
          screen.queryByText(/didn't list its sign-in options/),
        ).toBeNull(),
      );
    });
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

  test('Advanced says Off for a turned-off engine, as the pill does, not the raw Disabled', async () => {
    agentConnections = [offCodex(), ...DEFAULT_AGENT_CONNECTIONS.slice(1)];
    connectionQueryData = offCodex();
    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );
    await openAdvanced();
    const status = screen.getByText('Status').parentElement as HTMLElement;
    expect(within(status).getByText('Off')).toBeTruthy();
    expect(within(status).queryByText('Disabled')).toBeNull();
  });

  test('a turned-off engine says its models are listed when it is on, on its page, and Refresh models is disabled', async () => {
    agentConnections = [offCodex(), ...DEFAULT_AGENT_CONNECTIONS.slice(1)];
    connectionQueryData = offCodex();
    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );

    // The Models tile.
    expect(screen.getByText('Listed when on')).toBeTruthy();
    // Refresh is disabled and says why.
    await openAdvanced();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh models' })
        .disabled,
    ).toBe(true);
    expect(
      screen.getByText('Turn this engine on to list its models.'),
    ).toBeTruthy();
    // Advanced: the catalogue value keeps the reason line, and the models help.
    expect(screen.getByText('Not read while off')).toBeTruthy();
    expect(
      screen.getByText(
        'Station lists this engine’s models once it is turned on.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('Not listed while this engine is off.'),
    ).toBeTruthy();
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
    await openAdvanced();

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
    expect(extra?.[1]?.textContent).toBe('Check failed');
    expect(extra?.[1]?.className).toContain('plugins__cap--error');
    expect(list?.textContent).not.toMatch(/\berror\b/);
  });

  test('the same sign-in row on an engine that is on is a real error: Check failed, never the bare word error', async () => {
    const on = {
      ...offCodex(),
      enabled: true,
      status: 'error',
      prerequisites: [
        {
          id: 'codex-auth',
          name: 'Codex login',
          description: 'Station could not read the Codex sign-in.',
          status: 'error',
          category: 'optional',
        },
      ],
    };
    agentConnections = [on, ...DEFAULT_AGENT_CONNECTIONS.slice(1)];
    connectionQueryData = on;
    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );
    await openAdvanced();
    const list = screen.getByText('Prerequisites').closest('.editor-field');
    expect(list?.textContent).toContain('Check failed');
    expect(list?.textContent).not.toMatch(/\berror\b/);
  });

  test('an engine that is on keeps its plain catalogue words and a working Refresh models', async () => {
    const on = { ...offCodex(), enabled: true, status: 'ready' };
    agentConnections = [on, ...DEFAULT_AGENT_CONNECTIONS.slice(1)];
    connectionQueryData = on;
    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );
    expect(
      screen.queryByText('Turn this engine on to list its models.'),
    ).toBeNull();
    await openAdvanced();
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

  test('a saved engine that never connected opens its repairs', async () => {
    unregisteredConnections = [failedAdd];
    connectionQueryError = Object.assign(new Error('Connection not found'), {
      status: 404,
    });
    await render(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );
    const lab = frameHeader();
    expect(lab.heading.textContent).toMatch(/Lab EngineNot connected$/);
    lab.unmount();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('Timed out after 10000ms')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry check' })).toBeTruthy();
    // A custom engine (no catalogue entry names it) can be edited too.
    expect(screen.getByRole('button', { name: 'Edit setup' })).toBeTruthy();
  });

  test('a saved engine that never connected is shown from its saved row once the canonical lookup finds nothing', async () => {
    unregisteredConnections = [failedAdd];
    connectionQueryData = null;
    // The server's own answer: this engine is not registered.
    connectionQueryError = Object.assign(new Error('Connection not found'), {
      status: 404,
    });
    await render(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );
    // The canonical detail is asked for first, and only its absence lets the
    // saved row stand in.
    expect(
      connectionReads.some(([id, enabled]) => id === 'lab' && enabled),
    ).toBe(true);
    const lab = frameHeader();
    expect(lab.heading.textContent).toMatch(/Lab EngineNot connected$/);
    lab.unmount();
    expect(screen.getByRole('button', { name: 'Edit setup' })).toBeTruthy();
  });

  test('a canonical read that failed is an error with Retry, never the saved row of a stale list', async () => {
    unregisteredConnections = [{ ...failedAdd, name: 'Stale saved row' }];
    connectionQueryData = null;
    // A gateway timeout says nothing about whether the engine exists.
    connectionQueryError = Object.assign(new Error('Gateway Timeout'), {
      status: 504,
    });
    await render(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );

    expect(screen.getByText("Couldn't read this engine")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit setup' })).toBeNull();
    expect(screen.queryByText('Stale saved row')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchConnection).toHaveBeenCalledTimes(1);
  });

  test('an initial canonical read that has not happened yet is not read as absence', async () => {
    unregisteredConnections = [{ ...failedAdd, name: 'Stale saved row' }];
    // Paused before its fetch: no data, no error, and not loading.
    connectionQueryData = null;
    connectionQueryError = null;
    await render(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );

    expect(screen.queryByText('Stale saved row')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit setup' })).toBeNull();
    expect(screen.getByLabelText('Loading this engine')).toBeTruthy();
  });

  test('a canonical read that failed without a status is not read as absence either', async () => {
    unregisteredConnections = [{ ...failedAdd, name: 'Stale saved row' }];
    connectionQueryError = new Error('Failed to fetch');
    await render(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );

    expect(screen.getByText("Couldn't read this engine")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit setup' })).toBeNull();
  });

  test('a registered inventory that omits the engine does not hide its canonical detail', async () => {
    const registered = {
      id: 'lab',
      kind: 'agent',
      type: 'acp',
      name: 'Lab Engine (registered)',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'ready', detected: true, configured: true },
    };
    // The registered list is stale: it was read before the engine registered,
    // and the saved-unregistered list still names it. The canonical read
    // answers for the id.
    agentConnections = [];
    unregisteredConnections = [{ ...failedAdd, name: 'Lab Engine (stale)' }];
    connectionQueryData = registered;

    await render(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );

    await waitFor(() =>
      expect(publishedTitle().textContent).toContain('Lab Engine (registered)'),
    );
    expect(screen.queryByText('Lab Engine (stale)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit setup' })).toBeNull();
  });

  test('opening a row whose engine both inventories name shows the registered engine, not its stale setup page', async () => {
    const registered = {
      id: 'lab',
      kind: 'agent',
      type: 'acp',
      name: 'Lab Engine (registered)',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'ready', detected: true, configured: true },
    };
    // The registered inventory and the unregistered list are read separately:
    // for a moment each names the engine that just registered.
    agentConnections = [registered];
    unregisteredConnections = [{ ...failedAdd, name: 'Lab Engine (stale)' }];
    connectionQueryData = registered;
    const { rerender } = await render(
      <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
    );
    connectionReads = [];

    // The row link: the canonical engine route for the same id.
    rerender(
      <AgentConnectionView selectedRuntimeId="lab" onNavigate={vi.fn()} />,
    );

    await waitFor(() =>
      expect(publishedTitle().textContent).toContain('Lab Engine (registered)'),
    );
    expect(screen.queryByText('Lab Engine (stale)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit setup' })).toBeNull();
    // The registered record was read for it.
    expect(
      connectionReads.some(([id, enabled]) => id === 'lab' && enabled),
    ).toBe(true);
  });

  test('a successful repair keeps its Ready result until Done despite runtime registration', async () => {
    unregisteredConnections = [failedAdd];
    // Not registered yet: the canonical read's own answer is a 404.
    connectionQueryError = Object.assign(new Error('Connection not found'), {
      status: 404,
    });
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

    connectionQueryError = null;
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

    const saved = screen
      .getByRole('heading', { name: /^Not connected yet/ })
      .closest('section') as HTMLElement;
    expect(within(saved).getByText('Lab Engine')).toBeTruthy();
    fireEvent.click(
      within(saved).getByRole('button', { name: 'Retry check Lab Engine' }),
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

    await openAdvanced();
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

    await openAdvanced();
    const refresh = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Refresh models',
    });
    expect(refresh.disabled).toBe(false);
    expect(screen.queryByText('Save changes before refreshing.')).toBeNull();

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

  describe('the ACP Enabled switch', () => {
    const opencode = () => ({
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
    });

    async function open() {
      acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
      connectionQueryData = opencode();
      agentConnections = [opencode()];
      await render(
        <AgentConnectionView
          selectedRuntimeId="opencode"
          onNavigate={vi.fn()}
        />,
      );
      await openAdvanced();
    }

    /**
     * A user ACP engine: the generic save refuses it before any write, exactly
     * as the server does, so no change to it may be sent there.
     */
    const REGISTERED_REFUSAL = new Error(
      "OpenCode's name, on/off switch and default model are saved through its engine setup, not with this save. Nothing was saved.",
    );

    async function toggle(from: boolean) {
      acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
      connectionQueryData = { ...opencode(), enabled: from };
      agentConnections = [{ ...opencode(), enabled: from }];
      saveFailure = REGISTERED_REFUSAL;
      await render(
        <AgentConnectionView
          selectedRuntimeId="opencode"
          onNavigate={vi.fn()}
        />,
      );
      await openAdvanced();
      fireEvent.click(screen.getByLabelText(/Expose this engine/));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    }

    function exposeSwitch() {
      return screen.getByLabelText(/Expose this engine/) as HTMLInputElement;
    }

    test.each([
      { from: true, to: false, word: 'off' },
      { from: false, to: true, word: 'on' },
    ])(
      'turning a registered engine $word is saved by the ACP settings owner alone and settles from its answer',
      async ({ from, to }) => {
        updateAcpAnswer = { ...opencode(), enabled: to };
        await toggle(from);
        expect(updateAcp).toHaveBeenCalledWith({
          id: 'opencode',
          updates: { enabled: to },
        });
        // The generic save is refused for a user ACP engine, so a settled
        // switch-only change never makes it and never reports its refusal.
        expect(save).not.toHaveBeenCalled();
        expect(screen.queryByText(/Nothing was saved/)).toBeNull();
        expect(exposeSwitch().checked).toBe(to);
      },
    );

    test('a change to the name and the switch goes to the ACP owner together, and the answer is what is shown', async () => {
      updateAcpAnswer = {
        ...opencode(),
        enabled: false,
        name: 'Work OpenCode',
      };
      acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
      connectionQueryData = opencode();
      agentConnections = [opencode()];
      saveFailure = REGISTERED_REFUSAL;
      await render(
        <AgentConnectionView
          selectedRuntimeId="opencode"
          onNavigate={vi.fn()}
        />,
      );
      await openAdvanced();
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Work OpenCode' },
      });
      fireEvent.click(screen.getByLabelText(/Expose this engine/));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(updateAcp).toHaveBeenCalledWith({
        id: 'opencode',
        updates: { enabled: false, name: 'Work OpenCode' },
      });
      expect(save).not.toHaveBeenCalled();
    });

    test('a default model beside the switch goes to the ACP owner in the same request', async () => {
      const withModels = () => ({
        ...opencode(),
        config: { engineId: 'acp', modelOptions: [{ id: 'm1', name: 'M1' }] },
      });
      updateAcpAnswer = { ...opencode(), enabled: false };
      acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
      connectionQueryData = withModels();
      agentConnections = [withModels()];
      await render(
        <AgentConnectionView
          selectedRuntimeId="opencode"
          onNavigate={vi.fn()}
        />,
      );
      await openAdvanced();
      fireEvent.change(screen.getByLabelText('Default model'), {
        target: { value: 'm1' },
      });
      fireEvent.click(screen.getByLabelText(/Expose this engine/));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(updateAcp).toHaveBeenCalledTimes(1);
      expect(updateAcp).toHaveBeenCalledWith({
        id: 'opencode',
        updates: { enabled: false, config: { defaultModel: 'm1' } },
      });
      expect(save).not.toHaveBeenCalled();
    });

    test('a name, the switch and a default model are one request, and every field settles from it', async () => {
      const withModels = () => ({
        ...opencode(),
        config: { engineId: 'acp', modelOptions: [{ id: 'm1', name: 'M1' }] },
      });
      updateAcpAnswer = {
        ...opencode(),
        enabled: false,
        name: 'Work OpenCode',
      };
      acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
      connectionQueryData = withModels();
      agentConnections = [withModels()];
      await render(
        <AgentConnectionView
          selectedRuntimeId="opencode"
          onNavigate={vi.fn()}
        />,
      );
      await openAdvanced();
      fireEvent.change(screen.getByLabelText('Default model'), {
        target: { value: 'm1' },
      });
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Work OpenCode' },
      });
      fireEvent.click(screen.getByLabelText(/Expose this engine/));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(updateAcp).toHaveBeenCalledTimes(1);
      expect(updateAcp).toHaveBeenCalledWith({
        id: 'opencode',
        updates: {
          enabled: false,
          name: 'Work OpenCode',
          config: { defaultModel: 'm1' },
        },
      });
      expect(save).not.toHaveBeenCalled();
      expect(exposeSwitch().checked).toBe(false);
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
        'Work OpenCode',
      );
      expect(
        (screen.getByLabelText('Default model') as HTMLSelectElement).value,
      ).toBe('m1');
    });

    test('an answer that is still on is reported, and the generic save is not made', async () => {
      updateAcpAnswer = opencode();
      await toggle(true);
      expect(updateAcp).toHaveBeenCalledTimes(1);
      expect(save).not.toHaveBeenCalled();
      expect(
        screen.getByText("Station couldn't turn OpenCode off. It is still on."),
      ).toBeTruthy();
      // The switch shows what Station really has, not what was asked.
      expect(exposeSwitch().checked).toBe(true);
    });

    test('a registered engine whose ACP inventory comes back empty is still saved by the ACP owner', async () => {
      updateAcpAnswer = { ...opencode(), enabled: false };
      // The canonical detail is registered; the separate ACP inventory is
      // empty (slow, failed or stale). The detail alone decides the route.
      acpBridgeConnections = [];
      connectionQueryData = opencode();
      agentConnections = [opencode()];
      await render(
        <AgentConnectionView
          selectedRuntimeId="opencode"
          onNavigate={vi.fn()}
        />,
      );
      await openAdvanced();
      fireEvent.click(screen.getByLabelText(/Expose this engine/));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(updateAcp).toHaveBeenCalledWith({
        id: 'opencode',
        updates: { enabled: false },
      });
      expect(save).not.toHaveBeenCalled();
    });

    test('an engine the detail says is not a user ACP connection is saved by the generic save, whatever the ACP inventory lists', async () => {
      connectionQueryData = museMissingBinaryConnection();
      acpBridgeConnections = [{ id: 'muse', name: 'Muse Code' }];
      saveResult = museMissingBinaryConnection();
      await render(
        <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
      );
      await openAdvanced();
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'My Muse' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(save).toHaveBeenCalledTimes(1);
      expect(updateAcp).not.toHaveBeenCalled();
    });

    test('Save is off, with its reason, while the detail that says where it saves could not be read', async () => {
      connectionQueryData = opencode();
      connectionQueryError = Object.assign(new Error('Gateway Timeout'), {
        status: 504,
      });
      agentConnections = [opencode()];
      await render(
        <AgentConnectionView
          selectedRuntimeId="opencode"
          onNavigate={vi.fn()}
        />,
      );
      await openAdvanced();
      // Save appears once something under Advanced has changed.
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Renamed' },
      });

      const saveButton = screen.getByRole<HTMLButtonElement>('button', {
        name: 'Save',
      });
      expect(saveButton.disabled).toBe(true);
      expect(
        screen.getByText(/Save is off because Station couldn't read where/),
      ).toBeTruthy();
      fireEvent.click(saveButton);
      expect(save).not.toHaveBeenCalled();
      expect(updateAcp).not.toHaveBeenCalled();
    });

    const engineRouteRefusal = () =>
      Object.assign(
        new Error(
          "Muse Code's name, on/off switch and default model are saved through its engine setup, not with this save. Nothing was saved.",
        ),
        { status: 400, code: 'use_engine_route' },
      );
    const REFUSED_TEXT =
      "Station saves this engine's settings another way. Reload the page and save again.";

    test('a use_engine_route refusal sends nothing more: it says to reload, and Reload only re-reads the detail', async () => {
      // A detail that does not say ACP, for a connection the server owns as
      // one: the server refuses before it writes, and no request follows.
      connectionQueryData = museMissingBinaryConnection();
      saveFailure = engineRouteRefusal();
      await render(
        <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
      );
      await openAdvanced();
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'My Muse' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(screen.getByText(REFUSED_TEXT)).toBeTruthy();
      expect(screen.queryByText(/saved through its engine setup/)).toBeNull();
      // Exactly the one refused request: no ACP save, no second generic save.
      expect(save).toHaveBeenCalledTimes(1);
      expect(updateAcp).not.toHaveBeenCalled();

      refetchConnection.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
      expect(refetchConnection).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledTimes(1);
      expect(updateAcp).not.toHaveBeenCalled();
      expect(screen.queryByText(REFUSED_TEXT)).toBeNull();
    });

    test('a refusal that arrives after another engine was opened is not shown there, and sends nothing', async () => {
      connectionQueryData = museMissingBinaryConnection();
      saveFailure = engineRouteRefusal();
      holdSaveAnswer = true;
      const { rerender } = await render(
        <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
      );
      await openAdvanced();
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'My Muse' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(heldSaveAnswer).not.toBeNull();

      connectionQueryData = {
        ...museMissingBinaryConnection(),
        id: 'codex',
        name: 'Codex',
      };
      rerender(
        <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
      );
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Typed on the second engine' },
      });
      await act(async () => {
        heldSaveAnswer?.();
      });

      expect(screen.queryByText(REFUSED_TEXT)).toBeNull();
      expect(save).toHaveBeenCalledTimes(1);
      expect(updateAcp).not.toHaveBeenCalled();
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
        'Typed on the second engine',
      );
    });

    test('a rename that leaves the switch alone is saved by the ACP owner without the switch', async () => {
      updateAcpAnswer = { ...opencode(), name: 'My OpenCode' };
      await open();
      saveFailure = new Error(
        'Connection is already bound to a different runtime',
      );
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'My OpenCode' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(updateAcp).toHaveBeenCalledWith({
        id: 'opencode',
        updates: { name: 'My OpenCode' },
      });
      expect(save).not.toHaveBeenCalled();
    });

    test('a default model alone goes to the ACP owner, and the generic save is never made', async () => {
      const withModels = () => ({
        ...opencode(),
        config: { engineId: 'acp', modelOptions: [{ id: 'm1', name: 'M1' }] },
      });
      acpBridgeConnections = [{ id: 'opencode', name: 'OpenCode' }];
      connectionQueryData = withModels();
      agentConnections = [withModels()];
      await render(
        <AgentConnectionView
          selectedRuntimeId="opencode"
          onNavigate={vi.fn()}
        />,
      );
      await openAdvanced();
      fireEvent.change(screen.getByLabelText('Default model'), {
        target: { value: 'm1' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(updateAcp).toHaveBeenCalledWith({
        id: 'opencode',
        updates: { config: { defaultModel: 'm1' } },
      });
      expect(save).not.toHaveBeenCalled();
    });
  });

  /*
   * The engine page, on the provider page's frame (B4–B12). jsdom proves the
   * structure here; the layout at 390px and 1440px is measured in a real
   * browser in `EnginePage.layout.chromium.test.tsx`.
   */
  describe('the engine page frame', () => {
    const claude = (extra: Record<string, unknown> = {}) => ({
      id: 'claude',
      kind: 'agent',
      type: 'claude',
      name: 'Claude Code',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'ready', detected: true, configured: true },
      ...extra,
    });

    async function openClaude(
      extra: Record<string, unknown> = {},
      recovery: { automatic?: boolean; capability?: string } = {},
    ) {
      connectionQueryData = claude(extra);
      agentConnections = [claude(extra)];
      accountsFixture = {
        engine: 'claude',
        activeProfileRef: 'personal',
        accounts: [
          {
            ref: 'personal',
            label: 'Personal Max',
            authState: 'authenticated',
            login: 'unavailable',
          },
          {
            ref: 'work',
            label: 'Work',
            authState: 'authenticated',
            login: 'unavailable',
          },
        ],
      };
      credentialRecoveryQueryData = {
        profiles: [],
        group: { profileRefs: [], enrolledProfileRefs: [] },
        policy: { automatic: recovery.automatic ?? false },
        application: { capability: recovery.capability ?? 'restart_resume' },
      };
      const mounted = await render(
        <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
      );
      await screen.findByRole('heading', { name: 'Runs through' });
      return mounted;
    }

    test('B4: the engine name is the one title, in the frame header, with no second title or back link in the page', async () => {
      const { container } = await openClaude();
      // The title the page publishes carries the name and its pill.
      const title = publishedTitle();
      expect(title.textContent).toContain('Claude Code');
      expect(title.querySelector('.status-pill')).toBeTruthy();
      // Nothing in the page repeats it as a heading, and the eyebrow is the
      // one way back: no "‹ Engines" link sits above the content.
      const headings = screen.getAllByRole('heading').map((h) => h.textContent);
      expect(headings).not.toContain('Claude Code');
      expect(container.querySelector('.detail-header')).toBeNull();
      expect(container.querySelector('.page-back-link')).toBeNull();
      expect(screen.queryByRole('navigation', { name: 'Back' })).toBeNull();
    });

    test('B5: the page is the two shared columns, and the cards start at the header edge', async () => {
      const { container } = await openClaude();
      const main = container.querySelector(
        '.page-columns > .page-columns__main',
      );
      const aside = container.querySelector(
        '.page-columns > .page-columns__aside',
      );
      expect(main?.textContent).toContain('Runs through');
      expect(main?.textContent).toContain('Activity');
      expect(aside?.textContent).toContain('Details');
      expect(aside?.textContent).toContain('When an account runs out');
      expect(main?.textContent).not.toContain('When an account runs out');
      // No inset wrapper from the old editor layout.
      expect(container.querySelector('.editor-layout')).toBeNull();
      expect(container.querySelector('.agent-editor__section')).toBeNull();
    });

    test('B6: Runs through, Details and About are PageSections under h2 headings', async () => {
      const { container } = await openClaude();
      for (const name of ['Runs through', 'Details', 'Activity']) {
        const heading = screen.getByRole('heading', { name });
        expect(heading.tagName).toBe('H2');
        expect(heading.closest('section.page-section')).toBeTruthy();
      }
      // About is a PageSection with no title: its toggle is its h2.
      const about = screen.getByRole('button', { name: /^About Claude Code/ });
      expect(about.closest('h2')?.tagName).toBe('H2');
      expect(about.closest('section.page-section')).toBeTruthy();
      expect(container.querySelector('details')).toBeNull();
      // No hand-built panel is left.
      expect(container.querySelector('.engine-details')).toBeNull();
      expect(
        container.querySelector(
          'section.engine-runs-through:not(.page-section)',
        ),
      ).toBeNull();
    });

    test('B7: Provider and Account are sentence-case labels, not the kit field label', async () => {
      const { container } = await openClaude();
      const card = runsThroughCard();
      for (const word of ['Provider', 'Account']) {
        const label = within(card).getByText(word);
        expect(label.tagName).toBe('LABEL');
        expect(label.className).toContain('editor-label');
      }
      expect(container.querySelector('.field__label')).toBeNull();
    });

    test('B8: Check connection is a header action that asks first, then says its answer once at the top', async () => {
      await openClaude();
      expect(screen.queryByText('Actions')).toBeNull();
      const check = screen.getByRole('button', { name: /Check connection/ });
      expect(checkConnection).not.toHaveBeenCalled();
      fireEvent.click(check);
      const dialog = screen.getByRole('dialog', {
        name: "Check Claude Code's connection",
      });
      expect(dialog.textContent).toContain(
        "Station sends Claude Code one short message. It uses a little of the account's allowance.",
      );
      expect(checkConnection).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Check' }));
      expect(checkConnection).toHaveBeenCalledWith({
        id: 'claude',
        confirmed: true,
      });
    });

    test.each([
      ['passed', 'Connected. Claude Code answered.'],
      [
        'failed',
        "Claude Code didn't answer. Check its settings under Advanced, then try again.",
      ],
    ] as const)(
      'B8: a %s check says one status line at the top of the main column',
      async (status, words) => {
        const tested = '2026-12-01T10:00:00.000Z';
        smokeData = { smoke: { status, testedAt: tested } };
        const { container } = await openClaude({
          readinessEvidence: {
            evidenceVersion: 1,
            level: 'catalog-ready',
            observedAt: tested,
            freshness: 'fresh',
            summary: '',
            smoke: {
              status,
              freshness: 'fresh',
              testedAt: tested,
              turnLimit: 1,
            },
          },
        });
        const line = screen.getByText(words);
        expect(line.getAttribute('role')).toBe('status');
        expect(
          container.querySelector('.page-columns__main')?.firstElementChild,
        ).toBe(line);
      },
    );

    test('B8: Default model is the first field in Advanced, and Save appears only once a field changed', async () => {
      await openClaude();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      // Closed by default, and the shared toggle, never a native summary.
      const toggle = screen.getByRole('button', { name: 'Advanced' });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.closest('.page-disclosure')).toBeTruthy();
      expect(document.querySelector('summary')).toBeNull();
      expect(screen.queryByLabelText('Default model')).toBeNull();
      await openAdvanced();
      const advanced = document.getElementById(
        toggle.getAttribute('aria-controls') ?? '',
      ) as HTMLElement;
      const first = advanced.querySelector('.editor-field') as HTMLElement;
      expect(first.textContent).toContain('Default model');
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Renamed' },
      });
      expect(
        within(advanced).getByRole('button', { name: 'Save' }),
      ).toBeTruthy();
      // The check waits for the save, and says why.
      expect(
        screen.getByRole('button', { name: /Check connection/ }),
      ).toHaveProperty('disabled', true);
      expect(
        screen.getByText('Save your changes under Advanced first.'),
      ).toBeTruthy();
    });

    test('B10: with a proxy the route line comes first, then the warning for every chat; Details names the proxy key', async () => {
      modelConnections = [
        {
          id: 'proxy-home',
          kind: 'model',
          type: 'openai-compat',
          name: 'Team proxy',
          enabled: true,
          config: { apiKeyConfigured: true },
          capabilities: ['llm'],
          status: 'ready',
          prerequisites: [],
        },
      ];
      await openClaude({ config: { proxyConnectionId: 'proxy-home' } });
      const card = runsThroughCard();
      const notes = Array.from(
        card.querySelectorAll('.engine-runs-through__note'),
      ).map((note) => note.textContent);
      expect(notes[0]).toContain(
        'Uses the address and key saved for Team proxy',
      );
      expect(notes[1]).toBe(
        'Changing this affects every Claude Code chat on this Station, including ones already open.',
      );
      const details = screen
        .getByRole('heading', { name: 'Details' })
        .closest('section') as HTMLElement;
      expect(
        within(details).getByText("Team proxy's key, saved in Station"),
      ).toBeTruthy();
      modelConnections = [];
    });

    test("B10: a proxy that is no longer listed reads A saved provider's key", async () => {
      await openClaude({ config: { proxyConnectionId: 'gone' } });
      const details = screen
        .getByRole('heading', { name: 'Details' })
        .closest('section') as HTMLElement;
      expect(within(details).getByText("A saved provider's key")).toBeTruthy();
    });

    test('B11: there is one Account select on the page, under Runs through, and the account card has none', async () => {
      await openClaude();
      const selects = screen.getAllByRole('combobox', { name: 'Account' });
      expect(selects).toHaveLength(1);
      expect(runsThroughCard().contains(selects[0])).toBe(true);
      // The card names the account in use as its title, with no select of its own.
      const card = screen
        .getByRole('heading', { name: 'Personal Max' })
        .closest('section') as HTMLElement;
      expect(within(card).queryByRole('combobox')).toBeNull();
    });

    test('B12: a failing engine reads as the filled error callout with the verdict as its title, and no Retry inside it', async () => {
      const tested = '2026-12-01T10:00:00.000Z';
      const { container } = await openClaude({
        status: 'error',
        readinessEvidence: {
          evidenceVersion: 1,
          level: 'catalog-ready',
          observedAt: tested,
          freshness: 'fresh',
          summary: '',
          smoke: {
            status: 'failed',
            freshness: 'fresh',
            testedAt: tested,
            turnLimit: 1,
            reason: 'The engine exited when Station started it.',
          },
        },
      });
      const callout = container.querySelector(
        '.page-callout--error.page-callout--filled',
      ) as HTMLElement;
      expect(callout).toBeTruthy();
      expect(callout.querySelector('h2.page-callout__title')?.textContent).toBe(
        'Check failed',
      );
      expect(callout.textContent).toContain(
        'The engine exited when Station started it.',
      );
      expect(within(callout).queryByRole('button')).toBeNull();
      // The old hand-built notice is gone from this page.
      expect(container.querySelector('.provider-detail__notice')).toBeNull();
    });

    test('R1: the in-use card follows the account in use, not the first account listed', async () => {
      connectionQueryData = claude();
      agentConnections = [claude()];
      accountsFixture = {
        engine: 'claude',
        activeProfileRef: 'work',
        accounts: [
          {
            ref: 'personal',
            label: 'Personal Max',
            authState: 'authenticated',
            login: 'unavailable',
          },
          {
            ref: 'work',
            label: 'Work',
            authState: 'authenticated',
            login: 'unavailable',
          },
        ],
      };
      await render(
        <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
      );
      expect(await screen.findByRole('heading', { name: 'Work' })).toBeTruthy();
      expect(
        screen.queryByRole('heading', { name: 'Personal Max' }),
      ).toBeNull();
    });

    test('R1: the card adds an account in place and opens every account on the subscription page', async () => {
      await openClaude();
      const card = screen
        .getByRole('heading', { name: 'Personal Max' })
        .closest('section') as HTMLElement;
      const all = within(card).getByRole('link', { name: 'All accounts' });
      expect(all.getAttribute('href')).toBe(
        '/customize/providers/signed-in/claude',
      );
      fireEvent.click(
        within(card).getByRole('button', { name: 'Add account' }),
      );
      expect(within(card).getByLabelText('Account name')).toBeTruthy();
    });

    test.each([
      [false, 'Ask me · switching is off'],
      [true, 'Switch to another account · switching is on'],
    ] as const)(
      'R1: When an account runs out says where the choice stands (automatic %s) and links to its one control',
      async (automatic, words) => {
        await openClaude({}, { automatic });
        const aside = screen
          .getByRole('heading', { name: 'When an account runs out' })
          .closest('section') as HTMLElement;
        expect(aside.textContent).toContain(words);
        expect(
          within(aside)
            .getByRole('link', { name: 'Change' })
            .getAttribute('href'),
        ).toBe('/customize/providers/signed-in/claude');
        // The control stays on the subscription page: no select here.
        expect(within(aside).queryByRole('combobox')).toBeNull();
      },
    );

    test('R1: an engine that cannot switch accounts shows no run-out section', async () => {
      await openClaude({}, { capability: 'manual' });
      expect(
        screen.queryByRole('heading', { name: 'When an account runs out' }),
      ).toBeNull();
    });

    test('R2: Details lists the version where one is known, then who owns the sign-in, models, last check and the default', async () => {
      acpBridgeConnections = [{ id: 'kiro', name: 'Kiro CLI' }];
      acpRegistryEntries = [
        {
          id: 'kiro',
          name: 'Kiro CLI',
          command: 'kiro',
          installed: true,
          publicRegistry: {
            id: 'kiro',
            version: '1.24.0',
            publishers: ['Kiro'],
            distributions: ['binary'],
            binaryPlatforms: [],
          },
        },
      ];
      connectionQueryData = {
        ...claude(),
        id: 'kiro',
        type: 'acp',
        name: 'Kiro CLI',
      };
      await render(
        <AgentConnectionView selectedRuntimeId="kiro" onNavigate={vi.fn()} />,
      );
      const details = (
        await screen.findByRole('heading', { name: 'Details' })
      ).closest('section') as HTMLElement;
      const terms = Array.from(details.querySelectorAll('dt')).map(
        (term) => term.textContent,
      );
      expect(terms).toEqual(['Version', 'Sign-in', 'Models', 'Last check']);
      expect(within(details).getByText('1.24.0')).toBeTruthy();
      // No name and no presentation yet: never "this computer", which is true
      // only on the host itself.
      expect(
        within(details).getByText(
          "Kiro CLI's own, on the computer Station runs on",
        ),
      ).toBeTruthy();
      expect(within(details).getByText('No connection check yet')).toBeTruthy();
    });

    test('R2: an engine that reports no version has no Version row', async () => {
      await openClaude();
      const details = screen
        .getByRole('heading', { name: 'Details' })
        .closest('section') as HTMLElement;
      expect(within(details).queryByText('Version')).toBeNull();
      expect(
        within(details).getByText(
          "Claude Code's own, on the computer Station runs on",
        ),
      ).toBeTruthy();
    });

    test('R2: Details names the computer by its own name, and a host without a name says this computer', async () => {
      devicePresentation = { deviceClass: 'host', hostName: 'Test Host' };
      await openClaude();
      expect(screen.getByText("Claude Code's own, on Test Host")).toBeTruthy();
      cleanup();
      devicePresentation = { deviceClass: 'host', hostName: '' };
      await openClaude();
      expect(
        screen.getByText("Claude Code's own, on this computer"),
      ).toBeTruthy();
    });

    test('R3: a prerequisite that errored reads Check failed, and the optional sign-in row of an engine that is off reads Not checked', async () => {
      const row = (status: string) => ({
        id: 'claude-auth',
        name: 'Claude Code login',
        description: 'Sign in to Claude Code.',
        status,
        category: 'optional',
      });
      await openClaude({ prerequisites: [row('error')] });
      await openAdvanced();
      const prerequisites = screen
        .getByText('Prerequisites')
        .closest('.editor-field') as HTMLElement;
      expect(within(prerequisites).getByText('Check failed')).toBeTruthy();
      expect(within(prerequisites).queryByText('error')).toBeNull();
      cleanup();
      await openClaude({ enabled: false, prerequisites: [row('error')] });
      await openAdvanced();
      const off = screen
        .getByText('Prerequisites')
        .closest('.editor-field') as HTMLElement;
      expect(within(off).getByText('Not checked')).toBeTruthy();
      expect(within(off).queryByText('Check failed')).toBeNull();
    });

    test('R4: the footer names the engines already added and goes back to Engines', async () => {
      const onNavigate = vi.fn();
      await render(
        <AgentConnectionView selectedRuntimeId="new" onNavigate={onNavigate} />,
      );
      const footer = screen.getByText(/^Already added:/);
      expect(footer.textContent).toContain("Codex and Station's own engine");
      // Navigation to another page is an underlined link, not a link-styled button.
      const back = screen.getByRole('link', { name: 'Back to Engines' });
      expect(back.getAttribute('href')).toBe('/customize/engines');
      expect(back.className).toContain('inline-link');
      expect(
        screen.queryByRole('button', { name: 'Back to Engines' }),
      ).toBeNull();
    });

    test('R4: one search filters every group, and a search with no match says so', async () => {
      acpRegistryEntries = [
        {
          id: 'kiro',
          name: 'Kiro CLI',
          command: 'kiro',
          installed: false,
          detected: true,
        },
        {
          id: 'goose',
          name: 'Goose',
          command: 'goose',
          installed: false,
          detected: false,
        },
      ];
      await render(
        <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
      );
      const search = screen.getByRole('searchbox', { name: 'Find an engine' });
      expect(search.getAttribute('placeholder')).toBe(
        'Search, e.g. "Claude", "Kiro", "goose"',
      );
      fireEvent.change(search, { target: { value: 'goose' } });
      expect(screen.getByText('Goose')).toBeTruthy();
      expect(screen.queryByText('Kiro CLI')).toBeNull();
      // A group with nothing in it is not drawn.
      expect(
        screen.queryByRole('heading', { name: /^Found on this computer/ }),
      ).toBeNull();
      fireEvent.change(search, { target: { value: 'zzz' } });
      expect(screen.getByText(/zzz/)).toBeTruthy();
    });

    test('R4: nothing found on this computer draws no empty Found group', async () => {
      agentCatalog = [];
      acpRegistryEntries = [
        {
          id: 'goose',
          name: 'Goose',
          command: 'goose',
          installed: false,
          detected: false,
        },
      ];
      await render(
        <AgentConnectionView selectedRuntimeId="new" onNavigate={vi.fn()} />,
      );
      expect(
        screen.queryByRole('heading', { name: /^Found on this computer/ }),
      ).toBeNull();
      expect(
        screen.getByRole('heading', { name: /^Install one/ }),
      ).toBeTruthy();
    });
  });

  describe('Runs through', () => {
    const claude = () => ({
      id: 'claude',
      kind: 'agent',
      type: 'claude',
      name: 'Claude Code',
      enabled: true,
      status: 'ready',
      capabilities: ['agent-runtime'],
      prerequisites: [],
      config: {},
      setup: { state: 'ready', detected: true, configured: true },
    });

    async function open() {
      connectionQueryData = claude();
      agentConnections = [claude()];
      accountsFixture = {
        engine: 'claude',
        activeProfileRef: 'personal',
        accounts: [
          {
            ref: 'personal',
            label: 'Personal Max',
            authState: 'authenticated',
            login: 'unavailable',
          },
          {
            ref: 'work',
            label: 'Work',
            authState: 'authenticated',
            login: 'unavailable',
          },
        ],
      };
      credentialRecoveryQueryData = {
        profiles: [],
        group: { profileRefs: [], enrolledProfileRefs: [] },
        policy: { automatic: false },
        application: { capability: 'restart_resume' },
      };
      await render(
        <AgentConnectionView selectedRuntimeId="claude" onNavigate={vi.fn()} />,
      );
      await screen.findByRole('heading', { name: 'Runs through' });
      return runsThroughCard();
    }

    test('says that a change affects every chat on the engine, before anything is changed', async () => {
      const panel = await open();
      expect(
        within(panel).getByText(
          'Changing this affects every Claude Code chat on this Station, including ones already open.',
        ),
      ).toBeTruthy();
      // Nothing to save until something changes here.
      expect(within(panel).queryByRole('button', { name: 'Save' })).toBeNull();
    });

    test('choosing another account asks first, then applies that account', async () => {
      const panel = await open();
      fireEvent.change(
        await within(panel).findByRole('combobox', { name: 'Account' }),
        { target: { value: 'work' } },
      );
      expect(applyMutate).not.toHaveBeenCalled();
      fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
      expect(screen.getByText('Switch to this account')).toBeTruthy();
      expect(applyMutate).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Check and switch' }));
      expect(applyMutate).toHaveBeenCalledWith(
        { id: 'claude', ref: 'work', confirmed: true },
        expect.anything(),
      );
    });

    test('names the way back to Providers as a link, not a button', async () => {
      const panel = await open();
      const link = within(panel).getByRole('link', {
        name: 'Manage proxies in Providers',
      });
      expect(link.getAttribute('href')).toBe('/customize/providers');
      expect(
        within(panel).queryByRole('button', {
          name: 'Manage proxies in Providers',
        }),
      ).toBeNull();
    });
  });

  test('selecting a different engine re-seeds the form even after an edit', async () => {
    connectionQueryData = museMissingBinaryConnection();

    const { rerender } = await render(
      <AgentConnectionView selectedRuntimeId="muse" onNavigate={vi.fn()} />,
    );

    await openAdvanced();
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

    await openAdvanced();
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

      await openAdvanced();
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
    await openAdvanced();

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

    await openAdvanced();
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

    await openAdvanced();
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
    await openAdvanced();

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
    await openAdvanced();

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
      await openAdvanced();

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
    await openAdvanced();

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
      await openAdvanced();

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
    await openAdvanced();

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
      await openAdvanced();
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

  /** The pill beside the engine's name. */
  const detailStatus = () => ({
    tile: publishedTitle().querySelector('.status-pill')?.textContent,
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
    expect(detailStatus().tile).toBe('Limited');
    // The verdict is the readiness callout's title, as on a provider's page.
    expect(
      container.querySelector('.page-callout--filled .page-callout__title')
        ?.textContent,
    ).toBe('Limited');
  });

  test('a slow command engine shows Slow to answer on its page', async () => {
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
    await render(
      <AgentConnectionView selectedRuntimeId="opencode" onNavigate={vi.fn()} />,
    );
    expect(detailStatus().tile).toBe('Slow to answer');
  });

  test('a policy-refused engine reads Not allowed on its page', async () => {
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
    await render(
      <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
    );
    expect(detailStatus().tile).toBe('Not allowed');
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
    await render(
      <AgentConnectionView selectedRuntimeId="opencode" onNavigate={vi.fn()} />,
    );
    expect(detailStatus().tile).toBe('Not allowed');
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
    await openAdvanced();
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
  await openAdvanced();
  expect(screen.getByRole('combobox', { name: 'Default model' })).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox', { name: 'Provider' }), {
    target: { value: 'proxy-home' },
  });
  // The scope warning is in view before this change can be saved.
  expect(
    within(runsThroughCard()).getByText(
      'Changing this affects every Codex chat on this Station, including ones already open.',
    ),
  ).toBeTruthy();
  expect(
    (
      screen.getByRole('button', {
        name: 'Check connection',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(
    within(runsThroughCard()).getByRole('button', { name: 'Save' }),
  );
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

test('the warning about existing chats stays in view on a saved proxy and when one proxy is swapped for another', async () => {
  const proxy = (id: string, name: string) => ({
    id,
    kind: 'model',
    type: 'openai-compat',
    name,
    enabled: true,
    config: { apiKeyConfigured: true },
    capabilities: ['llm'],
    status: 'ready',
    prerequisites: [],
  });
  modelConnections = [
    proxy('proxy-home', 'home-media'),
    proxy('proxy-work', 'work'),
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
    config: { proxyConnectionId: 'proxy-home' },
  };
  await render(
    <AgentConnectionView selectedRuntimeId="codex" onNavigate={vi.fn()} />,
  );
  const panel = runsThroughCard();
  const warning =
    'Changing this affects every Codex chat on this Station, including ones already open.';
  // Saved on a proxy, nothing changed yet: the route line and the warning.
  expect(
    within(panel).getByText(/Uses the address and key saved for home-media/),
  ).toBeTruthy();
  expect(within(panel).getByText(warning)).toBeTruthy();
  expect(within(panel).queryByRole('button', { name: 'Save' })).toBeNull();
  // Proxy to proxy: the warning is still there when Save appears.
  fireEvent.change(within(panel).getByRole('combobox', { name: 'Provider' }), {
    target: { value: 'proxy-work' },
  });
  expect(within(panel).getByText(warning)).toBeTruthy();
  expect(within(panel).getByRole('button', { name: 'Save' })).toBeTruthy();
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
  NativeEngineInstall: ({
    engineId,
    addStep,
    pageLevel,
  }: {
    engineId: string;
    addStep?: boolean;
    pageLevel?: boolean;
  }) => (
    <div
      data-testid="native-engine-install"
      data-add-step={addStep ? 'true' : undefined}
      data-page-level={pageLevel ? 'true' : undefined}
    >
      {engineId}
    </div>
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
    const installer = screen.getByTestId('native-engine-install');
    expect(installer.textContent).toBe(type);
    // Install sits under Sign-in: while the program is missing it holds the
    // page's fix, so it comes before About, not after Activity.
    expect(installer.getAttribute('data-page-level')).toBe('true');
    const about = document.querySelector('.engine-about');
    expect(about).not.toBeNull();
    expect(
      installer.compareDocumentPosition(about as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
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
