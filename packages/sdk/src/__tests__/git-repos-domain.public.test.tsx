// @vitest-environment jsdom
/**
 * The git and repository domain as a plug-in consumes it: everything under
 * test comes from the published package entry, `@kontourai/station-sdk`,
 * never from a path inside the package. A plug-in that ships the Coding
 * layout gets exactly this surface.
 *
 * Fixtures are the shapes `src-server/routes/projects/coding.ts` writes for
 * `GET /api/coding/repos`, `GET /api/coding/git/branches` and the three
 * `POST /api/coding/git/*` writes, including the operator-only refusal
 * `operatorOnly` returns for commit and push.
 */
import {
  _setApiBase,
  type DiscoveredRepo,
  fetchCodingChanges,
  fetchCodingDiff,
  type GitBranch,
  type GitCheckoutResult,
  type GitCommitResult,
  type GitPushResult,
  type ReposResult,
  StationHttpError,
  setClientCredentialResolver,
  useCodingChangesQuery,
  useCodingDiffQuery,
  useCodingFileContentQuery,
  useCodingFilesQuery,
  useGitBranchesQuery,
  useGitCheckoutMutation,
  useGitCommitMutation,
  useGitLogQuery,
  useGitPushMutation,
  useGitStatusQuery,
  useReposQuery,
} from '@kontourai/station-sdk';
import { refreshFolderReads } from '@kontourai/station-sdk/folder-reads';
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const ORIGIN = 'https://station.example.test';
/** The list a commit is made from: its revision and the chosen files. */
const SHOWN = { revision: 'a'.repeat(64), paths: ['src/app.ts'] };
const pendingQueryNotifications = new Set<symbol>();

const API_REPO: DiscoveredRepo = {
  root: '/work/acme/api',
  name: 'api',
  relativePath: 'api',
  branch: 'main',
};
const WEB_REPO: DiscoveredRepo = {
  root: '/work/acme/web',
  name: 'web',
  relativePath: 'web',
  // A detached HEAD lists with an empty branch.
  branch: '',
};
const REPOS: ReposResult = {
  workspace: '/work/acme',
  workspaceIsRepo: false,
  repos: [API_REPO, WEB_REPO],
};
const BRANCHES: GitBranch[] = [
  { name: 'main', sha: 'a1b2c3d', date: '2 days ago', current: true },
  {
    name: 'origin/feature',
    sha: 'e4f5a6b',
    date: '3 hours ago',
    current: false,
  },
];

type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>;

function stubFetch(
  respond: (url: string, init?: RequestInit) => Response,
): FetchMock {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) =>
    respond(String(input instanceof Request ? input.url : input), init),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const clients: QueryClient[] = [];

function client() {
  const queryClient = new QueryClient({
    defaultOptions: {
      // Seeded reads have no observer; keep them so a test can read their state.
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });
  clients.push(queryClient);
  return queryClient;
}

function wrapperFor(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

function urls(fetchMock: FetchMock): string[] {
  return fetchMock.mock.calls.map(([input]) => String(input));
}

function sentBody(fetchMock: FetchMock, call = 0): unknown {
  return JSON.parse(String(fetchMock.mock.calls[call]?.[1]?.body));
}

const OTHER_FOLDER = '/work/acme/web';

/** Seed the status, branch and log reads of the written folder and another one. */
function seedGitReads(queryClient: QueryClient) {
  for (const read of ['git-status', 'git-branches', 'git-log']) {
    queryClient.setQueryData([read, API_REPO.root], { seeded: true });
    queryClient.setQueryData([read, OTHER_FOLDER], { seeded: true });
  }
}

/** The written folder's reads are stale; another folder's are untouched. */
function expectOnlyFolderRefreshed(queryClient: QueryClient) {
  for (const read of ['git-status', 'git-branches', 'git-log']) {
    expect(
      queryClient.getQueryState([read, API_REPO.root])?.isInvalidated,
    ).toBe(true);
    expect(queryClient.getQueryState([read, OTHER_FOLDER])?.isInvalidated).toBe(
      false,
    );
  }
}

beforeEach(() => {
  _setApiBase(ORIGIN);
  notifyManager.setScheduler((callback) => {
    const pending = Symbol();
    pendingQueryNotifications.add(pending);
    defaultScheduler(() => {
      try {
        callback();
      } finally {
        pendingQueryNotifications.delete(pending);
      }
    });
  });
});

afterEach(async () => {
  try {
    cleanup();
    const currentClients = clients.splice(0);
    await Promise.all(
      currentClients.map((queryClient) => queryClient.cancelQueries()),
    );
    for (const queryClient of currentClients) queryClient.clear();
    // Unsubscribing cannot retract subscriber callbacks already queued by query-core.
    await act(async () => {
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    expect(
      pendingQueryNotifications.size,
      'Git query fixture must settle real subscriber notifications before globals are restored',
    ).toBe(0);
  } finally {
    notifyManager.setScheduler(defaultScheduler);
    setClientCredentialResolver(undefined);
    vi.unstubAllGlobals();
  }
});

test.each([
  [
    'a removed folder is told apart',
    409,
    'folder-missing',
    {
      isRepo: false,
      folderMissing: true,
    },
  ],
  ['any other refusal stays unknown', 403, 'outside-project', null],
] as const)('git status: %s', async (_name, status, code, expected) => {
  stubFetch(() => json(status, { success: false, error: 'no', code }));
  const { result } = renderHook(
    () => useGitStatusQuery({ projectSlug: 'acme', workingDir: '/gone' }),
    { wrapper: wrapperFor(client()) },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toEqual(expected);
});

describe('a folder that changed while its view was closed', () => {
  const location = { projectSlug: 'acme', workingDir: API_REPO.root };
  test.each<[string, () => unknown]>([
    ['status', () => useGitStatusQuery(location)],
    ['branches', () => useGitBranchesQuery(location)],
    ['log', () => useGitLogQuery(location)],
    ['repositories', () => useReposQuery(location)],
    ['changes', () => useCodingChangesQuery(location)],
  ])(
    '%s is read again when the view opens, not shown as it was',
    async (_name, useRead) => {
      const fetchMock = stubFetch(() => json(200, { success: true, data: [] }));
      // The app's own rule: opening a view does not read again by itself.
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, refetchOnMount: false } },
      });
      clients.push(queryClient);
      const open = () =>
        renderHook(useRead, { wrapper: wrapperFor(queryClient) });
      const first = open();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      first.unmount();
      // Nothing changed: the answer is still good.
      open().unmount();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await refreshFolderReads(queryClient, API_REPO.root);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      open();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    },
  );
});

describe('useReposQuery', () => {
  test('discovers repositories in a Project folder with the current credential', async () => {
    setClientCredentialResolver(() => ({
      credential: 'remote-repo-credential',
      origin: ORIGIN,
    }));
    const fetchMock = stubFetch(() =>
      json(200, { success: true, data: REPOS }),
    );

    const { result } = renderHook(
      () => useReposQuery({ projectSlug: 'acme', workingDir: '/work/acme' }),
      { wrapper: wrapperFor(client()) },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toEqual(REPOS);
    expect(urls(fetchMock)).toEqual([
      `${ORIGIN}/api/coding/repos?projectSlug=acme&path=%2Fwork%2Facme`,
    ]);
    const init = fetchMock.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('Authorization')).toBe(
      'Bearer remote-repo-credential',
    );
  });

  test('without a Project the request names only the folder', async () => {
    const fetchMock = stubFetch(() =>
      json(200, { success: true, data: REPOS }),
    );
    const { result } = renderHook(
      () => useReposQuery({ workingDir: '/work/new' }),
      {
        wrapper: wrapperFor(client()),
      },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(urls(fetchMock)).toEqual([
      `${ORIGIN}/api/coding/repos?path=%2Fwork%2Fnew`,
    ]);
  });

  test('a refused discovery reads as no repositories, and recovers with a replacement credential', async () => {
    let credential = 'expired-repo-credential';
    const onUnauthorized = vi.fn();
    setClientCredentialResolver(() => ({
      credential,
      origin: ORIGIN,
      onUnauthorized,
    }));
    const fetchMock = stubFetch(() =>
      credential === 'expired-repo-credential'
        ? json(401, { success: false, error: 'Unauthorized' })
        : json(200, { success: true, data: REPOS }),
    );

    const { result } = renderHook(
      () => useReposQuery({ projectSlug: 'acme', workingDir: '/work/acme' }),
      { wrapper: wrapperFor(client()) },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    // No repositories, marked as a read that did not succeed, so a caller can
    // tell "could not read" from "nothing there".
    expect(result.current.data).toEqual({
      workspace: '/work/acme',
      workspaceIsRepo: false,
      repos: [],
      answered: false,
    });
    expect(onUnauthorized).toHaveBeenCalledOnce();

    credential = 'replacement-repo-credential';
    const recovery = await result.current.refetch();
    expect(recovery.data).toEqual(REPOS);
    const init = fetchMock.mock.calls[fetchMock.mock.calls.length - 1]?.[1];
    expect(new Headers(init?.headers).get('Authorization')).toBe(
      'Bearer replacement-repo-credential',
    );
  });

  test('does not run without a folder or when disabled', async () => {
    const fetchMock = stubFetch(() =>
      json(200, { success: true, data: REPOS }),
    );
    const queryClient = client();
    renderHook(() => useReposQuery(null), {
      wrapper: wrapperFor(queryClient),
    });
    renderHook(
      () =>
        useReposQuery(
          { projectSlug: 'acme', workingDir: '/work/acme' },
          { enabled: false },
        ),
      { wrapper: wrapperFor(queryClient) },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

test('the public status hook reads only the selected Project checkout', async () => {
  const status = { isRepo: true, branch: 'topic', changes: [' M draft.md'] };
  const fetchMock = stubFetch(() => json(200, { success: true, data: status }));
  const queryClient = client();
  const { result, rerender } = renderHook(
    (projectSlug: string) =>
      useGitStatusQuery({ projectSlug, workingDir: API_REPO.root }),
    { initialProps: '', wrapper: wrapperFor(queryClient) },
  );
  expect(result.current.fetchStatus).toBe('idle');
  rerender('acme');
  await waitFor(() => expect(result.current.data).toEqual(status));
  expect(urls(fetchMock)).toEqual([
    `${ORIGIN}/api/coding/git/status?projectSlug=acme&path=%2Fwork%2Facme%2Fapi`,
  ]);
  expect(
    queryClient.getQueryData(['git-status', API_REPO.root, 'acme']),
  ).toEqual(status);
});

describe('useGitBranchesQuery', () => {
  test('lists branches for a folder in a Project', async () => {
    const fetchMock = stubFetch(() =>
      json(200, { success: true, data: BRANCHES }),
    );
    const { result } = renderHook(
      () =>
        useGitBranchesQuery({
          projectSlug: 'acme',
          workingDir: API_REPO.root,
        }),
      { wrapper: wrapperFor(client()) },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(BRANCHES);
    expect(urls(fetchMock)).toEqual([
      `${ORIGIN}/api/coding/git/branches?projectSlug=acme&path=%2Fwork%2Facme%2Fapi`,
    ]);
  });

  test('a refused read becomes an empty list', async () => {
    stubFetch(() =>
      json(403, {
        success: false,
        error: 'That folder is outside this Project',
        code: 'outside-project',
      }),
    );
    const { result } = renderHook(
      () => useGitBranchesQuery({ projectSlug: 'acme', workingDir: '/etc' }),
      { wrapper: wrapperFor(client()) },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([]);
  });

  test('a location missing its Project or folder issues no request', async () => {
    const fetchMock = stubFetch(() =>
      json(200, { success: true, data: BRANCHES }),
    );
    const queryClient = client();
    renderHook(() => useGitBranchesQuery(null), {
      wrapper: wrapperFor(queryClient),
    });
    renderHook(
      () => useGitBranchesQuery({ projectSlug: '', workingDir: API_REPO.root }),
      { wrapper: wrapperFor(queryClient) },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

test('changing Project or Station refreshes checkout reads at the same path', async () => {
  const fetchMock = stubFetch((url) => {
    const { origin, pathname, searchParams } = new URL(url);
    const label = `${origin}/${searchParams.get('projectSlug')}`;
    switch (pathname) {
      case '/api/coding/files':
        return json(200, {
          success: true,
          data: [{ name: label, path: 'app.ts', type: 'file' }],
        });
      case '/api/coding/files/content':
        return json(200, { success: true, data: { content: label } });
      case '/api/coding/git/diff':
        return json(200, { success: true, data: { diff: label } });
      default:
        throw new Error('Unexpected read');
    }
  });
  const first = { projectSlug: 'acme', apiBase: ORIGIN };
  const { result, rerender } = renderHook(
    ({ projectSlug, apiBase }) => {
      const location = { projectSlug, workingDir: API_REPO.root };
      return [
        useCodingFilesQuery(location, apiBase).data?.[0]?.name,
        useCodingFileContentQuery(location, 'app.ts', apiBase).data,
        useCodingDiffQuery(location, apiBase).data,
      ];
    },
    { wrapper: wrapperFor(client()), initialProps: first },
  );
  const expectRead = async (label: string) => {
    expect(result.current).toEqual([undefined, undefined, undefined]);
    await waitFor(() => expect(result.current).toEqual([label, label, label]));
  };
  await expectRead(`${ORIGIN}/acme`);
  rerender({ projectSlug: 'notes', apiBase: ORIGIN });
  await expectRead(`${ORIGIN}/notes`);
  rerender({ projectSlug: 'notes', apiBase: 'https://other.example.test' });
  await expectRead('https://other.example.test/notes');
  rerender(first);
  expect(result.current).toEqual(Array(3).fill(`${ORIGIN}/acme`));
  expect(fetchMock).toHaveBeenCalledTimes(9);
});

describe('git writes', () => {
  test('checkout sends the branch and refreshes that folder’s status, branches and log', async () => {
    const checkout: GitCheckoutResult = { branch: 'feature' };
    const fetchMock = stubFetch((url) =>
      url.includes('/git/checkout')
        ? json(200, { success: true, data: checkout })
        : json(200, { success: true, data: BRANCHES }),
    );
    const queryClient = client();
    const other = '/work/acme/web';
    for (const read of ['git-status', 'git-log', 'coding-diff']) {
      queryClient.setQueryData([read, API_REPO.root], { seeded: true });
      queryClient.setQueryData([read, other], { seeded: true });
    }
    const { result } = renderHook(
      () => ({
        branches: useGitBranchesQuery({
          projectSlug: 'acme',
          workingDir: API_REPO.root,
        }),
        checkout: useGitCheckoutMutation({
          projectSlug: 'acme',
          workingDir: API_REPO.root,
        }),
      }),
      { wrapper: wrapperFor(queryClient) },
    );
    await waitFor(() => expect(result.current.branches.isSuccess).toBe(true));
    const branchReads = () =>
      urls(fetchMock).filter((url) => url.includes('/git/branches')).length;
    expect(branchReads()).toBe(1);

    let answer: GitCheckoutResult | undefined;
    await act(async () => {
      answer = await result.current.checkout.mutateAsync({
        branch: 'feature',
        create: true,
      });
    });

    expect(answer).toEqual(checkout);
    expect(
      urls(fetchMock).filter((url) => url.endsWith('/api/coding/git/checkout')),
    ).toHaveLength(1);
    const checkoutCall = fetchMock.mock.calls.findIndex(([input]) =>
      String(input).endsWith('/git/checkout'),
    );
    expect(fetchMock.mock.calls[checkoutCall]?.[1]?.method).toBe('POST');
    expect(sentBody(fetchMock, checkoutCall)).toEqual({
      projectSlug: 'acme',
      path: API_REPO.root,
      branch: 'feature',
      create: true,
    });
    // The mounted branch list re-reads; the folder's other reads are stale.
    await waitFor(() => expect(branchReads()).toBe(2));
    for (const read of ['git-status', 'git-log', 'coding-diff']) {
      expect(
        queryClient.getQueryState([read, API_REPO.root])?.isInvalidated,
      ).toBe(true);
      // Another folder's reads are not this write's to refresh.
      expect(queryClient.getQueryState([read, other])?.isInvalidated).toBe(
        false,
      );
    }
  });

  test('commit names the Project, the repository only as a selection inside it, and refreshes that folder', async () => {
    const commit: GitCommitResult = { sha: 'abc1234' };
    const fetchMock = stubFetch(() =>
      json(200, { success: true, data: commit }),
    );
    const queryClient = client();
    seedGitReads(queryClient);
    const { result } = renderHook(
      () =>
        useGitCommitMutation({
          projectSlug: 'acme',
          workingDir: API_REPO.root,
        }),
      { wrapper: wrapperFor(queryClient) },
    );
    let answer: GitCommitResult | undefined;
    await act(async () => {
      answer = await result.current.mutateAsync({
        message: 'change',
        ...SHOWN,
      });
    });
    expect(answer).toEqual(commit);
    expect(urls(fetchMock)).toEqual([`${ORIGIN}/api/coding/git/commit`]);
    expect(sentBody(fetchMock)).toEqual({
      projectSlug: 'acme',
      path: API_REPO.root,
      message: 'change',
      ...SHOWN,
    });
    expectOnlyFolderRefreshed(queryClient);
  });

  test.each(['open', 'closed'])(
    'commit refreshes the %s worktree diff without another manual refresh',
    async (pane) => {
      const location = { projectSlug: 'acme', workingDir: API_REPO.root };
      const queryClient = client();
      queryClient.setQueryDefaults(['coding-diff'], { refetchOnMount: false });
      const wrapper = wrapperFor(queryClient);
      let dirty = true;
      const fetchMock = stubFetch((url) => {
        if (url.endsWith('/git/commit')) {
          dirty = false;
          return json(200, { success: true, data: { sha: 'abc1234' } });
        }
        if (!url.includes('/git/diff?')) throw new Error('Unexpected read');
        return json(200, {
          success: true,
          data: { diff: dirty ? '+draft' : '' },
        });
      });
      const openDiff = () =>
        renderHook(() => useCodingDiffQuery(location, ORIGIN), { wrapper });
      let diff = openDiff();
      await waitFor(() => expect(diff.result.current.data).toBe('+draft'));
      if (pane === 'closed') diff.unmount();
      const commit = renderHook(() => useGitCommitMutation(location), {
        wrapper,
      });
      await act(async () => {
        await commit.result.current.mutateAsync({
          message: 'save draft',
          ...SHOWN,
        });
      });
      if (pane === 'closed') diff = openDiff();
      await waitFor(() => expect(diff.result.current.data).toBe(''));
      expect(
        urls(fetchMock).filter((url) => url.includes('/git/diff?')),
      ).toHaveLength(2);
    },
  );

  test('both diff readers preserve a standalone jj refusal', async () => {
    const location = { projectSlug: 'acme', workingDir: API_REPO.root };
    stubFetch(() =>
      json(409, { success: false, code: 'uses-jj', error: 'No Git diff' }),
    );
    for (const read of [fetchCodingChanges, fetchCodingDiff]) {
      await expect(read(location, ORIGIN)).rejects.toMatchObject({
        name: 'StationHttpError',
        status: 409,
        code: 'uses-jj',
      });
    }
  });

  test('only a reader that can name missing files accepts a partial patch', async () => {
    const location = { projectSlug: 'acme', workingDir: API_REPO.root };
    const fetchMock = stubFetch(() =>
      json(200, { success: true, data: { diff: '+a', undrawn: ['.env'] } }),
    );
    expect(await fetchCodingDiff(location, ORIGIN)).toBe('+a');
    expect(await fetchCodingChanges(location, ORIGIN)).toMatchObject({
      diff: '+a',
      undrawn: ['.env'],
    });
    expect(
      urls(fetchMock).map((url) => new URL(url).searchParams.get('undrawn')),
    ).toEqual([null, 'named']);
  });

  test("a refused commit rejects with the server's sentence, naming the files", async () => {
    const error =
      'Not committed: .env (environment file) looks like secrets. Add them to .gitignore or remove them, then commit again';
    stubFetch(() =>
      json(409, {
        success: false,
        code: 'secrets',
        error,
        files: [{ path: '.env', reason: 'environment file' }],
        details: { files: [{ path: '.env', reason: 'environment file' }] },
      }),
    );
    const { result } = renderHook(
      () => useGitCommitMutation({ projectSlug: 'acme', workingDir: '/w' }),
      {
        wrapper: wrapperFor(client()),
      },
    );
    act(() => result.current.mutate({ message: 'change', ...SHOWN }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe(error);
    expect(result.current.error).toBeInstanceOf(StationHttpError);
    expect(result.current.error).toMatchObject({
      status: 409,
      code: 'secrets',
      details: { files: [{ path: '.env', reason: 'environment file' }] },
    });
  });

  test('a validation refusal reaches the caller with its reason, not "Validation failed" alone', async () => {
    // The shape the shared zod middleware answers a rejected body with.
    stubFetch(() =>
      json(400, {
        success: false,
        error: 'Validation failed',
        details: {
          formErrors: [],
          fieldErrors: { branch: ['Branch name is required'] },
        },
      }),
    );
    const { result } = renderHook(
      () => useGitCheckoutMutation({ projectSlug: 'acme', workingDir: '/w' }),
      {
        wrapper: wrapperFor(client()),
      },
    );
    act(() => result.current.mutate({ branch: '' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe('Branch name is required');
  });

  test('push names the Project, returns the remote it pushed to, and refreshes that folder', async () => {
    const push: GitPushResult = { output: 'main -> main', remote: 'origin' };
    const fetchMock = stubFetch(() => json(200, { success: true, data: push }));
    const queryClient = client();
    seedGitReads(queryClient);
    const { result } = renderHook(
      () =>
        useGitPushMutation({ projectSlug: 'acme', workingDir: API_REPO.root }),
      { wrapper: wrapperFor(queryClient) },
    );
    let answer: GitPushResult | undefined;
    await act(async () => {
      answer = await result.current.mutateAsync({ setUpstream: true });
    });
    expect(answer).toEqual(push);
    expect(urls(fetchMock)).toEqual([`${ORIGIN}/api/coding/git/push`]);
    expect(sentBody(fetchMock)).toEqual({
      projectSlug: 'acme',
      path: API_REPO.root,
      setUpstream: true,
    });
    expectOnlyFolderRefreshed(queryClient);
  });

  test('a push answer from an older Station without `remote` still resolves', async () => {
    // Stations before SDK 0.8.0 answered with git's output alone.
    const push: GitPushResult = { output: 'main -> main' };
    stubFetch(() => json(200, { success: true, data: push }));
    const { result } = renderHook(
      () => useGitPushMutation({ projectSlug: 'acme', workingDir: '/w' }),
      { wrapper: wrapperFor(client()) },
    );
    let answer: GitPushResult | undefined;
    await act(async () => {
      answer = await result.current.mutateAsync({});
    });
    expect(answer).toEqual(push);
  });

  test('a write without a Project folder is refused before any request', async () => {
    const fetchMock = stubFetch(() => json(200, { success: true, data: {} }));
    const { result } = renderHook(
      () => ({
        checkout: useGitCheckoutMutation(null),
        commit: useGitCommitMutation({ projectSlug: '', workingDir: '/w' }),
        push: useGitPushMutation({ projectSlug: 'acme', workingDir: '' }),
      }),
      { wrapper: wrapperFor(client()) },
    );
    await act(async () => {
      await expect(
        result.current.checkout.mutateAsync({ branch: 'main' }),
      ).rejects.toThrow('Choose a Project folder');
      await expect(
        result.current.commit.mutateAsync({ message: 'x', ...SHOWN }),
      ).rejects.toThrow('Choose a Project folder');
      await expect(result.current.push.mutateAsync({})).rejects.toThrow(
        'Choose a Project folder',
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([
    ['commit', 'Only the Station operator can commit from Station.'],
    ['push', 'Only the Station operator can push from Station.'],
  ] as const)(
    'a non-operator %s is refused by the server, and the refusal reaches the caller',
    async (write, error) => {
      // The SDK grants nothing: it sends the request and reports the 403
      // `operatorOnly` answers with. Authorization is the server's.
      const fetchMock = stubFetch(() => json(403, { success: false, error }));
      const queryClient = client();
      queryClient.setQueryData(['git-status', '/w'], { seeded: true });
      const { result } = renderHook(
        () => ({
          commit: useGitCommitMutation({
            projectSlug: 'acme',
            workingDir: '/w',
          }),
          push: useGitPushMutation({ projectSlug: 'acme', workingDir: '/w' }),
        }),
        { wrapper: wrapperFor(queryClient) },
      );
      await act(async () => {
        await expect(
          write === 'commit'
            ? result.current.commit.mutateAsync({ message: 'x', ...SHOWN })
            : result.current.push.mutateAsync({}),
        ).rejects.toThrow(error);
      });
      expect(urls(fetchMock)).toEqual([`${ORIGIN}/api/coding/git/${write}`]);
      expect(fetchMock).toHaveBeenCalledOnce();
      // A refused push changed nothing. A refused commit reads the folder
      // again: the usual cause is that it no longer is what was shown.
      expect(
        queryClient.getQueryState(['git-status', '/w'])?.isInvalidated,
      ).toBe(write === 'commit');
    },
  );
});

test('files stay available to commit when their patch cannot be drawn, and the patch is an error, not empty', async () => {
  const files = [{ path: 'big.sql', change: 'changed', staged: true }];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      json(400, {
        success: false,
        error: 'Worktree diff unavailable: the patch exceeds 4 MiB',
        code: 'patch-unavailable',
        files,
        revision: 'e'.repeat(64),
      }),
    ),
  );
  const location = { projectSlug: 'acme', workingDir: API_REPO.root };
  const { result } = renderHook(
    () => ({
      list: useCodingChangesQuery(location, ORIGIN),
      patch: useCodingDiffQuery(location, ORIGIN),
    }),
    { wrapper: wrapperFor(client()) },
  );
  await waitFor(() => expect(result.current.list.data?.files).toEqual(files));
  expect(result.current.list.data?.revision).toBe('e'.repeat(64));
  expect(result.current.patch.isError).toBe(true);
  expect(result.current.patch.data).toBeUndefined();
  expect(fetch).toHaveBeenCalledOnce();
});
