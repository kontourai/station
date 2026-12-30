/**
 * @vitest-environment jsdom
 */

import {
  ConnectionStore,
  ConnectionsProvider,
  type RequestCredentialEvidence,
} from '@kontourai/station-connect';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type {
  MemberProjectView,
  ProjectConfig,
} from '@kontourai/station-contracts/project';
import {
  createWorkspaceCodingDiffPaneInstance,
  createWorkspaceCodingFileBrowserPaneInstance,
  createWorkspaceCodingTerminalPaneInstance,
  WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
} from '@kontourai/station-contracts/workspace-coding-panels';
import {
  WORKSPACE_DEVICE_PANE_DESCRIPTOR,
  WORKSPACE_DEVICE_PANE_INSTANCE,
} from '@kontourai/station-contracts/workspace-device-pane';
import { paneAdaptationFromLayoutTab } from '@kontourai/station-contracts/workspace-pane-layout-adapter';
import {
  getProjectView,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import type {
  ProjectWorkspacePaneAvailabilityProjection,
  ProjectWorkspacePaneCatalog,
} from '@kontourai/station-sdk/workspace-pane';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  accountConflict,
  otherPersonsDevice,
  ownerOnly,
  signedInOwnerDevice,
} from '../../../tests/helpers/account-replies';
import {
  hiddenProjectReply,
  phoneObservation,
} from '../../../tests/helpers/waiting-device';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { DEGRADED_QUERY_TIMEOUT_MS } from '../hooks/useDegradedQueryState';

const sdkMocks = vi.hoisted(() => ({
  project: undefined as ProjectConfig | undefined,
  memberProject: undefined as MemberProjectView | undefined,
  isMemberProject: false,
  phone: false,
  credentialEvidence: null as RequestCredentialEvidence | null,
  credentialEvidenceCurrent: true,
  sharedTaskQuery: vi.fn(() => ({
    data: [],
    isPending: false,
    isError: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  })),
  operatorLayouts: vi.fn(() => ({
    data: sdkMocks.layouts,
    isLoading: sdkMocks.layoutsLoading,
    isError: sdkMocks.layoutsError,
    refetch: sdkMocks.refetchLayouts,
  })),
  operatorGitStatus: vi.fn(() => ({ data: undefined })),
  operatorGitLog: vi.fn(() => ({ data: [] })),
  operatorAgentsQuery: vi.fn(() => ({
    data: sdkMocks.agents,
    isSuccess: true,
    catalogState: 'live',
  })),
  operatorEngineConnectionsQuery: vi.fn(() => ({
    data: sdkMocks.engineConnections,
  })),
  operatorKnowledgeDocsQuery: vi.fn(() => ({ data: [] })),
  operatorKnowledgeStatusQuery: vi.fn(() => ({ data: undefined })),
  operatorKnowledgeNamespacesQuery: vi.fn(() => ({ data: [] })),
  operatorConversationsQuery: vi.fn(() => ({ data: [] })),
  projectByAuthority: {} as Record<string, ProjectConfig | undefined>,
  capturedProjectQueryConfigs: [] as Array<
    | {
        requestScope?: { authorityKey: string };
        requireRequestScope?: boolean;
      }
    | undefined
  >,
  capturedProjectViewOptions: [] as Array<
    | {
        requestScope?: { apiBase: string; authorityKey: string };
        requireCredential?: boolean;
      }
    | undefined
  >,
  isLoading: false,
  isError: false,
  error: undefined as Error | undefined,
  refetch: vi.fn(),
  layouts: [] as any[],
  layoutsLoading: false,
  layoutsError: false,
  refetchLayouts: vi.fn(),
  panes: [] as ProjectWorkspacePaneCatalog['descriptors'],
  paneInstances: [] as ProjectWorkspacePaneCatalog['instances'],
  paneAvailability: [] as ProjectWorkspacePaneAvailabilityProjection[],
  paneCatalogError: false,
  refetchPanes: vi.fn(),
  librarySupported: true,
  libraryUpload: vi.fn(),
  sessions: [] as Array<Record<string, unknown>>,
  agents: [] as Array<Record<string, unknown>>,
  engineConnections: [] as Array<Record<string, unknown>>,
}));

// The remote-isolation renderer gate is a PluginRegistry load-status fact.
// One test sets it; the default is the ordinary settled-with-no-failure shape.
const pluginRegistryState = vi.hoisted(() => ({
  loadStatus: {} as { failure?: string },
}));
vi.mock('../components/home/HomeStartComposer', () => ({
  HomeStartComposer: () => <div>Project start composer</div>,
}));

vi.mock('../core/PluginRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/PluginRegistry')>()),
  pluginRegistry: {
    subscribe: () => () => undefined,
    getLoadStatus: () => pluginRegistryState.loadStatus,
  },
}));

const navigationMocks = vi.hoisted(() => ({
  openSurfaceInRegion: vi.fn(),
  navigate: vi.fn(),
  setLayout: vi.fn(),
  setConversation: vi.fn(),
  setDockState: vi.fn(),
}));

vi.mock('../contexts/RegionModelContext', async (importOriginal) => {
  const { DEFAULT_DEVICE_REGION_ARRANGEMENT } = await import(
    '../regions/region-model'
  );
  return {
    ...(await importOriginal<object>()),
    useRegionModelOptional: () => ({
      regions: DEFAULT_DEVICE_REGION_ARRANGEMENT,
      openSurfaceInRegion: navigationMocks.openSurfaceInRegion,
    }),
  };
});

// `RegionModelProvider` wraps the whole application, so `useShowSurface`
// requires it. This harness mounts a fragment of that tree, and nothing
// here asserts a surface reveal, so the command hook is supplied directly.
const showSurfaceStub = vi.hoisted(() => vi.fn());
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurfaceStub,
  useShowSurfacePage: () => showSurfaceStub,
}));

// The host authority is mutable so the scope-switching test below can move
// the mounted page between two same-origin authorities (and to none).
const authorityRef = vi.hoisted(() => ({
  current: {
    apiBase: 'http://localhost:3141',
    authorityKey: 'project-page-test-authority',
    requiresEnrolledCredential: false,
    isCurrent: () => true,
  } as
    | {
        apiBase: string;
        authorityKey: string;
        requiresEnrolledCredential?: boolean;
        isCurrent: () => boolean;
      }
    | undefined,
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApiBase: () => ({ apiBase: 'http://localhost:3141' }),
  useHostRequestAuthorityScope: () => authorityRef.current,
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-connect')>();
  return {
    ...actual,
    useConnections: () => ({
      captureCredentialEvidence: () => sdkMocks.credentialEvidence,
      captureSelectionIntent: () => 0,
      isCredentialEvidenceCurrent: () => sdkMocks.credentialEvidenceCurrent,
    }),
  };
});

vi.mock('../hooks/useIsMobile', async (original) => ({
  ...(await original<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => sdkMocks.phone,
}));
vi.mock(
  '../components/project-conversations/useProjectConversationIndex',
  () => ({
    useProjectConversationIndex: () => ({
      channels: {
        entries: [
          {
            kind: 'channel',
            key: 'team',
            channel: { channelId: 'team', name: 'team', isDefault: false },
            unread: { unread: true, count: 2 },
            working: false,
          },
        ],
      },
      tasks: { entries: [] },
    }),
  }),
);

vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => navigationMocks,
  useNavigation: () => ({
    setLayout: navigationMocks.setLayout,
    setConversation: navigationMocks.setConversation,
    navigate: navigationMocks.navigate,
    setDockState: navigationMocks.setDockState,
  }),
}));

vi.mock('../hooks/useGitStatus', () => ({
  useGitStatus: sdkMocks.operatorGitStatus,
  useGitLog: sdkMocks.operatorGitLog,
}));

vi.mock('../contexts/ProjectsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useScopedProjectPageViewQuery: vi.fn(() => {
    const requestScope = authorityRef.current;
    if (requestScope)
      sdkMocks.capturedProjectViewOptions.push({
        requestScope,
        requireCredential: true,
      });
    const byAuthority = sdkMocks.projectByAuthority as Record<
      string,
      ProjectConfig | undefined
    >;
    return {
      data:
        sdkMocks.isError || sdkMocks.isLoading
          ? undefined
          : requestScope
            ? sdkMocks.isMemberProject
              ? sdkMocks.memberProject
              : (byAuthority[requestScope.authorityKey] ?? sdkMocks.project)
            : undefined,
      isPending: sdkMocks.isLoading,
      isError: sdkMocks.isError,
      error: sdkMocks.error,
      refetch: sdkMocks.refetch,
      requestScope,
      isMemberProject: sdkMocks.isMemberProject,
    };
  }),
}));

vi.mock('../views/project-page/useMemberProjectSharedWork', () => ({
  useScopedMemberProjectSharedTasksQuery: sdkMocks.sharedTaskQuery,
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useProjectQuery: vi.fn(
    (
      _slug: string,
      config?: {
        requestScope?: { authorityKey: string } | undefined;
        requireRequestScope?: boolean;
      },
    ) => {
      sdkMocks.capturedProjectQueryConfigs.push(config);
      // Scope-partitioned fixture store: a project exists per authority, and
      // NO authority means the fail-closed contract must show no project data.
      const byAuthority = sdkMocks.projectByAuthority as Record<
        string,
        ProjectConfig | undefined
      >;
      const data = config?.requestScope
        ? (byAuthority[config.requestScope.authorityKey] ?? sdkMocks.project)
        : undefined;
      return {
        data,
        isLoading: sdkMocks.isLoading,
        isError: sdkMocks.isError,
        error: sdkMocks.error,
        refetch: sdkMocks.refetch,
      };
    },
  ),
  useProjectLayoutsQuery: sdkMocks.operatorLayouts,
  useKnowledgeDocsQuery: sdkMocks.operatorKnowledgeDocsQuery,
  useKnowledgeStatusQuery: sdkMocks.operatorKnowledgeStatusQuery,
  useKnowledgeNamespacesQuery: sdkMocks.operatorKnowledgeNamespacesQuery,
  useProjectConversationsQuery: sdkMocks.operatorConversationsQuery,
  useAvailableProjectLayoutsQuery: vi.fn(() => ({
    data: [],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  })),
  useUpdateProjectMutation: vi.fn(() => ({
    isPending: false,
    mutate: vi.fn(),
  })),
  useApplyProjectLayoutMutation: vi.fn(() => ({
    mutateAsync: vi.fn(),
  })),
  // Keep the new pane deployment query out of this Project Page unit fixture.
  useServerCapabilitiesQuery: vi.fn(() => ({ data: undefined })),
  useOrchestrationSessionsQuery: vi.fn(() => ({ data: sdkMocks.sessions })),
  useAgentsQuery: sdkMocks.operatorAgentsQuery,
  useEngineConnectionsQuery: sdkMocks.operatorEngineConnectionsQuery,
}));

vi.mock('@kontourai/station-sdk/workspace-pane', () => ({
  useProjectWorkspacePanesQuery: () => ({
    // A catalog that failed with no answer has no data (TanStack's
    // `isLoadingError`); error WITH data is a failed background refresh,
    // which the picker marks instead of reporting a load failure (#2345).
    data: sdkMocks.paneCatalogError
      ? undefined
      : {
          projectId: sdkMocks.project?.id,
          descriptors: sdkMocks.panes,
          instances: sdkMocks.paneInstances,
          availability: sdkMocks.paneAvailability,
        },
    isLoading: false,
    isError: sdkMocks.paneCatalogError,
    refetch: sdkMocks.refetchPanes,
  }),
}));

vi.mock('@kontourai/station-sdk/project-library', async (original) => ({
  ...(await original<object>()),
  readProjectLibraryCapability: async () => sdkMocks.librarySupported,
  useProjectLibraryQuery: () => ({
    data: { items: [] },
    isPending: false,
    isError: false,
  }),
  uploadProjectLibraryFile: sdkMocks.libraryUpload,
}));

import {
  WorkspaceProjectRoute,
  type WorkspaceProjectView,
} from '../app-shell/WorkspaceProjectRoute';
import { ProjectPage } from '../views/ProjectPage';

const projectFixture: ProjectConfig = {
  id: 'project-demo',
  slug: 'demo',
  name: 'Demo Project',
  icon: 'D',
  description: 'Demo project description',
  workingDirectory: '/Users/me/dev/demo',
  defaultModel: 'openai:gpt-5',
  agents: [agentId('codex')],
  createdAt: '2026-07-07T12:00:00.000Z',
  updatedAt: '2026-07-07T12:00:00.000Z',
};

const memberProjectFixture: MemberProjectView = {
  version: 'station.member-project/v1',
  kind: 'member-project',
  id: 'project-shared-demo',
  slug: 'demo',
  name: 'Shared Demo Project',
  description: 'Shared with this Station account',
  actions: ['view'],
};

function selectCurrentNativeRelayAccount() {
  sdkMocks.credentialEvidence = {
    connectionId: 'station-profile:relay',
    activationEpoch: 'test-selection:1',
    generation: 1,
    authorityGeneration: 1,
    credentialState: 'device-session',
    credential: undefined,
    origin: 'https://relay-station.example.test',
    nativeBrokerRoute: {
      routeVersion: 1,
      profileName: 'relay',
      profileRevision: 4,
      brokerOrigin: 'https://broker.example.test',
      stationId: '11111111-1111-4111-8111-111111111111',
      enrollmentId: '33333333-3333-4333-8333-333333333333',
    },
  };
  sdkMocks.credentialEvidenceCurrent = true;
  authorityRef.current = {
    apiBase: 'https://relay-station.example.test',
    authorityKey: 'native-relay-account-scope',
    requiresEnrolledCredential: true,
    isCurrent: () => true,
  };
}

/**
 * One Coding-hosted pane occurrence, exactly as the layout adapter derives it
 * from a built-in layout tab — the shape `/api/projects/:slug/panes` returns.
 */
function codingPaneAdaptation(label: string, layoutSlug: string) {
  const adaptation = paneAdaptationFromLayoutTab(
    {
      id: 'coding',
      label,
      component: { kind: 'builtin-component', name: 'coding' },
    },
    {
      layoutSlug,
      instanceScope: 'project:project-demo:source:builtin:coding',
      modeContextRequirement: { project: true, source: true },
      boundContext: { projectId: 'project-demo', sourceId: 'builtin:coding' },
    },
  );
  if (!adaptation) throw new Error('pane adaptation fixture is invalid');
  return adaptation;
}

/** The server availability projection for a pane nothing is wrong with. */
function availableFor(
  descriptorId: ProjectWorkspacePaneAvailabilityProjection['descriptorId'],
): ProjectWorkspacePaneAvailabilityProjection {
  return {
    descriptorId,
    availability: {
      state: 'available',
      reason: { code: 'ready', source: 'resolver' },
    },
    input: {
      rollout: 'available',
      distribution: 'enabled',
      host: { state: 'supported' },
      deployment: { state: 'supported' },
      renderer: 'present',
      context: { project: 'present' },
    },
  };
}

async function renderProjectPage(
  waitForRenderTick = true,
  page: 'overview' | 'files' = 'overview',
  route?: WorkspaceProjectView,
  observation: ReturnType<typeof phoneObservation> | null = null,
) {
  const values = new Map<string, string>();
  const store = new ConnectionStore({
    storage: {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => values.set(key, value),
      remove: (key) => values.delete(key),
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnMount: false,
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
      },
    },
  });
  queryClient.setQueryData(['config'], {});
  let view!: ReturnType<typeof render>;
  const element = () => (
    <QueryClientProvider client={queryClient}>
      <ConnectionsProvider store={store}>
        <AuthorityPersistenceContext.Provider
          value={{
            observation,
            status: observation ? 'verified' : 'unavailable',
            namespace: null,
          }}
        >
          {route ? (
            <WorkspaceProjectRoute route={route} />
          ) : (
            <ProjectPage slug="demo" page={page} />
          )}
        </AuthorityPersistenceContext.Provider>
      </ConnectionsProvider>
    </QueryClientProvider>
  );
  await act(async () => {
    view = render(element());
    if (waitForRenderTick) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    }
  });
  return { ...view, refresh: () => view.rerender(element()) };
}

describe('ProjectPage (#762 query-failure regression)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    pluginRegistryState.loadStatus = {};
    sdkMocks.project = projectFixture;
    sdkMocks.memberProject = undefined;
    sdkMocks.isMemberProject = false;
    sdkMocks.phone = false;
    sdkMocks.credentialEvidence = null;
    sdkMocks.credentialEvidenceCurrent = true;
    authorityRef.current = {
      apiBase: 'http://localhost:3141',
      authorityKey: 'project-page-test-authority',
      requiresEnrolledCredential: false,
      isCurrent: () => true,
    };
    sdkMocks.operatorLayouts.mockClear();
    sdkMocks.operatorGitStatus.mockClear();
    sdkMocks.operatorGitLog.mockClear();
    sdkMocks.operatorAgentsQuery.mockClear();
    sdkMocks.operatorEngineConnectionsQuery.mockClear();
    sdkMocks.operatorKnowledgeDocsQuery.mockClear();
    sdkMocks.operatorKnowledgeStatusQuery.mockClear();
    sdkMocks.operatorKnowledgeNamespacesQuery.mockClear();
    sdkMocks.operatorConversationsQuery.mockClear();
    sdkMocks.sharedTaskQuery.mockClear();
    sdkMocks.capturedProjectViewOptions = [];
    sdkMocks.isLoading = false;
    sdkMocks.isError = false;
    sdkMocks.error = undefined;
    sdkMocks.refetch.mockClear();
    navigationMocks.openSurfaceInRegion
      .mockReset()
      .mockReturnValue({ ok: true });
    sdkMocks.layouts = [];
    sdkMocks.layoutsLoading = false;
    sdkMocks.layoutsError = false;
    sdkMocks.refetchLayouts.mockClear();
    sdkMocks.panes = [];
    sdkMocks.paneInstances = [];
    sdkMocks.paneAvailability = [];
    sdkMocks.paneCatalogError = false;
    sdkMocks.refetchPanes.mockClear();
    sdkMocks.librarySupported = true;
    sdkMocks.libraryUpload.mockReset().mockResolvedValue(undefined);
    sdkMocks.sessions = [];
    sdkMocks.agents = [];
    sdkMocks.engineConnections = [];
    navigationMocks.navigate.mockClear();
    navigationMocks.setDockState.mockClear();
    navigationMocks.setLayout.mockClear();
  });

  test('native relay scope opens only MemberProjectView and never mounts operator reads', async () => {
    selectCurrentNativeRelayAccount();
    sdkMocks.isMemberProject = true;
    sdkMocks.memberProject = memberProjectFixture;

    await renderProjectPage();

    expect(
      screen.getByRole('tablist', { name: 'Shared Demo Project views' }),
    ).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Tasks' })).toBeTruthy();
    expect(sdkMocks.sharedTaskQuery).toHaveBeenCalledTimes(1);
    expect(sdkMocks.operatorLayouts).not.toHaveBeenCalled();
    expect(sdkMocks.operatorGitStatus).not.toHaveBeenCalled();
    expect(sdkMocks.operatorGitLog).not.toHaveBeenCalled();
    expect(sdkMocks.operatorAgentsQuery).not.toHaveBeenCalled();
    expect(sdkMocks.operatorKnowledgeDocsQuery).not.toHaveBeenCalled();
    expect(sdkMocks.operatorConversationsQuery).not.toHaveBeenCalled();
  });

  test('a phone opens a shared Project onto its readable conversations', async () => {
    selectCurrentNativeRelayAccount();
    sdkMocks.isMemberProject = true;
    sdkMocks.memberProject = memberProjectFixture;
    sdkMocks.phone = true;

    await renderProjectPage();

    expect(
      await screen.findByRole('heading', { name: 'Channels' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'team, 2 unread' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /New channel/ })).toBeNull();
  });

  test('a member sees the Project icon by the same rule as every surface: an uploaded image draws, a link does not', async () => {
    // The writer's shape: the picker and discovery store base64 data URLs.
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    selectCurrentNativeRelayAccount();
    sdkMocks.isMemberProject = true;
    sdkMocks.memberProject = { ...memberProjectFixture, icon: png };
    const withImage = await renderProjectPage();
    const identity = withImage.container.querySelector(
      '.project-page__identity',
    );
    expect(identity?.querySelector('img')?.getAttribute('src')).toBe(png);
    withImage.unmount();

    // A legacy link icon would be a raw request outside the broker: refused,
    // so the member sees the initials tile.
    sdkMocks.memberProject = {
      ...memberProjectFixture,
      icon: 'https://example.com/logo.png',
    };
    const withLink = await renderProjectPage();
    const linked = withLink.container.querySelector('.project-page__identity');
    expect(linked?.querySelector('img')).toBeNull();
    expect(linked?.querySelector('.brand-icon__initials')?.textContent).toBe(
      'SD',
    );
  });

  test('native relay operator project response stops before operator queries', async () => {
    selectCurrentNativeRelayAccount();

    await renderProjectPage();

    expect(
      screen.getByText('This Project is not shared with this account'),
    ).toBeTruthy();
    expect(sdkMocks.operatorLayouts).not.toHaveBeenCalled();
    expect(sdkMocks.operatorGitStatus).not.toHaveBeenCalled();
    expect(sdkMocks.operatorGitLog).not.toHaveBeenCalled();
    expect(sdkMocks.operatorAgentsQuery).not.toHaveBeenCalled();
    expect(sdkMocks.operatorEngineConnectionsQuery).not.toHaveBeenCalled();
    expect(sdkMocks.operatorKnowledgeDocsQuery).not.toHaveBeenCalled();
    expect(sdkMocks.operatorConversationsQuery).not.toHaveBeenCalled();
  });

  test('native relay without account scope directs the member to Station connections', async () => {
    selectCurrentNativeRelayAccount();
    authorityRef.current = undefined;

    await renderProjectPage();

    expect(screen.getByText('Sign in to this Station account')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Open Station connections' }),
    );
    expect(navigationMocks.navigate).toHaveBeenCalledWith(
      '/connections/computers',
    );
    expect(sdkMocks.operatorLayouts).not.toHaveBeenCalled();
    expect(sdkMocks.operatorGitStatus).not.toHaveBeenCalled();
  });

  async function refuseProject({
    status,
    body,
  }: {
    status: number;
    body: unknown;
  }) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(input instanceof Request ? input.url : input)
          .pathname;
        if (path === '/api/projects/demo')
          return Response.json(body, { status });
        if (path === '/api/account-auth/session')
          return Response.json({
            data: {
              principal: {
                id: 'human:deployment:casey',
                kind: 'human',
                display: 'Casey',
              },
              issuer: 'https://station.test',
              expiresAt: new Date(Date.now() + 60000).toISOString(),
              contacts: [],
            },
          });
        if (path === '/api/account-auth/sign-out')
          return Response.json({ success: true });
        throw new Error(`Unexpected request to ${path}`);
      }),
    );
    const failure = await getProjectView('https://station.test', 'demo').catch(
      (error: unknown) => error,
    );
    if (!(failure instanceof StationHttpError))
      throw new Error('Expected a Project refusal');
    expect(failure.status).toBe(status);
    sdkMocks.isError = true;
    sdkMocks.error = failure;
  }

  test.each([
    [accountConflict, 'Sign out to go on using Station here.'],
    [signedInOwnerDevice, 'Only this Station’s owner can do this'],
  ] as const)(
    'a Project refusal with a way back offers sign-out for %j',
    async (reply, sentence) => {
      await refuseProject(reply);
      await renderProjectPage();
      expect(await screen.findByText(sentence)).toBeTruthy();
      expect(screen.getByText(/You’re signed in as Casey/)).toBeTruthy();
      expect(
        screen.queryByText('This Project can’t be opened here'),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: 'Sign out on this device' }),
      );
      await waitFor(() => expect(sdkMocks.refetch).toHaveBeenCalledOnce());
    },
  );

  test.each([ownerOnly, otherPersonsDevice, hiddenProjectReply])(
    'a Project refusal without sign-out help keeps the access message for %j',
    async (reply) => {
      await refuseProject(reply);
      await renderProjectPage();
      expect(
        screen.getByText(
          'It was deleted, or you don’t have access to it on this device.',
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Sign out on this device' }),
      ).toBeNull();
    },
  );

  test('a waiting phone opening Project settings directly sees how to confirm it', async () => {
    await refuseProject(hiddenProjectReply);
    await renderProjectPage(
      true,
      'overview',
      {
        type: 'project-edit',
        slug: 'demo',
      },
      phoneObservation(),
    );
    expect(
      await screen.findByText('This device isn’t set up as yours yet.'),
    ).toBeTruthy();
    expect(
      screen.getByText(/Manage Station › Devices with access/),
    ).toBeTruthy();
    expect(screen.queryByText('This Project can’t be opened here')).toBeNull();
  });

  test('renders the loading placeholder while the project query is in flight', async () => {
    sdkMocks.project = undefined;
    sdkMocks.isLoading = true;

    const { container } = await renderProjectPage();

    expect(container.querySelector('.skeleton-block')).toBeTruthy();
    expect(screen.getByLabelText('Loading project')).toBeTruthy();
  });

  test('renders ErrorState with retry instead of an infinite loading placeholder when the project query fails (#762)', async () => {
    sdkMocks.project = undefined;
    sdkMocks.isLoading = false;
    sdkMocks.isError = true;
    sdkMocks.error = new Error('Project not found');

    const { container } = await renderProjectPage();

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText("Couldn't load project")).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(container.querySelector('.project-page__loading')).toBeNull();
    expect(screen.queryByText('Loading…')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(sdkMocks.refetch).toHaveBeenCalledTimes(1);
  });

  test('degrades a still-pending project query to ErrorState with retry', async () => {
    vi.useFakeTimers();
    sdkMocks.project = undefined;
    sdkMocks.isLoading = true;
    await renderProjectPage(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEGRADED_QUERY_TIMEOUT_MS);
    });
    expect(
      screen.getByText('Project is taking longer than expected'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(sdkMocks.refetch).toHaveBeenCalledTimes(1);
  });

  test('Files has Folder and repositories, Library and Knowledge and opens Files beside the page', async () => {
    seedAvailableFiles();
    await renderProjectPage(true, 'files');
    expect(
      screen.getByRole('heading', { name: 'Folder and repositories' }),
    ).toBeTruthy();
    expect(
      await screen.findByRole('heading', { name: 'Library' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Knowledge' })).toBeTruthy();
    expect(
      await screen.findByRole('button', { name: 'Add a source' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /Add documents/ })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Index directory' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Browse files' }));
    expect(navigationMocks.openSurfaceInRegion).toHaveBeenCalledWith(
      'coding:file-browser',
      undefined,
    );
    expect(screen.queryByRole('dialog', { name: 'Add a pane' })).toBeNull();
    // It used to leave for a page only the Chat workspace preview has.
    expect(navigationMocks.navigate).not.toHaveBeenCalled();
  });

  test('a folder upload explains skipped files and stops at the Library cap', async () => {
    const picked = (path: string, size: number) => {
      const file = new File(['fixture'], path.split('/').at(-1)!);
      Object.defineProperties(file, {
        webkitRelativePath: { value: path },
        size: { value: size },
      });
      return file;
    };
    sdkMocks.libraryUpload.mockRejectedValueOnce(
      new StationHttpError(413, 'This project’s Library is full.', {
        code: 'library-full',
        persisted: false,
      }),
    );
    await renderProjectPage(true, 'files');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Add a source' }),
    );
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'A folder of files' }),
    );
    fireEvent.change(screen.getByLabelText('Choose a folder to add'), {
      target: {
        files: [
          picked('research/.git/config', 5),
          picked('research/large.txt', 26 * 1024 * 1024),
          picked('research/notes.txt', 5),
          picked('research/appendix.txt', 5),
        ],
      },
    });
    expect(
      await screen.findByText('Hidden file', { exact: false }),
    ).toBeTruthy();
    expect(screen.getByText('research/large.txt · Over 25 MB')).toBeTruthy();
    expect(
      screen.getByText('Skipped because the Library is full', { exact: false }),
    ).toBeTruthy();
    expect(sdkMocks.libraryUpload).toHaveBeenCalledTimes(1);
    expect(sdkMocks.libraryUpload.mock.calls[0][2]).toBe('research/notes.txt');
  });

  test('a hosted Station shows the Library unavailable state', async () => {
    sdkMocks.librarySupported = false;
    await renderProjectPage(true, 'files');
    expect(
      await screen.findByText("This Station can't keep a Library"),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a source' })).toBeNull();
  });

  test('a member opening settings gets the member page without any settings or Add view controls', async () => {
    selectCurrentNativeRelayAccount();
    sdkMocks.isMemberProject = true;
    sdkMocks.memberProject = memberProjectFixture;
    const requests = vi.fn();
    vi.stubGlobal('fetch', requests);
    try {
      await renderProjectPage(true, 'overview', {
        type: 'project-edit',
        slug: 'demo',
      });
      expect(
        screen.getByRole('tablist', { name: 'Shared Demo Project views' }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('navigation', { name: 'Project settings sections' }),
      ).toBeNull();
      expect(screen.queryByText('Provider and account')).toBeNull();
      expect(
        screen.queryByRole('button', { name: /add (a )?view/i }),
      ).toBeNull();
      expect(
        requests.mock.calls.some(([url]) =>
          /\/access(?:[/?]|$)|\/layouts\/apply|\/engine-account/.test(
            String(url),
          ),
        ),
      ).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // #1536 E8: the page carried a second grid listing every pane the
  // distribution installs — a catalog rendered as this project's state, and a
  // duplicate of the "+ Add pane" picker. The picker is now the only place the
  // catalog is presented, and it lists strictly more than the grid could (the
  // grid filtered the same entries down to placed occurrences).
  test('lists no pane catalog on the page, and reaches every catalog pane through the picker', async () => {
    const placed = codingPaneAdaptation('Files', 'placed');
    sdkMocks.panes = [placed.descriptor];
    sdkMocks.paneInstances = [placed.instance];
    sdkMocks.paneAvailability = [availableFor(placed.descriptor.id)];

    await renderProjectPage(true, 'files');

    // Not on the page: no card, no subsection label, no "Open Files" action.
    expect(screen.queryByText('Workspace panes')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Files Add$/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));

    expect(screen.getByRole('heading', { name: 'Add a pane' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Files Add$/ })).toBeTruthy();
  });

  // #2465: the Device pane is host-global and dock-only (`supportedRegions:
  // ['docked']`, no Project context). Its catalog entry exists for the dock;
  // opened from a Project it is refused as "belongs to a different Project",
  // so the Project's picker does not offer it.
  test('the Add pane picker does not offer the dock-only Device pane (#2465)', async () => {
    const placed = codingPaneAdaptation('Files', 'placed');
    sdkMocks.panes = [placed.descriptor, WORKSPACE_DEVICE_PANE_DESCRIPTOR];
    sdkMocks.paneInstances = [placed.instance, WORKSPACE_DEVICE_PANE_INSTANCE];
    sdkMocks.paneAvailability = [
      availableFor(placed.descriptor.id),
      availableFor(WORKSPACE_DEVICE_PANE_DESCRIPTOR.id),
    ];

    await renderProjectPage(true, 'files');
    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));

    expect(screen.getByRole('button', { name: /^Files Add$/ })).toBeTruthy();
    expect(screen.queryByText('Device')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Open Device$/ })).toBeNull();
  });

  // archive#801 kept this shape: a layouts FAILURE is not emptiness, and it
  // must not take the pane catalog down with it. The catalog now lives in the
  // picker, so that is where the pane has to stay reachable from.
  test('states a layouts failure as a failure and leaves panes reachable through the picker', async () => {
    sdkMocks.layoutsError = true;
    const healthy = codingPaneAdaptation('Healthy pane', 'healthy');
    sdkMocks.panes = [healthy.descriptor];
    sdkMocks.paneAvailability = [availableFor(healthy.descriptor.id)];
    sdkMocks.paneInstances = [healthy.instance];

    await renderProjectPage(true, 'files');

    expect(
      screen.queryByRole('button', { name: /^Healthy pane Add$/ }),
    ).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));

    fireEvent.click(screen.getByRole('button', { name: /^Healthy pane Add$/ }));
    const picker = screen.getByRole('dialog', { name: 'Add a pane' });
    expect(within(picker).getByRole('alert').textContent).toContain(
      "Couldn't load layouts.",
    );
    expect(screen.queryByRole('dialog', { name: 'Add layout' })).toBeNull();
    expect(navigationMocks.navigate).not.toHaveBeenCalled();
  });

  function seedFilesPane(projectId: string) {
    const descriptor = WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR;
    const instance = createWorkspaceCodingFileBrowserPaneInstance(projectId);
    if (!instance) throw new Error('Expected a Files occurrence');
    sdkMocks.panes = [descriptor];
    sdkMocks.paneInstances = [instance];
    return availableFor(descriptor.id);
  }

  function seedAvailableFiles(projectId = projectFixture.id) {
    const catalog = seedFilesPane(projectId);
    sdkMocks.paneAvailability = [
      {
        ...catalog,
        input: {
          ...catalog.input,
          context: { project: 'present', workspace: 'present' },
        },
      },
    ];
  }

  async function filesPicker(projectId = projectFixture.id) {
    seedAvailableFiles(projectId);
    await renderProjectPage(true, 'files');
    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));
    return screen.getByRole('button', { name: 'Files Add' });
  }

  test.each([
    [
      'Changes',
      'coding:diff',
      WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
      createWorkspaceCodingDiffPaneInstance,
    ],
    [
      'Terminal',
      'coding:terminal',
      WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
      createWorkspaceCodingTerminalPaneInstance,
    ],
  ])(
    '%s opens beside a Project that has no Coding layout',
    async (name, surface, descriptor, create) => {
      const instance = create(projectFixture.id);
      if (!instance) throw new Error(`Expected a ${name} occurrence`);
      sdkMocks.panes = [descriptor];
      sdkMocks.paneInstances = [instance];
      const catalog = availableFor(descriptor.id);
      sdkMocks.paneAvailability = [
        {
          ...catalog,
          input: {
            ...catalog.input,
            context: { project: 'present', workspace: 'present' },
          },
        },
      ];
      await renderProjectPage(true, 'files');
      fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));
      fireEvent.click(screen.getByRole('button', { name: `${name} Add` }));
      expect(navigationMocks.openSurfaceInRegion).toHaveBeenCalledWith(
        surface,
        undefined,
      );
      expect(screen.queryByRole('dialog', { name: 'Add a pane' })).toBeNull();
      expect(navigationMocks.navigate).not.toHaveBeenCalled();
    },
  );

  test('Files without a layout reports a refused region and closes only after a successful retry', async () => {
    navigationMocks.openSurfaceInRegion.mockReturnValueOnce({
      ok: false,
      reason: 'region-unavailable',
    });
    const open = await filesPicker();
    fireEvent.click(open);
    const picker = screen.getByRole('dialog', { name: 'Add a pane' });
    expect(within(picker).getByRole('alert').textContent).toContain(
      'not available on this device',
    );
    fireEvent.click(open);
    expect(navigationMocks.openSurfaceInRegion).toHaveBeenCalledTimes(2);
    expect(navigationMocks.openSurfaceInRegion).toHaveBeenCalledWith(
      'coding:file-browser',
      undefined,
    );
    expect(picker.isConnected).toBe(false);
    expect(navigationMocks.navigate).not.toHaveBeenCalled();
    expect(navigationMocks.setLayout).not.toHaveBeenCalled();
  });

  test('Files offers Project settings when the server reports a missing workspace', async () => {
    sdkMocks.project = { ...projectFixture, workingDirectory: '' };
    const catalog = seedFilesPane(projectFixture.id);
    sdkMocks.paneAvailability = [
      {
        descriptorId: catalog.descriptorId,
        availability: {
          state: 'not-configured',
          reason: { code: 'missing-workspace', source: 'context' },
          action: { type: 'setup', code: 'select-workspace' },
        },
        input: {
          ...catalog.input,
          context: { project: 'present', workspace: 'missing' },
        },
      },
    ];
    await renderProjectPage(true, 'files');
    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));
    expect(screen.queryByRole('button', { name: 'Files Add' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select workspace' }));
    expect(navigationMocks.navigate).toHaveBeenCalledWith(
      '/projects/demo/settings',
    );
    expect(navigationMocks.openSurfaceInRegion).not.toHaveBeenCalled();
  });

  test('Files needs a Project folder and drops the warning when the picker closes', async () => {
    sdkMocks.project = { ...projectFixture, workingDirectory: '' };
    fireEvent.click(await filesPicker());
    const picker = screen.getByRole('dialog', { name: 'Add a pane' });
    expect(within(picker).getByRole('alert').textContent).toContain(
      'Choose a folder in Project settings',
    );
    expect(navigationMocks.openSurfaceInRegion).not.toHaveBeenCalled();
    fireEvent.click(within(picker).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));
    expect(
      screen.queryByRole('alert', { name: 'Workspace pane could not open' }),
    ).toBeNull();
  });

  test('Files rejects a catalog occurrence for another Project', async () => {
    fireEvent.click(await filesPicker('other-project'));
    expect(
      screen.getByRole('alert', { name: 'Workspace pane could not open' })
        .textContent,
    ).toContain('Reopen this Project');
    expect(navigationMocks.openSurfaceInRegion).not.toHaveBeenCalled();
  });

  test('Files cannot open after the Station authority expires', async () => {
    const open = await filesPicker();
    if (!authorityRef.current) throw new Error('Expected a current Station');
    authorityRef.current.isCurrent = () => false;
    fireEvent.click(open);
    expect(navigationMocks.openSurfaceInRegion).not.toHaveBeenCalled();
    expect(navigationMocks.navigate).not.toHaveBeenCalled();
  });

  test('Files chosen while layouts load opens once they have, without a second press', async () => {
    sdkMocks.layoutsLoading = true;
    seedAvailableFiles();
    const { refresh } = await renderProjectPage(true, 'files');
    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));
    fireEvent.click(screen.getByRole('button', { name: 'Files Add' }));
    expect(
      screen.getByRole('alert', { name: 'Workspace pane could not open' })
        .textContent,
    ).toContain('Layouts are still loading');
    expect(navigationMocks.openSurfaceInRegion).not.toHaveBeenCalled();

    sdkMocks.layoutsLoading = false;
    refresh();
    expect(navigationMocks.openSurfaceInRegion).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Add a pane' })).toBeNull();
  });

  test('closing the picker forgets a pane chosen while layouts load', async () => {
    sdkMocks.layoutsLoading = true;
    seedAvailableFiles();
    const { refresh } = await renderProjectPage(true, 'files');
    fireEvent.click(screen.getByRole('button', { name: 'Browse files' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Add a pane' })).getByRole(
        'button',
        { name: 'Close' },
      ),
    );
    sdkMocks.layoutsLoading = false;
    refresh();
    expect(navigationMocks.openSurfaceInRegion).not.toHaveBeenCalled();
  });

  test('a pane that only a Coding layout can hold stays in the picker without one', async () => {
    const pane = codingPaneAdaptation('Terminal', 'coding');
    sdkMocks.panes = [pane.descriptor];
    sdkMocks.paneAvailability = [availableFor(pane.descriptor.id)];
    sdkMocks.paneInstances = [pane.instance];
    await renderProjectPage(true, 'files');
    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));
    fireEvent.click(screen.getByRole('button', { name: 'Terminal Add' }));
    expect(
      screen.getByRole('alert', { name: 'Workspace pane could not open' })
        .textContent,
    ).toContain('needs an existing Coding layout');
    expect(navigationMocks.openSurfaceInRegion).not.toHaveBeenCalled();
    expect(navigationMocks.navigate).not.toHaveBeenCalled();
  });

  test('opens a layout-bound pane through its Coding host, not another installed layout', async () => {
    sdkMocks.layouts = [
      {
        id: 'tasks',
        slug: 'tasks',
        name: 'Tasks',
        type: 'tasks',
      },
      {
        id: 'coding',
        slug: 'coding',
        name: 'Coding',
        type: 'coding',
      },
    ];
    const pane = codingPaneAdaptation('Terminal', 'coding');
    sdkMocks.panes = [pane.descriptor];
    sdkMocks.paneAvailability = [availableFor(pane.descriptor.id)];
    sdkMocks.paneInstances = [pane.instance];

    await renderProjectPage(true, 'files');
    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));
    fireEvent.click(screen.getByRole('button', { name: /^Terminal Add$/ }));

    expect(navigationMocks.setLayout).not.toHaveBeenCalled();
    expect(navigationMocks.navigate).toHaveBeenCalledTimes(1);
    expect(navigationMocks.navigate).toHaveBeenCalledWith(
      `/projects/demo/layouts/coding/panes/${encodeURIComponent(pane.descriptor.id)}/${encodeURIComponent(pane.instance.instanceId)}`,
    );
  });

  test('does not present a positively unavailable pane as healthy', async () => {
    const unavailable = codingPaneAdaptation('Coding', 'unavailable');
    sdkMocks.panes = [unavailable.descriptor];
    sdkMocks.paneAvailability = [
      {
        descriptorId: unavailable.descriptor.id,
        availability: {
          state: 'temporarily-unavailable',
          reason: { code: 'health-unavailable', source: 'health' },
        },
        input: {
          rollout: 'available',
          distribution: 'enabled',
          host: { state: 'supported' },
          deployment: { state: 'supported' },
          renderer: 'present',
          context: { project: 'present' },
          health: 'unavailable',
        },
      },
    ];
    sdkMocks.paneInstances = [unavailable.instance];
    await renderProjectPage(true, 'files');
    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));
    expect(screen.getByText('Temporarily unavailable')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Coding Temporarily unavailable',
      }),
    );
    expect(
      screen.getByText(
        'The pane is temporarily unavailable. Try again shortly.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Open Coding$/ })).toBeNull();
  });

  // #1536 E8: the removed page grid was the ONLY surface that passed
  // `onReviewInRegistry`. Without it a card whose availability names the
  // Registry silently falls back to a bounded action
  // (`WorkspacePaneAvailabilityList.tsx` `actionPresentation`), so the remedy
  // the copy promises has no affordance. The gate here is derived, not stated:
  // a plugin-hosted descriptor plus a remote-isolation registry load failure is
  // what makes `reviewExtensions` true.
  test('the picker reviews extension access without leaving the Project', async () => {
    pluginRegistryState.loadStatus = { failure: 'remote-isolation' };
    const contributed = paneAdaptationFromLayoutTab(
      {
        id: 'starter',
        label: 'SDK Patterns',
        component: { kind: 'plugin-component', name: 'sdk-patterns' },
      },
      {
        layoutSlug: 'starter',
        instanceScope: 'project:project-demo:source:plugin:starter',
        pluginId: 'getting-started-starter',
        modeContextRequirement: { project: true, source: true },
        boundContext: { projectId: 'project-demo', sourceId: 'plugin:starter' },
      },
    );
    if (!contributed) throw new Error('plugin pane fixture is invalid');
    sdkMocks.panes = [contributed.descriptor];
    sdkMocks.paneInstances = [contributed.instance];
    sdkMocks.paneAvailability = [availableFor(contributed.descriptor.id)];

    await renderProjectPage(true, 'files');
    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));

    const review = screen.getByRole('button', { name: 'Review and enable' });
    fireEvent.click(review);
    expect(
      screen.getByRole('dialog', {
        name: /Allow extensions from/,
      }),
    ).toBeTruthy();
    expect(navigationMocks.navigate).not.toHaveBeenCalledWith('/registry');
  });

  test('keeps view tabs visible when the panes catalog fails, and reports the failure in the picker', async () => {
    sdkMocks.layouts = [
      {
        id: 'coding',
        slug: 'notes',
        name: 'Notes',
        type: 'default',
      },
    ];
    sdkMocks.paneCatalogError = true;

    await renderProjectPage(true, 'files');

    expect(screen.getByRole('tab', { name: 'Notes' })).toBeTruthy();
    // A pane-catalog failure is not the project page's failure any more.
    expect(screen.queryByText("Couldn't load panes")).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add a pane' }));

    // The Project room on the same page has its own Retry: ask the picker's.
    const failure = screen
      .getByText("Couldn't load panes")
      .closest<HTMLElement>('[role="alert"]');
    fireEvent.click(within(failure!).getByRole('button', { name: 'Retry' }));
    expect(sdkMocks.refetchPanes).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectPage scope migration (#481 slice A)', () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    sdkMocks.credentialEvidence = null;
    sdkMocks.credentialEvidenceCurrent = true;
    sdkMocks.isMemberProject = false;
    sdkMocks.memberProject = undefined;
    authorityRef.current = {
      apiBase: 'http://localhost:3141',
      authorityKey: 'project-page-test-authority',
      requiresEnrolledCredential: false,
      isCurrent: () => true,
    };
    sdkMocks.isLoading = false;
    sdkMocks.isError = false;
    sdkMocks.error = undefined;
    sdkMocks.capturedProjectQueryConfigs = [];
    sdkMocks.capturedProjectViewOptions = [];
    sdkMocks.layouts = [];
    sdkMocks.layoutsLoading = false;
    sdkMocks.layoutsError = false;
    sdkMocks.panes = [];
    sdkMocks.paneInstances = [];
    sdkMocks.paneAvailability = [];
    sdkMocks.paneCatalogError = false;
    sdkMocks.sessions = [];
    sdkMocks.agents = [];
    sdkMocks.engineConnections = [];
  });

  function renderWithAuthority() {
    const values = new Map<string, string>();
    const store = new ConnectionStore({
      storage: {
        get: (key) => values.get(key) ?? null,
        set: (key, value) => values.set(key, value),
        remove: (key) => values.delete(key),
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          refetchOnMount: false,
          refetchOnReconnect: false,
          refetchOnWindowFocus: false,
        },
      },
    });
    queryClient.setQueryData(['config'], {});
    const buildTree = () => (
      <QueryClientProvider client={queryClient}>
        <ConnectionsProvider store={store}>
          <ProjectPage slug="demo" />
        </ConnectionsProvider>
      </QueryClientProvider>
    );
    const view = render(buildTree());
    return { view, queryClient, buildTree };
  }

  test('a colliding slug under a switched host authority shows the new authority project, never the previous one', async () => {
    const homeA: ProjectConfig = {
      ...projectFixture,
      id: 'home-a-id',
      name: 'Home A',
    };
    const homeB: ProjectConfig = {
      ...projectFixture,
      id: 'home-b-id',
      name: 'Home B',
    };
    sdkMocks.projectByAuthority = {
      'authority-a': homeA,
      'authority-b': homeB,
    };
    authorityRef.current = {
      apiBase: 'http://localhost:3141',
      authorityKey: 'authority-a',
      isCurrent: () => true,
    };
    const { view, buildTree } = renderWithAuthority();
    expect(await screen.findByText('Home A')).toBeTruthy();
    expect(screen.queryByText('Home B')).toBeNull();

    authorityRef.current = {
      apiBase: 'http://localhost:3141',
      authorityKey: 'authority-b',
      isCurrent: () => true,
    };
    view.rerender(buildTree());
    expect(await screen.findByText('Home B')).toBeTruthy();
    expect(screen.queryByText('Home A')).toBeNull();

    // Every detail read used the captured authority and SDK-owned auth.
    for (const options of sdkMocks.capturedProjectViewOptions) {
      expect(options?.requestScope).toBeDefined();
      expect(options?.requireCredential).toBe(true);
    }
  });

  test('a missing host authority renders no project data (no ambient fallback)', async () => {
    sdkMocks.projectByAuthority = { 'authority-a': projectFixture };
    authorityRef.current = undefined;
    renderWithAuthority();
    // Fail closed: the page must not paint ANY authority's project body.
    expect(screen.queryByText('Demo Project')).toBeNull();
    // No API read starts without a current captured scope, so no ambient
    // `_getApiBase()` fallback can paint project data.
    expect(sdkMocks.capturedProjectViewOptions).toEqual([]);
  });
});
