/**
 * @vitest-environment jsdom
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { environmentId } from '@kontourai/station-contracts/execution-target';
import {
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
} from '@kontourai/station-contracts/http';
import type {
  ProjectConfig,
  ProjectIconCandidate,
} from '@kontourai/station-contracts/project';
import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import type { ProjectCheckoutFreshness } from '@kontourai/station-contracts/project-checkout-freshness';
import { WORKTREE_DISCARD_REFUSAL_DETAIL } from '@kontourai/station-contracts/workspace-isolation';
import type {
  useIntegrationsQuery,
  useKnowledgeRootsQuery,
} from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EnvironmentPicker } from '../components/EnvironmentPicker';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { stationQueryDefaults } from '../lib/queryDefaults';
import { projectWorktreesQueryKey } from '../utils/projectWorktreesQueryKey';
import { HiddenWarnings } from '../views/settings/HiddenWarnings';

const sdkMocks = vi.hoisted(() => ({
  project: undefined as ProjectConfig | undefined,
  isLoading: false,
  isError: false,
  error: undefined as Error | undefined,
  refetch: vi.fn(),
  updateProject: vi.fn(),
  deleteProject: vi.fn(),
  updateFailure: null as Error | null,
  deleteFailure: null as Error | null,
  environments: [] as Array<{
    profile: { id: string; name: string; environmentId?: string };
  }>,
  environmentsError: false,
  environmentsLoading: false,
  peerCredentials: [] as Array<{
    environmentId: string;
    apiBase: string;
    scope: string;
    label: string | null;
    createdAt: number;
    updatedAt: number;
  }>,
  peersError: false,
  peersLoading: false,
  modelConnections: [] as Array<Record<string, unknown>>,
  modelConnectionsError: null as Error | null,
  modelConnectionsRefetch: vi.fn(),
  hostName: 'Kontour' as string | undefined,
  iconCandidates: [] as ProjectIconCandidate[],
  iconCandidatesQuery: vi.fn(),
  // `undefined` is the unread config — the picker must not claim a resolved
  // mode it has not seen.
  stationConfig: undefined as
    | {
        defaultWorkspaceIsolation?: 'shared' | 'worktree';
        defaultApprovalMode?: 'ask' | 'auto' | 'never' | 'connection-default';
      }
    | undefined,
  chatDefaults: undefined as ProjectChatDefaultsView | undefined,
  chatDefaultsQuery: vi.fn(),
  // Station-wide previews the host reports, and the checkout freshness read.
  previews: [] as Array<{ id: string; enabled: boolean }>,
  repository: true,
  repositoryProvider: 'github',
  repositoryProviderLabel: 'GitHub',
  repositoryAutomation: true,
  repositoryCause: undefined as 'unsupported-forge' | undefined,
  repositoryError: false,
  repositoryFetching: false,
  repositoryRefetch: vi.fn(),
  setPullRequestWatch: vi.fn(),
  checkoutFreshness: undefined as ProjectCheckoutFreshness | null | undefined,
  checkoutFreshnessError: null as Error | null,
  checkoutFreshnessQuery: vi.fn(),
  checkoutFreshnessRefetch: vi.fn(),
}));

const navigationMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  showSurface: vi.fn(),
}));

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApiBase: () => ({ apiBase: 'http://localhost:3141' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://localhost:3141',
    authorityKey: 'project-settings-test-authority',
    isCurrent: () => true,
  }),
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    navigate: navigationMocks.navigate,
  }),
}));

// #1523: the post-delete landing is the Home surface, revealed through the
// region command hook, which needs a `RegionModelProvider` this harness does
// not mount.
vi.mock('@kontourai/station-sdk', () => ({
  usePullRequestContextQuery: () => ({
    data: sdkMocks.repository
      ? {
          available: true,
          provider: sdkMocks.repositoryProvider,
          providerLabel: sdkMocks.repositoryProviderLabel,
          automation: {
            feedback: sdkMocks.repositoryAutomation,
            taskBranchDiscovery: sdkMocks.repositoryAutomation,
          },
          host: 'github.com',
          repository: { owner: 'acme', name: 'widgets' },
        }
      : {
          available: false,
          reason: 'No repository attached.',
          cause: sdkMocks.repositoryCause,
        },
    isPending: false,
    isError: sdkMocks.repositoryError,
    isFetching: sdkMocks.repositoryFetching,
    refetch: sdkMocks.repositoryRefetch,
  }),
  useIntegrationsQuery: () =>
    ({
      data: [],
      isLoading: false,
      isError: false,
      isSuccess: true,
      refetch: vi.fn(),
    }) satisfies Pick<
      ReturnType<typeof useIntegrationsQuery>,
      'data' | 'isLoading' | 'isError' | 'isSuccess' | 'refetch'
    >,
  useKnowledgeRootsQuery: () =>
    ({
      data: [],
      isLoading: false,
      isError: false,
      isSuccess: true,
      refetch: vi.fn(),
    }) satisfies Pick<
      ReturnType<typeof useKnowledgeRootsQuery>,
      'data' | 'isLoading' | 'isError' | 'isSuccess' | 'refetch'
    >,
  // #2144 slice 2: the workspace picker names the mode the Station default
  // currently resolves to, so this view now reads the Station config.
  useConfigQuery: vi.fn(() => ({
    data: sdkMocks.stationConfig,
    error: null,
    dataUpdatedAt: sdkMocks.stationConfig ? 1 : 0,
    refetch: vi.fn(),
  })),
  useSshEnvironmentsQuery: () => ({
    data:
      sdkMocks.environmentsError || sdkMocks.environmentsLoading
        ? undefined
        : sdkMocks.environments,
    isLoading: sdkMocks.environmentsLoading,
    isSuccess: !sdkMocks.environmentsError && !sdkMocks.environmentsLoading,
    isError: sdkMocks.environmentsError,
  }),
  usePeerCredentialsQuery: () => ({
    data:
      sdkMocks.peersError || sdkMocks.peersLoading
        ? undefined
        : sdkMocks.peerCredentials,
    isLoading: sdkMocks.peersLoading,
    isSuccess: !sdkMocks.peersError && !sdkMocks.peersLoading,
    isError: sdkMocks.peersError,
  }),
  useProjectQuery: vi.fn(() => ({
    data: sdkMocks.project,
    isLoading: sdkMocks.isLoading,
    isError: sdkMocks.isError,
    error: sdkMocks.error,
    refetch: sdkMocks.refetch,
  })),
  // The icon picker's artwork discovery; closed by default, so unread.
  useProjectIconCandidatesQuery: (...args: unknown[]) => {
    sdkMocks.iconCandidatesQuery(...args);
    return { data: sdkMocks.iconCandidates, isFetching: false };
  },
  useUpdateProjectMutation: vi.fn(() => ({
    isPending: false,
    mutateAsync: async (
      payload: Partial<Omit<ProjectConfig, 'defaultAgent'>> & {
        slug: string;
        defaultAgent?: ProjectConfig['defaultAgent'] | null;
      },
    ) => {
      sdkMocks.updateProject(payload);
      if (sdkMocks.updateFailure) throw sdkMocks.updateFailure;
      const saved = {
        ...(sdkMocks.project as ProjectConfig),
        ...payload,
        updatedAt: '2026-07-07T23:45:00.000Z',
      };
      if (saved.defaultAgent === null) delete saved.defaultAgent;
      return saved;
    },
  })),
  useModelConnectionsQuery: vi.fn(() => ({
    data: sdkMocks.modelConnections,
    isError: Boolean(sdkMocks.modelConnectionsError),
    error: sdkMocks.modelConnectionsError,
    refetch: sdkMocks.modelConnectionsRefetch,
  })),
  // The New chats section names what `last-used` would pick right now.
  useProjectChatDefaultsQuery: (...args: unknown[]) => {
    sdkMocks.chatDefaultsQuery(...args);
    return {
      data: sdkMocks.chatDefaults,
      isFetching: false,
      isPending: !sdkMocks.chatDefaults,
    };
  },
  useFeaturePreviewsQuery: () => ({ data: sdkMocks.previews }),
  useProjectCheckoutFreshnessQuery: (...args: unknown[]) => {
    sdkMocks.checkoutFreshnessQuery(...args);
    const enabled = (args[1] as { enabled?: boolean } | undefined)?.enabled;
    return {
      data: enabled ? sdkMocks.checkoutFreshness : undefined,
      error: enabled ? sdkMocks.checkoutFreshnessError : null,
      isFetching: false,
      refetch: sdkMocks.checkoutFreshnessRefetch,
    };
  },
  useAgentsQuery: () => ({
    data: [
      {
        slug: 'claude',
        name: 'Claude Code',
        execution: { agentConnectionId: 'claude' },
      },
    ],
    error: null,
  }),
  // The engine's catalog, for the last-used model's display name.
  useEngineConnectionsQuery: () => ({
    data: [
      {
        id: 'claude',
        runtimeCatalog: {
          source: 'live',
          models: [
            {
              id: 'claude-sonnet-5',
              name: 'Claude Sonnet 5',
              originalId: 'claude-sonnet-5',
            },
          ],
          builtInModels: [],
        },
      },
    ],
  }),
  useDeleteProjectMutation: vi.fn(() => ({
    isPending: false,
    mutateAsync: async (slug: string) => {
      sdkMocks.deleteProject(slug);
      if (sdkMocks.deleteFailure) throw sdkMocks.deleteFailure;
    },
  })),
  // #5069/#5070: the Pause, archive, delete and Schedules sections.
  useProjectLifecycleMutation: () => ({
    isPending: false,
    error: null,
    mutateAsync: async () => ({ interrupted: 0, stillRunning: 0, failed: 0 }),
  }),
  useProjectDeletionPreviewQuery: (
    _slug: string,
    config?: { enabled?: boolean },
  ) =>
    config?.enabled
      ? {
          data: {
            removes: { layouts: 1, knowledgeDocuments: 0, schedules: 0 },
            stops: { runningSessions: 0 },
            keeps: { tasks: 0, sessions: 0 },
          },
          error: null,
          isError: false,
          refetch: vi.fn(),
        }
      : { data: undefined, error: null, isError: false, refetch: vi.fn() },
  useProjectSchedulesCapability: () => ({ data: true }),
  // #5066: the Pull requests section saves through this mutation.
  useSetProjectPullRequestWatchMutation: (slug: string) => ({
    isPending: false,
    error: null,
    mutate: (
      settings: { enabled: boolean; maxFixAttempts: number },
      options?: { onSuccess?: () => void },
    ) => {
      sdkMocks.setPullRequestWatch(slug, settings);
      options?.onSuccess?.();
    },
  }),
  useSchedulerJobs: () => ({
    data: [],
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

import { ProjectCheckoutFreshnessNotice } from '../views/project-settings/ProjectCheckoutFreshnessNotice';
import { ProjectKeptWorktrees } from '../views/project-settings/ProjectKeptWorktrees';

const projectFixture: ProjectConfig = {
  id: 'project-demo',
  slug: 'demo',
  name: 'Demo Project',
  icon: 'D',
  description: 'Demo project description',
  workingDirectory: '/workspace/demo',
  defaultModel: 'openai:gpt-5',
  agents: [agentId('codex')],
  createdAt: '2026-07-07T12:00:00.000Z',
  updatedAt: '2026-07-07T12:00:00.000Z',
};

/** The shape `useModelConnectionsQuery` returns for a usable connection. */
function renderProjectSettings(section?: string, readWorktrees = false) {
  if (section)
    window.history.replaceState(
      {},
      '',
      `/projects/demo/settings?section=${section}`,
    );
  const client = new QueryClient({
    defaultOptions: { queries: { ...stationQueryDefaults(), retry: false } },
  });
  if (!readWorktrees) {
    const key = projectWorktreesQueryKey(
      'http://localhost:3141',
      'project-settings-test-authority',
      'demo',
    );
    client.setQueryDefaults(key, { staleTime: Infinity });
    client.setQueryData(key, {
      kept: [],
      unrecorded: [],
      repositories: [],
      inventoryLimited: false,
    });
  }
  return render(
    section === 'thread-execution' ? (
      <ProjectKeptWorktrees slug="demo" projectName="Demo Project" />
    ) : (
      <ProjectCheckoutFreshnessNotice slug="demo" projectName="Demo Project" />
    ),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
}

beforeEach(() => {
  sdkMocks.previews = [];
  sdkMocks.checkoutFreshness = undefined;
  sdkMocks.checkoutFreshnessError = null;
  sdkMocks.checkoutFreshnessQuery.mockClear();
  sdkMocks.checkoutFreshnessRefetch.mockClear();
});

test('Runs on preserves an ambiguous SSH default without offering either folder', () => {
  sdkMocks.environments = ['one', 'two'].map((id) => ({
    profile: { id, name: id, environmentId: 'env-media' },
  }));
  const onChange = vi.fn();
  render(
    <EnvironmentPicker
      id="project-default-environment"
      label="Runs on"
      value={{ kind: 'saved', id: environmentId('env-media') }}
      onChange={onChange}
    />,
  );
  const select = screen.getByLabelText('Runs on') as HTMLSelectElement;
  expect(select.value).toBe('env-media');
  expect(select.options).toHaveLength(2);
  expect(screen.getByRole('status').textContent).toContain('Multiple SSH');
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: 'current' } });
  expect(onChange).toHaveBeenCalledWith({ kind: 'current' });
  sdkMocks.environments = [];
});

describe('stale checkout warning', () => {
  const stale: ProjectCheckoutFreshness = {
    version: 'station.project-checkout-freshness/v1',
    status: 'stale',
    staleBecause: ['commits'],
    thresholds: { commits: 50, days: 3 },
    branch: 'main',
    upstream: 'origin/main',
    behind: 183,
    ahead: 0,
    updateCommand: 'git -C /workspace/demo pull --ff-only',
    checkedAt: '2026-10-28T12:00:00.000Z',
  };
  const enablePreview = () => {
    sdkMocks.previews = [{ id: 'stale-project-checkout', enabled: true }];
  };

  test('does not read or show anything while the preview is off', () => {
    sdkMocks.checkoutFreshness = stale;
    renderProjectSettings();
    expect(screen.queryByTestId('project-checkout-stale')).toBeNull();
    expect(sdkMocks.checkoutFreshnessQuery).toHaveBeenCalledWith(
      'demo',
      expect.objectContaining({ enabled: false }),
    );
  });

  test('a stale checkout shows how far behind it is and the update command', () => {
    enablePreview();
    sdkMocks.checkoutFreshness = stale;
    renderProjectSettings();
    const notice = screen.getByTestId('project-checkout-stale');
    expect(notice.textContent).toContain(
      'Checkout is 183 commits behind origin/main',
    );
    expect(notice.textContent).toContain(
      'git -C /workspace/demo pull --ff-only',
    );
    expect(notice.textContent).not.toContain('will refuse');
  });

  test('warns that the pull will refuse when the checkout has its own commits', () => {
    enablePreview();
    sdkMocks.checkoutFreshness = { ...stale, ahead: 1 };
    renderProjectSettings();
    expect(screen.getByTestId('project-checkout-stale').textContent).toContain(
      'It also has 1 local commit, so this pull will refuse',
    );
  });

  test('shows nothing for a checkout that is not stale or cannot be judged', () => {
    enablePreview();
    sdkMocks.checkoutFreshness = {
      ...stale,
      status: 'not-stale',
      staleBecause: [],
      behind: 4,
    };
    const { unmount } = renderProjectSettings();
    expect(screen.queryByTestId('project-checkout-stale')).toBeNull();
    unmount();
    sdkMocks.checkoutFreshness = {
      version: 'station.project-checkout-freshness/v1',
      status: 'unknown',
      reason: 'no-upstream',
      checkedAt: '2026-10-28T12:00:00.000Z',
    };
    renderProjectSettings();
    expect(screen.queryByTestId('project-checkout-stale')).toBeNull();
  });

  test('an old fetch with nothing behind says when it was fetched, not a count', () => {
    enablePreview();
    sdkMocks.checkoutFreshness = {
      ...stale,
      staleBecause: ['fetch-age'],
      behind: 0,
      upstreamFetchedAt: new Date(Date.now() - 4 * 86_400_000).toISOString(),
    };
    renderProjectSettings();
    const notice = screen.getByTestId('project-checkout-stale');
    expect(notice.textContent).toContain('Checkout last fetched 4d ago');
    expect(notice.textContent).toContain('It may be behind origin/main');
    expect(notice.textContent).not.toContain('0 commits');
  });

  test('a few commits behind with only an old fetch leads with the fetch, not the count', () => {
    enablePreview();
    sdkMocks.checkoutFreshness = {
      ...stale,
      staleBecause: ['fetch-age'],
      behind: 2,
      upstreamFetchedAt: new Date(Date.now() - 5 * 86_400_000).toISOString(),
    };
    renderProjectSettings();
    const notice = screen.getByTestId('project-checkout-stale');
    expect(notice.textContent).toContain('Checkout last fetched 5d ago');
    expect(notice.textContent).toContain(
      'It was 2 commits behind origin/main then, and may be further now.',
    );
  });

  test('a checkout Station refused to read says so quietly, and an unjudgeable one says nothing', () => {
    enablePreview();
    sdkMocks.checkoutFreshness = {
      version: 'station.project-checkout-freshness/v1',
      status: 'unknown',
      reason: 'config-refused',
      checkedAt: '2026-10-28T12:00:00.000Z',
    };
    const { unmount } = renderProjectSettings();
    expect(
      screen.getByTestId('project-checkout-unchecked').textContent,
    ).toContain('its git config sets options Station refuses');
    unmount();
    sdkMocks.checkoutFreshness = {
      version: 'station.project-checkout-freshness/v1',
      status: 'unknown',
      reason: 'not-a-repository',
      checkedAt: '2026-10-28T12:00:00.000Z',
    };
    renderProjectSettings();
    expect(screen.queryByTestId('project-checkout-unchecked')).toBeNull();
  });

  test('a checkout only ahead is not told its pull will refuse', () => {
    enablePreview();
    sdkMocks.checkoutFreshness = {
      ...stale,
      staleBecause: ['fetch-age'],
      behind: 0,
      ahead: 2,
      upstreamFetchedAt: new Date(Date.now() - 5 * 86_400_000).toISOString(),
    };
    renderProjectSettings();
    expect(
      screen.getByTestId('project-checkout-stale').textContent,
    ).not.toContain('will refuse');
  });

  test('asks again whenever the person comes back, since a pull happens outside Station', () => {
    enablePreview();
    renderProjectSettings();
    expect(sdkMocks.checkoutFreshnessQuery).toHaveBeenCalledWith(
      'demo',
      expect.objectContaining({
        enabled: true,
        refetchOnMount: true,
        refetchOnWindowFocus: true,
      }),
    );
  });

  test('a failed read offers a retry that reads again', () => {
    enablePreview();
    sdkMocks.checkoutFreshnessError = new Error('Station is unreachable');
    renderProjectSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(sdkMocks.checkoutFreshnessRefetch).toHaveBeenCalledTimes(1);
  });
});

describe('Kept worktrees in Workspace', () => {
  beforeEach(() => {
    sdkMocks.project = projectFixture;
    sdkMocks.isLoading = false;
    sdkMocks.isError = false;
    navigationMocks.navigate.mockClear();
    setClientCredentialResolver(() => ({
      origin: 'http://localhost:3141',
      requestAuthority: {
        apiBase: 'http://localhost:3141',
        authorityKey: 'project-settings-test-authority',
        isCurrent: () => true,
      },
    }));
  });
  afterEach(() => {
    setClientCredentialResolver(undefined);
    vi.unstubAllGlobals();
  });

  test.each([false, true])(
    'requests worktree sizes only with the preview on (%s)',
    async (enabled) => {
      sdkMocks.previews = [{ id: 'kept-worktree-sizes', enabled }];
      const kept = ['Measured', 'Partial', 'Unknown', 'Unchecked'].map(
        (title) => ({
          conversationId: title.toLowerCase(),
          title,
          branch: 'chat/worktree',
          path: `/workspace/${title}`,
          lastActivityAt: '2026-12-01T00:00:00.000Z',
          turnRunning: false,
          folderState: title === 'Unchecked' ? 'unread' : 'present',
          canDiscard: false,
          discardPending: false,
        }),
      );
      let sendSizes!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        sendSizes = resolve;
      });
      let sizeRequests = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) => {
          switch (new URL(input).pathname) {
            case '/api/projects/demo/worktrees':
              return Response.json({
                success: true,
                data: {
                  kept,
                  repositories: [],
                  unrecorded: [],
                  inventoryLimited: false,
                },
              });
            case '/api/projects/demo/worktrees/sizes':
              sizeRequests++;
              return pending;
            default:
              throw new Error(`Unexpected request: ${input}`);
          }
        }),
      );
      renderProjectSettings('thread-execution', true);
      const measured = await screen.findByRole('button', { name: 'Measured' });
      expect(screen.getByText('Could not check folder')).toBeTruthy();
      if (!enabled) {
        expect(sizeRequests).toBe(0);
        expect(screen.queryByText('Measuring…')).toBeNull();
        expect(measured.getAttribute('aria-describedby')).toBeNull();
        return;
      }
      await waitFor(() => expect(sizeRequests).toBe(1));
      expect(screen.queryByText('Measuring…')).toBeNull();
      sendSizes(
        Response.json({
          success: true,
          data: {
            complete: true,
            sizes: [
              {
                conversationId: 'measured',
                size: {
                  state: 'measured',
                  bytes: 1024,
                  measuredAt: '2026-12-01T00:00:00.000Z',
                },
              },
              {
                conversationId: 'partial',
                size: {
                  state: 'partial',
                  atLeastBytes: 2048,
                  stoppedBy: 'entries',
                },
              },
              { conversationId: 'unknown', size: { state: 'unreadable' } },
            ],
          },
        }),
      );
      expect(
        await screen.findByRole('button', {
          name: 'Measured',
          description:
            '1.0 KB Sizes are estimates. Shared storage can change how much space removal frees.',
        }),
      ).toBe(measured);
      expect(
        screen.getByText(
          'Sizes are estimates. Shared storage can change how much space removal frees.',
        ).hidden,
      ).toBe(false);
      expect(screen.getByText('Reached one million entries.').hidden).toBe(
        false,
      );
      expect(
        screen.getByRole('button', {
          name: 'Partial',
          description: 'At least 2.0 KB Reached one million entries.',
        }),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', {
          name: 'Unknown',
          description: 'Size unknown Could not read folder.',
        }),
      ).toBeTruthy();
    },
  );

  function mountSizeRows(
    answer: (search: string) => Response,
    turnRunning = false,
  ) {
    sdkMocks.previews = [{ id: 'kept-worktree-sizes', enabled: true }];
    const sizeRead = vi.fn(answer);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const { pathname: path, search } = new URL(input);
        if (path === '/api/projects/demo/worktrees/sizes')
          return sizeRead(search);
        if (path !== '/api/projects/demo/worktrees')
          throw new Error(`Unexpected request: ${input}`);
        return Response.json({
          success: true,
          data: {
            kept: [
              {
                conversationId: 'chat',
                title: 'Kept chat',
                branch: 'chat/worktree',
                path: '/workspace/kept',
                lastActivityAt: '2026-12-01T00:00:00.000Z',
                turnRunning,
                folderState: 'present',
                canDiscard: false,
                discardPending: false,
              },
            ],
            repositories: [],
            unrecorded: [],
            inventoryLimited: false,
          },
        });
      }),
    );
    const view = renderProjectSettings('thread-execution', true);
    return { sizeRead, view };
  }

  test.each([503, 500, 'network'] as const)(
    'a size request failure (%s) offers a retry instead of blaming the folder',
    async (failure) => {
      const { sizeRead } = mountSizeRows(() => {
        if (failure === 'network') throw new Error('Fetch failed');
        return Response.json(
          { success: false, error: 'Size request failed' },
          { status: failure },
        );
      });
      const retry = await screen.findByRole('button', {
        name: 'Retry worktree sizes',
      });
      expect(
        screen.getByRole('button', {
          name: 'Kept chat',
          description: 'Not measured',
        }),
      ).toBeTruthy();
      expect(screen.queryByText('Size unknown')).toBeNull();
      sizeRead.mockImplementationOnce(() =>
        Response.json({
          success: true,
          data: {
            sizes: [
              {
                conversationId: 'chat',
                size: {
                  state: 'measured',
                  bytes: 1024,
                  measuredAt: '2026-12-01T00:00:00.000Z',
                },
              },
            ],
            complete: true,
          },
        }),
      );
      fireEvent.click(retry);
      expect(
        await screen.findByText('1.0 KB', {
          selector: '.project-kept-worktrees__size > span:first-child',
        }),
      ).toBeTruthy();
    },
  );

  const sized = {
    state: 'measured',
    bytes: 1024,
    measuredAt: '2026-12-01T00:00:00.000Z',
  };
  function oneSize(size: object) {
    return Response.json({
      success: true,
      data: {
        sizes: [{ conversationId: 'chat', size }],
        complete: true,
      },
    });
  }

  test('shows a visible unreadable reason and retries it on request', async () => {
    const { sizeRead } = mountSizeRows((search) =>
      oneSize(search === '?retry=1' ? sized : { state: 'unreadable' }),
    );
    expect((await screen.findByText('Could not read folder.')).hidden).toBe(
      false,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Retry worktree sizes' }),
    );
    expect(
      (
        await screen.findByText('1.0 KB', {
          selector: '.project-kept-worktrees__size > span:first-child',
        })
      ).hidden,
    ).toBe(false);
    expect(sizeRead).toHaveBeenLastCalledWith('?retry=1');
  });

  test('polls a paused measurement and updates it after the turn ends without reloading', async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const { view, sizeRead } = mountSizeRows(
      () => oneSize({ state: 'not-measured', reason: 'turn-running' }),
      true,
    );
    try {
      await act(async () => vi.advanceTimersByTimeAsync(100));
      expect(
        screen.getByRole('button', {
          name: 'Kept chat',
          description: 'Measuring paused during turn',
        }),
      ).toBeTruthy();
      expect(screen.queryByText('Measuring…')).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Retry worktree sizes' }),
      ).toBeNull();
      sizeRead.mockImplementationOnce(() => oneSize(sized));
      await act(async () => vi.advanceTimersByTimeAsync(14_000));
      expect(sizeRead).toHaveBeenCalledTimes(1);
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(sizeRead).toHaveBeenCalledTimes(2);
      expect(
        screen.getByText('1.0 KB', {
          selector: '.project-kept-worktrees__size > span:first-child',
        }).hidden,
      ).toBe(false);
      expect(screen.queryByText('Running')).toBeNull();
    } finally {
      view.unmount();
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });

  test('keeps queued text after three minutes, slows polling and stops it while hidden or unmounted', async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const { sizeRead, view } = mountSizeRows(() =>
      Response.json({
        success: true,
        data: {
          sizes: [
            {
              conversationId: 'chat',
              size: { state: 'not-measured', reason: 'queued' },
            },
          ],
          complete: false,
        },
      }),
    );
    try {
      await act(async () => vi.advanceTimersByTimeAsync(100));
      expect(
        screen
          .getByText('Measuring…', {
            selector: '.project-kept-worktrees__size > span:first-child',
          })
          .parentElement?.getAttribute('aria-busy'),
      ).toBe('true');
      expect(sizeRead).toHaveBeenCalledTimes(1);
      await act(async () => vi.advanceTimersByTimeAsync(3_000));
      expect(sizeRead).toHaveBeenCalledTimes(2);
      focusManager.setFocused(false);
      await act(async () => vi.advanceTimersByTimeAsync(177_000));
      expect(sizeRead).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Measuring…')).toBeTruthy();
      expect(
        screen.getByRole('button', {
          name: 'Kept chat',
          description: 'Measuring…',
        }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Retry worktree sizes' }),
      ).toBeNull();
      focusManager.setFocused(true);
      await act(async () => vi.advanceTimersByTimeAsync(14_000));
      expect(sizeRead).toHaveBeenCalledTimes(2);
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(sizeRead).toHaveBeenCalledTimes(3);
      view.unmount();
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(sizeRead).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });

  test('offers a retry for a partial size and shows no retry while its previous call settles', async () => {
    const { sizeRead } = mountSizeRows((search) =>
      oneSize(
        search === '?retry=1'
          ? { state: 'not-measured', reason: 'settling' }
          : { state: 'partial', atLeastBytes: 1024, stoppedBy: 'changed' },
      ),
    );
    expect(
      await screen.findByRole('button', {
        name: 'Kept chat',
        description: 'At least 1.0 KB Folder changed while counting.',
      }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry worktree sizes' }),
    );
    expect(
      await screen.findByRole('button', {
        name: 'Kept chat',
        description: 'Waiting for folder check',
      }),
    ).toBeTruthy();
    expect(sizeRead).toHaveBeenLastCalledWith('?retry=1');
    expect(
      screen.queryByRole('button', { name: 'Retry worktree sizes' }),
    ).toBeNull();
  });

  test('shows chat activity and the read-only checkout and removes a discarded chat from the list', async () => {
    const row = {
      conversationId: 'kept-chat',
      title: 'Plan the release',
      branch: 'chat/release-plan',
      path: '/workspace/release-plan',
      lastActivityAt: new Date().toISOString(),
      turnRunning: true,
      folderState: 'present',
      canDiscard: true,
      discardPending: false,
      cleanupPreservedReason: 'unsaved-work',
      cleanupUnsaved: { files: 2, commits: 1 },
    };
    let kept = [row];
    let folderRemovedByPerson = false;
    const discards: Array<{ requestKey: string }> = [];
    const worktree = { ...row, baseRef: 'main', createdAt: row.lastActivityAt };
    const removalError =
      'Git could not finish removing this worktree. If the folder is still there, check that it is writable and close any programs using it.';
    const leftBehind =
      'A folder is still at this worktree’s path. Unless you use it for something else, delete it, then discard again.';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname;
        if (path === '/api/projects/demo/worktrees') {
          return Response.json({
            success: true,
            data: {
              kept,
              repositories: [],
              inventoryLimited: false,
              unrecorded: [
                {
                  branch: 'external',
                  path: '/workspace/other checkout',
                  folderName: 'other checkout',
                  removeCommand:
                    "git -C '/workspace' worktree remove -- '/workspace/other checkout'",
                },
              ],
            },
          });
        }
        if (
          path === '/api/orchestration/sessions/kept-chat/worktree-settlement'
        ) {
          if (init?.method === 'POST') {
            discards.push(JSON.parse(String(init.body)));
            if (discards.length === 1) {
              kept = [
                {
                  ...row,
                  turnRunning: false,
                  folderState: 'missing',
                  discardPending: true,
                },
              ];
              return Response.json(
                {
                  success: false,
                  code: 'removal-failed',
                  error: removalError,
                  details: { kind: WORKTREE_DISCARD_REFUSAL_DETAIL },
                },
                {
                  status: 409,
                  headers: {
                    [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE,
                  },
                },
              );
            }
            kept = [];
            return Response.json({
              success: true,
              data: { settlement: { state: 'settled' } },
            });
          }
          return Response.json({
            success: true,
            data: {
              worktree,
              settlement: discards.length ? { state: 'pending' } : null,
              inspection: discards.length
                ? folderRemovedByPerson
                  ? {
                      state: 'missing',
                      folderMissing: true,
                      head: 'a'.repeat(40),
                    }
                  : { state: 'left-behind', blockedDetail: leftBehind }
                : {
                    state: 'present',
                    head: 'a'.repeat(40),
                    uncommittedChanges: false,
                    ignoredFiles: 0,
                    commitsNotOnBase: false,
                    baseBranch: 'main',
                    turnRunning: false,
                    branchCheckedOutElsewhere: false,
                  },
            },
          });
        }
        throw new Error('Unexpected request ' + path);
      }),
    );
    renderProjectSettings('thread-execution', true);

    expect(
      await screen.findByRole('heading', { name: 'Kept worktrees 1' }),
    ).toBeTruthy();
    expect(screen.getByText('chat/release-plan')).toBeTruthy();
    expect(screen.getByText('Working')).toBeTruthy();
    expect(
      screen.getByText('2 files and 1 commit aren’t saved anywhere else'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Plan the release' }));
    expect(navigationMocks.navigate).toHaveBeenCalledWith(expect.any(String), {
      chat: 'kept-chat',
      dock: 'open',
    });
    const unrecorded = screen.getByRole('region', {
      name: 'Other linked checkouts',
    });
    expect(
      within(unrecorded).getByText('/workspace/other checkout'),
    ).toBeTruthy();
    expect(
      within(unrecorded).getByText(
        'Check that nothing uses a checkout before removing it on the Station computer.',
      ),
    ).toBeTruthy();
    expect(within(unrecorded).queryByText(/git -C/)).toBeNull();
    expect(
      within(unrecorded).queryByRole('button', { name: /Discard/i }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Discard worktree of Plan the release',
      }),
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Discard this chat’s worktree?',
    });
    const confirm = await within(dialog).findByRole('button', {
      name: 'Discard worktree',
    });
    await waitFor(() => expect(confirm).toHaveProperty('disabled', false));
    confirm.focus();
    fireEvent.click(confirm);

    expect(await screen.findByText('Discard did not finish')).toBeTruthy();
    expect(screen.queryByText(/saved anywhere else/)).toBeNull();
    await within(dialog).findByText(removalError);
    await within(dialog).findByText(leftBehind);
    expect(within(dialog).getByText(row.path)).toBeTruthy();
    // Nothing can be discarded now, so only Close is left, and has the focus.
    const close = within(dialog).getByRole('button', { name: 'Close' });
    expect(confirm.isConnected).toBe(false);
    expect(document.activeElement).toBe(close);
    expect(discards).toHaveLength(1);

    folderRemovedByPerson = true;
    fireEvent.click(close);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Discard worktree of Plan the release',
      }),
    );
    const retryDialog = await screen.findByRole('alertdialog');
    await within(retryDialog).findByText(
      'The folder is already gone. Station cannot tell whether it held uncommitted changes.',
    );
    fireEvent.click(
      within(retryDialog).getByRole('button', { name: 'Discard worktree' }),
    );

    expect(
      await screen.findByRole('heading', { name: 'Kept worktrees 0' }),
    ).toBeTruthy();
    expect(discards).toHaveLength(2);
    expect(discards[1]).toHaveProperty('expectedHead', 'a'.repeat(40));
    expect(discards[1]).not.toHaveProperty('acceptUncommittedLoss');
    expect(discards[1]?.requestKey).not.toBe(discards[0]?.requestKey);
    expect(screen.queryByText('Plan the release')).toBeNull();
    expect(
      screen.getByText('This Project has no kept worktrees.'),
    ).toBeTruthy();
  });

  test.each([
    [true, false, 'Station could not check every worktree.'],
    [false, true, 'Station could not check other linked checkouts.'],
  ])(
    'shows the inventory limit without checkout suggestions (%s, %s)',
    async (inventoryLimited, unrecordedLimited, notice) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({
            success: true,
            data: {
              kept: [],
              unrecorded: [],
              repositories: [],
              inventoryLimited,
              unrecordedLimited,
            },
          }),
        ),
      );
      renderProjectSettings('thread-execution', true);
      expect(await screen.findByText(notice)).toBeTruthy();
      expect(!!screen.queryByText('This Project has no kept worktrees.')).toBe(
        !inventoryLimited,
      );
      expect(
        screen.queryByRole('heading', { name: 'Other linked checkouts' }),
      ).toBeNull();
    },
  );

  test('shows nothing at all, also while asking, for a Project without kept worktrees', async () => {
    let answer = () => {};
    const asked = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return Response.json({
        success: true,
        data: {
          kept: [],
          unrecorded: [],
          repositories: [],
          inventoryLimited: false,
        },
      });
    });
    vi.stubGlobal('fetch', asked);
    renderProjectSettings('thread-execution', true);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    const words = () => screen.queryByText(/kept worktrees|loading worktrees/i);
    expect(words()).toBeNull();
    await act(async () => answer());
    expect(words()).toBeNull();
  });

  test('lists a hidden worktree refresh warning and restores it for a different failure', async () => {
    sdkMocks.previews.push({ id: 'hidden-warnings', enabled: true });
    window.history.replaceState(
      {},
      '',
      '/projects/demo/settings?section=thread-execution',
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let failureStatus = 503;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const request = new URL(input);
        if (request.pathname !== '/api/projects/demo/worktrees')
          throw new Error(`Unexpected read ${request.pathname}`);
        return Response.json(
          { success: false, error: 'Unavailable' },
          { status: failureStatus },
        );
      }),
    );
    const key = projectWorktreesQueryKey(
      'http://localhost:3141',
      'project-settings-test-authority',
      'demo',
    );
    client.setQueryData(key, {
      kept: [],
      unrecorded: [],
      repositories: [],
      inventoryLimited: false,
    });
    render(
      <QueryClientProvider client={client}>
        <HiddenWarningsPreviewContext.Provider value={true}>
          <AuthorityPersistenceContext.Provider
            value={{
              status: 'verified',
              namespace: 'worktree-warning-test',
              observation: null,
            }}
          >
            <ProjectKeptWorktrees slug="demo" projectName="Demo Project" />
            <HiddenWarnings />
          </AuthorityPersistenceContext.Provider>
        </HiddenWarningsPreviewContext.Provider>
      </QueryClientProvider>,
    );
    const refetch = () =>
      act(async () => {
        await client.refetchQueries({ queryKey: key, exact: true });
      });
    await refetch();
    const hide = { name: 'Hide until it changes' };
    fireEvent.click(await screen.findByRole('button', hide));
    expect(screen.queryByText('Worktree list may be out of date')).toBeNull();
    const listed = {
      name: 'Show again: Worktree list for Demo Project could not be refreshed',
    };
    expect(screen.getByRole('button', listed)).toBeTruthy();
    failureStatus = 500;
    await refetch();
    expect(await screen.findByRole('button', hide)).toBeTruthy();
    expect(screen.queryByRole('button', listed)).toBeNull();
    client.clear();
  });

  test('names each action and keeps discard decisions and request keys with their chat', async () => {
    const heads = { alpha: 'a'.repeat(40), beta: 'b'.repeat(40) };
    let chats = ['alpha', 'beta', 'read-only'];
    const posts: Array<{
      chat: string;
      expectedHead: string;
      requestKey: string;
    }> = [];
    const inspections: string[] = [];
    let listUnavailable = false;
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clipboard = vi.spyOn(window, 'navigator', 'get');
    const navigator = window.navigator;
    clipboard.mockReturnValue(
      Object.assign(Object.create(navigator), { clipboard: { writeText } }),
    );
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string, init?: RequestInit) => {
          const url = new URL(input);
          if (url.pathname === '/api/projects/demo/worktrees') {
            if (listUnavailable)
              return Response.json(
                { success: false, error: 'Unavailable' },
                { status: 503 },
              );
            return Response.json({
              success: true,
              data: {
                kept: chats.map((chat) => ({
                  conversationId: chat,
                  title: chat.toUpperCase(),
                  branch: `branch-${chat}`,
                  path: `/repo/${chat}`,
                  lastActivityAt: new Date().toISOString(),
                  turnRunning: false,
                  canDiscard: chat !== 'read-only',
                  discardPending: false,
                  folderState: chat === 'read-only' ? 'not-checked' : 'present',
                })),
                unrecorded: ['one', 'two'].map((folderName) => ({
                  path: `/repo/${folderName}`,
                  branch: `branch-${folderName}`,
                  folderName,
                  removeCommand: `git -C '/repo' worktree remove -- '/repo/${folderName}'`,
                })),
                repositories: [
                  { path: '/repo', unread: false, truncated: true },
                ],
                inventoryLimited: false,
              },
            });
          }
          const chat = /\/sessions\/(alpha|beta)\/worktree-settlement$/.exec(
            url.pathname,
          )?.[1];
          if (chat !== 'alpha' && chat !== 'beta')
            throw new Error('Unexpected request ' + url.pathname);
          if (init?.method === 'POST') {
            posts.push({ chat, ...JSON.parse(String(init.body)) });
            chats = chats.filter((id) => id !== chat);
            return Response.json({
              success: true,
              data: { settlement: { state: 'settled' } },
            });
          }
          inspections.push(chat);
          return Response.json({
            success: true,
            data: {
              inspection: {
                state: 'present',
                head: heads[chat],
                uncommittedChanges: false,
                ignoredFiles: 0,
                commitsNotOnBase: false,
                baseBranch: 'main',
                turnRunning: false,
                branchCheckedOutElsewhere: false,
              },
            },
          });
        }),
      );
      renderProjectSettings('thread-execution', true);
      expect(
        await screen.findByText(
          'Station checks up to 256 worktrees per repository.',
        ),
      ).toBeTruthy();
      expect(screen.getByText('Folder unchecked')).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Discard worktree of READ-ONLY' }),
      ).toBeNull();
      for (const folder of ['one', 'two']) {
        fireEvent.click(
          screen.getByRole('button', { name: `Copy command for ${folder}` }),
        );
        expect(writeText).toHaveBeenLastCalledWith(
          `git -C '/repo' worktree remove -- '/repo/${folder}'`,
        );
      }
      for (const chat of ['alpha', 'beta']) {
        const trigger = screen.getByRole('button', {
          name: `Discard worktree of ${chat.toUpperCase()}`,
        });
        fireEvent.click(trigger);
        const dialog = await screen.findByRole('alertdialog');
        const button = within(dialog).getByRole('button', {
          name: 'Discard worktree',
        });
        await waitFor(() => expect(button).toHaveProperty('disabled', false));
        fireEvent.click(button);
        await waitFor(() => expect(trigger.isConnected).toBe(false));
      }
      listUnavailable = true;
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      expect(
        await screen.findByText('Worktree list may be out of date'),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'READ-ONLY' })).toBeTruthy();
      expect(inspections).toEqual(expect.arrayContaining(['alpha', 'beta']));
      expect(
        posts.map(({ chat, expectedHead }) => ({ chat, expectedHead })),
      ).toEqual([
        { chat: 'alpha', expectedHead: heads.alpha },
        { chat: 'beta', expectedHead: heads.beta },
      ]);
      expect(new Set(posts.map((post) => post.requestKey)).size).toBe(2);
    } finally {
      focusManager.setFocused(undefined);
      clipboard.mockRestore();
    }
  });
});
