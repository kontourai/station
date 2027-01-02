/** @vitest-environment jsdom */

import {
  ConnectionStore,
  ConnectionsProvider,
} from '@kontourai/station-connect';
import type { MemberProjectView } from '@kontourai/station-contracts/project';
import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';
import type {
  OwnAccessView,
  ToolLibraryView,
} from '@kontourai/station-contracts/tool-library';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const authority = vi.hoisted(() => ({
  current: {
    apiBase: 'https://station.example.test',
    authorityKey: 'relay-account:device-generation-3',
    isCurrent: () => true,
  } as
    | {
        apiBase: string;
        authorityKey: string;
        isCurrent: () => boolean;
        requiresEnrolledCredential?: boolean;
      }
    | undefined,
}));
const sdk = vi.hoisted(() => ({
  memberView: undefined as MemberProjectView | undefined,
  detailFailure: undefined as Error | undefined,
  projectOptions: [] as Array<Record<string, unknown>>,
  operatorHook: vi.fn(),
}));
const sharedWork = vi.hoisted(() => ({
  read: vi.fn<() => Promise<ProjectSharedTaskSummary[]>>(),
}));
const sharedDetails = vi.hoisted(() => ({
  publication: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  history: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  document: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  calls: [] as Array<{ kind: string; args: unknown[] }>,
}));

vi.mock('../../project-settings/AccessSection', () => ({
  AccessSection: () => null,
}));

vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => authority.current,
}));
vi.mock(
  '../../../contexts/AuthorityPersistenceContext',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useAuthorityPersistence: () => ({ namespace: null }),
  }),
);
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  getProjectView: vi.fn(
    async (
      _apiBase: string,
      _slug: string,
      options?: Record<string, unknown>,
    ) => {
      sdk.projectOptions.push(options ?? {});
      if (!options?.requestScope) throw new Error('missing captured scope');
      if (sdk.detailFailure) throw sdk.detailFailure;
      return sdk.memberView;
    },
  ),
  useProjectLayoutsQuery: vi.fn(() => {
    sdk.operatorHook();
    throw new Error('operator Project hooks must not mount for a member');
  }),
}));

import {
  _setApiBase,
  StationHttpError,
  setClientCredentialResolver,
  useUpdateProjectMutation,
} from '@kontourai/station-sdk';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import { navigationStore } from '../../../contexts/navigation-store';
import { ProjectPage } from '../../ProjectPage';

const project: MemberProjectView = {
  version: 'station.member-project/v1',
  kind: 'member-project',
  id: 'project-shared-1',
  slug: 'relay-shared',
  name: 'Zach shared project',
  icon: 'https://foreign.example.test/project-icon.png',
  description: 'A member-visible description',
  actions: ['view'],
};
const summary: ProjectSharedTaskSummary = {
  version: 'station.shared-project-task/v1',
  project: {
    stationId: 'station-owner-1',
    localProjectId: project.id,
    localProjectSlug: project.slug,
    portableProjectId: 'portable-project-1',
  },
  task: {
    id: 'task-1',
    title: 'Review the shared design',
    status: 'in_progress',
    createdAt: '2026-09-23T12:00:00.000Z',
  },
  shareId: '511a01d9-6226-4f12-836f-1c872b4bf584',
  sharedAt: '2026-09-23T12:01:00.000Z',
};

const toolLibraryReads: string[] = [];
const apiReads: string[] = [];

function installSharedTaskTransport() {
  const apiBase = 'https://station.example.test';
  setClientCredentialResolver(() => ({
    origin: apiBase,
    requestAuthority: authority.current
      ? {
          apiBase: authority.current.apiBase,
          authorityKey: authority.current.authorityKey,
          isCurrent: () => authority.current?.isCurrent() === true,
        }
      : undefined,
    transportBindingIsCurrent: () => authority.current?.isCurrent() === true,
    transport: async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      apiReads.push(url.pathname);
      const segments = url.pathname.split('/').map(decodeURIComponent);
      if (url.pathname.startsWith('/api/tool-library/')) {
        toolLibraryReads.push(url.pathname);
        const data =
          url.pathname === '/api/tool-library/access'
            ? ({
                principalId: 'member-admin',
                name: 'Administrator',
                station: {
                  name: 'Shared Station',
                  operator: false,
                  canInstallTools: false,
                },
                projects: [
                  {
                    id: project.id,
                    slug: project.slug,
                    name: project.name,
                    role: 'admin',
                    canManageAgents: true,
                    canManageTools: false,
                    canExecute: false,
                  },
                ],
              } satisfies OwnAccessView)
            : url.pathname === '/api/tool-library/catalog'
              ? ({
                  sources: [],
                  operator: false,
                  canManageAgents: true,
                  canManagePolicy: false,
                  project: {
                    id: project.id,
                    slug: project.slug,
                    name: project.name,
                  },
                  policy: { mode: 'all', sources: [], revision: 1 },
                  engines: [],
                } satisfies ToolLibraryView)
              : url.pathname ===
                  `/api/tool-library/projects/${project.slug}/agents`
                ? []
                : undefined;
        if (!data)
          throw new Error(`Unexpected tool-library read: ${url.pathname}`);
        return Response.json({ success: true, data });
      }
      if (
        url.pathname ===
        `/api/projects/${project.slug}/learning/published/lessons`
      )
        return Response.json({
          success: true,
          data: {
            projectId: project.id,
            lessons: [
              {
                ref: {
                  kind: 'learning',
                  id: 'lesson-1',
                  revision: 'a'.repeat(64),
                  authority: 'station:station-owner-1',
                },
                title: 'Review the design before release',
              },
            ],
          },
        });
      if (url.pathname.endsWith('/access/enablement'))
        return Response.json({
          success: true,
          data: { enable: 'unavailable' },
        });
      if (url.pathname.endsWith('/access'))
        return Response.json(
          {
            error: { code: 'project_access_forbidden' },
            details: { sharing: 'off', canEnable: true },
          },
          { status: 403 },
        );
      if (url.pathname.endsWith('/shared-work'))
        return Response.json({
          success: true,
          data: await sharedWork.read(),
        });
      const kind = segments.at(-1);
      if (kind === 'publication' || kind === 'history' || kind === 'document') {
        const args = [
          url.origin,
          segments[3],
          segments[5],
          {
            requestScope: authority.current,
            requireCredential:
              authority.current?.requiresEnrolledCredential ?? true,
            timeoutMs: 15_000,
            maxResponseBytes: kind === 'publication' ? 64 * 1024 : 1024 * 1024,
            signal: init?.signal,
            cursor: url.searchParams.get('cursor') ?? undefined,
          },
        ];
        sharedDetails.calls.push({ kind, args });
        const data =
          kind === 'publication'
            ? await sharedDetails.publication(...args)
            : kind === 'history'
              ? await sharedDetails.history(...args)
              : await sharedDetails.document(...args);
        return Response.json({ success: true, data });
      }
      return fetch(input, init);
    },
  }));
}

function renderPage({
  overview = false,
  share,
}: {
  overview?: boolean;
  share?: string;
} = {}) {
  installSharedTaskTransport();
  navigationStore.navigate(
    overview
      ? `/projects/${project.slug}`
      : `/projects/${project.slug}/layouts/tasks`,
    { share: share ?? null },
  );
  const values = new Map<string, string>();
  const store = new ConnectionStore({
    storage: {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => values.set(key, value),
      remove: (key) => values.delete(key),
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <ConnectionsProvider store={store}>
        <NavigationProvider>
          <ProjectPage slug={project.slug} />
        </NavigationProvider>
      </ConnectionsProvider>
    </QueryClientProvider>,
  );
  return { ...rendered, queryClient, store };
}

function UpdateProjectControl() {
  const mutation = useUpdateProjectMutation();
  return (
    <button
      type="button"
      onClick={() =>
        void mutation.mutateAsync({
          slug: project.slug,
          workingDirectory: '/work/shared',
        })
      }
    >
      Update Project settings
    </button>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
  _setApiBase('');
  authority.current = {
    apiBase: 'https://station.example.test',
    authorityKey: 'relay-account:device-generation-3',
    isCurrent: () => true,
  };
  sdk.memberView = project;
  sdk.detailFailure = undefined;
  sdk.projectOptions = [];
  sdk.operatorHook.mockClear();
  toolLibraryReads.length = 0;
  apiReads.length = 0;
  sharedWork.read.mockReset();
  sharedDetails.publication.mockReset();
  sharedDetails.history.mockReset();
  sharedDetails.document.mockReset();
  sharedDetails.calls.length = 0;
});

test('renders the member-safe Project view and shared summaries without raw icon egress', async () => {
  sdk.memberView = project;
  sharedWork.read.mockResolvedValue([summary]);
  renderPage();

  expect(
    await screen.findByRole('tablist', { name: `${project.name} views` }),
  ).toBeTruthy();
  expect(screen.queryByRole('heading', { name: project.name })).toBeNull();
  expect(document.querySelector('img')).toBeNull();
  expect(await screen.findByText('Review the shared design')).toBeTruthy();
  expect(screen.getByText('In progress')).toBeTruthy();
  expect(sdk.operatorHook).not.toHaveBeenCalled();
  expect(sdk.projectOptions).toHaveLength(1);
  expect(sdk.projectOptions[0]).toMatchObject({
    requestScope: {
      apiBase: 'https://station.example.test',
      authorityKey: 'relay-account:device-generation-3',
    },
    requireCredential: true,
    timeoutMs: 15_000,
    maxResponseBytes: 64 * 1024,
  });
  expect(sdk.projectOptions[0]).not.toHaveProperty('authentication', 'omit');
});

test('member Overview has no Folder or coding request and its Tasks tab opens shared work', async () => {
  sdk.memberView = project;
  sharedWork.read.mockResolvedValue([summary]);
  renderPage({ overview: true });

  const tasks = await screen.findByRole('tab', { name: 'Tasks' });
  expect(screen.queryByRole('heading', { name: 'Folder' })).toBeNull();
  expect(screen.queryByRole('tab', { name: 'Files' })).toBeNull();
  fireEvent.click(tasks);

  expect(
    await screen.findByRole('heading', { name: 'Shared work' }),
  ).toBeTruthy();
  expect(
    await screen.findByRole('button', { name: /Read shared item/ }),
  ).toBeTruthy();
  expect(apiReads).toContain(`/api/projects/${project.slug}/shared-work`);
  expect(
    apiReads.filter(
      (path) => path.includes('/layouts') || path.startsWith('/api/coding'),
    ),
  ).toEqual([]);
  expect(sdk.operatorHook).not.toHaveBeenCalled();
});

test('reads publication, human history and document through the member scope without mounting Share', async () => {
  sdk.memberView = project;
  sharedWork.read.mockResolvedValue([summary]);
  sharedDetails.publication.mockResolvedValue({
    kind: 'shared',
    publication: summary,
  });
  sharedDetails.history.mockResolvedValue({
    kind: 'available',
    records: [
      {
        actor: { kind: 'human', label: 'Zach' },
        sequence: 2,
        body: { kind: 'human-message', text: 'Please review this section.' },
        digests: { proposal: 'a'.repeat(64), checkpoint: 'b'.repeat(64) },
        integrity: 'L0',
      },
    ],
    checkpoint: {
      throughSeq: 2,
      checkpointDigest: 'b'.repeat(64),
      retainedAnchorSeq: 1,
      retainedAnchorDigest: 'a'.repeat(64),
    },
    hasMore: false,
  });
  sharedDetails.document.mockResolvedValue({
    kind: 'snapshot',
    project: { id: project.id, slug: project.slug },
    task: { id: summary.task.id, createdAt: summary.task.createdAt },
    revision: 'revision-1',
    text: '# Shared design\n\nThe reviewed decision.',
  });
  renderPage();

  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Read shared item: Review the shared design',
    }),
  );
  await screen.findByText(/Shared on/);
  // The fixture would render a disabled Share if the operator control mounted.
  expect(
    screen.queryByRole('button', { name: /^Share(?: Task)?$/ }),
  ).toBeNull();
  expect(screen.queryByText('Share', { selector: 'summary' })).toBeNull();
  await waitFor(() =>
    expect(sharedDetails.calls.map((call) => call.kind).sort()).toEqual([
      'document',
      'history',
      'publication',
    ]),
  );
  expect(await screen.findByText('Please review this section.')).toBeTruthy();
  expect(screen.getByLabelText('Shared document').textContent).toContain(
    '# Shared design\n\nThe reviewed decision.',
  );
  expect(screen.getByText(/Shared on/)).toBeTruthy();
  expect(sharedDetails.calls.map((call) => call.kind).sort()).toEqual([
    'document',
    'history',
    'publication',
  ]);
  for (const { args } of sharedDetails.calls) {
    expect(args[0]).toBe('https://station.example.test');
    expect(args[1]).toBe(project.slug);
    expect(args[2]).toBe(summary.task.id);
    expect(args[3]).toMatchObject({
      requestScope: authority.current,
      requireCredential: true,
      timeoutMs: 15_000,
    });
    expect(args[3]).toHaveProperty('signal');
  }
  expect(
    screen.queryByRole('region', { name: 'Approvals waiting on you' }),
  ).toBeNull();
  expect(
    apiReads.filter(
      (path) =>
        path.startsWith('/api/orchestration') ||
        path.endsWith('/room/agent-requests') ||
        /\/access(?:\/enablement)?$/.test(path),
    ),
  ).toEqual([]);
  // The existing member reader still needs its one publication read.
  expect(
    sharedDetails.calls.filter((call) => call.kind === 'publication'),
  ).toHaveLength(1);
  expect(sdk.operatorHook).not.toHaveBeenCalled();
});

test.each([
  ['opens that shared Task', summary.shareId, 'true'],
  [
    'opens nothing when it is no longer shared',
    '00000000-0000-4000-8000-000000000000',
    'false',
  ],
])('a link that names one %s', async (_, share, open) => {
  sdk.memberView = project;
  sharedWork.read.mockResolvedValue([summary]);
  sharedDetails.publication.mockResolvedValue({
    kind: 'shared',
    publication: summary,
  });
  renderPage({ share });
  const item = await screen.findByRole('button', {
    name:
      open === 'true'
        ? 'Hide shared item details'
        : 'Read shared item: Review the shared design',
  });
  expect(item.getAttribute('aria-expanded')).toBe(open);
  expect(
    screen.queryByRole('region', {
      name: 'Shared item details for Review the shared design',
    }) !== null,
  ).toBe(open === 'true');
});

test('hides history, document and Project lessons while publication is stale or unshared', async () => {
  sdk.memberView = project;
  sharedWork.read.mockResolvedValue([summary]);
  sharedDetails.publication.mockResolvedValue({
    kind: 'shared',
    publication: summary,
  });
  sharedDetails.history.mockResolvedValue({
    kind: 'available',
    records: [
      {
        actor: { kind: 'human', label: 'Zach' },
        sequence: 2,
        body: { kind: 'human-message', text: 'Private stale history' },
        digests: { proposal: 'a'.repeat(64), checkpoint: 'b'.repeat(64) },
        integrity: 'L0',
      },
    ],
    checkpoint: {
      throughSeq: 2,
      checkpointDigest: 'b'.repeat(64),
      retainedAnchorSeq: 1,
      retainedAnchorDigest: 'a'.repeat(64),
    },
    hasMore: false,
  });
  sharedDetails.document.mockResolvedValue({
    kind: 'snapshot',
    project: { id: project.id, slug: project.slug },
    task: { id: summary.task.id, createdAt: summary.task.createdAt },
    revision: 'revision-1',
    text: 'Private stale document',
  });
  renderPage();
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Read shared item: Review the shared design',
    }),
  );
  expect(await screen.findByText('Private stale history')).toBeTruthy();
  expect(await screen.findByText('Private stale document')).toBeTruthy();
  const lesson = { name: 'Review the design before release' };
  expect(await screen.findByRole('button', lesson)).toBeTruthy();

  let resolvePublication: (value: unknown) => void = () => {};
  const delayedPublication = new Promise<unknown>((resolve) => {
    resolvePublication = resolve;
  });
  sharedDetails.publication.mockReturnValueOnce(delayedPublication);
  fireEvent.click(
    screen.getByRole('button', { name: 'Refresh publication status' }),
  );
  await waitFor(() =>
    expect(
      screen.getByText('History is not shared with this connection.'),
    ).toBeTruthy(),
  );
  expect(screen.queryByText('Private stale history')).toBeNull();
  expect(screen.queryByText('Private stale document')).toBeNull();
  expect(screen.queryByRole('button', lesson)).toBeNull();

  resolvePublication({
    kind: 'unshared',
    project: summary.project,
    task: { id: summary.task.id, createdAt: summary.task.createdAt },
  });
  expect(
    await screen.findByText('This shared item is no longer published.'),
  ).toBeTruthy();
  expect(screen.queryByText('Private stale history')).toBeNull();
  expect(screen.queryByText('Private stale document')).toBeNull();
  expect(screen.queryByRole('button', lesson)).toBeNull();
});

test('reads its own Station through a cookie session without requiring an enrolled credential (#2598)', async () => {
  authority.current = {
    apiBase: 'https://station.example.test',
    authorityKey: 'local-session',
    isCurrent: () => true,
    requiresEnrolledCredential: false,
  };
  sdk.memberView = project;
  sharedWork.read.mockResolvedValue([summary]);
  renderPage();

  expect(
    await screen.findByRole('tablist', { name: `${project.name} views` }),
  ).toBeTruthy();
  expect(sdk.projectOptions[0]).toMatchObject({ requireCredential: false });
});

test('still requires the enrolled credential over a relay route', async () => {
  authority.current = {
    apiBase: 'https://station.example.test',
    authorityKey: 'relay-account:device-generation-3',
    isCurrent: () => true,
    requiresEnrolledCredential: true,
  };
  sdk.memberView = project;
  sharedWork.read.mockResolvedValue([summary]);
  renderPage();

  expect(
    await screen.findByRole('tablist', { name: `${project.name} views` }),
  ).toBeTruthy();
  expect(sdk.projectOptions[0]).toMatchObject({ requireCredential: true });
});

test('an admin opens Agent management before the member page reads the tool library', async () => {
  sdk.memberView = { ...project, actions: ['view', 'manage-members'] };
  sharedWork.read.mockResolvedValue([summary]);
  renderPage();
  await screen.findByText('Review the shared design');
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(toolLibraryReads).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Agents and tools' }));
  await screen.findByRole('button', { name: 'New agent' });
  await screen.findByText('Admin in this Project');
  await waitFor(() =>
    expect(toolLibraryReads).toContain(
      `/api/tool-library/projects/${project.slug}/agents`,
    ),
  );
  expect([...toolLibraryReads].sort()).toEqual(
    [
      '/api/tool-library/access',
      '/api/tool-library/catalog',
      `/api/tool-library/projects/${project.slug}/agents`,
    ].sort(),
  );
});

test('an operator Project update invalidates the member-aware Project page detail cache', async () => {
  sdk.memberView = project;
  sharedWork.read.mockResolvedValue([summary]);
  installSharedTaskTransport();
  _setApiBase('https://station.example.test');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      if (
        url.pathname === `/api/projects/${project.slug}` &&
        init?.method === 'PUT'
      )
        return Response.json({ success: true, data: { updated: true } });
      throw new Error(
        `Unexpected Project update request: ${init?.method ?? 'GET'} ${url.pathname}`,
      );
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ConnectionsProvider
        store={
          new ConnectionStore({
            storage: {
              get: () => null,
              set: () => {},
              remove: () => {},
            },
          })
        }
      >
        <NavigationProvider>
          <ProjectPage slug={project.slug} />
        </NavigationProvider>
        <UpdateProjectControl />
      </ConnectionsProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByText('Review the shared design')).toBeTruthy();
  const initialDetailReads = sdk.projectOptions.length;
  setClientCredentialResolver(undefined);
  fireEvent.click(
    screen.getByRole('button', { name: 'Update Project settings' }),
  );
  await waitFor(() =>
    expect(sdk.projectOptions.length).toBeGreaterThan(initialDetailReads),
  );
});

test('withholds previously loaded shared work after Station refuses the member scope', async () => {
  sharedWork.read
    .mockResolvedValueOnce([summary])
    .mockRejectedValueOnce(new StationHttpError(403));
  renderPage();

  expect(await screen.findByText('Review the shared design')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh shared work' }));
  expect(
    await screen.findByText(
      'Your access may have changed. Refresh the Project to check again.',
    ),
  ).toBeTruthy();
  await waitFor(() =>
    expect(screen.queryByText('Review the shared design')).toBeNull(),
  );
  expect(sharedWork.read).toHaveBeenCalledTimes(2);
  expect(sdk.operatorHook).not.toHaveBeenCalled();
});

test('does not issue an unscoped request or show cached member details after authority loss', async () => {
  sdk.memberView = project;
  sharedWork.read.mockResolvedValue([summary]);
  const rendered = renderPage();
  expect(await screen.findByText('Review the shared design')).toBeTruthy();

  authority.current = undefined;
  rendered.rerender(
    <QueryClientProvider client={rendered.queryClient}>
      <ConnectionsProvider store={rendered.store}>
        <NavigationProvider>
          <ProjectPage slug={project.slug} />
        </NavigationProvider>
      </ConnectionsProvider>
    </QueryClientProvider>,
  );
  expect(
    screen.getByText(
      'Connect to a Station with current access to this Project.',
    ),
  ).toBeTruthy();
  expect(screen.queryByText(project.name)).toBeNull();
  await waitFor(() =>
    expect(
      rendered.queryClient.getQueryData([
        'member-project-shared-work',
        'https://station.example.test',
        'relay-account:device-generation-3',
        project.id,
        project.slug,
      ]),
    ).toBeUndefined(),
  );
  expect(sdk.operatorHook).not.toHaveBeenCalled();
});

test('redacts Station detail errors that could disclose a private Project', async () => {
  sdk.detailFailure = new StationHttpError(
    404,
    'private project exists at /srv/private/path',
  );
  renderPage();

  expect(
    await screen.findByText('This Project can’t be opened here'),
  ).toBeTruthy();
  expect(
    screen.getByText(
      'It was deleted, or you don’t have access to it on this device.',
    ),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Go home' }));
  expect(window.location.pathname).toBe('/');
  expect(screen.queryByText(/private project exists/)).toBeNull();
  expect(screen.queryByText(project.name)).toBeNull();
  expect(sdk.operatorHook).not.toHaveBeenCalled();
});

test('member pages through its authorized history, keeps rows on page failure, and retries the same cursor', async () => {
  sdk.memberView = project;
  sharedWork.read.mockResolvedValue([summary]);
  sharedDetails.publication.mockResolvedValue({
    kind: 'shared',
    publication: summary,
  });
  sharedDetails.document.mockResolvedValue({ kind: 'unavailable' });
  const checkpoint = {
    throughSeq: 3,
    checkpointDigest: 'b'.repeat(64),
    retainedAnchorSeq: 0,
    retainedAnchorDigest: 'c'.repeat(64),
  };
  const record = (sequence: number, text: string) => ({
    sequence,
    actor: { kind: 'human', label: 'Zach' },
    body: { kind: 'human-message', text },
    digests: { proposal: 'a'.repeat(64), checkpoint: 'b'.repeat(64) },
    integrity: 'L0',
  });
  sharedDetails.history
    .mockResolvedValueOnce({
      kind: 'available',
      checkpoint,
      records: [record(1, 'First **shared** decision')],
      hasMore: true,
      nextCursor: 'fixed-page-two',
    })
    .mockRejectedValueOnce(new Error('network disconnected'))
    .mockResolvedValueOnce({
      kind: 'available',
      checkpoint,
      records: [record(2, 'Next shared decision')],
      hasMore: false,
    });
  renderPage();
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Read shared item: Review the shared design',
    }),
  );
  expect(
    await screen.findByText('shared', { selector: 'strong' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Load more messages' }));
  // Another failed read on this page offers a Retry too: ask the history's.
  const historyFailure = (
    await screen.findByText("Couldn't load more history.")
  ).closest<HTMLElement>('[role="alert"]');
  fireEvent.click(
    within(historyFailure!).getByRole('button', { name: 'Retry' }),
  );
  expect(
    screen.getByRole('list', { name: 'Shared history records' }).textContent,
  ).toContain('First shared decision');
  expect(await screen.findByText('Next shared decision')).toBeTruthy();
  const calls = sharedDetails.calls.filter((call) => call.kind === 'history');
  expect(calls).toHaveLength(3);
  expect(calls.slice(1).map((call) => call.args[3])).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        cursor: 'fixed-page-two',
        requestScope: authority.current,
      }),
    ]),
  );
});
