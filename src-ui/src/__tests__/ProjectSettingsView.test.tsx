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
import {
  StationHttpError,
  setClientCredentialResolver,
} from '@kontourai/station-sdk/client';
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

vi.mock('@kontourai/station-sdk/project-task-connections', () => ({
  useTaskConnectionOwner: () => ({ isError: true, error: { status: 403 } }),
  usePrepareTaskProject: () => ({}),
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
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => navigationMocks.showSurface,
}));

vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () =>
    sdkMocks.hostName
      ? { hostName: sdkMocks.hostName, deviceClass: 'desktop' }
      : undefined,
}));

vi.mock('../hooks/useCloseShortcut', () => ({
  useCloseShortcut: vi.fn(),
}));

vi.mock('../components/ModelSelector', () => ({
  // `disabled` and `models` are forwarded, not dropped: the project default
  // only applies when a model connection is chosen too, and the picker's
  // availability and its catalog are both derived from that choice.
  ModelSelector: ({
    value,
    onChange,
    placeholder,
    disabled,
    models,
  }: {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    disabled?: boolean;
    models?: Array<{ id: string; name: string }>;
  }) => (
    <input
      aria-label="Default AI Model"
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      data-model-catalog={models?.map((model) => model.id).join(',') ?? ''}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

vi.mock('../views/project-settings/AgentFeedbackDefaultsSection', () => ({
  AgentFeedbackDefaultsSection: () => <p>Agent feedback defaults</p>,
}));
vi.mock('../components/PathAutocomplete', () => ({
  PathAutocomplete: ({
    value,
    onChange,
    placeholder,
    className,
  }: {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    className?: string;
  }) => (
    <input
      aria-label="Working Directory"
      className={className}
      value={value}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

vi.mock('../views/project-settings/AgentsSection', () => ({
  AgentsSection: () => (
    <section className="project-settings__section">Agents section</section>
  ),
}));

vi.mock('../views/project-settings/AccessSection', () => ({
  AccessSection: () => <section>People and access section</section>,
}));

vi.mock('../views/project-settings/LayoutsSection', () => ({
  LayoutsSection: () => <section>Layouts section</section>,
}));

vi.mock('../views/project-settings/KnowledgeSection', () => ({
  KnowledgeSection: () => <section>Knowledge section</section>,
}));

// archive#1502 — stubbed like its siblings: this suite is the SHELL
// port's pin, and the section's own behavior (§3.6's states, §4.1's
// not-backing path) is covered by `project-settings/__tests__/
// ResourcesSection.test.tsx` against its own SDK mock.
vi.mock('../views/project-settings/ProjectSourcesSection', () => ({
  ProjectSourcesSection: () => <section>Sources section</section>,
}));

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
  useProjectIdentityQuery: () => ({}),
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

import { ProjectSettingsView } from '../views/ProjectSettingsView';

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

/** The shape `useModelConnectionsQuery` returns for a usable connection. */
const READY_MODEL_CONNECTION = {
  id: 'openai-main',
  kind: 'model',
  type: 'openai',
  name: 'OpenAI (main)',
  enabled: true,
  status: 'ready',
  capabilities: [],
  prerequisites: [],
  config: {
    modelOptions: [
      { id: 'openai:gpt-5', name: 'GPT-5', originalId: 'gpt-5' },
      { id: 'openai:gpt-5-mini', name: 'GPT-5 mini', originalId: 'gpt-5-mini' },
    ],
  },
};

/**
 * A second connection, declaring its default explicitly rather than leaning
 * on catalog order — the two ways `connectionInitialModelId` can answer.
 */
const SECOND_MODEL_CONNECTION = {
  ...READY_MODEL_CONNECTION,
  id: 'anthropic-main',
  type: 'anthropic',
  name: 'Anthropic (main)',
  config: {
    defaultModel: 'anthropic:claude-sonnet',
    modelOptions: [
      { id: 'anthropic:claude-opus', name: 'Opus', originalId: 'opus' },
      { id: 'anthropic:claude-sonnet', name: 'Sonnet', originalId: 'sonnet' },
    ],
  },
};

/**
 * Ready, and yet there is nothing to pre-fill from: no declared
 * `defaultModel`, no catalog. The one case where choosing a connection still
 * leaves the pair half-set.
 */
const CATALOGLESS_MODEL_CONNECTION = {
  ...READY_MODEL_CONNECTION,
  id: 'bare-main',
  type: 'custom',
  name: 'Bare (main)',
  config: {},
};

function renderProjectSettings(section?: string, readWorktrees = false) {
  if (section)
    window.history.replaceState(
      {},
      '',
      `/projects/demo/edit?section=${section}`,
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
  return render(<ProjectSettingsView slug="demo" />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

function inputValue(input: Element | null) {
  return (input as HTMLInputElement | null)?.value;
}

function expectPageFullRoot(container: HTMLElement) {
  expect(container.firstElementChild?.classList.contains('page')).toBe(true);
  expect(container.firstElementChild?.classList.contains('page--full')).toBe(
    true,
  );
}

// Every suite here renders the Workspace section, so the stale checkout
// warning's state starts empty for each test.
beforeEach(() => {
  sdkMocks.repository = true;
  sdkMocks.repositoryProvider = 'github';
  sdkMocks.repositoryProviderLabel = 'GitHub';
  sdkMocks.repositoryAutomation = true;
  sdkMocks.repositoryCause = undefined;
  sdkMocks.repositoryError = false;
  sdkMocks.repositoryFetching = false;
  sdkMocks.repositoryRefetch.mockClear();
  sdkMocks.previews = [];
  sdkMocks.checkoutFreshness = undefined;
  sdkMocks.checkoutFreshnessError = null;
  sdkMocks.checkoutFreshnessQuery.mockClear();
  sdkMocks.checkoutFreshnessRefetch.mockClear();
});

describe('ProjectSettingsView (#250 shell port)', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/projects/demo/edit');
    sdkMocks.project = projectFixture;
    sdkMocks.repository = true;
    sdkMocks.isLoading = false;
    sdkMocks.isError = false;
    sdkMocks.error = undefined;
    sdkMocks.updateProject.mockClear();
    sdkMocks.deleteProject.mockClear();
    sdkMocks.updateFailure = null;
    sdkMocks.deleteFailure = null;
    sdkMocks.refetch.mockClear();
    sdkMocks.environments = [];
    sdkMocks.stationConfig = {};
    sdkMocks.chatDefaults = undefined;
    sdkMocks.chatDefaultsQuery.mockClear();
    sdkMocks.environmentsError = false;
    sdkMocks.environmentsLoading = false;
    sdkMocks.peerCredentials = [];
    sdkMocks.peersError = false;
    sdkMocks.peersLoading = false;
    sdkMocks.hostName = 'Kontour';
    sdkMocks.modelConnectionsError = null;
    sdkMocks.modelConnectionsRefetch.mockClear();
    sdkMocks.modelConnections = [
      READY_MODEL_CONNECTION,
      SECOND_MODEL_CONNECTION,
      CATALOGLESS_MODEL_CONNECTION,
    ];
    navigationMocks.navigate.mockClear();
    navigationMocks.showSurface.mockClear();
  });

  test('renders through the canonical page-layout root and keeps project settings reachable', () => {
    const { container } = renderProjectSettings();

    expectPageFullRoot(container);
    expect(container.querySelector('.project-settings')).toBeNull();
    expect(
      // The icon is drawn, never spelled into the heading: a stored image
      // icon is a data URL, which used to land here as text.
      screen.getByRole('heading', { name: 'Demo Project' }),
    ).toBeTruthy();
    expect(inputValue(screen.getByLabelText('Working Directory'))).toBe(
      '/Users/me/dev/demo',
    );
    expect(
      inputValue(container.querySelector('.project-settings__name-input')),
    ).toBe('Demo Project');
    expect(screen.getByText('Agents section')).toBeTruthy();
    expect(screen.getByText('Layouts section')).toBeTruthy();
    expect(screen.getByText('Knowledge section')).toBeTruthy();
    expect(container.querySelector('#section-workspace')).toBeTruthy();
    expect(container.querySelector('#section-basic-info')).toBeTruthy();
    expect(container.querySelector('#section-model')).toBeTruthy();
    // #2144 slice 2: the fixture project names no workspace mode, so the
    // picker shows the inherit option rather than claiming it chose 'shared'.
    expect(
      inputValue(
        screen.getByLabelText('Execution environment') as HTMLSelectElement,
      ),
    ).toBe('inherit');
    fireEvent.change(screen.getByLabelText('Project settings section'), {
      target: { value: 'thread-execution' },
    });
    expect(
      screen.getByRole('option', {
        name: 'Use the Station default (currently: the current checkout)',
      }),
    ).toBeTruthy();
    expect(container.querySelector('#section-danger')).toBeTruthy();
    // Sections rendered for real here (Agents, Layouts and Knowledge are
    // mocked; their own tests cover them) carry no eyebrow label.
    expect(container.querySelectorAll('.page-section__eyebrow')).toHaveLength(
      0,
    );
  });

  test('clearing the working directory reaches the update instead of retaining the old folder', async () => {
    renderProjectSettings();
    fireEvent.change(screen.getByLabelText('Working Directory'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sdkMocks.updateProject).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'demo', workingDirectory: '' }),
      ),
    );
  });

  test('a refreshed project preserves unsaved edits through Save', async () => {
    const { rerender } = renderProjectSettings();
    fireEvent.change(screen.getByLabelText('Name *'), {
      target: { value: 'Draft name' },
    });
    sdkMocks.project = { ...projectFixture, description: 'Changed elsewhere' };
    rerender(<ProjectSettingsView slug="demo" />);
    expect(inputValue(screen.getByLabelText('Name *'))).toBe('Draft name');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sdkMocks.updateProject).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Draft name' }),
      ),
    );
  });

  test('a whitespace-only name explains the disabled Save across topics and offers repair', () => {
    renderProjectSettings('basic-info');
    fireEvent.change(screen.getByLabelText('Name *'), {
      target: { value: '   ' },
    });
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.change(screen.getByLabelText('Project settings section'), {
      target: { value: 'model' },
    });
    expect(screen.queryByRole('textbox', { name: 'Name *' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(
      'Enter a project name.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fix Basic info' }));
    const name = screen.getByRole('textbox', { name: 'Name *' });
    expect(inputValue(name)).toBe('   ');
    fireEvent.change(name, { target: { value: 'Repaired name' } });
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty(
      'disabled',
      false,
    );
  });

  test('preserves an ambiguous SSH default without offering either folder', () => {
    sdkMocks.project = {
      ...projectFixture,
      defaultEnvironment: { kind: 'saved', id: environmentId('env-media') },
    };
    sdkMocks.environments = ['one', 'two'].map((id) => ({
      profile: { id, name: id, environmentId: 'env-media' },
    }));
    renderProjectSettings('thread-execution');
    const select = screen.getByLabelText(
      'Default environment',
    ) as HTMLSelectElement;
    expect(select.value).toBe('env-media');
    expect(select.options).toHaveLength(2);
    expect(screen.getByRole('status').textContent).toContain('Multiple SSH');
  });

  test('shows a dangling saved environment as the selected missing option', () => {
    sdkMocks.project = {
      ...projectFixture,
      defaultEnvironment: { kind: 'saved', id: 'deleted-environment' as any },
    };
    renderProjectSettings('thread-execution');

    expect(
      (screen.getByLabelText('Default environment') as HTMLSelectElement).value,
    ).toBe('deleted-environment');
    expect(screen.getByRole('status').textContent).toContain(
      'Its selection is preserved',
    );
  });

  test('reports unavailable inventory without claiming the saved environment was deleted', () => {
    sdkMocks.project = {
      ...projectFixture,
      defaultEnvironment: { kind: 'saved', id: 'env-unchecked' as any },
    };
    sdkMocks.environmentsError = true;
    renderProjectSettings('thread-execution');

    expect(screen.getByRole('alert').textContent).toContain(
      'Saved environments are unavailable',
    );
    expect(screen.queryByText(/no longer exists/)).toBeNull();
    expect(
      (screen.getByLabelText('Default environment') as HTMLSelectElement).value,
    ).toBe('env-unchecked');
  });

  test('shows the configured environment while the saved inventory is loading', () => {
    sdkMocks.project = {
      ...projectFixture,
      defaultEnvironment: { kind: 'saved', id: environmentId('env-media') },
    };
    sdkMocks.environmentsLoading = true;
    const { rerender } = renderProjectSettings('thread-execution');
    expect(screen.getByLabelText('Default environment')).toHaveProperty(
      'value',
      'env-media',
    );
    expect(screen.queryByText(/not available in the current list/)).toBeNull();
    sdkMocks.environmentsLoading = false;
    sdkMocks.environments = [
      { profile: { id: 'media', name: 'Media', environmentId: 'env-media' } },
    ];
    rerender(<ProjectSettingsView slug="demo" />);
    expect(screen.getByLabelText('Default environment')).toHaveProperty(
      'value',
      'env-media',
    );
    expect(screen.getByRole('option', { name: 'Media' })).toHaveProperty(
      'selected',
      true,
    );
  });

  test('keeps a saved peer default preserved without offering new paired selections', () => {
    sdkMocks.project = {
      ...projectFixture,
      defaultEnvironment: { kind: 'saved', id: 'env-peer-b' as any },
    };
    sdkMocks.environments = [
      { profile: { id: 'media', name: 'Media', environmentId: 'env-media' } },
    ];
    sdkMocks.peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    renderProjectSettings('thread-execution');

    // No NEW paired-Station selection is offered: the foreground thread
    // path has no portable admission (#480 scope correction).
    expect(
      screen.queryByRole('option', { name: /Paired Station$/ }),
    ).toBeNull();
    // The saved peer default stays visible and selected, named as
    // preserved-but-unsupported — never silently substituted with current.
    expect(
      screen.getByRole('option', {
        name: 'env-peer-b — paired Station (not offered for new threads)',
      }),
    ).toHaveProperty('selected', true);
    expect(screen.getByText(/saved default is a paired Station/)).toBeTruthy();
    expect(screen.queryByText(/not available in the current list/)).toBeNull();
  });

  test('a saved peer default survives while either inventory is loading, without offering new paired selections', () => {
    sdkMocks.project = {
      ...projectFixture,
      defaultEnvironment: { kind: 'saved', id: 'env-peer-b' as any },
    };
    sdkMocks.environments = [
      { profile: { id: 'media', name: 'Media', environmentId: 'env-media' } },
    ];
    sdkMocks.peersLoading = true;
    const { rerender } = renderProjectSettings('thread-execution');
    expect(screen.getByLabelText('Default environment')).toHaveProperty(
      'value',
      'env-peer-b',
    );
    expect(screen.queryByText(/not available in the current list/)).toBeNull();
    sdkMocks.peersLoading = false;
    sdkMocks.peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    rerender(<ProjectSettingsView slug="demo" />);
    // Still no paired-Station option to newly select; the preserved saved
    // default remains the selected value with the unsupported notice.
    expect(
      screen.queryByRole('option', { name: /Paired Station$/ }),
    ).toBeNull();
    expect(screen.getByLabelText('Default environment')).toHaveProperty(
      'value',
      'env-peer-b',
    );
    expect(screen.getByText(/saved default is a paired Station/)).toBeTruthy();
  });

  test('names an unverifiable peer default when the peer inventory fails', () => {
    sdkMocks.project = {
      ...projectFixture,
      defaultEnvironment: { kind: 'saved', id: 'env-peer-b' as any },
    };
    sdkMocks.environments = [
      { profile: { id: 'media', name: 'Media', environmentId: 'env-media' } },
    ];
    sdkMocks.peersError = true;
    renderProjectSettings('thread-execution');

    expect(screen.getByLabelText('Default environment')).toHaveProperty(
      'value',
      'env-peer-b',
    );
    expect(screen.getByText(/Paired Stations are unavailable/)).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Paired Station/ })).toBeNull();
  });

  test('clears a dangling saved default through a real selection change', async () => {
    sdkMocks.project = {
      ...projectFixture,
      defaultEnvironment: { kind: 'saved', id: 'deleted-environment' as any },
    };
    renderProjectSettings('thread-execution');

    fireEvent.change(screen.getByLabelText('Default environment'), {
      target: { value: 'current' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(sdkMocks.updateProject).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'demo',
          defaultEnvironment: { kind: 'current' },
        }),
      ),
    );
  });

  // A project default only applies when BOTH `defaultProviderId` and
  // `defaultModel` are set — `resolveProjectProviderManagedExecution` passes
  // `allowSingleProviderDefault: false`, and `ProviderService` gates on
  // `project?.defaultProviderId && project.defaultModel`. Before this section
  // had a connection picker, nothing in the UI wrote the first field, so the
  // model it persisted resolved to nothing.
  describe('AI model section', () => {
    beforeEach(() =>
      window.history.replaceState({}, '', '/projects/demo/edit?section=model'),
    );
    test('disables the model field until a provider is chosen', () => {
      renderProjectSettings();

      const model = screen.getByLabelText(
        'Default AI Model',
      ) as HTMLInputElement;
      expect(model.disabled).toBe(true);
      expect(
        screen.getByText(
          'Choose a connection to override the Station default.',
        ),
      ).toBeTruthy();

      fireEvent.change(screen.getByLabelText('Provider'), {
        target: { value: 'openai-main' },
      });

      expect(
        (screen.getByLabelText('Default AI Model') as HTMLInputElement)
          .disabled,
      ).toBe(false);
      // The catalog comes from the chosen connection, not the global list.
      expect(
        screen
          .getByLabelText('Default AI Model')
          .getAttribute('data-model-catalog'),
      ).toBe('openai:gpt-5,openai:gpt-5-mini');
    });

    test('saves the chosen connection alongside the model', async () => {
      renderProjectSettings();

      fireEvent.change(screen.getByLabelText('Provider'), {
        target: { value: 'openai-main' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(sdkMocks.updateProject).toHaveBeenCalledWith(
          expect.objectContaining({
            slug: 'demo',
            defaultProviderId: 'openai-main',
            // This connection declares no `defaultModel`, so its catalog's
            // first entry is the committed one.
            defaultModel: 'openai:gpt-5',
          }),
        ),
      );
    });

    test('clearing the connection clears the model with it', async () => {
      sdkMocks.project = {
        ...projectFixture,
        defaultProviderId: 'openai-main',
      } as ProjectConfig;
      renderProjectSettings();

      expect(
        (screen.getByLabelText('Default AI Model') as HTMLInputElement).value,
      ).toBe('openai:gpt-5');

      fireEvent.change(screen.getByLabelText('Provider'), {
        target: { value: '' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(sdkMocks.updateProject).toHaveBeenCalledWith(
          expect.objectContaining({
            defaultProviderId: '',
            defaultModel: '',
          }),
        ),
      );
    });

    test('choosing a connection pre-fills that connection’s own default model', () => {
      renderProjectSettings();

      fireEvent.change(screen.getByLabelText('Provider'), {
        target: { value: 'anthropic-main' },
      });

      // Declared `config.defaultModel` wins over catalog order.
      expect(
        (screen.getByLabelText('Default AI Model') as HTMLInputElement).value,
      ).toBe('anthropic:claude-sonnet');
    });

    test('switching connections replaces the previous connection’s model', () => {
      renderProjectSettings();

      fireEvent.change(screen.getByLabelText('Provider'), {
        target: { value: 'openai-main' },
      });
      expect(
        (screen.getByLabelText('Default AI Model') as HTMLInputElement).value,
      ).toBe('openai:gpt-5');

      fireEvent.change(screen.getByLabelText('Provider'), {
        target: { value: 'anthropic-main' },
      });

      // Not 'openai:gpt-5': the server refuses a model id the newly chosen
      // connection does not offer.
      expect(
        (screen.getByLabelText('Default AI Model') as HTMLInputElement).value,
      ).toBe('anthropic:claude-sonnet');
    });

    test('a save after switching carries the new connection and its model', async () => {
      renderProjectSettings();

      fireEvent.change(screen.getByLabelText('Provider'), {
        target: { value: 'openai-main' },
      });
      fireEvent.change(screen.getByLabelText('Provider'), {
        target: { value: 'anthropic-main' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(sdkMocks.updateProject).toHaveBeenCalledWith(
          expect.objectContaining({
            defaultProviderId: 'anthropic-main',
            defaultModel: 'anthropic:claude-sonnet',
          }),
        ),
      );
    });

    test('a connection with no declared default and no catalog leaves the model empty', () => {
      renderProjectSettings();

      fireEvent.change(screen.getByLabelText('Provider'), {
        target: { value: 'bare-main' },
      });

      // Nothing to commit, so the pair stays half-set — and the hint keeps
      // saying what the server will actually do with it.
      expect(
        (screen.getByLabelText('Default AI Model') as HTMLInputElement).value,
      ).toBe('');
      expect(
        screen.getByText(
          'This connection offers no model to pre-fill. Choose one, or this project uses the Station default.',
        ),
      ).toBeTruthy();
    });

    test('offers only enabled, ready providers', () => {
      sdkMocks.modelConnections = [
        READY_MODEL_CONNECTION,
        { ...READY_MODEL_CONNECTION, id: 'disabled-one', enabled: false },
        {
          ...READY_MODEL_CONNECTION,
          id: 'unready-one',
          status: 'needs_setup',
        },
      ];
      renderProjectSettings();

      const options = [
        ...(
          screen.getByLabelText('Provider') as HTMLSelectElement
        ).querySelectorAll('option'),
      ].map((option) => option.value);
      expect(options).toEqual(['', 'openai-main']);
    });
  });

  test('one Pull requests destination includes preview controls and preserves former Agent feedback links', () => {
    const { unmount } = renderProjectSettings('agent-feedback');
    expect(screen.queryByRole('link', { name: 'Agent feedback' })).toBeNull();
    expect(screen.queryByText('Agent feedback defaults')).toBeNull();
    unmount();
    sdkMocks.previews = [{ id: 'pull-request-agent-feedback', enabled: true }];
    renderProjectSettings('agent-feedback');
    expect(
      screen
        .getByRole('link', { name: 'Pull requests' })
        .getAttribute('aria-current'),
    ).toBe('location');
    expect(screen.queryByRole('link', { name: 'Agent feedback' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Pull requests' })).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('section')).toBe(
      'pull-requests',
    );
    expect(
      screen.getByRole('switch', { name: 'Watch Task pull requests' }),
    ).toBeTruthy();
    expect(screen.getByText('Agent feedback defaults')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    // It saves on its own, not with the page's Save.
    expect(
      screen.getByText('Changes in this section save automatically.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  test('the task connection deep link follows the Fleet preview and keeps owner decisions out of the project form', () => {
    const off = renderProjectSettings('task-connections');
    expect(screen.queryByRole('link', { name: 'Task connections' })).toBeNull();
    expect(
      screen.getByText(/Open this Project on a Station with the fleet preview/),
    ).toBeTruthy();
    expect(screen.queryByText('Owner access required')).toBeNull();
    off.unmount();
    sdkMocks.previews = [{ id: 'station-fleet-dashboard', enabled: true }];
    renderProjectSettings('task-connections');
    expect(
      screen
        .getByRole('link', { name: 'Task connections' })
        .getAttribute('aria-current'),
    ).toBe('location');
    expect(screen.getByText('Owner access required')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  test('switching between Task connections and Factory keeps owner controls in their own section', () => {
    sdkMocks.previews = [
      { id: 'station-fleet-dashboard', enabled: true },
      { id: 'open-factory-inspection', enabled: true },
    ];
    renderProjectSettings('task-connections');
    const section = screen.getByLabelText('Project settings section');
    const inspect = () =>
      screen.queryByRole('button', { name: 'Inspect factory.yaml' });
    expect(inspect()).toBeNull();
    fireEvent.change(section, { target: { value: 'open-factory' } });
    expect(inspect()).toBeTruthy();
    expect(screen.queryByText('Owner access required')).toBeNull();
    fireEvent.change(section, { target: { value: 'task-connections' } });
    expect(screen.getByText('Owner access required')).toBeTruthy();
    expect(inspect()).toBeNull();
  });

  test('the Schedules item shows only while the project-schedules preview is on', () => {
    const off = renderProjectSettings('basic-info');
    expect(screen.queryByRole('link', { name: 'Schedules' })).toBeNull();
    expect(
      Array.from(
        screen
          .getByLabelText('Project settings section')
          .querySelectorAll('option'),
      ).map((option) => option.textContent),
    ).not.toContain('Schedules');
    off.unmount();
    sdkMocks.previews = [{ id: 'project-schedules', enabled: true }];
    renderProjectSettings('basic-info');
    expect(screen.getByRole('link', { name: 'Schedules' })).toBeTruthy();
  });

  test('the Factory item shows only while its preview is on, and reads nothing until asked', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      const off = renderProjectSettings('open-factory');
      expect(
        off.container.querySelector('#section-workspace')?.closest('[hidden]'),
      ).toBeNull();
      expect(screen.getByRole('heading', { name: 'Workspace' })).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Factory' })).toBeNull();
      expect(
        Array.from(
          screen
            .getByLabelText('Project settings section')
            .querySelectorAll('option'),
        ).map((option) => option.textContent),
      ).not.toContain('Factory');
      off.unmount();
      sdkMocks.previews = [{ id: 'open-factory-inspection', enabled: true }];
      renderProjectSettings('open-factory');
      expect(screen.getByRole('link', { name: 'Factory' })).toBeTruthy();
      expect(
        screen.getByRole('button', { name: 'Inspect factory.yaml' }),
      ).toBeTruthy();
      expect(
        fetch.mock.calls.some(([url]) => String(url).includes('/open-factory')),
      ).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('the Factory runs item shows only while its preview is on, and reads nothing while off', async () => {
    const fetch = vi.fn(
      async (_url: RequestInfo | URL) =>
        new Response('Not Found', { status: 404 }),
    );
    vi.stubGlobal('fetch', fetch);
    const runReads = () =>
      fetch.mock.calls.filter(([url]) =>
        String(url).includes('/api/open-factory-runs'),
      ).length;
    try {
      const off = renderProjectSettings('open-factory-runs');
      expect(screen.getByRole('heading', { name: 'Workspace' })).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Factory runs' })).toBeNull();
      expect(
        Array.from(
          screen
            .getByLabelText('Project settings section')
            .querySelectorAll('option'),
        ).map((option) => option.textContent),
      ).not.toContain('Factory runs');
      expect(screen.queryByText('Rehearsal only. No model runs.')).toBeNull();
      expect(runReads()).toBe(0);
      off.unmount();
      sdkMocks.previews = [{ id: 'open-factory-runs', enabled: true }];
      renderProjectSettings('open-factory-runs');
      expect(screen.getByRole('link', { name: 'Factory runs' })).toBeTruthy();
      expect(
        await screen.findByText('Rehearsal only. No model runs.'),
      ).toBeTruthy();
      // On, opening the section asks for this Project's runs (this harness
      // has no Station credential, so the read fails and offers a retry).
      await screen.findByText('Couldn’t read factory runs');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('section picker shows one topic and keeps hidden project drafts mounted', () => {
    renderProjectSettings('basic-info');
    fireEvent.change(screen.getByRole('textbox', { name: 'Name *' }), {
      target: { value: 'Unsaved project name' },
    });
    fireEvent.change(screen.getByLabelText('Project settings section'), {
      target: { value: 'layouts' },
    });

    expect(new URLSearchParams(window.location.search).get('section')).toBe(
      'layouts',
    );
    expect(
      screen
        .getByRole('link', { name: 'Layouts' })
        .getAttribute('aria-current'),
    ).toBe('location');
    expect(screen.queryByRole('textbox', { name: 'Name *' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty(
      'disabled',
      false,
    );
    expect(
      screen.queryByRole('textbox', { name: 'Working Directory' }),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText('Project settings section'), {
      target: { value: 'basic-info' },
    });
    expect(inputValue(screen.getByRole('textbox', { name: 'Name *' }))).toBe(
      'Unsaved project name',
    );
    expect(screen.getByText('unsaved')).toBeTruthy();
  });

  test('attributes the working folder to its Station while keeping the raw path intact', () => {
    renderProjectSettings();
    const path = screen.getByText('/Users/me/dev/demo').closest('code');
    expect(path?.textContent).toBe('/Users/me/dev/demo');
    expect(path?.parentElement?.textContent).toBe('Kontour/Users/me/dev/demo');
    expect(path?.parentElement?.getAttribute('title')).toBe(
      'Kontour: /Users/me/dev/demo',
    );
  });

  test('keeps a saved unavailable provider visible and preserved during unrelated edits', async () => {
    sdkMocks.project = {
      ...projectFixture,
      defaultProviderId: 'retired-provider',
      defaultModel: 'retained-model',
    };
    renderProjectSettings('model');
    expect(inputValue(screen.getByLabelText('Provider'))).toBe(
      'retired-provider',
    );
    expect(
      screen.getByRole('option', {
        name: 'retired-provider — saved connection unavailable',
      }),
    ).toBeTruthy();
    expect(screen.getByLabelText('Default AI Model')).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.change(screen.getByLabelText('Name *'), {
      target: { value: 'Renamed' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sdkMocks.updateProject).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultProviderId: 'retired-provider',
          defaultModel: 'retained-model',
        }),
      ),
    );
  });

  test('model inventory failure offers retry without clearing the saved selection', () => {
    sdkMocks.project = {
      ...projectFixture,
      defaultProviderId: 'retained-provider',
    };
    sdkMocks.modelConnectionsError = new Error('Model catalog unavailable');
    renderProjectSettings('model');
    expect(screen.getByText("Couldn't load providers")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(sdkMocks.modelConnectionsRefetch).toHaveBeenCalledOnce();
    expect(inputValue(screen.getByLabelText('Provider'))).toBe(
      'retained-provider',
    );
    expect(sdkMocks.updateProject).not.toHaveBeenCalled();
  });

  test('renders loading through canonical Skeleton inside the page root', () => {
    sdkMocks.project = undefined;
    sdkMocks.isLoading = true;

    const { container } = renderProjectSettings();

    expectPageFullRoot(container);
    expect(container.querySelector('.project-settings__loading')).toBeNull();
    expect(screen.getByLabelText('Loading project')).toBeTruthy();
    expect(container.querySelectorAll('.skeleton')).toHaveLength(3);
  });

  test('renders ErrorState with retry instead of an infinite skeleton when the project query fails (#762)', () => {
    sdkMocks.project = undefined;
    sdkMocks.isLoading = false;
    sdkMocks.isError = true;
    sdkMocks.error = new Error('Project not found');

    const { container } = renderProjectSettings();

    expectPageFullRoot(container);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText("Couldn't load project settings")).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('Project not found')).toBeNull();
    expect(screen.queryByLabelText('Loading project')).toBeNull();
    expect(container.querySelectorAll('.skeleton')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(sdkMocks.refetch).toHaveBeenCalledTimes(1);
  });

  test('a mixed account conflict explains recovery instead of treating the Device as disconnected', () => {
    sdkMocks.project = undefined;
    sdkMocks.isLoading = false;
    sdkMocks.isError = true;
    sdkMocks.error = new StationHttpError(403, 'conflict', {
      code: 'account_identity_conflict',
    });
    renderProjectSettings();
    expect(
      screen.getByText(/This browser is signed in to a Station account/),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Sign out of account' }),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Loading project')).toBeNull();
  });

  test('preserves save payload behavior and clears dirty state on success', async () => {
    const { container } = renderProjectSettings();

    fireEvent.change(
      container.querySelector('.project-settings__name-input') as Element,
      {
        target: { value: 'Demo Project Updated' },
      },
    );
    fireEvent.change(
      container.querySelector(
        '.project-settings__working-dir-input',
      ) as Element,
      {
        target: { value: '~/dev/demo' },
      },
    );
    fireEvent.change(screen.getByLabelText('Execution environment'), {
      target: { value: 'worktree' },
    });

    expect(screen.getByText('unsaved')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(sdkMocks.updateProject).toHaveBeenCalledWith({
        slug: 'demo',
        name: 'Demo Project Updated',
        // The icon did not change, so it is not re-sent.
        description: 'Demo project description',
        defaultModel: 'openai:gpt-5',
        defaultProviderId: '',
        defaultAgent: null,
        defaultWorkspaceIsolation: 'worktree',
        // A Project that chose nothing for new chats stores nothing.
        defaultModelSelection: null,
        defaultApprovalModeSelection: null,
        defaultApprovalMode: null,
        defaultEnvironment: { kind: 'current' },
        workingDirectory: '~/dev/demo',
        agents: ['codex'],
      }),
    );
    expect(screen.queryByText('unsaved')).toBeNull();
  });

  /**
   * The option answers "what will inherit actually do?" at the point of the
   * decision. It must name the mode the Station default RESOLVES to, and it
   * must not name one before the config has been read: `shared` is also the
   * resolver's fallback, so an unread config and a Station genuinely on
   * `shared` would print the same sentence from different amounts of
   * knowledge.
   */
  describe('New chats', () => {
    beforeEach(() =>
      window.history.replaceState(
        {},
        '',
        '/projects/demo/edit?section=new-chat',
      ),
    );
    const history: ProjectChatDefaultsView = {
      version: 'station.project-chat-defaults/v1',
      projectSlug: 'demo',
      model: {
        selection: 'last-used',
        lastUsed: [
          {
            agentSlug: 'claude',
            modelId: 'claude-sonnet-5',
            startedAt: '2026-10-20T10:00:00.000Z',
          },
        ],
      },
      approvalMode: {
        selection: 'last-used',
        lastUsed: {
          approvalMode: 'auto',
          startedAt: '2026-10-20T10:00:00.000Z',
        },
        resolved: { approvalMode: 'auto', source: 'last-used' },
      },
    };

    test('a Project that stores no choice shows the set defaults, and the read is scoped to it', () => {
      sdkMocks.stationConfig = { defaultApprovalMode: 'ask' };
      renderProjectSettings();
      expect(
        (screen.getByLabelText('Starting model') as HTMLSelectElement).value,
      ).toBe('fixed');
      expect(
        (screen.getByLabelText('Starting approval mode') as HTMLSelectElement)
          .value,
      ).toBe('fixed');
      expect(
        (screen.getByLabelText('Set approval mode') as HTMLSelectElement).value,
      ).toBe('inherit');
      expect(
        screen.getByRole('option', {
          name: 'Station default (Ask first)',
        }),
      ).toBeTruthy();
      expect(sdkMocks.chatDefaultsQuery).toHaveBeenCalledWith(
        'demo',
        expect.anything(),
      );
      // The fixture names a model but no connection, so nothing above applies.
      expect(
        screen.getByText(
          'This project sets no AI model above, so a new chat starts on the Agent’s own model.',
        ),
      ).toBeTruthy();
      // The fallback select says what it is for.
      expect(
        screen.getByText(/Also used when there is no chat history/),
      ).toBeTruthy();
    });

    test('a project model above is the one fixed new chats start on', () => {
      sdkMocks.project = {
        ...projectFixture,
        defaultProviderId: 'openai-main',
      };
      renderProjectSettings();
      expect(
        screen.getByText(
          /starts on the AI model above wherever its Agent offers/,
        ),
      ).toBeTruthy();
    });

    test('choosing last used and a mode saves exactly those fields', async () => {
      renderProjectSettings();
      fireEvent.change(screen.getByLabelText('Starting model'), {
        target: { value: 'last-used' },
      });
      fireEvent.change(screen.getByLabelText('Starting approval mode'), {
        target: { value: 'last-used' },
      });
      fireEvent.change(screen.getByLabelText('Set approval mode'), {
        target: { value: 'auto' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(sdkMocks.updateProject).toHaveBeenCalledWith(
          expect.objectContaining({
            slug: 'demo',
            defaultModelSelection: 'last-used',
            defaultApprovalModeSelection: 'last-used',
            defaultApprovalMode: 'auto',
          }),
        ),
      );
    });

    test('a stored choice loads, and setting it back to fixed drops it', async () => {
      sdkMocks.project = {
        ...projectFixture,
        defaultModelSelection: 'last-used',
        defaultApprovalModeSelection: 'last-used',
        defaultApprovalMode: 'never',
      };
      renderProjectSettings();
      expect(
        (screen.getByLabelText('Set approval mode') as HTMLSelectElement).value,
      ).toBe('never');
      fireEvent.change(screen.getByLabelText('Starting model'), {
        target: { value: 'fixed' },
      });
      fireEvent.change(screen.getByLabelText('Starting approval mode'), {
        target: { value: 'fixed' },
      });
      fireEvent.change(screen.getByLabelText('Set approval mode'), {
        target: { value: 'inherit' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(sdkMocks.updateProject).toHaveBeenCalledWith(
          expect.objectContaining({
            defaultModelSelection: null,
            defaultApprovalModeSelection: null,
            defaultApprovalMode: null,
          }),
        ),
      );
    });

    test('last used names what it would pick, or says nothing is recorded yet', () => {
      sdkMocks.project = {
        ...projectFixture,
        defaultModelSelection: 'last-used',
        defaultApprovalModeSelection: 'last-used',
      };
      sdkMocks.chatDefaults = history;
      const { unmount } = renderProjectSettings();
      expect(
        screen.getByText(/last: Claude Sonnet 5 with Claude Code/),
      ).toBeTruthy();
      expect(screen.getByText(/\(last: Auto\)/)).toBeTruthy();
      unmount();
      sdkMocks.chatDefaults = {
        ...history,
        model: { ...history.model, lastUsed: [] },
        approvalMode: {
          selection: 'last-used',
          resolved: { source: 'none', fallback: 'no-history' },
        },
      };
      renderProjectSettings();
      expect(
        screen.getAllByText(/No chat started here has been recorded yet/),
      ).toHaveLength(2);
    });
  });

  test('the inherit option names the mode the Station default resolves to', () => {
    sdkMocks.stationConfig = { defaultWorkspaceIsolation: 'worktree' };
    renderProjectSettings('thread-execution');
    expect(
      screen.getByRole('option', {
        name: 'Use the Station default (currently: a fresh git worktree)',
      }),
    ).toBeTruthy();
  });

  test('the inherit option claims no resolved mode before the config is read', () => {
    sdkMocks.stationConfig = undefined;
    renderProjectSettings('thread-execution');
    expect(
      screen.getByRole('option', { name: 'Follow the Station default' }),
    ).toBeTruthy();
    expect(screen.queryByText(/currently:/)).toBeNull();
  });

  /**
   * #2144 slice 2, the regression this option exists to stop: the fixture
   * project names no workspace mode, the person renames it, and the save must
   * not write a concrete mode into a project that was following the Station
   * default. Driven through the real form and the real Save button — the
   * payload builder's own unit test cannot see whether the VIEW seeds
   * 'inherit'.
   */
  test('renaming a project that names no workspace mode does not pin one', async () => {
    const { container } = renderProjectSettings();

    fireEvent.change(
      container.querySelector('.project-settings__name-input') as Element,
      { target: { value: 'Renamed' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(sdkMocks.updateProject).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'demo',
          name: 'Renamed',
          defaultWorkspaceIsolation: null,
        }),
      ),
    );
  });

  test('surfaces failed saves through the canonical ErrorState alert', async () => {
    sdkMocks.updateFailure = new Error('Name rejected by policy');
    const { container } = renderProjectSettings();

    fireEvent.change(
      container.querySelector('.project-settings__name-input') as Element,
      {
        target: { value: 'Reject Save' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toBeTruthy();
    expect(screen.getByText('Could not save project settings')).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('Name rejected by policy')).toBeNull();
    expect(screen.getByText('unsaved')).toBeTruthy();
  });

  // #2708 A-2: the save's error is the one the REAL project fetcher throws for
  // the validation middleware's body; the view shows the server's reason, not
  // "Validation failed: name …".
  test('a refused save shows the server reason, not the field key', async () => {
    const { updateProject, StationHttpError } = await import(
      '@kontourai/station-sdk/client'
    );
    const previous = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: 'Validation failed',
          details: {
            formErrors: [],
            fieldErrors: {
              name: ['String must contain at least 1 character(s)'],
            },
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    try {
      sdkMocks.updateFailure = await updateProject(
        'http://station.test',
        'demo',
        {
          name: 'x',
        },
      ).catch((caught: unknown) => caught);
    } finally {
      globalThis.fetch = previous;
    }
    expect(sdkMocks.updateFailure).toBeInstanceOf(StationHttpError);
    const { container } = renderProjectSettings();

    fireEvent.change(
      container.querySelector('.project-settings__name-input') as Element,
      // Any edit enables Save; the refusal is the server's
      // (projectUpdateSchema: `name` is `z.string().min(1)`).
      { target: { value: 'Renamed' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByRole('alert');
    expect(
      screen.getByText('String must contain at least 1 character(s)'),
    ).toBeTruthy();
    expect(screen.queryByText(/Validation failed/)).toBeNull();
  });

  test('keeps a failed deletion in context and renders the rejection', async () => {
    sdkMocks.deleteFailure = new Error('Station connection was interrupted');
    renderProjectSettings('danger');

    fireEvent.click(screen.getByRole('button', { name: 'Delete Project' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Try again in a moment.',
    );
    expect(screen.queryByText('Station connection was interrupted')).toBeNull();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(navigationMocks.navigate).not.toHaveBeenCalled();
    expect(navigationMocks.showSurface).not.toHaveBeenCalled();
  });

  test('a deleted project lands on the Home surface by name, not on whatever occupies main (#1523)', async () => {
    renderProjectSettings('danger');

    fireEvent.click(screen.getByRole('button', { name: 'Delete Project' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() =>
      expect(navigationMocks.showSurface).toHaveBeenCalledWith('home'),
    );
    expect(sdkMocks.deleteProject).toHaveBeenCalledWith('demo');
    // The project is gone, so there is no "back": Home is meant, and a bare
    // `navigate('/')` would show `main`'s occupant instead.
    expect(navigationMocks.navigate).not.toHaveBeenCalled();
  });

  test('explains that deleting a Project keeps its Tasks, chats and checkout', () => {
    renderProjectSettings('danger');

    fireEvent.click(screen.getByRole('button', { name: 'Delete Project' }));

    // #5069: the confirmation counts what Delete removes and keeps.
    const dialog = screen.getByRole('alertdialog').textContent;
    expect(dialog).toContain('Removes');
    expect(dialog).toContain('Project settings, saved views');
    expect(dialog).toContain(
      'Keeps0 Tasks, 0 chats, the repository checkout, pushed branches and pull requests',
    );
  });

  describe('stale checkout warning', () => {
    const stale: ProjectCheckoutFreshness = {
      version: 'station.project-checkout-freshness/v1',
      status: 'stale',
      staleBecause: ['commits'],
      thresholds: { commits: 50, days: 3 },
      branch: 'main',
      upstream: 'origin/main',
      upstreamCommit: 'a'.repeat(40),
      behind: 183,
      ahead: 0,
      updateCommand: 'git -C /Users/me/dev/demo pull --ff-only',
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

    test('shows how far behind the checkout is and the command, in the Workspace section', () => {
      enablePreview();
      sdkMocks.checkoutFreshness = stale;
      renderProjectSettings();
      const notice = screen.getByTestId('project-checkout-stale');
      expect(notice.closest('#section-workspace')).not.toBeNull();
      expect(notice.textContent).toContain(
        'Checkout is 183 commits behind origin/main',
      );
      expect(notice.textContent).toContain(
        'git -C /Users/me/dev/demo pull --ff-only',
      );
      expect(notice.textContent).not.toContain('will refuse');
    });

    test.each([
      {
        name: 'stale checkout',
        initial: stale,
        repeat: { ...stale, upstreamFetchedAt: '2026-10-28T13:00:00.000Z' },
        changed: { ...stale, upstreamCommit: 'b'.repeat(40) },
        testId: 'project-checkout-stale',
        label: 'Stale checkout for Demo Project',
      },
      {
        name: 'unchecked checkout',
        initial: {
          version: stale.version,
          checkedAt: stale.checkedAt,
          status: 'unknown',
          reason: 'config-refused',
        },
        repeat: {
          version: stale.version,
          checkedAt: '2026-10-28T13:00:00.000Z',
          status: 'unknown',
          reason: 'config-refused',
        },
        changed: {
          version: stale.version,
          checkedAt: stale.checkedAt,
          status: 'unknown',
          reason: 'unreadable',
        },
        testId: 'project-checkout-unchecked',
        label: 'Checkout freshness unavailable for Demo Project',
      },
    ] satisfies Array<{
      name: string;
      initial: ProjectCheckoutFreshness;
      repeat: ProjectCheckoutFreshness;
      changed: ProjectCheckoutFreshness;
      testId: string;
      label: string;
    }>)(
      'hides the $name until its facts change',
      ({ initial, repeat, changed, testId, label }) => {
        enablePreview();
        sdkMocks.previews.push({ id: 'hidden-warnings', enabled: true });
        sdkMocks.checkoutFreshness = initial;
        const client = new QueryClient();
        const ui = () => (
          <QueryClientProvider client={client}>
            <HiddenWarningsPreviewContext.Provider value={true}>
              <AuthorityPersistenceContext.Provider
                value={{
                  status: 'verified',
                  namespace: 'checkout-warning-test',
                  observation: null,
                }}
              >
                <ProjectSettingsView slug="demo" />
                <HiddenWarnings />
              </AuthorityPersistenceContext.Provider>
            </HiddenWarningsPreviewContext.Provider>
          </QueryClientProvider>
        );
        const { rerender } = render(ui());
        fireEvent.click(
          screen.getByRole('button', { name: 'Hide until it changes' }),
        );
        const showAgain = { name: `Show again: ${label}` };
        expect(screen.queryByTestId(testId)).toBeNull();
        expect(screen.getByRole('button', showAgain)).toBeTruthy();
        sdkMocks.checkoutFreshness = repeat;
        rerender(ui());
        expect(screen.queryByTestId(testId)).toBeNull();
        sdkMocks.checkoutFreshness = changed;
        rerender(ui());
        expect(screen.getByTestId(testId)).toBeTruthy();
        expect(screen.queryByRole('button', showAgain)).toBeNull();
        client.clear();
      },
    );

    test('warns that the pull will refuse when the checkout has its own commits', () => {
      enablePreview();
      sdkMocks.checkoutFreshness = { ...stale, ahead: 1 };
      renderProjectSettings();
      expect(
        screen.getByTestId('project-checkout-stale').textContent,
      ).toContain('It also has 1 local commit, so this pull will refuse');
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
});

describe('ProjectSettingsView: changing the icon after creation', () => {
  // The writer's shape: discovery's base64 data URL of a real PNG signature.
  const FAVICON: ProjectIconCandidate = {
    relativePath: 'public/favicon.png',
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    mediaType: 'image/png',
    source: 'favicon',
  };

  beforeEach(() => {
    window.history.replaceState(
      {},
      '',
      '/projects/demo/edit?section=basic-info',
    );
    sdkMocks.project = projectFixture;
    sdkMocks.isLoading = false;
    sdkMocks.isError = false;
    sdkMocks.updateFailure = null;
    sdkMocks.updateProject.mockClear();
    sdkMocks.iconCandidatesQuery.mockClear();
    sdkMocks.iconCandidates = [FAVICON];
  });

  const openPicker = () =>
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose project icon' }),
    );
  const save = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  test('suggests artwork from the saved folder only once the picker opens, and applies nothing', () => {
    renderProjectSettings();
    expect(sdkMocks.iconCandidatesQuery).toHaveBeenLastCalledWith(
      '/Users/me/dev/demo',
      { enabled: false },
    );
    expect(screen.queryByLabelText('Use public/favicon.png')).toBeNull();

    openPicker();
    expect(sdkMocks.iconCandidatesQuery).toHaveBeenLastCalledWith(
      '/Users/me/dev/demo',
      { enabled: true },
    );
    expect(screen.getByLabelText('Use public/favicon.png')).toBeTruthy();
    // A suggestion is not a change.
    expect(screen.queryByText('unsaved')).toBeNull();
  });

  test('saves a picked candidate as the icon', async () => {
    renderProjectSettings();
    openPicker();
    fireEvent.click(screen.getByLabelText('Use public/favicon.png'));
    save();
    await waitFor(() =>
      expect(sdkMocks.updateProject).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'demo', icon: FAVICON.dataUrl }),
      ),
    );
    expect(screen.queryByText('unsaved')).toBeNull();
  });

  test('detected notice follows unsaved icon visibility in both directions', () => {
    sdkMocks.project = {
      ...projectFixture,
      icon: undefined,
      derivedIcon: FAVICON.dataUrl,
    };
    renderProjectSettings();
    openPicker();
    const notice = 'Detected icon · Choose No icon to hide it.';
    expect(screen.getByText(notice)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'No icon' }));
    expect(screen.queryByText(notice)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use detected icon' }));
    expect(screen.getByText(notice)).toBeTruthy();
  });

  test('No icon saves the clear the route understands', async () => {
    renderProjectSettings();
    openPicker();
    fireEvent.click(screen.getByRole('button', { name: 'No icon' }));
    save();
    await waitFor(() =>
      expect(sdkMocks.updateProject).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'demo', icon: '' }),
      ),
    );
  });

  test('a typed glyph the rule refuses is named inline and blocks Save', () => {
    renderProjectSettings();
    openPicker();
    fireEvent.change(screen.getByLabelText(/Emoji or symbol/), {
      target: { value: '/Users/me/secrets/logo.png' },
    });
    expect(screen.getByRole('alert').textContent).toContain(
      'Links, file paths',
    );
    const saveButton = screen.getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(/Emoji or symbol/), {
      target: { value: '🧭' },
    });
    expect(saveButton.disabled).toBe(false);
  });

  test('an uploaded ICO the browser labels image/vnd.microsoft.icon is stored as image/x-icon', async () => {
    renderProjectSettings();
    openPicker();
    const input = screen.getByTestId(
      'project-settings-icon-upload',
    ) as HTMLInputElement;
    // The chooser offers ICO files under either label and by extension.
    expect(input.accept.split(',')).toEqual(
      expect.arrayContaining([
        'image/x-icon',
        'image/vnd.microsoft.icon',
        '.ico',
      ]),
    );
    // An ICO header (reserved 0, type 1) as a browser types it.
    const ico = new File(
      [new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16])],
      'favicon.ico',
      {
        type: 'image/vnd.microsoft.icon',
      },
    );
    fireEvent.change(input, { target: { files: [ico] } });
    await waitFor(() =>
      expect(screen.getByLabelText('Current image')).toBeTruthy(),
    );
    save();
    await waitFor(() => expect(sdkMocks.updateProject).toHaveBeenCalled());
    const { icon } = sdkMocks.updateProject.mock.calls[0][0];
    expect(icon).toBe(
      `data:image/x-icon;base64,${Buffer.from([0, 0, 1, 0, 1, 0, 16, 16]).toString('base64')}`,
    );
  });

  test('a legacy link icon is named once, and the picker opens on no icon without an error', async () => {
    sdkMocks.project = {
      ...projectFixture,
      icon: 'https://example.com/legacy.png',
    };
    renderProjectSettings();
    const notice =
      'This project’s icon can’t be shown any more. Choose a new one.';
    expect(screen.getByText(notice)).toBeTruthy();
    openPicker();
    const glyphInput = screen.getByLabelText(
      /Emoji or symbol/,
    ) as HTMLInputElement;
    expect(glyphInput.value).toBe('');
    expect(glyphInput.getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: 'No icon' })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    // Choosing a replacement retires the notice and saves the new icon.
    fireEvent.change(glyphInput, { target: { value: '🧭' } });
    expect(screen.queryByText(notice)).toBeNull();
    save();
    await waitFor(() =>
      expect(sdkMocks.updateProject).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'demo', icon: '🧭' }),
      ),
    );
  });

  test('a project whose icon is allowed shows no legacy notice', () => {
    sdkMocks.project = { ...projectFixture, icon: '🧭' };
    renderProjectSettings();
    expect(screen.queryByText(/can’t be shown any more/)).toBeNull();
  });

  test('a legacy icon the rule refuses neither blocks nor rides along on an unrelated save', async () => {
    sdkMocks.project = {
      ...projectFixture,
      icon: 'https://example.com/legacy.png',
    };
    renderProjectSettings();
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'New description' },
    });
    save();
    await waitFor(() => expect(sdkMocks.updateProject).toHaveBeenCalled());
    expect(sdkMocks.updateProject.mock.calls[0][0]).not.toHaveProperty('icon');
  });
});

describe('Pull requests section (#5066)', () => {
  test('a recognized remote without a PR adapter is not presented as a missing repository', () => {
    sdkMocks.repository = false;
    sdkMocks.repositoryCause = 'unsupported-forge';
    renderProjectSettings('pull-requests');
    expect(
      screen.getByText(
        'Pull request integration is not available for this remote',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText('Add a repository to use pull requests'),
    ).toBeNull();
  });
  test.each([
    ['gitlab', 'GitLab'],
    ['bitbucket', 'Bitbucket'],
    ['azure-devops', 'Azure DevOps'],
  ])(
    'a valid %s repository without automation gets an honest capability state',
    (provider, label) => {
      sdkMocks.repositoryProvider = provider;
      sdkMocks.repositoryProviderLabel = label;
      sdkMocks.repositoryAutomation = false;
      renderProjectSettings('pull-requests');
      expect(
        screen.getByText(`Automatic feedback is not available for ${label}`),
      ).toBeTruthy();
      expect(
        screen.queryByText('Add a repository to use pull requests'),
      ).toBeNull();
      expect(
        screen.queryByRole('switch', { name: 'Watch Task pull requests' }),
      ).toBeNull();
      expect(sdkMocks.setPullRequestWatch).not.toHaveBeenCalled();
    },
  );
  test('a future provider with feedback support uses the same controls', () => {
    sdkMocks.repositoryProvider = 'another-forge';
    sdkMocks.repositoryProviderLabel = 'Another forge';
    sdkMocks.repositoryAutomation = true;
    renderProjectSettings('pull-requests');
    expect(
      screen.getByRole('switch', { name: 'Watch Task pull requests' }),
    ).toBeTruthy();
  });
  beforeEach(() => {
    sdkMocks.repository = true;
    sdkMocks.setPullRequestWatch.mockClear();
    sdkMocks.refetch.mockClear();
  });

  test('a failed repository refresh hides stale switches and offers Retry', () => {
    sdkMocks.repositoryError = true;
    renderProjectSettings('pull-requests');
    expect(
      screen.getByText("Could not check the Project's repository"),
    ).toBeTruthy();
    expect(
      screen.queryByRole('switch', { name: 'Watch Task pull requests' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(sdkMocks.repositoryRefetch).toHaveBeenCalledOnce();
  });

  test('a repository recheck hides retained controls until the refreshed result arrives', () => {
    sdkMocks.repositoryFetching = true;
    const { rerender } = renderProjectSettings('pull-requests');
    const section = document.getElementById('section-pull-requests')!;
    section.focus();
    expect(document.activeElement).toBe(section);
    expect(
      screen.queryByRole('switch', { name: 'Watch Task pull requests' }),
    ).toBeNull();
    sdkMocks.repositoryFetching = false;
    rerender(<ProjectSettingsView slug="demo" />);
    expect(document.getElementById('section-pull-requests')).toBe(section);
    expect(document.activeElement).toBe(section);
    expect(
      screen.getByRole('switch', { name: 'Watch Task pull requests' }),
    ).toBeTruthy();
  });

  test('without a repository, offers Sources instead of irrelevant switches and keeps saved choices', () => {
    sdkMocks.repository = false;
    sdkMocks.project = {
      ...projectFixture,
      pullRequestWatch: { enabled: true, maxFixAttempts: 7 },
    };
    renderProjectSettings('pull-requests');
    expect(
      screen.getByText('Add a repository to use pull requests'),
    ).toBeTruthy();
    expect(
      screen.queryByRole('switch', { name: 'Watch Task pull requests' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Sources' }));
    expect(new URLSearchParams(window.location.search).get('section')).toBe(
      'resources',
    );
    expect(sdkMocks.setPullRequestWatch).not.toHaveBeenCalled();
    expect(sdkMocks.project?.pullRequestWatch).toEqual({
      enabled: true,
      maxFixAttempts: 7,
    });
  });

  test('cannot be changed while the pull request agent feedback preview is off', () => {
    sdkMocks.project = projectFixture;
    renderProjectSettings('pull-requests');
    const toggle = screen.getByRole('switch', {
      name: 'Watch Task pull requests',
    });
    expect(toggle).toHaveProperty('disabled', true);
    expect(
      screen.getByText(/Turn on Pull request agent feedback/),
    ).toBeTruthy();
    fireEvent.click(toggle);
    expect(sdkMocks.setPullRequestWatch).not.toHaveBeenCalled();
  });

  test('saves the Project setting as it changes and refreshes the Project', () => {
    sdkMocks.project = {
      ...projectFixture,
      pullRequestWatch: { enabled: false, maxFixAttempts: 3 },
    };
    sdkMocks.previews = [{ id: 'pull-request-agent-feedback', enabled: true }];
    renderProjectSettings('pull-requests');
    fireEvent.click(
      screen.getByRole('switch', { name: 'Watch Task pull requests' }),
    );
    expect(sdkMocks.setPullRequestWatch).toHaveBeenLastCalledWith('demo', {
      enabled: true,
      maxFixAttempts: 3,
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Fix attempts' }), {
      target: { value: '5' },
    });
    expect(sdkMocks.setPullRequestWatch).toHaveBeenLastCalledWith('demo', {
      enabled: false,
      maxFixAttempts: 5,
    });
    expect(sdkMocks.refetch).toHaveBeenCalledTimes(2);
  });
});

describe('Kept worktrees in Chat workspace', () => {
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
          cleanupPreservedReason:
            title === 'Partial'
              ? 'unsafe-config'
              : title === 'Unknown'
                ? 'status-unavailable'
                : 'submodules',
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
      expect(
        measured
          .closest('.page-row')
          ?.contains(screen.getByText('Kept for submodules')),
      ).toBe(true);
      expect(screen.getByText('Kept because of Git settings')).toBeTruthy();
      expect(
        screen.getByText('Kept because changes could not be checked'),
      ).toBeTruthy();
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
      cleanupPreservedReason: 'submodules',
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
    expect(screen.getByText('Kept for submodules')).toBeTruthy();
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
    expect(screen.queryByText('Kept for submodules')).toBeNull();
    await within(dialog).findByText(removalError);
    await within(dialog).findByText(leftBehind);
    expect(within(dialog).getByText(row.path)).toBeTruthy();
    expect(confirm).toHaveProperty('disabled', true);
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Cancel' }),
    );
    fireEvent.click(confirm);
    expect(discards).toHaveLength(1);

    folderRemovedByPerson = true;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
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
            <ProjectSettingsView slug="demo" />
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
