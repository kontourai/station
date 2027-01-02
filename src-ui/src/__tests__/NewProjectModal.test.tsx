/**
 * @vitest-environment jsdom
 */

import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// The folder lookup waits 400 ms for typing to stop before it asks; under a
// busy host the default 1 s budget for "the answer appeared" is too tight.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

vi.mock('../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Kontour Station',
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const queryClients: QueryClient[] = [];
function render(ui: Parameters<typeof renderView>[0]) {
  const client = new QueryClient();
  queryClients.push(client);
  return renderView(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}
afterEach(async () => {
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
  // A following dialog must not inherit this case's asynchronous Back cleanup.
  await waitFor(() =>
    expect(window.history.state?.__stationDialog).toBeUndefined(),
  );
});

const platformProfileState = vi.hoisted(() => ({
  profile: {
    isTauri: false,
    isMobile: false,
    isDesktop: false,
    target: 'web' as 'web' | 'android' | 'ios' | 'unknown',
    supervisesBundledServer: false,
    isDevBuild: false,
  },
}));

function resetPlatformProfile() {
  platformProfileState.profile = {
    isTauri: false,
    isMobile: false,
    isDesktop: false,
    target: 'web',
    supervisesBundledServer: false,
    isDevBuild: false,
  };
}

const authorityState = vi.hoisted(() => ({
  key: 'new-project-test-authority',
  recoveryKey: 'creating-account',
  missing: false,
}));
beforeEach(() => {
  authorityState.key = 'new-project-test-authority';
  authorityState.recoveryKey = 'creating-account';
  authorityState.missing = false;
});

const savedCreationFixture = vi.hoisted(() => ({
  enabled: false,
  realPath: false,
}));
beforeEach(() => {
  savedCreationFixture.enabled = false;
  savedCreationFixture.realPath = false;
});

const createProjectMock = vi.fn();
const createContinuationTask = vi.fn();
const createContinuationReference = vi.fn();
const continuationFlags = new Set<string>();
const applyProjectLayoutMock = vi.fn();
const validateDirectoryMock = vi.fn();
/** The folder check as the app has it: one query that follows the folder. */
const folderCheckFixture = vi.hoisted(() => ({ real: false }));
beforeEach(() => {
  folderCheckFixture.real = false;
});
const setProjectMock = vi.fn();
const setLayoutMock = vi.fn();
const navigateMock = vi.fn();
const onCloseMock = vi.fn();
const reposQueryState = vi.hoisted(() => ({
  data: undefined as
    | {
        workspace: string;
        workspaceIsRepo: boolean;
        repos: unknown[];
        answered?: boolean;
        folderMissing?: boolean;
      }
    | undefined,
  isFetching: false,
  isError: false,
  refetch: vi.fn(),
}));
const iconCandidatesState = vi.hoisted(() => ({
  data: [] as Array<{
    relativePath: string;
    dataUrl: string;
    mediaType: string;
    source: 'favicon';
  }>,
  isFetching: false,
  isError: false,
}));
const iconCandidatesQueryMock = vi.hoisted(() => vi.fn());
const availableLayoutsState = vi.hoisted(() => ({ data: [] as any[] }));
const projectsRefetchMock = vi.hoisted(() => vi.fn());
const projectsQueryState = vi.hoisted(() => ({
  data: [] as Array<{ slug: string; name: string }>,
  isSuccess: true,
  refetch: projectsRefetchMock,
}));
const createProjectMutationState = vi.hoisted(() => ({ isPending: false }));
const availableLayoutsQueryMock = vi.hoisted(() => vi.fn());
const layoutCatalogTelemetry = vi.hoisted(() => ({ track: vi.fn() }));
const repositoryFixture = vi.hoisted(() => ({
  enabled: false,
  mutate: vi.fn(),
  // What the Station has recorded for each clone it was asked to make.
  records: new Map<string, unknown>(),
  // When set, asking after any clone operation answers with this status.
  operationFails: null as number | null,
}));
beforeEach(() => {
  repositoryFixture.enabled = false;
  repositoryFixture.mutate.mockReset();
  repositoryFixture.records.clear();
  repositoryFixture.operationFails = null;
});

/** What the Station says about a new Project's folder; it can't say it without. */
const placeFixture = vi.hoisted(() => ({
  answer: undefined as
    | undefined
    | ((search: URLSearchParams) => object | Promise<object>),
}));
beforeEach(() => {
  placeFixture.answer = undefined;
});

const StationHttpError = vi.hoisted(
  () =>
    class StationHttpError extends Error {
      readonly status: number;
      readonly data?: unknown;

      constructor(
        status: number,
        message?: string,
        options?: { data?: unknown },
      ) {
        super(message ?? `HTTP ${status}`);
        this.name = 'StationHttpError';
        this.status = status;
        this.data = options?.data;
      }
    },
);

const codingLayout = {
  id: 'builtin:coding',
  name: 'Coding',
  slug: 'coding',
  icon: '⌘',
  description: 'A coding workspace.',
  source: 'builtin',
  type: 'coding',
  tabCount: 3,
  visible: true,
  enabled: true,
  lifecycle: { state: 'installed' },
};
const reviewLayout = {
  id: 'plugin:review',
  name: 'Review',
  slug: 'review',
  icon: '✓',
  description: 'Review pull requests.',
  source: 'plugin',
  sourceIdentity: { id: 'review-plugin' },
  plugin: 'review-plugin',
  type: 'review',
  tabCount: 2,
  visible: true,
  enabled: true,
  lifecycle: { state: 'installed' },
};

const gitFixture = vi.hoisted(() => ({
  state: 'ready',
  refetch: vi.fn(async () => undefined),
}));
afterEach(() => {
  gitFixture.state = 'ready';
  gitFixture.refetch.mockClear();
});
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mutateJson: (...args: unknown[]) => repositoryFixture.mutate(...args),
  useSystemStatusForApiBaseQuery: (
    _apiBase: string,
    _poll: unknown,
    config: { enabled: boolean },
  ) => ({
    data: config.enabled
      ? { developerServices: [{ id: 'git', state: gitFixture.state }] }
      : undefined,
    refetch: gitFixture.refetch,
  }),
  getJson: async (url: string) => {
    if (
      repositoryFixture.enabled &&
      url ===
        'http://localhost:3000/api/projects/repository-providers/github?page=1'
    )
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            provider: 'github',
            account: { id: '42', login: 'operator' },
            page: 1,
            hasMore: false,
            observedAt: '2026-10-22T00:00:00Z',
            repositories: [
              {
                id: '7',
                fullName: 'org/research',
                visibility: 'private',
                webUrl: 'https://github.com/org/research',
                httpsCloneUrl: 'https://github.com/org/research.git',
                sshCloneUrl: 'git@github.com:org/research.git',
                defaultBranch: 'release',
              },
            ],
          },
        }),
      );
    if (url.endsWith('/repository-providers/github/sign-in'))
      return new Response(
        JSON.stringify({
          success: true,
          data: { signIn: null, gitKeepsOwnSignIn: false },
        }),
      );
    const place = /\/api\/projects\/creation-requests(\?.*)$/.exec(url);
    if (place && placeFixture.answer) {
      const folder = await placeFixture.answer(new URLSearchParams(place[1]));
      if (folder instanceof Response) return folder;
      return new Response(
        JSON.stringify({ success: true, data: { available: false, folder } }),
      );
    }
    const acquisition =
      /^http:\/\/localhost:3000\/api\/projects\/repository-acquisitions\/([^/?]+)$/.exec(
        url,
      );
    if (acquisition && repositoryFixture.operationFails)
      return new Response(
        JSON.stringify({ success: false, error: 'Station is busy.' }),
        { status: repositoryFixture.operationFails },
      );
    if (acquisition) {
      const record = repositoryFixture.records.get(
        decodeURIComponent(acquisition[1] ?? ''),
      );
      return record
        ? new Response(JSON.stringify({ success: true, data: record }))
        : new Response(
            JSON.stringify({
              success: false,
              error: 'Repository acquisition was not found.',
            }),
            { status: 404 },
          );
    }
    // An older Station doesn't know the question and answers without a folder.
    if (
      url.replace(/\?.*$/, '') ===
      'http://localhost:3000/api/projects/creation-requests'
    )
      return new Response(
        JSON.stringify({
          success: true,
          data: { available: savedCreationFixture.enabled },
        }),
      );
    if (
      savedCreationFixture.enabled &&
      url ===
        'http://localhost:3000/api/projects/creation-requests/1c1e8d6c-a5f4-4305-9c21-6d86a8cf94df'
    )
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            requestId: '1c1e8d6c-a5f4-4305-9c21-6d86a8cf94df',
            projectId: 'reserved-project',
            phase: 'created',
            project: {
              id: 'reserved-project',
              slug: 'saved-project',
              name: 'Saved project',
            },
          },
        }),
      );
    throw new Error(`Unexpected fixture request: ${url}`);
  },
  applyProjectLayout: (...args: unknown[]) => applyProjectLayoutMock(...args),
  useAvailableProjectLayoutsQuery: (config: unknown) => {
    availableLayoutsQueryMock(config);
    return {
      ...availableLayoutsState,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };
  },
  useCreateProjectMutation: () => ({
    isPending: createProjectMutationState.isPending,
    mutateAsync: createProjectMock,
  }),
  useProjectsQuery: () => projectsQueryState,
  useTasksQuery: () => ({ isSuccess: true, data: [] }),
  useCreateTaskMutation: () => ({ mutateAsync: createContinuationTask }),
  useCreateTaskReferenceMutation: () => ({
    mutateAsync: createContinuationReference,
  }),
  useUpdateProjectMutation: () => ({ mutateAsync: vi.fn() }),
  useReposQuery: () => reposQueryState,
  useFileSystemBrowseQuery: (path?: string) => {
    const query = useQuery({
      queryKey: ['fs', 'browse', path ?? '~'],
      queryFn: async () => ({ path: path ?? '~', entries: [] }),
      enabled: false,
    });
    return folderCheckFixture.real ? query : { refetch: validateDirectoryMock };
  },
  useSshEnvironmentsQuery: () => ({ data: [], isLoading: false }),
  // The environment picker also offers paired Stations (#2289).
  usePeerCredentialsQuery: () => ({ data: [], isLoading: false }),
  useProjectIconCandidatesQuery: (...args: unknown[]) => {
    iconCandidatesQueryMock(...args);
    return iconCandidatesState;
  },
  telemetry: layoutCatalogTelemetry,
  StationHttpError,
}));

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApiBase: () => ({ apiBase: 'http://localhost:3000' }),
  useHostRequestAuthorityScope: () => {
    if (authorityState.missing) return undefined;
    const key = authorityState.key;
    return {
      apiBase: 'http://localhost:3000',
      authorityKey: key,
      draftRecoveryKey: authorityState.recoveryKey,
      isCurrent: () => authorityState.key === key,
    };
  },
}));

vi.mock('../contexts/ProjectsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProjects: () => ({
    projects: projectsQueryState.data,
    isConfirmedLoaded: projectsQueryState.isSuccess,
  }),
}));

vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => continuationFlags,
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    setProject: setProjectMock,
    setLayout: setLayoutMock,
    navigate: navigateMock,
  }),
}));

vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => platformProfileState.profile,
}));

vi.mock('../components/PathAutocomplete', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../components/PathAutocomplete')>();
  return {
    ...actual,
    PathAutocomplete: ({
      value,
      onChange,
      placeholder,
      ...rest
    }: Parameters<typeof actual.PathAutocomplete>[0]) =>
      savedCreationFixture.realPath ? (
        <actual.PathAutocomplete
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          {...rest}
        />
      ) : (
        <input
          aria-label="Project folder"
          value={value}
          placeholder={placeholder}
          aria-invalid={rest['aria-invalid']}
          onChange={(event) => onChange(event.target.value)}
          // The real field reports a blur after its autocomplete settles.
          onBlur={() => rest.onBlur?.()}
        />
      ),
  };
});

import { ContinueInProjectDialog } from '../components/chat-dock/ContinueInProjectDialog';
import { NewProjectModal } from '../components/modals/NewProjectModal';
import { toastStore } from '../contexts/ToastContext';
import {
  readProjectContinuation,
  stageProjectContinuation,
} from '../lib/continue-in-project';
import { StationUiError } from '../utils/StationUiError';

function chooseFolder() {
  fireEvent.click(screen.getByRole('radio', { name: /^A folder/ }));
}

function chooseClone() {
  fireEvent.click(screen.getByRole('radio', { name: /^Clone from Git/ }));
}

/** What screen readers hear: a notice keeps its empty place ready for them. */
const statusSays = () =>
  screen
    .queryAllByRole('status')
    .map(({ textContent }) => textContent)
    .join('');

describe('NewProjectModal', () => {
  test('an unsubmitted chat draft stays off other Projects and follows the created Project after renaming', async () => {
    continuationFlags.add('continue-in-project');
    const source = {
      sessionId: 'chat-session',
      latestTurnId: 'completed-turn',
      title: 'Quarterly review',
      workingDirectory: '/private/review',
    };
    const created = {
      id: 'created-project',
      slug: 'quarterly-plan',
      name: 'Quarterly plan',
      description: 'Project brief',
    };
    const readContinuation = (
      projectId: string,
      recoveryKey = authorityState.recoveryKey,
    ) =>
      readProjectContinuation(
        {
          apiBase: 'http://localhost:3000',
          authorityKey: authorityState.key,
          draftRecoveryKey: recoveryKey,
        },
        projectId,
      );
    try {
      const content = () => (
        <ContinueInProjectDialog conversation={source} onClose={onCloseMock} />
      );
      const dialog = render(content());
      const chooser = screen.getByRole('combobox', { name: 'Project' });
      expect((chooser as HTMLSelectElement).selectedOptions[0]?.text).toBe(
        'New Project…',
      );
      projectsQueryState.data = [
        { slug: 'existing-project', name: 'Existing Project' },
      ];
      dialog.rerender(content());
      expect((chooser as HTMLSelectElement).selectedOptions[0]?.text).toBe(
        'Choose a Project',
      );
      expect(screen.queryByRole('button', { name: 'Create Task' })).toBeNull();
      const newProjectOption = screen.getByRole('option', {
        name: 'New Project…',
      });
      fireEvent.change(chooser, {
        target: { value: (newProjectOption as HTMLOptionElement).value },
      });
      fireEvent.click(
        screen.getByRole('button', { name: 'Review new Project' }),
      );
      dialog.unmount();
      await waitFor(() =>
        expect(window.history.state?.__stationDialog).toBeUndefined(),
      );
      const [pathname, params] = navigateMock.mock.calls[0]!;
      expect(params).toEqual({ continuation: expect.any(String) });
      const formUrl = `${pathname}?${new URLSearchParams(params)}`;

      expect(readContinuation('unrelated-project')).toBeUndefined();

      window.history.replaceState(null, '', formUrl);
      createProjectMock.mockResolvedValueOnce(created);
      const form = render(<NewProjectModal isOpen onClose={onCloseMock} />);
      expect(screen.getByLabelText('Name')).toHaveProperty(
        'value',
        'Quarterly review',
      );
      expect(screen.getByLabelText(/Project folder/)).toHaveProperty(
        'value',
        '/private/review',
      );
      expect(screen.getByLabelText(/Description/)).toHaveProperty(
        'value',
        expect.stringContaining('Quarterly review'),
      );
      const creatingAccount = authorityState.recoveryKey;
      authorityState.key = 'different-account-activation';
      authorityState.recoveryKey = 'different-account';
      form.rerender(<NewProjectModal isOpen onClose={onCloseMock} />);
      expect(screen.getByLabelText('Name')).toHaveProperty('value', '');
      expect(screen.queryByLabelText(/Project folder/)).toBeNull();
      expect(
        screen.getByRole('radio', { name: /^Start empty/ }),
      ).toHaveProperty('checked', true);
      expect(screen.getByLabelText(/Description/)).toHaveProperty('value', '');
      authorityState.key = 'creating-account-fresh-activation';
      authorityState.recoveryKey = creatingAccount;
      form.rerender(<NewProjectModal isOpen onClose={onCloseMock} />);
      expect(screen.getByLabelText('Name')).toHaveProperty(
        'value',
        'Quarterly review',
      );
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Quarterly plan' },
      });
      fireEvent.click(screen.getByRole('radio', { name: /^Start empty/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
      await waitFor(() =>
        expect(setProjectMock).toHaveBeenCalledWith(created.slug),
      );
      form.unmount();

      expect(readContinuation('unrelated-project')).toBeUndefined();
      expect(readContinuation(created.id, 'different-account')).toBeUndefined();
      expect(readContinuation(created.id)?.title).toBe(
        'Continue: Quarterly review',
      );
    } finally {
      continuationFlags.clear();
      window.history.replaceState(null, '', '/');
    }
  });

  test('a Project-bound answer can only be saved with its link in its originating Project', async () => {
    projectsQueryState.data = [
      { slug: 'another-project', name: 'Another Project' },
      { slug: 'source-project', name: 'Source Project' },
    ];
    createContinuationTask.mockReset().mockResolvedValue({
      id: 'bound-task',
      title: 'Continue: Completed work',
    });
    createContinuationReference.mockReset().mockResolvedValue({});
    render(
      <ContinueInProjectDialog
        conversation={{
          sessionId: 'answer-session',
          latestTurnId: 'answer-turn',
          title: 'Completed work',
        }}
        sourceProjectSlug="source-project"
        onClose={onCloseMock}
      />,
    );
    const picker = screen.getByRole('combobox', { name: 'Project' });
    expect(picker).toHaveProperty('value', 'source-project');
    expect(
      within(picker)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Source Project']);
    fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith('/tasks/bound-task'),
    );
    expect(createContinuationTask).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'source-project' }),
    );
    expect(createContinuationReference).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: 'bound-task',
        sessionId: 'answer-session',
        turnId: 'answer-turn',
      }),
    );
  });

  test('finishes a failed citation on the Project where the Task was created', async () => {
    projectsQueryState.data = [
      { slug: 'first-project', name: 'First Project' },
      { slug: 'second-project', name: 'Second Project' },
    ];
    createContinuationTask.mockReset().mockResolvedValue({
      id: 'first-task',
      title: 'Saved Task title',
    });
    createContinuationReference
      .mockReset()
      .mockRejectedValueOnce(new Error('Citation temporarily unavailable'))
      .mockImplementationOnce(async () => {
        // The citation landed as the selected Station authority changed.
        authorityState.key = 'second-switch';
        return {};
      });
    const dialog = () => (
      <ContinueInProjectDialog
        conversation={{
          sessionId: 'chat-session',
          latestTurnId: 'completed-turn',
          title: 'Quarterly review',
        }}
        onClose={onCloseMock}
      />
    );
    const { rerender } = render(dialog());
    const projectSelect = screen.getByRole('combobox', { name: 'Project' });
    fireEvent.change(projectSelect, { target: { value: 'first-project' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Task' }), {
      target: { value: 'An edited Task title' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
    await screen.findByText('Chat link wasn’t added');

    expect(screen.getByText('Saved Task title')).toBeTruthy();
    expect(screen.getByText('First Project')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Task' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    const creatingAccount = authorityState.recoveryKey;
    authorityState.key = 'another-station-authority';
    authorityState.recoveryKey = 'another-station-account';
    rerender(dialog());
    expect(
      screen.getByText('Return to the original Station to continue.'),
    ).toBeTruthy();
    expect(screen.queryByText('Saved Task title')).toBeNull();
    expect(screen.queryByText('First Project')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Link chat to Task' }),
    ).toBeNull();
    expect(createContinuationReference).toHaveBeenCalledTimes(1);
    expect(navigateMock).not.toHaveBeenCalled();

    authorityState.key = 'original-account-fresh-activation';
    authorityState.recoveryKey = creatingAccount;
    rerender(dialog());
    fireEvent.click(screen.getByRole('button', { name: 'Link chat to Task' }));
    const openTask = await screen.findByRole('button', { name: 'Open Task' });
    expect(navigateMock).not.toHaveBeenCalled();

    authorityState.key = 'original-account-next-activation';
    rerender(dialog());
    fireEvent.click(openTask);
    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith('/tasks/first-task'),
    );
    expect(createContinuationTask).toHaveBeenCalledTimes(1);
    expect(createContinuationTask).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'first-project',
        title: 'An edited Task title',
      }),
    );
    expect(createContinuationReference).toHaveBeenCalledTimes(2);
    expect(createContinuationReference).toHaveBeenLastCalledWith(
      expect.objectContaining({
        taskId: 'first-task',
        turnId: 'completed-turn',
      }),
    );
  });

  test('real path mounting keeps initial name focus and preserves focus on the selected intent', () => {
    savedCreationFixture.realPath = true;
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    const blank = screen.getByRole('radio', { name: /^Start empty/ });
    expect(blank).toHaveProperty('checked', true);
    const workspace = screen.getByRole('radio', {
      name: /^A folder/,
    });
    workspace.focus();
    fireEvent.click(workspace);
    expect(screen.getByPlaceholderText('~/code/my-project')).toBeTruthy();
    expect(document.activeElement).toBe(workspace);
  });
  test.each([
    { startIntent: 'knowledge', section: 'resources' },
    { startIntent: 'connections', section: 'tools' },
  ] as const)(
    'a saved $startIntent setup resumes at its original destination',
    async ({ startIntent, section }) => {
      savedCreationFixture.enabled = true;
      localStorage.setItem(
        JSON.stringify([
          'project-creation',
          'http://localhost:3000',
          'creating-account',
        ]),
        JSON.stringify({
          requestId: '1c1e8d6c-a5f4-4305-9c21-6d86a8cf94df',
          draft: { name: 'Saved project', slug: 'saved-project' },
          starterLayoutId: null,
          startIntent,
        }),
      );
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      const open = await screen.findByRole('button', {
        name: 'Open project anyway',
      });
      await waitFor(() => expect(open).toHaveProperty('disabled', false));
      fireEvent.click(open);
      await waitFor(() =>
        expect(navigateMock).toHaveBeenCalledWith(
          '/projects/saved-project/edit',
          {
            section,
          },
        ),
      );
      // A settings section does not say the Project was created; the toast does.
      await waitFor(() =>
        expect(
          toastStore.getSnapshot().map((toast) => toast.message),
        ).toContain('Project created'),
      );
      expect(createProjectMock).not.toHaveBeenCalled();
      expect(applyProjectLayoutMock).not.toHaveBeenCalled();
    },
  );

  test('a Project that opens on its Overview gets no created toast over the Overview cards', async () => {
    toastStore.clear();
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Workspace' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /^Start empty/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() =>
      expect(setProjectMock).toHaveBeenCalledWith('my-project'),
    );
    await waitFor(() => expect(onCloseMock).toHaveBeenCalled());
    expect(navigateMock).not.toHaveBeenCalled();
    expect(
      toastStore.getSnapshot().map((toast) => toast.message),
    ).not.toContain('Project created');
  });

  test('repository setup requires a checkout while the blank workspace needs only a name', async () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Workspace' },
    });
    const create = screen.getByRole('button', { name: 'Create project' });
    expect(create).toHaveProperty('disabled', false);
    chooseFolder();
    expect(create).toHaveProperty('disabled', true);
    expect(createProjectMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: /^Start empty/ }));
    fireEvent.click(create);
    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    expect(
      createProjectMock.mock.calls[0]?.[0].workingDirectory,
    ).toBeUndefined();
  });
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetPlatformProfile();
    createProjectMock.mockReset();
    createProjectMock.mockResolvedValue({ slug: 'my-project' });
    applyProjectLayoutMock.mockReset();
    applyProjectLayoutMock.mockResolvedValue({});
    validateDirectoryMock.mockReset();
    // The shape a SUCCESSFUL `useFileSystemBrowseQuery` refetch actually
    // returns: a settled query carries `data`. `{error: null}` alone is the
    // shape of a refetch that answered nothing, which is a failure to check —
    // not a folder that exists.
    validateDirectoryMock.mockResolvedValue({
      error: null,
      data: { entries: [] },
    });
    setProjectMock.mockReset();
    setLayoutMock.mockReset();
    navigateMock.mockReset();
    onCloseMock.mockReset();
    reposQueryState.data = { workspace: '', workspaceIsRepo: false, repos: [] };
    reposQueryState.isFetching = false;
    reposQueryState.isError = false;
    reposQueryState.refetch.mockReset();
    reposQueryState.refetch.mockResolvedValue({
      data: { workspace: '', workspaceIsRepo: false, repos: [] },
    });
    iconCandidatesState.data = [];
    iconCandidatesState.isFetching = false;
    iconCandidatesState.isError = false;
    iconCandidatesQueryMock.mockReset();
    availableLayoutsQueryMock.mockReset();
    availableLayoutsState.data = [codingLayout, reviewLayout];
    projectsQueryState.data = [];
    projectsQueryState.isSuccess = true;
    projectsRefetchMock.mockReset();
    projectsRefetchMock.mockImplementation(async () => ({
      data: projectsQueryState.data,
    }));
    createProjectMutationState.isPending = false;
  });

  test('the header close button dismisses the modal without creating anything', () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    fireEvent.click(screen.getByRole('button', { name: 'Close new project' }));

    expect(onCloseMock).toHaveBeenCalledTimes(1);
    expect(createProjectMock).not.toHaveBeenCalled();
  });

  test('a client of a remote Station never asks for a host filesystem path', () => {
    platformProfileState.profile = {
      ...platformProfileState.profile,
      isTauri: true,
      isMobile: true,
      target: 'android',
    };
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    // The host keeps the folders: this client can start empty or clone, and
    // nothing here names a path on the host.
    expect(screen.queryByRole('radio', { name: /^A folder/ })).toBeNull();
    expect(screen.queryByLabelText(/Project folder/)).toBeNull();
    chooseClone();
    expect(screen.queryByLabelText(/Project folder/)).toBeNull();
    expect(screen.getByLabelText('Address of the repository')).toBeTruthy();
  });

  test('uses one inline identity control without derivation pills or a duplicate preview', () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    // New Project no longer reads the layout catalogue: there is no layout to
    // choose.
    expect(availableLayoutsQueryMock).not.toHaveBeenCalled();

    expect(
      screen.getByRole('button', { name: /^Choose project icon/ }),
    ).toBeTruthy();
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(screen.queryByText('Preview')).toBeNull();
    expect(screen.queryByText(/create as/i)).toBeNull();
    expect(screen.queryByText(/^leaf\b/i)).toBeNull();
  });

  test('defaults to detected artwork and submits an explicit No icon choice', async () => {
    iconCandidatesState.data = [
      {
        relativePath: 'public/favicon.png',
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        mediaType: 'image/png',
        source: 'favicon',
      },
    ];
    createProjectMock.mockResolvedValue({ slug: 'station' });

    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/tmp/station/' },
    });
    await waitFor(() =>
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
        'Station',
      ),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^Choose project icon/ }),
    );
    expect(
      screen
        .getByRole('button', { name: 'No icon' })
        .getAttribute('aria-pressed'),
    ).toBe('false');
    fireEvent.click(screen.getByLabelText('Use public/favicon.png'));
    fireEvent.click(screen.getByRole('button', { name: 'No icon' }));
    expect(
      screen
        .getByRole('button', { name: 'No icon' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() =>
      expect(createProjectMock).toHaveBeenCalledWith(
        expect.objectContaining({ icon: undefined, iconDisabled: true }),
      ),
    );
  });

  test.each(['detected', 'custom'] as const)(
    'clears No icon when choosing %s',
    async (choice) => {
      iconCandidatesState.data = [
        {
          relativePath: 'favicon.png',
          dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          mediaType: 'image/png',
          source: 'favicon',
        },
      ];
      createProjectMock.mockResolvedValue({ slug: 'example' });
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Example' },
      });
      fireEvent.click(
        screen.getByRole('button', { name: /^Choose project icon/ }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'No icon' }));
      if (choice === 'detected')
        fireEvent.click(
          screen.getByRole('button', { name: 'Use detected icon' }),
        );
      else
        fireEvent.change(screen.getByLabelText(/Emoji or symbol/), {
          target: { value: '🚀' },
        });
      expect(
        screen
          .getByRole('button', { name: 'No icon' })
          .getAttribute('aria-pressed'),
      ).toBe('false');
      fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
      await waitFor(() => expect(createProjectMock).toHaveBeenCalled());
      expect(createProjectMock.mock.calls[0][0]).not.toHaveProperty(
        'iconDisabled',
      );
    },
  );

  test('does not discover artwork while typing a partial path', async () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/Users/me/de' },
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });

    expect(validateDirectoryMock).not.toHaveBeenCalled();
    expect(iconCandidatesQueryMock).toHaveBeenLastCalledWith(
      '/Users/me/de',
      expect.objectContaining({ enabled: false }),
    );
  });

  test('opens with the folder named in the link already chosen (#3552)', () => {
    window.history.replaceState(
      null,
      '',
      '/projects/new?directory=%2Fwork%2Fscratch%2Fapp',
    );
    try {
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      expect(
        (screen.getByLabelText('Project folder') as HTMLInputElement).value,
      ).toBe('/work/scratch/app');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  test('enables local artwork discovery once a directory is picked', async () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/Users/me/site/' },
    });

    await waitFor(() =>
      expect(iconCandidatesQueryMock).toHaveBeenLastCalledWith(
        '/Users/me/site',
        expect.objectContaining({ enabled: true }),
      ),
    );
    expect(validateDirectoryMock).not.toHaveBeenCalled();
  });

  test.each(['typed', 'provider'] as const)(
    'switching source keeps the unacquired %s clone source in memory only, and an authority change retires it',
    async (source) => {
      repositoryFixture.enabled = true;
      const view = render(<NewProjectModal isOpen onClose={onCloseMock} />);
      chooseClone();
      let url = 'https://user:private-token@github.com/org/draft.git';
      if (source === 'provider') {
        fireEvent.click(screen.getByRole('button', { name: 'GitHub' }));
        await screen.findByLabelText('Clone protocol');
        fireEvent.change(screen.getByLabelText('Clone protocol'), {
          target: { value: 'ssh' },
        });
        fireEvent.click(
          screen.getByRole('button', { name: 'Use org/research' }),
        );
        url = 'git@github.com:org/research.git';
      } else {
        fireEvent.change(screen.getByLabelText('Address of the repository'), {
          target: { value: url },
        });
      }
      fireEvent.change(screen.getByLabelText(/^Branch or tag/), {
        target: { value: 'release-candidate' },
      });
      fireEvent.change(screen.getByLabelText(/^Subfolder/), {
        target: { value: 'packages/app' },
      });
      fireEvent.click(screen.getByRole('radio', { name: /^Start empty/ }));
      expect(screen.queryByLabelText('Address of the repository')).toBeNull();
      chooseClone();
      expect(screen.getByLabelText('Address of the repository')).toHaveProperty(
        'value',
        url,
      );
      expect(screen.getByLabelText(/^Branch or tag/)).toHaveProperty(
        'value',
        'release-candidate',
      );
      expect(screen.getByLabelText(/^Subfolder/)).toHaveProperty(
        'value',
        'packages/app',
      );
      expect(repositoryFixture.mutate).not.toHaveBeenCalled();
      const stored =
        Object.values(localStorage).join('') +
        Object.values(sessionStorage).join('');
      expect(stored).not.toContain(url);
      expect(stored).not.toContain('private-token');
      // Retire the mounted form's local source under a new live authority,
      // even when its durable account recovery partition remains the same.
      authorityState.key = 'replacement-live-authority';
      view.rerender(<NewProjectModal isOpen onClose={onCloseMock} />);
      expect(screen.getByLabelText('Address of the repository')).toHaveProperty(
        'value',
        '',
      );
      expect(screen.getByLabelText(/^Branch or tag/)).toHaveProperty(
        'value',
        '',
      );
      expect(screen.getByLabelText(/^Subfolder/)).toHaveProperty('value', '');
      expect(
        screen
          .getByRole('button', { name: 'URL' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(repositoryFixture.mutate).not.toHaveBeenCalled();
    },
  );

  test('a refused create shows the server reason, not the field key', async () => {
    const { createProject } = await import('@kontourai/station-sdk/client');
    const previous = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: 'Validation failed',
          details: {
            formErrors: [],
            fieldErrors: {
              slug: ['Slug may contain lowercase letters, digits and dashes.'],
            },
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    let refusal: unknown;
    try {
      refusal = await createProject('http://station.test', {
        name: 'My Project',
      }).catch((caught: unknown) => caught);
    } finally {
      globalThis.fetch = previous;
    }
    createProjectMock.mockRejectedValueOnce(refusal);

    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'My Project' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() =>
      expect(
        screen.getByText(
          'Slug may contain lowercase letters, digits and dashes.',
        ),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(/Validation failed/)).toBeNull();
  });

  test('Finish setup opens an existing Project and keeps the saved continuation without applying a legacy layout', async () => {
    savedCreationFixture.enabled = true;
    projectsQueryState.data = [
      { slug: 'saved-project', name: 'Saved project' },
    ];
    const requestScope = {
      apiBase: 'http://localhost:3000',
      authorityKey: authorityState.key,
      draftRecoveryKey: authorityState.recoveryKey,
      isCurrent: () => true,
    };
    const stage = (title: string) =>
      stageProjectContinuation(requestScope, {
        sessionId: 'chat-session',
        title,
        description: 'Chat brief',
        savedAt: new Date().toISOString(),
        projectDraft: { name: title, description: 'Project brief' },
      });
    const retainedToken = stage('Continue: Saved chat');
    const liveToken = stage('Continue: New chat');
    expect(retainedToken).toBeDefined();
    expect(liveToken).toBeDefined();
    localStorage.setItem(
      JSON.stringify([
        'project-creation',
        'http://localhost:3000',
        'creating-account',
      ]),
      JSON.stringify({
        requestId: '1c1e8d6c-a5f4-4305-9c21-6d86a8cf94df',
        draft: {
          name: 'Saved project',
          slug: 'saved-project',
          description: 'Retained description',
          iconDisabled: true,
          workingDirectory: '/saved/repository',
        },
        starterLayoutId: 'plugin:review',
        continuationId: retainedToken,
      }),
    );
    continuationFlags.add('continue-in-project');
    window.history.replaceState(
      null,
      '',
      `/projects/new?continuation=${liveToken}`,
    );
    try {
      const form = render(<NewProjectModal isOpen onClose={onCloseMock} />);
      await screen.findByRole('dialog', {
        name: 'Finish setting up Saved project',
      });
      const finish = await screen.findByRole('button', {
        name: 'Finish setup',
      });
      await screen.findByRole('button', { name: 'Open project anyway' });
      expect(
        screen.getByRole('button', { name: 'Set this aside' }),
      ).toBeTruthy();
      fireEvent.click(finish);
      expect(applyProjectLayoutMock).not.toHaveBeenCalled();
      expect(createProjectMock).not.toHaveBeenCalled();
      await waitFor(() => expect(onCloseMock).toHaveBeenCalled());
      form.unmount();
      expect(
        readProjectContinuation(requestScope, 'reserved-project')?.title,
      ).toBe('Continue: Saved chat');
    } finally {
      continuationFlags.clear();
      window.history.replaceState(null, '', '/');
    }
  });

  test('saved setup stays confined when the live modal changes accounts', async () => {
    savedCreationFixture.enabled = true;
    localStorage.setItem(
      JSON.stringify([
        'project-creation',
        'http://localhost:3000',
        'creating-account',
      ]),
      JSON.stringify({
        requestId: '1c1e8d6c-a5f4-4305-9c21-6d86a8cf94df',
        draft: {
          name: 'Private A project',
          slug: 'saved-project',
          description: 'Private A description',
          workingDirectory: '/private/account-a',
        },
        starterLayoutId: 'plugin:review',
      }),
    );
    const view = render(<NewProjectModal isOpen onClose={onCloseMock} />);
    await screen.findByRole('dialog', {
      name: 'Finish setting up Private A project',
    });
    authorityState.key = 'account-b-epoch';
    authorityState.recoveryKey = 'account-b';
    view.rerender(<NewProjectModal isOpen onClose={onCloseMock} />);
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');
    expect(screen.queryByLabelText(/Project folder/)).toBeNull();
    expect(
      (screen.getByLabelText(/Description/) as HTMLTextAreaElement).value,
    ).toBe('');
    expect(createProjectMock).not.toHaveBeenCalled();
    authorityState.key = 'creating-account-new-epoch';
    authorityState.recoveryKey = 'creating-account';
    view.rerender(<NewProjectModal isOpen onClose={onCloseMock} />);
    expect(
      await screen.findByRole('dialog', {
        name: 'Finish setting up Private A project',
      }),
    ).toBeTruthy();
  });

  test('derives the project name from the working directory until edited', async () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    const nameInput = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/tmp/launch-pad' },
    });
    await waitFor(() => expect(nameInput.value).toBe('Launch Pad'));

    // Once the user edits the name, a later directory change must not
    // overwrite it.
    fireEvent.change(nameInput, { target: { value: 'Custom Name' } });
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/tmp/other-dir' },
    });
    await waitFor(() =>
      expect(
        (screen.getByLabelText('Project folder') as HTMLInputElement).value,
      ).toBe('/tmp/other-dir'),
    );
    expect(nameInput.value).toBe('Custom Name');
  });
});

describe('NewProjectModal refusals (4-HOME-007, 4-HOME-008, SHELL-01)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetPlatformProfile();
    createProjectMock.mockReset();
    createProjectMock.mockResolvedValue({ slug: 'my-project' });
    applyProjectLayoutMock.mockReset();
    applyProjectLayoutMock.mockResolvedValue({});
    validateDirectoryMock.mockReset();
    validateDirectoryMock.mockResolvedValue({
      error: null,
      data: { entries: [] },
    });
    setProjectMock.mockReset();
    setLayoutMock.mockReset();
    onCloseMock.mockReset();
    reposQueryState.data = { workspace: '', workspaceIsRepo: false, repos: [] };
    reposQueryState.isFetching = false;
    reposQueryState.isError = false;
    reposQueryState.refetch.mockReset();
    reposQueryState.refetch.mockResolvedValue({
      data: { workspace: '', workspaceIsRepo: false, repos: [] },
    });
    iconCandidatesState.data = [];
    iconCandidatesQueryMock.mockReset();
    availableLayoutsQueryMock.mockReset();
    availableLayoutsState.data = [codingLayout, reviewLayout];
    projectsQueryState.data = [];
    projectsQueryState.isSuccess = true;
    projectsRefetchMock.mockReset();
    projectsRefetchMock.mockImplementation(async () => ({
      data: projectsQueryState.data,
    }));
    createProjectMutationState.isPending = false;
  });

  const auditAlphaProjects = [
    { slug: 'audit-alpha', name: 'Audit Alpha' },
    { slug: 'audit-alpha-2', name: 'Audit Alpha 2' },
  ];

  test('says from the cache that a Project has the name, and keeps Create off once a fresh list agrees', async () => {
    projectsQueryState.data = auditAlphaProjects;
    const fresh = deferred<{ data: typeof auditAlphaProjects }>();
    projectsRefetchMock.mockReturnValue(fresh.promise);
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    const create = screen.getByRole('button', {
      name: 'Create project',
    }) as HTMLButtonElement;
    fireEvent.change(name, { target: { value: 'Audit Alpha' } });

    // The list may be old: it is said, and nothing is kept from anybody.
    const notice = await screen.findByText(
      'You already have a Project with this name.',
    );
    expect(create.disabled).toBe(false);
    expect(name.getAttribute('aria-invalid')).toBeNull();

    await act(async () => fresh.resolve({ data: auditAlphaProjects }));
    expect(create.disabled).toBe(true);
    // The field to change is marked, and says why to a screen reader.
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(
      document.getElementById(name.getAttribute('aria-describedby')!)
        ?.textContent,
    ).toBe(notice.textContent);
    // At its field, once, and with a name that is free.
    expect(notice.closest('.editor-field')?.contains(name)).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use Audit Alpha 3' }));
    expect(name.value).toBe('Audit Alpha 3');
    expect(screen.queryByText(/You already have a Project/)).toBeNull();

    fireEvent.change(name, { target: { value: 'Audit Beta' } });
    expect(create.disabled).toBe(false);
    expect(name.getAttribute('aria-invalid')).toBeNull();
    expect(createProjectMock).not.toHaveBeenCalled();
  });

  /**
   * `['projects']` stays fresh for five minutes with refetch on
   * mount and on focus disabled, so a project deleted by another device, the
   * CLI, or another tab lingers in this cache. Vetoing on it would refuse a
   * legitimate name for minutes and never attempt the POST — the only
   * authority on whether the slug is taken.
   */
  test('a stale cached conflict never blocks a name the server says is free', async () => {
    projectsQueryState.data = auditAlphaProjects;
    // The project was deleted elsewhere; the refreshed read is the truth.
    projectsRefetchMock.mockResolvedValue({ data: [] });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    expect(
      await screen.findByText('You already have a Project with this name.'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() =>
      expect(createProjectMock).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Audit Alpha', slug: 'audit-alpha' }),
      ),
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a failed refresh lets the POST proceed so the server decides', async () => {
    projectsQueryState.data = auditAlphaProjects;
    projectsRefetchMock.mockRejectedValue(new Error('offline'));
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(createProjectMock).toHaveBeenCalled());
  });

  test('a duplicate the POST itself refuses is said at the field too, with the same suggestion', async () => {
    // The pre-check list was stale and said the name is free; the server's 409
    // is the authority, and the form then reads the list again.
    projectsRefetchMock
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValue({ data: auditAlphaProjects });
    createProjectMock.mockRejectedValueOnce(new StationHttpError(409));
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await screen.findByText('You already have a Project with this name.');
    expect(createProjectMock).toHaveBeenCalledTimes(1);
    const useName = screen.getByRole('button', { name: 'Use Audit Alpha 3' });
    expect(document.body.textContent).not.toMatch(
      /HTTP 409|slug|audit-alpha-3/i,
    );
    fireEvent.click(useName);
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
      'Audit Alpha 3',
    );
    expect(screen.queryByText(/You already have a Project/)).toBeNull();
  });

  test('a 409 the refreshed list does not explain keeps its own sentence', async () => {
    projectsRefetchMock.mockResolvedValue({ data: [] });
    createProjectMock.mockRejectedValueOnce(new StationHttpError(409));
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(createProjectMock).toHaveBeenCalled());
    await screen.findByText('Not created.');
    expect(screen.queryByText(/You already have a Project/)).toBeNull();
  });

  describe('with a saved setup (durable creation)', () => {
    const savedSetupKey = JSON.stringify([
      'project-creation',
      'http://localhost:3000',
      'creating-account',
    ]);
    // The refusal carries the taken slug as data; its words are never read.
    const takenName = () =>
      new StationHttpError(
        409,
        "A project called 'Audit Alpha' already exists.",
        {
          data: { takenSlug: 'audit-alpha', suggestedSlug: 'audit-alpha-3' },
        },
      );
    const create = async () => {
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Audit Alpha' },
      });
      await waitFor(() =>
        expect(
          (
            screen.getByRole('button', {
              name: 'Create project',
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    };
    beforeEach(() => {
      savedCreationFixture.enabled = true;
      localStorage.removeItem(savedSetupKey);
    });

    test('offers the free name when the Station has the taken one under a numbered address', async () => {
      // No Project in the list has the address this name makes.
      projectsRefetchMock.mockResolvedValue({ data: [] });
      createProjectMock.mockRejectedValueOnce(takenName());
      await create();

      await screen.findByText('You already have a Project with this name.');
      expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
        slug: 'audit-alpha',
        slugFromName: true,
      });
      expect(localStorage.getItem(savedSetupKey)).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Use Audit Alpha 3' }),
      ).toBeTruthy();
    });

    test('a taken-name 409 settles the saved setup, so Use name can be clicked and creates under the suggestion', async () => {
      // The pre-check list was stale; the durable POST then lost the race.
      projectsRefetchMock
        .mockResolvedValueOnce({ data: [] })
        .mockResolvedValue({ data: auditAlphaProjects });
      createProjectMock.mockRejectedValueOnce(takenName());
      await create();

      await screen.findByText('You already have a Project with this name.');
      // Nothing was created, so no saved setup is left and the form is live.
      expect(screen.queryByText(/Saved setup/)).toBeNull();
      expect(localStorage.getItem(savedSetupKey)).toBeNull();
      const field = screen.getByLabelText('Name') as HTMLInputElement;
      expect(field.matches(':disabled')).toBe(false);
      const useName = screen.getByRole('button', {
        name: 'Use Audit Alpha 3',
      }) as HTMLButtonElement;
      expect(useName.matches(':disabled')).toBe(false);

      fireEvent.click(useName);
      expect(field.value).toBe('Audit Alpha 3');
      createProjectMock.mockResolvedValueOnce({
        id: 'p-3',
        slug: 'audit-alpha-3',
        name: 'Audit Alpha 3',
      });
      await waitFor(() =>
        expect(
          (
            screen.getByRole('button', {
              name: 'Create project',
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
      await waitFor(() =>
        expect(createProjectMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ name: 'Audit Alpha 3' }),
        ),
      );
    });

    test('an ambiguous failure keeps the saved setup and its recovery', async () => {
      createProjectMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await create();

      await screen.findByRole('dialog', {
        name: 'Finish setting up Audit Alpha',
      });
      expect(localStorage.getItem(savedSetupKey)).not.toBeNull();
      expect(screen.queryByLabelText('Name')).toBeNull();
      expect(screen.queryByText(/You already have a Project/)).toBeNull();
    });

    test("a no to copying other tools' chats is part of the saved setup", async () => {
      createProjectMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      chooseFolder();
      fireEvent.change(screen.getByLabelText('Project folder'), {
        target: { value: '/code/quiet' },
      });
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Quiet' },
      });
      fireEvent.click(
        screen.getByRole('switch', { name: 'Copy chats from other tools' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

      await screen.findByRole('dialog', { name: 'Finish setting up Quiet' });
      expect(
        JSON.parse(localStorage.getItem(savedSetupKey) ?? '{}').draft,
      ).toMatchObject({ copyEngineChats: false });
    });

    test('the taken-name sentence without its data is not believed to have stored nothing', async () => {
      projectsRefetchMock
        .mockResolvedValueOnce({ data: [] })
        .mockResolvedValue({ data: auditAlphaProjects });
      createProjectMock.mockRejectedValueOnce(
        new StationHttpError(
          409,
          "A project called 'Audit Alpha' already exists.",
        ),
      );
      await create();

      await screen.findByRole('alert');
      expect(localStorage.getItem(savedSetupKey)).not.toBeNull();
    });

    test('a 409 that is not the taken-name refusal keeps the saved setup even when the list shows the name', async () => {
      projectsRefetchMock
        .mockResolvedValueOnce({ data: [] })
        .mockResolvedValue({ data: auditAlphaProjects });
      createProjectMock.mockRejectedValueOnce(new StationHttpError(409));
      await create();

      await screen.findByRole('alert');
      expect(localStorage.getItem(savedSetupKey)).not.toBeNull();
    });
  });

  test('a refresh that answers with no list lets the POST proceed too', async () => {
    projectsQueryState.data = auditAlphaProjects;
    projectsRefetchMock.mockResolvedValue({ data: undefined });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(createProjectMock).toHaveBeenCalled());
  });

  test('clears a confirmed duplicate refusal as soon as the name changes', async () => {
    projectsQueryState.data = [{ slug: 'audit-alpha', name: 'Audit Alpha' }];
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    // The fresh list said so before the press could go on.
    const refusal = 'You already have a Project with this name.';
    expect(await screen.findByText(refusal)).toBeTruthy();
    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: 'Create project',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
    expect(createProjectMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Beta' },
    });

    await waitFor(() => expect(screen.queryByText(refusal)).toBeNull());
    expect(
      (
        screen.getByRole('button', {
          name: 'Create project',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  test('says nothing at all while the project list has not loaded', async () => {
    projectsQueryState.data = [];
    projectsQueryState.isSuccess = false;
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(statusSays()).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(createProjectMock).toHaveBeenCalled());
  });

  /**
   * 4-HOME-008: this was a silent no-op — the browse 404 was thrown from a
   * place nothing rendered, so Create stayed enabled, no POST was issued and
   * no message appeared anywhere in the modal.
   */
  test('reports a nonexistent working directory against the field and issues no POST', async () => {
    // The SDK stamps the browse route's HTTP status on a refused check; a
    // 404 is the server's VERDICT about the path, which is what earns the
    // disabled Create below (#765: only a verdict may disable it).
    validateDirectoryMock.mockResolvedValue({
      error: Object.assign(new Error('Folder not found'), { status: 404 }),
    });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/definitely/not/a/real/dir-audit' },
    });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Folder not found');
    expect(alert.id).toBe('new-project-directory-message');
    expect(createProjectMock).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: 'Create project',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
  });

  test('re-enables Create once the refused directory is edited', async () => {
    validateDirectoryMock.mockResolvedValue({
      error: Object.assign(new Error('Folder not found'), { status: 404 }),
    });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/definitely/not/a/real/dir-audit' },
    });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await screen.findByRole('alert');

    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/tmp/real-enough' },
    });

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(
      (
        screen.getByRole('button', {
          name: 'Create project',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  test('says so when the directory check answers with neither data nor an error', async () => {
    validateDirectoryMock.mockResolvedValue({ error: null });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/tmp/unanswered' },
    });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Station could not check this folder. Try again.',
    );
    expect(createProjectMock).not.toHaveBeenCalled();
    // "Try again." must be actionable: no verdict was established about the
    // path, so Create stays enabled for the retry (#765 F7-class).
    expect(
      (
        screen.getByRole('button', {
          name: 'Create project',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  /**
   * #765 residue (F7-class, observed in two independent audit passes): on a
   * loaded host the directory pre-check can fail WITHOUT a verdict (dead
   * backend, 5xx, network refusal). That refusal used to disable Create with
   * copy reading "Try again." — pointer clicks silently dead against a
   * message whose remedy the disabled button made impossible, while a later
   * attempt (check recovered) worked. A verdict-less failure must leave
   * Create enabled and a re-click must genuinely retry.
   */
  test('keeps Create clickable through a verdict-less directory-check failure, and the retry creates', async () => {
    validateDirectoryMock.mockResolvedValueOnce({
      error: new TypeError('Failed to fetch'),
    });
    validateDirectoryMock.mockResolvedValue({
      error: null,
      data: { entries: [] },
    });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/tmp/audit-loaded-host' },
    });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Could not reach Station. Check the connection, then try again.',
    );
    expect(createProjectMock).not.toHaveBeenCalled();
    // No verdict about the path: the input must not claim invalidity and the
    // retry control must stay live.
    expect(
      screen.getByLabelText('Project folder').getAttribute('aria-invalid'),
    ).toBeNull();
    const create = screen.getByRole('button', {
      name: 'Create project',
    }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);

    fireEvent.click(create);
    await waitFor(() => expect(createProjectMock).toHaveBeenCalled());
  });

  test('a 5xx from the browse route is not a verdict about the path and keeps Create enabled', async () => {
    validateDirectoryMock.mockResolvedValue({
      error: Object.assign(new Error('Folder could not be read.'), {
        status: 503,
      }),
    });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/tmp/audit-busy' },
    });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await screen.findByRole('alert');
    expect(createProjectMock).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole('button', {
          name: 'Create project',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  /**
   * SHELL-01: the 6-8s window where Create looked ignored is what invited the
   * double submit. The directory check is the first await on the submit path,
   * so pending state must already be showing while it runs.
   */
  test('shows pending state on Create while the directory check is in flight', async () => {
    let release: (value: { error: null; data: unknown }) => void = () => {};
    validateDirectoryMock.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/tmp/slow' },
    });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Audit Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    // The label stays "Create project" while it waits; it shows as busy.
    const pending = (await waitFor(() => {
      const button = screen.getByRole('button', {
        name: 'Create project',
      }) as HTMLButtonElement;
      expect(button.getAttribute('aria-busy')).toBe('true');
      return button;
    })) as HTMLButtonElement;
    expect(pending.disabled).toBe(true);

    await act(async () => {
      release({ error: null, data: { entries: [] } });
    });
    await waitFor(() => expect(createProjectMock).toHaveBeenCalled());
  });

  test('shows pending state on Create while the creation request is in flight', () => {
    createProjectMutationState.isPending = true;
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    const pending = screen.getByRole('button', {
      name: 'Create project',
    }) as HTMLButtonElement;
    expect(pending.getAttribute('aria-busy')).toBe('true');
    expect(pending.disabled).toBe(true);
  });
});

describe('NewProjectModal: one question, three sources', () => {
  const READY_COMMIT = 'a'.repeat(40);

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetPlatformProfile();
    createProjectMock.mockReset();
    createProjectMock.mockResolvedValue({ slug: 'my-project' });
    applyProjectLayoutMock.mockReset();
    validateDirectoryMock.mockReset();
    validateDirectoryMock.mockResolvedValue({
      error: null,
      data: { entries: [] },
    });
    setProjectMock.mockReset();
    setLayoutMock.mockReset();
    navigateMock.mockReset();
    onCloseMock.mockReset();
    reposQueryState.data = { workspace: '', workspaceIsRepo: false, repos: [] };
    reposQueryState.isFetching = false;
    reposQueryState.isError = false;
    iconCandidatesState.data = [];
    availableLayoutsQueryMock.mockReset();
    availableLayoutsState.data = [codingLayout, reviewLayout];
    projectsQueryState.data = [];
    projectsQueryState.isSuccess = true;
    projectsRefetchMock.mockReset();
    projectsRefetchMock.mockImplementation(async () => ({
      data: projectsQueryState.data,
    }));
    createProjectMutationState.isPending = false;
  });

  /** The Station's answers to clone requests, in the order they are made. */
  function stationClones(
    ...outcomes: Array<
      | { kind: 'ready'; checkout: string }
      | { kind: 'failed'; cause?: 'git-missing' | 'github-sign-in' }
      | { kind: 'refused'; reason: string }
    >
  ) {
    let attempt = 0;
    repositoryFixture.mutate.mockImplementation(
      async (
        _url: string,
        _method: string,
        _options: unknown,
        body: { requestId: string; sourceUrl: string },
      ) => {
        const outcome = outcomes[Math.min(attempt, outcomes.length - 1)];
        attempt += 1;
        if (outcome?.kind === 'refused')
          return new Response(
            JSON.stringify({
              success: false,
              error: outcome.reason,
              details: { formErrors: [outcome.reason], fieldErrors: {} },
            }),
            { status: 400 },
          );
        const record =
          outcome?.kind === 'ready'
            ? {
                request: body,
                phase: 'ready',
                checkoutPath: outcome.checkout,
                workingDirectory: outcome.checkout,
                resolvedCommit: READY_COMMIT,
              }
            : {
                request: body,
                phase: 'failed',
                error:
                  "Git couldn't copy this repository. Check the address, this computer's access to it, and the branch or tag, then try again.",
                ...(outcome?.kind === 'failed' && outcome.cause
                  ? { cause: outcome.cause }
                  : {}),
              };
        repositoryFixture.records.set(body.requestId, record);
        return new Response(JSON.stringify({ success: true, data: record }));
      },
    );
  }

  function typeCloneUrl(url: string) {
    fireEvent.change(screen.getByLabelText('Address of the repository'), {
      target: { value: url },
    });
  }

  function createProjectButton() {
    return screen.getByRole('button', { name: 'Create project' });
  }

  test('asks where the work lives with three equal sources and no starter layout', () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    expect(
      screen
        .getAllByRole('radio')
        .map((radio) => radio.parentElement?.textContent),
    ).toEqual([
      'Start emptyA new, empty folder on Kontour Station',
      'A folderA folder already on Kontour Station',
      'Clone from GitGitHub, GitLab or any Git URL',
    ]);
    expect(screen.getByRole('radio', { name: /^Start empty/ })).toHaveProperty(
      'checked',
      true,
    );
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(
      screen.getByText(
        'Pick an icon from the badge. You can rename the project any time.',
      ),
    ).toBeTruthy();
    // No layout is chosen at creation, so there is nothing to browse.
    expect(screen.queryByText(/Starter layout/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Browse all' })).toBeNull();
    expect(availableLayoutsQueryMock).not.toHaveBeenCalled();
    expect(
      screen.getByText('Opens ready to chat, with a Tasks board'),
    ).toBeTruthy();
    // An empty required field with a sample value in it reads as a value.
    expect(
      screen.getByLabelText('Name').getAttribute('placeholder'),
    ).toBeNull();
    // More options holds the description and where the project runs, and the
    // old "Default environment" is the Home page's "Runs on".
    fireEvent.click(screen.getByText('More options', { exact: false }));
    expect(screen.getByLabelText(/^Description/)).toBeTruthy();
    expect(screen.getByLabelText('Runs on')).toBeTruthy();
    expect(screen.queryByText('Default environment')).toBeNull();
  });

  test('Create is labelled Create project and a project started empty applies no layout', async () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Docs Site' },
    });

    fireEvent.click(createProjectButton());

    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
      name: 'Docs Site',
      slug: 'docs-site',
    });
    expect(
      createProjectMock.mock.calls[0]?.[0].workingDirectory,
    ).toBeUndefined();
    await waitFor(() =>
      expect(setProjectMock).toHaveBeenCalledWith('my-project'),
    );
    expect(applyProjectLayoutMock).not.toHaveBeenCalled();
    expect(setLayoutMock).not.toHaveBeenCalled();
  });

  test('a folder fills the name and says what was found in it', async () => {
    reposQueryState.data = {
      workspace: '/code/marketing-site',
      workspaceIsRepo: true,
      repos: [
        {
          root: '/code/marketing-site',
          name: 'marketing-site',
          relativePath: '.',
          branch: 'main',
        },
      ],
      workspaceStatus: { branch: 'main', uncommittedChanges: 3 },
    } as never;
    render(<NewProjectModal isOpen onClose={onCloseMock} />);

    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/marketing-site' },
    });

    await waitFor(() =>
      expect(
        screen.getByText('Git repository', { exact: false }).textContent,
      ).toBe('Git repository · branch main · 3 uncommitted changes'),
    );
    // The name follows the folder one render after the line does.
    await waitFor(() =>
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
        'Marketing Site',
      ),
    );
    expect(
      screen.getByText('Taken from the folder name until you edit it.'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Station works in this folder. No files are moved or copied.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Recommended/)).toBeNull();
    expect(availableLayoutsQueryMock).not.toHaveBeenCalled();

    fireEvent.click(createProjectButton());
    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
      name: 'Marketing Site',
      workingDirectory: '/code/marketing-site',
    });
    expect(applyProjectLayoutMock).not.toHaveBeenCalled();
  });

  test.each([
    [0, 'Git repository · branch main · no uncommitted changes'],
    [1, 'Git repository · branch main · 1 uncommitted change'],
  ])('a folder with %i uncommitted changes reads "%s"', async (count, line) => {
    reposQueryState.data = {
      workspace: '/code/site',
      workspaceIsRepo: true,
      repos: [],
      workspaceStatus: { branch: 'main', uncommittedChanges: count },
    } as never;
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/site' },
    });
    await waitFor(() =>
      expect(
        screen.getByText('Git repository', { exact: false }).textContent,
      ).toBe(line),
    );
  });

  test('the real folder input is described by whichever one message is showing', async () => {
    // The default double for the field drops aria-describedby, so this mounts
    // the real one and reads the attribute where assistive technology does.
    savedCreationFixture.realPath = true;
    reposQueryState.data = {
      workspace: '/code/site',
      workspaceIsRepo: true,
      repos: [],
      workspaceStatus: { branch: 'main', uncommittedChanges: 3 },
    } as never;
    const view = render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    const input = screen.getByPlaceholderText('~/code/my-project');
    fireEvent.change(input, { target: { value: '/code/site' } });

    // What the server found describes it.
    const status = await screen.findByText(/Git repository/);
    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(
      document.getElementById(describedBy as string)?.contains(status),
    ).toBe(true);
    expect(
      document.getElementById(describedBy as string)?.textContent,
    ).toContain('Git repository');

    // A refusal takes the slot and the description: only one message shows.
    reposQueryState.data = {
      workspace: '/code/nope',
      workspaceIsRepo: false,
      repos: [],
      answered: false,
      folderMissing: true,
    };
    view.rerender(<NewProjectModal isOpen onClose={onCloseMock} />);
    fireEvent.change(input, { target: { value: '/code/nope' } });
    fireEvent.blur(input);
    const alert = await screen.findByRole('alert');
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    expect(alert.textContent).toBe(
      "That folder doesn't exist on Kontour Station",
    );
    expect(statusSays()).toBe('');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  test('a folder that is not a repository says so, and says when it holds some', async () => {
    reposQueryState.data = {
      workspace: '/code/notes',
      workspaceIsRepo: false,
      repos: [],
    };
    const detected = () => screen.getByText(/Not a Git repository/);
    const view = render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/notes' },
    });
    await waitFor(() =>
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
        'Notes',
      ),
    );
    expect(detected().textContent).toBe('Not a Git repository');
    // What the server found belongs to the folder field: it sits in that
    // field's own block, in the slot an error would take, not with Name.
    const folderField = screen
      .getByLabelText('Project folder')
      .closest('.editor-field');
    expect(folderField?.contains(detected())).toBe(true);
    expect(folderField?.contains(screen.getByLabelText('Name'))).toBe(false);
    expect(screen.queryByText(/Git repository ·/)).toBeNull();

    reposQueryState.data = {
      workspace: '/code/work',
      workspaceIsRepo: false,
      repos: [
        { root: '/code/work/a', name: 'a', relativePath: 'a', branch: 'main' },
      ],
    };
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/work' },
    });
    view.rerender(<NewProjectModal isOpen onClose={onCloseMock} />);
    await waitFor(() =>
      expect(detected().textContent).toBe(
        'Not a Git repository · has Git repositories inside',
      ),
    );
  });

  test('a path that does not exist is a field error and leaves the name empty', async () => {
    reposQueryState.data = {
      workspace: '/code/nope',
      workspaceIsRepo: false,
      repos: [],
      answered: false,
      folderMissing: true,
    };
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/nope' },
    });
    fireEvent.blur(screen.getByLabelText('Project folder'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      "That folder doesn't exist on Kontour Station",
    );
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');
    expect(createProjectButton()).toHaveProperty('disabled', true);
  });

  test('a folder still being typed is not reported missing until the field loses focus', async () => {
    // `/code/marketing-si` is a prefix of a folder that exists; the server,
    // asked about the prefix, says it is not there.
    reposQueryState.data = {
      workspace: '/code/marketing-si',
      workspaceIsRepo: false,
      repos: [],
      answered: false,
      folderMissing: true,
    };
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    const field = screen.getByLabelText('Project folder');
    field.focus();
    fireEvent.change(field, { target: { value: '/code/marketing-si' } });
    // Well past the detection pause: the answer is in, and still unsaid.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/doesn't exist/)).toBeNull();
    expect(field.getAttribute('aria-invalid')).toBeNull();
    // Create is blocked all the while: the form owns that, not the message.
    expect(createProjectButton()).toHaveProperty('disabled', true);

    // Typing on keeps it quiet; leaving the field says it.
    fireEvent.change(field, { target: { value: '/code/marketing-sit' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(field);
    expect((await screen.findByRole('alert')).textContent).toBe(
      "That folder doesn't exist on Kontour Station",
    );
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(createProjectButton()).toHaveProperty('disabled', true);

    // Back in the field and typing again, it goes quiet again.
    fireEvent.change(field, { target: { value: '/code/marketing-site' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a path that does not exist blocks Create even with a name typed by hand', async () => {
    reposQueryState.data = {
      workspace: '/code/nope',
      workspaceIsRepo: false,
      repos: [],
      answered: false,
      folderMissing: true,
    };
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/nope' },
    });
    fireEvent.blur(screen.getByLabelText('Project folder'));
    await screen.findByText("That folder doesn't exist on Kontour Station");
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'My Own Name' },
    });

    expect(createProjectButton()).toHaveProperty('disabled', true);
    // And submitting the form some other way (Enter in a field) does nothing.
    fireEvent.submit(createProjectButton().closest('form') as HTMLFormElement);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(createProjectMock).not.toHaveBeenCalled();
  });

  test('a repository root git could not read is not called a repository, and does not stop naming', async () => {
    // The server saw a .git entry but git gave no branch or count.
    reposQueryState.data = {
      workspace: '/code/odd',
      workspaceIsRepo: true,
      repos: [
        { root: '/code/odd', name: 'odd', relativePath: '.', branch: '' },
      ],
    };
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/odd' },
    });
    await waitFor(() =>
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
        'Odd',
      ),
    );
    expect(screen.queryByText(/Git repository/)).toBeNull();
    expect(statusSays()).toBe('');
  });

  test('a half-typed folder does not name the project until the server has answered', async () => {
    reposQueryState.data = undefined;
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/marketing-si' },
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');
  });

  test('A folder keeps its typed path when the source is changed and changed back', () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/delivery-notes' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /^Start empty/ }));
    expect(screen.queryByLabelText('Project folder')).toBeNull();
    chooseFolder();
    expect(screen.getByLabelText('Project folder')).toHaveProperty(
      'value',
      '/code/delivery-notes',
    );
  });

  test('Start empty submits no folder even after A folder was filled in', async () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/delivery-notes' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /^Start empty/ }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Plain' },
    });
    fireEvent.click(createProjectButton());
    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    expect(
      createProjectMock.mock.calls[0]?.[0].workingDirectory,
    ).toBeUndefined();
  });

  describe('where the folder goes', () => {
    /** A Station where `taken` is there already. */
    const folders = (...taken: string[]) => {
      placeFixture.answer = (search) => {
        const parent = search.get('parent') || '~/Station';
        const usual = parent === '~/Station' ? {} : { usual: '~/Station' };
        const name =
          search.get('name')?.toLowerCase().replaceAll(' ', '-') ?? 'project';
        return parent === '~/gone'
          ? {
              parent,
              folder: `${parent}/${name}`,
              problem: 'missing-parent',
              ...usual,
            }
          : taken.includes(name)
            ? { parent, folder: `${parent}/${name}-2`, taken: name, ...usual }
            : { parent, folder: `${parent}/${name}`, ...usual };
      };
    };
    const line = () =>
      document.querySelector('.new-project-modal__place')?.textContent;
    const name = (value: string) =>
      fireEvent.change(screen.getByLabelText('Name'), { target: { value } });

    test('follows the name while it is typed, without waiting for the end', async () => {
      folders();
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      name('Harbor');
      await waitFor(() => expect(line()).toContain('~/Station/harbor'));
      // Sixteen keys, 50 ms apart: the line waits 200 ms, and typing never
      // stops for that long.
      const seen = new Set<string | undefined>();
      for (let keys = 1; keys <= 16; keys += 1) {
        name(`Harbor${'s'.repeat(keys)}`);
        await act(() => new Promise((next) => setTimeout(next, 50)));
        seen.add(line());
      }
      expect(seen.size).toBeGreaterThan(1);
    });

    test('says one thing when both the name and the folder are taken', async () => {
      projectsQueryState.data = [{ slug: 'harbor-map', name: 'Harbor-Map' }];
      folders('harbor-map');
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      name('Harbor map');
      await waitFor(() =>
        // No folder is promised for a name that can't be used.
        expect(line()).toBe('Goes to ~/StationChange'),
      );
      expect(
        screen
          .getAllByText(/You already have a Project/)
          .map((said) => said.textContent),
        // Another spelling than what was typed, so it is worth saying.
      ).toEqual(['You already have a Project called Harbor-Map.']);
    });

    test('has a way back to Station’s own folder after Change', async () => {
      folders();
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      name('Harbor map');
      fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
      expect(screen.queryByRole('button', { name: /^Use/ })).toBeNull();
      fireEvent.change(screen.getAllByLabelText(/folder/i).at(-1)!, {
        target: { value: '~/work' },
      });
      fireEvent.click(
        await screen.findByRole('button', { name: 'Use ~/Station' }),
      );
      await waitFor(() =>
        expect(line()).toBe('Goes to ~/Station/harbor-mapChange'),
      );
    });

    test('keeps one order for every source', () => {
      folders();
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      for (const source of [/^Start empty/, /^A folder/, /^Clone from Git/]) {
        const card = screen.getByRole('radio', { name: source });
        fireEvent.click(card);
        expect(
          card.compareDocumentPosition(screen.getByLabelText('Name')) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
    });

    test('is said under the name, follows it, and is where the Project is made', async () => {
      folders();
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      name('Harbor map');
      await waitFor(() =>
        expect(line()).toBe('Goes to ~/Station/harbor-mapChange'),
      );
      fireEvent.click(createProjectButton());
      await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
      expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
        name: 'Harbor map',
        parentDirectory: '~/Station',
      });
      expect(
        createProjectMock.mock.calls[0]?.[0].workingDirectory,
      ).toBeUndefined();
    });

    test.each(['Start empty', 'Clone from Git'])(
      'Create before the Station said where waits for that, and goes there: %s',
      async (source) => {
        const answer = deferred<{ parent: string; folder: string }>();
        placeFixture.answer = () => answer.promise;
        stationClones({ kind: 'ready', checkout: '/home/me/work/harbor-map' });
        render(<NewProjectModal isOpen onClose={onCloseMock} />);
        if (source === 'Clone from Git') {
          chooseClone();
          typeCloneUrl('https://git.example.com/acme/notes-api.git');
        }
        name('Harbor map');
        fireEvent.click(createProjectButton());
        await act(() => new Promise((next) => setTimeout(next, 50)));
        expect(repositoryFixture.mutate).not.toHaveBeenCalled();
        expect(createProjectMock).not.toHaveBeenCalled();
        await act(async () =>
          answer.resolve({ parent: '~/work', folder: '~/work/harbor-map' }),
        );
        await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
        expect(
          source === 'Clone from Git'
            ? repositoryFixture.mutate.mock.calls[0]?.[3]
            : createProjectMock.mock.calls[0]?.[0],
        ).toMatchObject({
          parentDirectory: '~/work',
          ...(source === 'Clone from Git'
            ? { projectName: 'Harbor map' }
            : { name: 'Harbor map' }),
        });
      },
    );

    test.each(['never comes', 'fails', 'is 429', 'is 408'])(
      'Create says so when the answer about where %s, keeps what was typed, and works later',
      async (what) => {
        const answer = deferred<{ parent: string; folder: string }>();
        placeFixture.answer = () => {
          if (what === 'fails') throw new TypeError('Failed to fetch');
          if (what.startsWith('is '))
            return Response.json(
              { success: false, error: 'Not now' },
              { status: Number(what.slice(3)) },
            );
          return answer.promise;
        };
        stationClones({ kind: 'ready', checkout: '/home/me/work/harbor-map' });
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          render(<NewProjectModal isOpen onClose={onCloseMock} />);
          chooseClone();
          typeCloneUrl('https://git.example.com/acme/notes-api.git');
          name('Harbor map');
          fireEvent.click(createProjectButton());
          await act(() => vi.advanceTimersByTimeAsync(5_000));
          expect(screen.getByRole('alert').textContent).toBe(
            "Station didn't answer. Try again.",
          );
          const field = screen.getByLabelText('Name') as HTMLInputElement;
          expect(field.value).toBe('Harbor map');
          expect(field.matches(':disabled')).toBe(false);
          expect(
            (
              screen.getByLabelText(
                'Address of the repository',
              ) as HTMLInputElement
            ).value,
          ).toBe('https://git.example.com/acme/notes-api.git');
          // Never without the place: that clone would lie somewhere else.
          expect(repositoryFixture.mutate).not.toHaveBeenCalled();

          placeFixture.answer = () => ({
            parent: '~/work',
            folder: '~/work/harbor-map',
          });
          answer.resolve({ parent: '~/work', folder: '~/work/harbor-map' });
          await act(() => vi.advanceTimersByTimeAsync(2_500));
          expect(screen.queryByRole('alert')).toBeNull();
          fireEvent.click(createProjectButton());
          await waitFor(() =>
            expect(repositoryFixture.mutate).toHaveBeenCalled(),
          );
        } finally {
          vi.useRealTimers();
        }
        expect(repositoryFixture.mutate.mock.calls[0]?.[3]).toMatchObject({
          projectName: 'Harbor map',
          parentDirectory: '~/work',
        });
      },
    );

    test('Create right after another place was typed goes there', async () => {
      folders();
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      name('Harbor map');
      fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
      fireEvent.change(screen.getAllByLabelText(/folder/i).at(-1)!, {
        target: { value: '~/work' },
      });
      fireEvent.click(createProjectButton());
      await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
      expect(createProjectMock.mock.calls[0]?.[0].parentDirectory).toBe(
        '~/work',
      );
    });

    test('a clone goes to the same place, called like the Project', async () => {
      folders();
      stationClones({ kind: 'ready', checkout: '/home/me/Station/notes-api' });
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      chooseClone();
      typeCloneUrl('https://git.example.com/acme/notes-api.git');
      await waitFor(() =>
        expect(line()).toBe('Goes to ~/Station/notes-apiChange'),
      );
      fireEvent.click(createProjectButton());
      await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
      expect(repositoryFixture.mutate.mock.calls[0]?.[3]).toMatchObject({
        projectName: 'Notes API',
        parentDirectory: '~/Station',
      });
      // The clone made the folder; the Project is made in it.
      expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
        workingDirectory: '/home/me/Station/notes-api',
      });
      expect(createProjectMock.mock.calls[0]?.[0]).not.toHaveProperty(
        'parentDirectory',
      );
    });

    test('a taken name gets the next one, and the folder that has it can be used instead of a clone', async () => {
      folders('notes-api');
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      chooseClone();
      typeCloneUrl('https://git.example.com/acme/notes-api.git');
      await waitFor(() =>
        expect(line()).toBe(
          'Goes to ~/Station/notes-api-2notes-api is taken.Use it insteadChange',
        ),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Use it instead' }));
      expect(
        (screen.getByRole('radio', { name: /^A folder/ }) as HTMLInputElement)
          .checked,
      ).toBe(true);
      expect(
        (screen.getByLabelText('Project folder') as HTMLInputElement).value,
      ).toBe('~/Station/notes-api');
      expect(line()).toBeUndefined();
      expect(repositoryFixture.mutate).not.toHaveBeenCalled();
    });

    test('can be changed; a folder that isn’t there is said, and nothing is made in it', async () => {
      folders();
      savedCreationFixture.realPath = false;
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      name('Harbor map');
      fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
      const field = screen.getByLabelText('Project folder');
      expect((field as HTMLInputElement).value).toBe('~/Station');
      fireEvent.change(field, { target: { value: '~/gone' } });
      // With the way back to Station's own folder.
      await waitFor(() =>
        expect(line()).toBe('That folder isn’t there.Use ~/Station'),
      );
      expect((createProjectButton() as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(field, { target: { value: '~/work' } });
      await waitFor(() =>
        expect(line()).toBe('Goes to ~/work/harbor-mapUse ~/Station'),
      );
      fireEvent.click(createProjectButton());
      await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
      expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
        parentDirectory: '~/work',
      });
    });
  });

  test('says before creating that chats of other tools are copied, and sends a no', async () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    const copyChats = () =>
      screen.queryByRole('switch', { name: 'Copy chats from other tools' });
    // Start empty has no folder with chats in it.
    expect(copyChats()).toBeNull();

    chooseFolder();
    expect(copyChats()?.getAttribute('aria-checked')).toBe('true');
    expect(
      screen.getByText(
        'Station copies the full text of the chats you have in this folder with Claude Code, Codex and other tools.',
      ),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/quiet' },
    });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Quiet' },
    });
    fireEvent.click(copyChats()!);
    expect(copyChats()?.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(createProjectButton());
    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
      workingDirectory: '/code/quiet',
      copyEngineChats: false,
    });
  });

  test('left on, nothing about it is sent', async () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseFolder();
    fireEvent.change(screen.getByLabelText('Project folder'), {
      target: { value: '/code/open' },
    });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Open' },
    });
    fireEvent.click(createProjectButton());
    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    expect(createProjectMock.mock.calls[0]?.[0]).not.toHaveProperty(
      'copyEngineChats',
    );
  });

  test('a no survives a clone that was interrupted', async () => {
    const pending = holdClone();
    const first = render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(
      screen.getByRole('switch', { name: 'Copy chats from other tools' }),
    );
    fireEvent.click(createProjectButton());
    await screen.findByRole('dialog', { name: 'Creating Notes API' });
    const [id, record] = [...repositoryFixture.records][0]!;
    first.unmount();
    sessionStorage.clear();
    repositoryFixture.records.set(id, {
      ...(record as object),
      phase: 'failed',
      interrupted: true,
    });
    pending.resolve(Response.json({ success: false }, { status: 503 }));
    repositoryFixture.mutate.mockImplementationOnce(async () =>
      Response.json({
        success: true,
        data: {
          ...(record as object),
          phase: 'ready',
          checkoutPath: '/fixture/checkout-2',
        },
      }),
    );
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    await screen.findByRole('dialog', { name: 'Finish setting up Notes API' });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Finish setup' }),
    );
    await waitFor(() =>
      expect(createProjectMock).toHaveBeenCalledWith(
        expect.objectContaining({
          workingDirectory: '/fixture/checkout-2',
          copyEngineChats: false,
        }),
      ),
    );
  });

  test('Clone from Git offers GitHub, GitLab and URL, and never says provider', () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();

    const group = screen.getByRole('group', {
      name: 'Where is the repository?',
    });
    expect(
      within(group)
        .getAllByRole('button')
        .map((button) => button.textContent?.trim()),
    ).toEqual(['GitHub', 'GitLab', 'URL']);
    expect(screen.queryByText(/Choose a repository source/)).toBeNull();
    expect(screen.queryByText(/provider/i)).toBeNull();
    fireEvent.click(screen.getByText('More options', { exact: false }));
    expect(screen.getByLabelText(/^Branch or tag/)).toBeTruthy();
    expect(screen.getByLabelText(/^Subfolder/)).toBeTruthy();
  });

  test('a malformed Git URL is caught on the form before any request', async () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('github.com owner repo');

    fireEvent.click(createProjectButton());

    expect((await screen.findByRole('alert')).textContent).toBe(
      "That doesn't look like a Git URL",
    );
    expect(
      screen
        .getByLabelText('Address of the repository')
        .getAttribute('aria-invalid'),
    ).toBe('true');
    expect(repositoryFixture.mutate).not.toHaveBeenCalled();
    expect(createProjectMock).not.toHaveBeenCalled();

    // Editing the address withdraws the complaint.
    typeCloneUrl('https://github.com/acme/site.git');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test.each([
    'https://github.com/acme/notes-api.git',
    'ssh://git@git.example.com/acme/notes-api.git',
    'git@github.com:acme/notes-api.git',
    '/srv/mirrors/notes-api.git',
  ])('a well-formed address (%s) reaches the Station', async (url) => {
    stationClones({ kind: 'ready', checkout: '/work/notes-api' });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl(url);

    fireEvent.click(createProjectButton());

    await waitFor(() =>
      expect(repositoryFixture.mutate).toHaveBeenCalledTimes(1),
    );
    expect(repositoryFixture.mutate.mock.calls[0]?.[3]).toMatchObject({
      sourceUrl: url,
    });
  });

  test.each([
    'https://github.com',
    'https://user:secret@github.com/acme/site.git',
    'ftp://example.com/acme/site.git',
    'just words',
    'github.com/acme/site',
  ])('"%s" is not a Git URL', async (url) => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl(url);

    fireEvent.click(createProjectButton());

    expect((await screen.findByRole('alert')).textContent).toBe(
      "That doesn't look like a Git URL",
    );
    expect(repositoryFixture.mutate).not.toHaveBeenCalled();
  });

  test('a new Project stays in its form until it is made, and is never called unconfirmed', async () => {
    savedCreationFixture.enabled = true;
    const made = deferred<{ id: string; slug: string }>();
    createProjectMock.mockReturnValueOnce(made.promise);
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Tide' },
    });
    fireEvent.click(createProjectButton());
    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('heading', { name: 'New project' })).toBeTruthy();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
      'Tide',
    );
    expect(document.body.textContent).not.toMatch(/Finish set|couldn't/);
    await act(async () => made.resolve({ id: 'made', slug: 'tide' }));
    await waitFor(() => expect(setProjectMock).toHaveBeenCalledWith('tide'));
  });

  describe('one press on Create, from a repository', () => {
    const startClone = () => {
      folderCheckFixture.real = true;
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      chooseClone();
      typeCloneUrl('https://git.example.com/acme/notes-api.git');
      const create = createProjectButton();
      fireEvent.click(create);
      return create;
    };

    test('makes the Project in the clone', async () => {
      stationClones({ kind: 'ready', checkout: '/work/notes-api' });
      startClone();
      await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
      expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
        name: 'Notes API',
        workingDirectory: '/work/notes-api',
      });
      await waitFor(() =>
        expect(setProjectMock).toHaveBeenCalledWith('my-project'),
      );
      expect(repositoryFixture.mutate).toHaveBeenCalledTimes(1);
    });

    test('never looks unfinished while the Project is being made', async () => {
      savedCreationFixture.enabled = true;
      stationClones({ kind: 'ready', checkout: '/work/notes-api' });
      const made = deferred<{ id: string; slug: string }>();
      createProjectMock.mockReturnValueOnce(made.promise);
      startClone();
      await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
      expect(
        screen.getByRole('heading', { name: 'Creating Notes API' }),
      ).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/Finish set|couldn't/);
      await act(async () => made.resolve({ id: 'made', slug: 'notes-api' }));
      await waitFor(() =>
        expect(setProjectMock).toHaveBeenCalledWith('notes-api'),
      );
    });

    test('makes it once when the clone takes long and the button is pressed again', async () => {
      stationClones({ kind: 'ready', checkout: '/work/notes-api' });
      const clone = repositoryFixture.mutate.getMockImplementation()!;
      const arrived = deferred<void>();
      repositoryFixture.mutate.mockImplementation(async (...args) => {
        await arrived.promise;
        return clone(...args);
      });
      const create = startClone();
      fireEvent.click(create);
      expect(
        await screen.findByRole('heading', { name: 'Creating Notes API' }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Create project' }),
      ).toBeNull();
      expect(createProjectMock).not.toHaveBeenCalled();
      await act(async () => arrived.resolve());
      await waitFor(() => expect(setProjectMock).toHaveBeenCalled());
      expect(repositoryFixture.mutate).toHaveBeenCalledTimes(1);
      expect(createProjectMock).toHaveBeenCalledTimes(1);
    });

    test('says at the button why the Project was not made, and the next press uses the same clone', async () => {
      stationClones({ kind: 'ready', checkout: '/work/notes-api' });
      createProjectMock.mockRejectedValueOnce(
        new StationUiError('There is no room left on this computer.'),
      );
      startClone();
      const why = await screen.findByText(
        'There is no room left on this computer.',
      );
      // Not in the part that scrolls away from the button.
      expect(why.closest('.new-project-modal__draft-scroll')).toBeNull();
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
        'Notes API',
      );
      fireEvent.click(createProjectButton());
      await waitFor(() => expect(setProjectMock).toHaveBeenCalled());
      expect(repositoryFixture.mutate).toHaveBeenCalledTimes(1);
      const [first, second] = createProjectMock.mock.calls.map(
        ([request]) => request.repositoryAcquisitionId,
      );
      expect(first).toBeTruthy();
      expect(second).toBe(first);
    });
  });

  test('one Create clones the repository and then makes the project in the clone', async () => {
    stationClones({ kind: 'ready', checkout: '/work/notes-api' });
    // What the folder field's check answers here: it was asked about the
    // folder from before the clone, and that question was dropped.
    validateDirectoryMock.mockResolvedValue({ error: null });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
      'Notes API',
    );
    expect(
      screen.getByText('Taken from the repository name until you edit it.'),
    ).toBeTruthy();

    fireEvent.click(createProjectButton());

    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    const startedClone = repositoryFixture.mutate.mock.calls[0]?.[3] as
      | { requestId: string }
      | undefined;
    const requestId = startedClone?.requestId;
    expect(requestId).toBeTruthy();
    expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
      name: 'Notes API',
      workingDirectory: '/work/notes-api',
      repositoryAcquisitionId: requestId,
    });
    await waitFor(() => expect(setProjectMock).toHaveBeenCalled());
    // The person never meets an operation id or a "use this checkout" step.
    expect(screen.queryByText(/Operation/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Use this copy/ })).toBeNull();
  });

  test('a failed clone stays on the form beside the URL and creates nothing', async () => {
    stationClones({ kind: 'failed' });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');

    fireEvent.click(createProjectButton());

    await screen.findByText("Station couldn't clone this repository.");
    // What can be wrong, in order: the address, or this Station's access to it.
    expect(
      screen.getByText(
        "Check the address, and that Kontour Station's computer can open it.",
      ),
    ).toBeTruthy();
    // The record does not say why, so the form does not guess: not that the
    // repository is missing, and not that a sign-in is at fault.
    expect(screen.queryByText(/doesn't exist/)).toBeNull();
    expect(screen.queryByText(/sign-in/)).toBeNull();
    // The form is still the form: the URL is where it was, with the reason
    // attached to it, not replaced by an operation.
    expect(screen.getByLabelText('Address of the repository')).toHaveProperty(
      'value',
      'https://git.example.com/acme/notes-api.git',
    );
    expect(
      screen
        .getByLabelText('Address of the repository')
        .getAttribute('aria-invalid'),
    ).toBe('true');
    expect(screen.getByText('Nothing was created.')).toBeTruthy();
    // One way to try again: the footer's.
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(
      1,
    );
    expect(screen.queryByRole('button', { name: 'Create project' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Use a folder instead' }),
    ).toBeTruthy();
    expect(createProjectMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/Operation:/)).toBeNull();
    expect(screen.queryByText(/See how it went/)).toBeNull();

    // The operation id is there for whoever reports the problem.
    fireEvent.click(screen.getByText('Details'));
    expect(screen.getByText(/^Operation /)).toBeTruthy();
  });

  test('without Git on the Station computer it says so before a clone is tried, and asks again by itself', async () => {
    gitFixture.state = 'not_installed';
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const view = render(<NewProjectModal isOpen onClose={onCloseMock} />);
      chooseClone();
      expect(
        screen.getByText("Git isn't installed on Kontour Station."),
      ).toBeTruthy();
      expect(
        screen.getByText('Install it, or use a folder instead.'),
      ).toBeTruthy();
      // Nothing to fill in that could only fail, and no Create for it.
      expect(screen.queryByLabelText('Address of the repository')).toBeNull();
      expect(createProjectButton()).toHaveProperty('disabled', true);
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(gitFixture.refetch).toHaveBeenCalled();
      // Installed meanwhile: the form is back without a press.
      gitFixture.state = 'ready';
      view.rerender(<NewProjectModal isOpen onClose={onCloseMock} />);
      expect(screen.getByLabelText('Address of the repository')).toBeTruthy();
      expect(screen.queryByText(/Git isn't installed/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    expect(repositoryFixture.mutate).not.toHaveBeenCalled();
  });

  test('without Git, Use a folder goes on with a folder', () => {
    gitFixture.state = 'not_installed';
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    fireEvent.click(screen.getByRole('button', { name: 'Use a folder' }));
    expect(screen.getByLabelText('Project folder')).toBeTruthy();
    expect(screen.queryByText(/Git isn't installed/)).toBeNull();
  });

  test('a clone that failed for a missing Git does not blame the address', async () => {
    stationClones({ kind: 'failed', cause: 'git-missing' });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    expect(
      await screen.findByText("Git isn't installed on the Station computer."),
    ).toBeTruthy();
    expect(screen.getByText('Nothing was created.')).toBeTruthy();
    expect(
      screen
        .getByLabelText('Address of the repository')
        .getAttribute('aria-invalid'),
    ).not.toBe('true');
  });

  test('a private GitHub repository Git has no sign-in for is one press away from being cloned', async () => {
    stationClones(
      { kind: 'failed', cause: 'github-sign-in' },
      { kind: 'ready', checkout: '/work/menu-board' },
    );
    const clones = repositoryFixture.mutate.getMockImplementation();
    const signIns: string[] = [];
    repositoryFixture.mutate.mockImplementation(
      async (url: string, method: string, ...rest: unknown[]) => {
        if (!url.endsWith('/repository-providers/github/sign-in'))
          return clones?.(url, method, ...rest);
        signIns.push(method);
        // Signed in already; only Git had never been told.
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              signIn: {
                phase: 'completed',
                expiresAt: '2026-12-27T20:00:00.000Z',
              },
              gitKeepsOwnSignIn: false,
            },
          }),
        );
      },
    );
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://github.com/harbour/menu-board.git');
    fireEvent.click(createProjectButton());
    expect(
      await screen.findByText('This repository needs a GitHub sign-in'),
    ).toBeTruthy();
    expect(screen.queryByText(/Check the address/)).toBeNull();
    expect(
      screen
        .getByLabelText('Address of the repository')
        .getAttribute('aria-invalid'),
    ).not.toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to GitHub' }));
    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    expect(signIns).toEqual(['POST']);
    expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
      workingDirectory: '/work/menu-board',
    });
  });

  test('Try again after a failed clone clones again and, on success, makes the project', async () => {
    stationClones(
      { kind: 'failed' },
      { kind: 'ready', checkout: '/work/notes-api' },
    );
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    await screen.findByText("Station couldn't clone this repository.");

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    expect(repositoryFixture.mutate).toHaveBeenCalledTimes(2);
    expect(createProjectMock.mock.calls[0]?.[0]).toMatchObject({
      workingDirectory: '/work/notes-api',
    });
    expect(
      screen.queryByText("Station couldn't clone this repository."),
    ).toBeNull();
  });

  test('a source the Station refuses shows its sentence beside the URL', async () => {
    stationClones({
      kind: 'refused',
      reason:
        'Use an HTTPS or SSH repository URL, or an absolute path to a local mirror.',
    });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    // Well formed to the eye, refused by the Station's own rules.
    typeCloneUrl('https://git.example.com/acme/notes-api.git');

    fireEvent.click(createProjectButton());

    await screen.findByText(
      'Use an HTTPS or SSH repository URL, or an absolute path to a local mirror.',
    );
    expect(
      screen.getByText("Station couldn't clone this repository."),
    ).toBeTruthy();
    expect(createProjectMock).not.toHaveBeenCalled();
    expect(screen.getByText('Nothing was created.')).toBeTruthy();
  });

  test('Use a folder instead moves to the folder source with nothing created', async () => {
    stationClones({ kind: 'failed' });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    await screen.findByText("Station couldn't clone this repository.");

    fireEvent.click(
      screen.getByRole('button', { name: 'Use a folder instead' }),
    );

    expect(screen.getByRole('radio', { name: /^A folder/ })).toHaveProperty(
      'checked',
      true,
    );
    expect(screen.getByLabelText('Project folder')).toBeTruthy();
    expect(
      screen.queryByText("Station couldn't clone this repository."),
    ).toBeNull();
    expect(createProjectButton()).toBeTruthy();
    expect(createProjectMock).not.toHaveBeenCalled();
  });

  test('editing the address after a failure withdraws the failure', async () => {
    stationClones({ kind: 'failed' });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    await screen.findByText("Station couldn't clone this repository.");

    typeCloneUrl('https://git.example.com/acme/notes-api2.git');

    expect(
      screen.queryByText("Station couldn't clone this repository."),
    ).toBeNull();
    expect(screen.queryByText(/Nothing was created/)).toBeNull();
    expect(createProjectButton()).toBeTruthy();
  });

  test('an unanswered clone request is not called nothing-created, and Try again asks after the same operation', async () => {
    repositoryFixture.operationFails = 500;
    repositoryFixture.mutate.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            success: false,
            error: 'Unable to confirm whether repository setup started.',
          }),
          { status: 503 },
        ),
    );
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());

    await screen.findByText("Station couldn't confirm the clone started.");
    expect(screen.queryByText(/Nothing was created/)).toBeNull();
    expect(
      screen.getByText(
        "Station couldn't confirm whether the clone started. Try again to check.",
      ),
    ).toBeTruthy();
    const firstRequest = repositoryFixture.mutate.mock.calls[0]?.[3] as
      | { requestId: string }
      | undefined;
    const firstId = firstRequest?.requestId;
    expect(firstId).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() =>
      expect(repositoryFixture.mutate).toHaveBeenCalledTimes(2),
    );
    // It asks the Station to run the SAME operation again, not to start another.
    expect(String(repositoryFixture.mutate.mock.calls[1]?.[0])).toContain(
      `/${firstId}/retry`,
    );
  });

  test('a clone the Station has no record of is confirmed absent, and Try again starts a fresh one', async () => {
    repositoryFixture.mutate
      .mockImplementationOnce(
        async () =>
          new Response(
            JSON.stringify({
              success: false,
              error: 'Unable to confirm whether repository setup started.',
            }),
            { status: 503 },
          ),
      )
      .mockImplementationOnce(
        async (
          _u: string,
          _m: string,
          _o: unknown,
          body: { requestId: string },
        ) => {
          const record = {
            request: body,
            phase: 'ready',
            checkoutPath: '/work/notes-api',
            workingDirectory: '/work/notes-api',
            resolvedCommit: 'b'.repeat(40),
          };
          repositoryFixture.records.set(body.requestId, record);
          return new Response(JSON.stringify({ success: true, data: record }));
        },
      );
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());

    // The operation question comes back 404: the Station never recorded it.
    await screen.findByText('Station has no record of this clone.');
    expect(screen.getByText('Nothing was created.')).toBeTruthy();
    const firstRequest = repositoryFixture.mutate.mock.calls[0]?.[3] as
      | { requestId: string }
      | undefined;
    const firstId = firstRequest?.requestId;
    expect(firstId).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    const second = repositoryFixture.mutate.mock.calls[1];
    expect(String(second?.[0])).not.toContain('/retry');
    expect(
      (second?.[3] as { requestId: string } | undefined)?.requestId,
    ).not.toBe(firstId);
  });

  test.each([':', 'github.com owner repo'])(
    'a malformed address (%j) says so when the field is left, with no name to go with it',
    async (address) => {
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      chooseClone();
      typeCloneUrl(address);
      // No project name is taken from something that is not an address.
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
        '',
      );

      fireEvent.blur(screen.getByLabelText('Address of the repository'));

      expect((await screen.findByRole('alert')).textContent).toBe(
        "That doesn't look like a Git URL",
      );
      expect(
        screen
          .getByLabelText('Address of the repository')
          .getAttribute('aria-describedby'),
      ).toBeTruthy();
      // And Create is not a dead button: it answers with the same message.
      expect(createProjectButton()).toHaveProperty('disabled', false);
      expect(repositoryFixture.mutate).not.toHaveBeenCalled();
      expect(createProjectMock).not.toHaveBeenCalled();
    },
  );

  test('a malformed address is reported by Create even if the field was never left', async () => {
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl(':');

    fireEvent.click(createProjectButton());

    expect((await screen.findByRole('alert')).textContent).toBe(
      "That doesn't look like a Git URL",
    );
    expect(repositoryFixture.mutate).not.toHaveBeenCalled();
  });

  test('the failed address is linked to its reason', async () => {
    stationClones({ kind: 'failed' });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    await screen.findByText("Station couldn't clone this repository.");

    const described = screen
      .getByLabelText('Address of the repository')
      .getAttribute('aria-describedby');
    expect(described).toBeTruthy();
    expect(document.getElementById(described ?? '')?.textContent).toContain(
      "Station couldn't clone this repository.",
    );
  });

  test('Details is a button that opens the operation below the actions', async () => {
    stationClones({ kind: 'failed' });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    await screen.findByText("Station couldn't clone this repository.");

    const details = screen.getByRole('button', { name: 'Details' });
    expect(details.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/^Operation /)).toBeNull();
    fireEvent.click(details);
    expect(details.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/^Operation /)).toBeTruthy();
    // The server's own record is there for whoever reports it.
    expect(screen.getByText(/Git couldn't copy this repository/)).toBeTruthy();
  });

  function holdClone() {
    const first = deferred<Response>();
    repositoryFixture.mutate.mockImplementationOnce(
      (
        _url: string,
        _method: string,
        _options: unknown,
        request: { requestId: string; sourceUrl: string },
      ) => {
        repositoryFixture.records.set(request.requestId, {
          phase: 'acquiring',
          canonicalRemote: 'git.example.com/acme/notes-api',
          request,
          updatedAt: new Date(Date.now() - 44000).toISOString(),
        });
        return first.promise;
      },
    );
    return first;
  }

  test('creating header names the project and its canonical repository source', async () => {
    const pending = holdClone();
    const view = render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('ssh://git@git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    expect(
      await screen.findByRole('dialog', { name: 'Creating Notes API' }),
    ).toBeTruthy();
    expect(
      await screen.findByText('from git.example.com/acme/notes-api'),
    ).toBeTruthy();
    expect(screen.queryByText(/git@|ssh:\/\//)).toBeNull();
    view.unmount();
    pending.resolve(Response.json({ success: false }, { status: 503 }));
  });

  test('the creating dialog waits for a Station-verified repository address', async () => {
    const pending = deferred<Response>();
    repositoryFixture.mutate.mockImplementationOnce(() => pending.promise);
    const view = render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('ssh://git@draft.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    const dialog = await screen.findByRole('dialog', {
      name: 'Creating Notes API',
    });
    expect(within(dialog).queryByText(/draft.example.com|git@/)).toBeNull();
    view.unmount();
    pending.resolve(Response.json({ success: false }, { status: 503 }));
  });

  test('clone shows three real steps, elapsed time, and the setup hint', async () => {
    const pending = holdClone();
    const view = render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    const list = await screen.findByRole('list', {
      name: 'Project setup steps',
    });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    for (const label of ['Check the repository', 'Clone', 'Create the project'])
      expect(within(list).getByText(label)).toBeTruthy();
    expect(within(list).getByLabelText('In progress')).toBeTruthy();
    expect(await within(list).findByText(/^0:4[4-9]$/)).toBeTruthy();
    expect(
      screen.getByText(
        'Keep this window open until setup finishes. If it closes early, New project offers to finish the setup next time.',
      ),
    ).toBeTruthy();
    view.unmount();
    pending.resolve(Response.json({ success: false }, { status: 503 }));
  });

  test('Cancel clone is the only action while running, consumes Escape, and preserves the URL', async () => {
    const pending = holdClone();
    const response = deferred<Response>();
    repositoryFixture.mutate.mockImplementationOnce(async (url: string) => {
      const id = url.split('/').at(-2)!;
      const record = repositoryFixture.records.get(id) as Record<
        string,
        unknown
      >;
      expect(url).toMatch(/\/cancel$/);
      const cancelled = { ...record, phase: 'cancelled' };
      response.resolve(Response.json({ success: true, data: cancelled }));
      pending.resolve(Response.json({ success: true, data: cancelled }));
      return response.promise;
    });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    const url = 'https://git.example.com/acme/notes-api.git';
    typeCloneUrl(url);
    fireEvent.click(createProjectButton());
    const cancel = await screen.findByRole('button', { name: 'Cancel clone' });
    expect(screen.getAllByRole('button')).toEqual([cancel]);
    fireEvent.keyDown(cancel, { key: 'Escape' });
    expect(onCloseMock).not.toHaveBeenCalled();
    fireEvent.click(cancel);
    expect(
      await screen.findByText('Clone stopped. Nothing was created.'),
    ).toBeTruthy();
    expect(screen.getByLabelText('Address of the repository')).toHaveProperty(
      'value',
      url,
    );
    expect(createProjectMock).not.toHaveBeenCalled();
  });

  test('reopening a running clone keeps Cancel clone available through Stopping', async () => {
    const pending = holdClone();
    const first = render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    await screen.findByText('from git.example.com/acme/notes-api');
    const [id, record] = [...repositoryFixture.records][0]!;
    first.unmount();
    sessionStorage.clear();
    pending.resolve(Response.json({ success: false }, { status: 503 }));
    const stopping = deferred<Response>();
    repositoryFixture.mutate.mockImplementationOnce((url: string) => {
      expect(url.endsWith(`/${id}/cancel`)).toBe(true);
      return stopping.promise;
    });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    await screen.findByText('This window closed before the clone finished.');
    expect(
      screen.getByText(/Keep this window open until setup finishes/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Finish setup' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel clone' }));
    expect(
      await screen.findByRole('button', { name: 'Stopping…' }),
    ).toHaveProperty('disabled', true);
    const cancelled = { ...(record as object), phase: 'cancelled' };
    repositoryFixture.records.set(id, cancelled);
    stopping.resolve(Response.json({ success: true, data: cancelled }));
    expect(
      await screen.findByText('Clone stopped. Nothing was created.'),
    ).toBeTruthy();
    expect(createProjectMock).not.toHaveBeenCalled();
  });

  test('reopening a failed clone shows the Station’s plain reason', async () => {
    const pending = holdClone();
    const first = render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    await screen.findByText('from git.example.com/acme/notes-api');
    const [id, record] = [...repositoryFixture.records][0]!;
    first.unmount();
    sessionStorage.clear();
    repositoryFixture.records.set(id, {
      ...(record as object),
      phase: 'failed',
      error: 'The repository could not be reached.',
    });
    pending.resolve(Response.json({ success: false }, { status: 503 }));
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    const recovery = await screen.findByRole('dialog', {
      name: 'Finish setting up Notes API',
    });
    expect(
      await within(recovery).findByText('The repository could not be reached.'),
    ).toBeTruthy();
  });

  test('reopening after interruption offers Finish setup and retries the exact clone request', async () => {
    const pending = holdClone();
    const first = render(<NewProjectModal isOpen onClose={onCloseMock} />);
    chooseClone();
    typeCloneUrl('https://git.example.com/acme/notes-api.git');
    fireEvent.click(createProjectButton());
    await screen.findByRole('dialog', { name: 'Creating Notes API' });
    const [id, record] = [...repositoryFixture.records][0]!;
    first.unmount();
    sessionStorage.clear();
    repositoryFixture.records.set(id, {
      ...(record as object),
      phase: 'failed',
      interrupted: true,
    });
    pending.resolve(Response.json({ success: false }, { status: 503 }));

    repositoryFixture.mutate.mockImplementationOnce(async (url: string) => {
      expect(url.endsWith(`/${id}/retry`)).toBe(true);
      return Response.json({
        success: true,
        data: {
          ...(record as object),
          phase: 'ready',
          checkoutPath: '/fixture/checkout-2',
        },
      });
    });
    render(<NewProjectModal isOpen onClose={onCloseMock} />);
    await screen.findByRole('dialog', { name: 'Finish setting up Notes API' });
    expect(
      await screen.findByText('Stopped when Station restarted.'),
    ).toBeTruthy();
    const steps = screen.getByRole('list', { name: 'Project setup steps' });
    const glyphs = within(steps).getAllByRole('img');
    expect(glyphs.map((glyph) => glyph.getAttribute('aria-label'))).toEqual([
      'Done',
      "Didn't finish",
      'Not started',
    ]);
    expect(
      glyphs.every((glyph) => !glyph.hasAttribute('data-lifecycle-state')),
    ).toBe(true);
    expect(screen.getByText("Clone. Didn't finish.")).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Open project anyway' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
    await waitFor(() =>
      expect(createProjectMock).toHaveBeenCalledWith(
        expect.objectContaining({
          repositoryAcquisitionId: id,
          workingDirectory: '/fixture/checkout-2',
        }),
      ),
    );
  });

  describe('a window that was closed while the clone ran', () => {
    /** Closes it during the clone of "Closed", and lets the clone finish. */
    async function closeDuringClone() {
      const pending = holdClone();
      const first = render(<NewProjectModal isOpen onClose={onCloseMock} />);
      chooseClone();
      typeCloneUrl('https://git.example.com/acme/notes-api.git');
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Closed' },
      });
      fireEvent.click(createProjectButton());
      await screen.findByRole('dialog', { name: 'Creating Closed' });
      const [id, record] = [...repositoryFixture.records][0]!;
      first.unmount();
      sessionStorage.clear();
      repositoryFixture.records.set(id, {
        ...(record as object),
        phase: 'ready',
        checkoutPath: '/fixture/checkout-1',
        workingDirectory: '/fixture/checkout-1',
        resolvedCommit: READY_COMMIT,
      });
      pending.resolve(Response.json({ success: false }, { status: 503 }));
      repositoryFixture.mutate.mockClear();
      return id;
    }

    test('keeps the name that was typed', async () => {
      const id = await closeDuringClone();
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      fireEvent.click(
        await screen.findByRole('button', { name: 'Finish setup' }),
      );
      await waitFor(() =>
        expect(createProjectMock).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'Closed',
            repositoryAcquisitionId: id,
          }),
        ),
      );
    });

    test('asks for another name in the form when a Project got it meanwhile, and uses the same clone', async () => {
      const id = await closeDuringClone();
      projectsQueryState.data = [{ slug: 'closed', name: 'Closed' }];
      projectsRefetchMock.mockImplementation(async () => ({
        data: projectsQueryState.data,
      }));
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      expect(
        await screen.findByText('You already have a Project with this name.'),
      ).toBeTruthy();
      const name = (await screen.findByLabelText('Name')) as HTMLInputElement;
      expect(name.value).toBe('Closed');
      fireEvent.change(name, { target: { value: 'Opened' } });
      fireEvent.click(createProjectButton());
      await waitFor(() =>
        expect(createProjectMock).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'Opened',
            repositoryAcquisitionId: id,
          }),
        ),
      );
      expect(repositoryFixture.mutate).not.toHaveBeenCalled();
    });
  });

  test('picking a project for a draft opens nothing, so its foot says nothing about what opens', () => {
    render(
      <NewProjectModal isOpen onClose={onCloseMock} onCreated={vi.fn()} />,
    );
    expect(screen.queryByText(/Opens the project/)).toBeNull();
  });

  test.each(['Start empty', 'A folder', 'Clone from Git'])(
    'a new draft started with %s never shows layout or starter words',
    (title) => {
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      fireEvent.click(
        screen.getByRole('radio', { name: new RegExp(`^${title}`) }),
      );
      fireEvent.click(screen.getByText('More options', { exact: false }));
      const dialog = screen.getByRole('dialog');
      expect(dialog.textContent).not.toMatch(/layout|starter|Browse all/i);
    },
  );

  describe('a client that cannot choose a folder on the Station', () => {
    beforeEach(() => {
      platformProfileState.profile = {
        ...platformProfileState.profile,
        isTauri: true,
        isMobile: true,
        target: 'android',
      };
    });

    test('is not offered a folder after a failed clone either', async () => {
      stationClones({ kind: 'failed' });
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      chooseClone();
      typeCloneUrl('https://git.example.com/acme/notes-api.git');
      fireEvent.click(createProjectButton());
      await screen.findByText("Station couldn't clone this repository.");

      expect(
        screen.queryByRole('button', { name: 'Use a folder instead' }),
      ).toBeNull();
      expect(screen.getByRole('button', { name: 'Details' })).toBeTruthy();
      expect(screen.queryByLabelText(/Project folder/)).toBeNull();
    });

    test('starts empty when a folder was prefilled, and sends no folder', async () => {
      window.history.pushState({}, '', '/projects/new?directory=/code/x');
      try {
        render(<NewProjectModal isOpen onClose={onCloseMock} />);
        expect(screen.queryByLabelText(/Project folder/)).toBeNull();
        expect(
          screen.getByRole('radio', { name: /^Start empty/ }),
        ).toHaveProperty('checked', true);

        fireEvent.change(screen.getByLabelText('Name'), {
          target: { value: 'Prefilled' },
        });
        fireEvent.click(createProjectButton());

        await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
        const sent = createProjectMock.mock.calls[0]?.[0];
        expect(sent?.name).toBe('Prefilled');
        expect(sent?.workingDirectory).toBeUndefined();
        expect(sent?.repositoryAcquisitionId).toBeUndefined();
      } finally {
        window.history.pushState({}, '', '/');
      }
    });

    test('is not asked where the work lives when it can neither choose a folder nor clone', () => {
      authorityState.missing = true;
      render(<NewProjectModal isOpen onClose={onCloseMock} />);
      expect(screen.queryByText('Where does the work live?')).toBeNull();
      expect(screen.queryAllByRole('radio')).toHaveLength(0);
      expect(screen.getByLabelText('Name')).toBeTruthy();
    });
  });
});
