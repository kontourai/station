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
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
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
  librarySupported: true,
  libraryUpload: vi.fn(),
  sessions: [] as Array<Record<string, unknown>>,
  agents: [] as Array<Record<string, unknown>>,
  engineConnections: [] as Array<Record<string, unknown>>,
}));

vi.mock('../components/home/HomeStartComposer', () => ({
  HomeStartComposer: () => <div>Project start composer</div>,
}));

const navigationMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  setLayout: vi.fn(),
  setConversation: vi.fn(),
  setDockState: vi.fn(),
}));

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

async function renderProjectPage(
  waitForRenderTick = true,
  page: 'overview' | 'files' = 'overview',
  route?: WorkspaceProjectView,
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
  await act(async () => {
    view = render(
      <QueryClientProvider client={queryClient}>
        <ConnectionsProvider store={store}>
          {route ? (
            <WorkspaceProjectRoute route={route} />
          ) : (
            <ProjectPage slug="demo" page={page} />
          )}
        </ConnectionsProvider>
      </QueryClientProvider>,
    );
    if (waitForRenderTick) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    }
  });
  return view;
}

describe('ProjectPage (#762 query-failure regression)', () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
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
    sdkMocks.layouts = [];
    sdkMocks.layoutsLoading = false;
    sdkMocks.layoutsError = false;
    sdkMocks.refetchLayouts.mockClear();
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

  test('Files has Folder and repositories, Library and Knowledge and opens the chat workspace Files pane', async () => {
    await renderProjectPage(true, 'files');
    expect(
      screen.getByRole('heading', { name: 'Folder and repositories' }),
    ).toBeTruthy();
    expect(
      await screen.findByRole('heading', { name: 'Library' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Knowledge' })).toBeTruthy();
    expect(
      await screen.findByRole('button', { name: 'Add files' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a folder' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Browse files' }));
    expect(navigationMocks.navigate).toHaveBeenCalledWith('/chats', {
      project: 'demo',
      inspector: 'files',
    });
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
    await screen.findByRole('button', { name: 'Add a folder' });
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
    expect(screen.queryByRole('button', { name: 'Add files' })).toBeNull();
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
