/** @vitest-environment jsdom */
import { savePendingExchange } from '@kontourai/station-connect';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PageFrame } from '../../../components/page-frame';
import { GuestDeviceOnboarding } from '../GuestDeviceOnboarding';

const apiA = 'https://a.example.test';
const apiB = 'https://b.example.test';
const principalA = `human:deployment:${'a'.repeat(64)}`;
const principalB = `human:deployment:${'b'.repeat(64)}`;
const view = (name: string, slug = name.toLowerCase()) => ({
  version: 'station.member-project/v1',
  kind: 'member-project',
  id: `${slug}-id`,
  slug,
  name,
  description: `${name} description`,
  actions: ['view'],
});
const success = (data: unknown) => Response.json({ success: true, data });
const account = (id: string) =>
  Response.json({
    data: {
      principal: { id, kind: 'human', display: id },
      issuer: 'station:test',
      expiresAt: '2099-01-01T00:00:00.000Z',
      contacts: [],
    },
  });

// A browser keeps the record of a question under way there.
beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()));
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

test('keeps the canonical empty Project state usable after a narrow rerender', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) =>
      new URL(input).pathname === '/api/account-auth/session'
        ? Promise.resolve(account(principalA))
        : Promise.resolve(success([])),
    ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = (
    <QueryClientProvider client={client}>
      <GuestDeviceOnboarding
        apiBase={apiA}
        principalId={principalA}
        onAccountRequired={vi.fn()}
      />
    </QueryClientProvider>
  );
  const rendered = render(view);
  expect(
    await screen.findByText(
      'Projects are not currently shared with this account.',
    ),
  ).toBeTruthy();
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: 390,
  });
  window.dispatchEvent(new Event('resize'));
  rendered.rerender(view);
  expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
});

test('a late Station A response cannot repopulate Station B UI or query cache', async () => {
  let resolveA!: (response: Response) => void;
  const pendingA = new Promise<Response>((resolve) => {
    resolveA = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = new URL(input);
      if (url.pathname === '/api/account-auth/session')
        return Promise.resolve(
          account(url.origin === apiA ? principalA : principalB),
        );
      return url.origin === apiA
        ? pendingA
        : Promise.resolve(success([view('Beta')]));
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const onAccountRequired = vi.fn();
  const rendered = render(
    <QueryClientProvider client={client}>
      <GuestDeviceOnboarding
        key={`${apiA}:${principalA}`}
        apiBase={apiA}
        principalId={principalA}
        onAccountRequired={onAccountRequired}
      />
    </QueryClientProvider>,
  );
  rendered.rerender(
    <QueryClientProvider client={client}>
      <GuestDeviceOnboarding
        key={`${apiB}:${principalB}`}
        apiBase={apiB}
        principalId={principalB}
        onAccountRequired={onAccountRequired}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('Beta')).toBeTruthy();
  resolveA(success([view('Alpha')]));
  await waitFor(() =>
    expect(
      client.getQueryData(['guest-projects', apiA, principalA]),
    ).toBeUndefined(),
  );
  expect(screen.queryByText('Alpha')).toBeNull();
  expect(client.getQueryData(['guest-projects', apiB, principalB])).toEqual([
    view('Beta'),
  ]);
  expect(onAccountRequired).not.toHaveBeenCalled();
});

test('a Project removed during detail read leaves no stale detail in UI or cache', async () => {
  let resolveDetail!: (response: Response) => void;
  const pendingDetail = new Promise<Response>((resolve) => {
    resolveDetail = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session')
        return Promise.resolve(account(principalA));
      return path === '/api/projects/example'
        ? pendingDetail
        : Promise.resolve(success([view('Example Project', 'example')]));
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <GuestDeviceOnboarding
        apiBase={apiA}
        principalId={principalA}
        onAccountRequired={vi.fn()}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Example Project' }),
  );
  resolveDetail(
    Response.json(
      { success: false, error: 'Project not found' },
      { status: 404 },
    ),
  );
  expect(
    await screen.findByText(
      'Project details are unavailable. Shared Projects were refreshed.',
    ),
  ).toBeTruthy();
  expect(
    screen.queryByRole('region', { name: 'Example Project details' }),
  ).toBeNull();
  const state = client.getQueryState([
    'guest-project',
    apiA,
    principalA,
    'example',
    'example-id',
  ]);
  expect(state?.status).toBe('error');
  expect(state?.data).toBeUndefined();
});

test('a same-origin account replacement discards the in-flight Project response', async () => {
  let currentPrincipal = principalA;
  let resolveProjects!: (response: Response) => void;
  const pendingProjects = new Promise<Response>((resolve) => {
    resolveProjects = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/account-auth/session')
        return Promise.resolve(account(currentPrincipal));
      return pendingProjects;
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const onAccountRequired = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <GuestDeviceOnboarding
        apiBase={apiA}
        principalId={principalA}
        onAccountRequired={onAccountRequired}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      (fetch as ReturnType<typeof vi.fn>).mock.calls.some(([input]) =>
        String(input).endsWith('/api/projects'),
      ),
    ).toBe(true),
  );
  currentPrincipal = principalB;
  resolveProjects(success([view('Alpha')]));
  await waitFor(() => expect(onAccountRequired).toHaveBeenCalledOnce());
  expect(screen.queryByText('Alpha')).toBeNull();
  expect(
    client.getQueryData(['guest-projects', apiA, principalA]),
  ).toBeUndefined();
});

test('Device loss during detail read hides the whole catalogue and offers approval', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const path = new URL(input).pathname;
      if (path === '/api/projects/example')
        return Promise.resolve(new Response(null, { status: 401 }));
      if (path === '/api/account-auth/session')
        return Promise.resolve(
          Response.json({
            data: {
              principal: {
                id: `human:deployment:${'a'.repeat(64)}`,
                kind: 'human',
                display: 'Person A',
              },
              issuer: 'station:test',
              expiresAt: '2099-01-01T00:00:00.000Z',
              contacts: [],
            },
          }),
        );
      return Promise.resolve(success([view('Example Project', 'example')]));
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <GuestDeviceOnboarding
        apiBase={apiA}
        principalId={principalA}
        onAccountRequired={vi.fn()}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Example Project' }),
  );
  expect(
    await screen.findByRole('button', {
      name: 'Set up browser',
    }),
  ).toBeTruthy();
  expect(screen.queryByText('Example Project')).toBeNull();
  expect(
    screen.queryByText('This browser has view-only Project access.'),
  ).toBeNull();
});

test.each(['Project list', 'member link'])(
  'opens an explicitly shared Task through the %s',
  async (entry) => {
    const direct = entry === 'member link';
    const shareId = '11111111-1111-4111-8111-111111111111';
    let details = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const path = new URL(input).pathname;
        if (path === '/api/account-auth/session') return account(principalA);
        if (path === '/api/projects')
          return success([view('Example Project', 'example')]);
        if (path === '/api/projects/example') {
          details += 1;
          return success(view('Example Project', 'example'));
        }
        if (path.endsWith('/shared-work'))
          return success([
            {
              version: 'station.shared-project-task/v1',
              project: {
                stationId: 'station-1',
                localProjectId: 'example-id',
                localProjectSlug: 'example',
                portableProjectId: 'portable-example',
              },
              task: {
                id: 'task-1',
                title: 'Published Task',
                status: 'done',
                createdAt: '2026-09-20T00:00:00.000Z',
              },
              shareId,
              sharedAt: '2026-09-20T00:01:00.000Z',
            },
          ]);
        if (path.endsWith('/history')) return success({ kind: 'unavailable' });
        if (path.endsWith('/document'))
          return success({
            kind: 'snapshot',
            project: { id: 'example-id', slug: 'example' },
            task: { id: 'task-1', createdAt: '2026-09-20T00:00:00.000Z' },
            revision: 'revision-1',
            text: 'Published document text',
          });
        return new Response(null, { status: 500 });
      }),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <PageFrame
          spec={direct ? { title: 'Projects' } : null}
          routeIdentity="account-entry"
        >
          <GuestDeviceOnboarding
            destination={
              direct ? { projectId: 'example-id', shareId } : undefined
            }
            apiBase={apiA}
            principalId={principalA}
            onAccountRequired={vi.fn()}
          />
        </PageFrame>
      </QueryClientProvider>,
    );
    if (!direct) {
      fireEvent.click(
        await screen.findByRole('button', { name: 'Example Project' }),
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Published Task' }),
      );
    }
    expect(await screen.findByText('Published document text')).toBeTruthy();
    expect(details).toBe(direct ? 0 : 1);
    expect(
      screen.getByRole('tab', { name: 'Brief' }).getAttribute('aria-selected'),
    ).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(
      await screen.findByText('Shared history is unavailable.'),
    ).toBeTruthy();
    if (direct) {
      const taskNav = within(
        screen.getByRole('navigation', { name: 'Shared Task' }),
      );
      expect(
        taskNav.getByRole('button', { name: 'Refresh shared Tasks' }),
      ).toBeTruthy();
      const back = taskNav.getByRole('button', { name: 'Shared Tasks' });
      expect(back.textContent?.trim()).toBe('Tasks');
      fireEvent.click(back);
    } else fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Published Task' }),
      ),
    );
    await waitFor(() => expect(details).toBeGreaterThan(0));
    expect(await screen.findByText('Example Project description')).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Published Task' }),
    );
    const projectNav = within(
      screen.getByRole('navigation', { name: 'Shared Project' }),
    );
    expect(
      projectNav.getByRole('button', { name: 'Refresh Project' }),
    ).toBeTruthy();
    fireEvent.click(
      projectNav.getByRole('button', { name: 'All shared Projects' }),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Example Project' }),
      ),
    );
    expect(screen.queryByText('Published document text')).toBeNull();
  },
);

test.each(['retained', 'revoked', 'replaced'] as const)(
  'withdrawal offers only a freshly admitted Project (membership %s)',
  async (outcome) => {
    const oldUrl = window.location.href;
    const previous = view('Former name', 'example');
    const current = view('Current name', 'example');
    const shareId = '11111111-1111-4111-8111-111111111111';
    let finish!: (response: Response) => void;
    const refresh = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    let reads = 0;
    let listings = 0;
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: string) => {
      const path = new URL(input).pathname;
      requests.push(path);
      if (path === '/api/account-auth/session') return account(principalA);
      if (path === '/api/projects')
        return ++reads === 1 ? success([previous]) : refresh;
      if (path === '/api/projects/example/shared-work') {
        listings++;
        return success([]);
      }
      if (path === '/api/projects/example') return success(current);
      if (path === '/api/tool-library/access')
        return Response.json({
          success: true,
          principalId: principalA,
          data: {
            principalId: principalA,
            station: { operator: false, name: 'Pilot' },
            projects: [{ ...current, role: 'viewer', canManageAgents: false }],
          },
        });
      throw new Error(`Unexpected recovery request ${path}`);
    });
    window.history.replaceState(
      null,
      '',
      `/account#project=${previous.id}&share=${shareId}`,
    );
    try {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <GuestDeviceOnboarding
            apiBase={apiA}
            principalId={principalA}
            destination={{ projectId: previous.id, shareId }}
            onAccountRequired={vi.fn()}
          />
        </QueryClientProvider>,
      );
      await waitFor(() => expect(reads).toBe(2));
      expect(screen.queryByText(/Former name|Browse shared Tasks/)).toBeNull();
      expect(window.location.hash).toBe('');
      expect(listings).toBe(1);
      finish(
        success(
          outcome === 'retained'
            ? [view('Another Project', 'another'), current]
            : outcome === 'replaced'
              ? [{ ...current, id: 'replacement-id' }]
              : [],
        ),
      );
      await screen.findByText('This Task is unavailable.');
      expect(screen.queryByText(/Former name/)).toBeNull();
      expect(requests).not.toContain('/api/projects/example');
      if (outcome === 'retained') {
        const choices = within(screen.getByRole('list')).getAllByRole('button');
        expect(choices.map((choice) => choice.textContent)).toEqual([
          'Browse shared Tasks · Current name',
          'Another Project',
        ]);
        fireEvent.click(choices[0]);
        await screen.findByText(
          'Tasks are not currently shared from this Project.',
        );
        expect(listings).toBe(2);
        expect(window.location.hash).toBe('#project=example-id');
        expect(screen.queryByText('This Task is unavailable.')).toBeNull();
      } else {
        expect(
          screen.queryByRole('button', { name: /Browse shared Tasks/ }),
        ).toBeNull();
        expect(listings).toBe(1);
      }
      expect(requests.some((path) => path.includes('/shared-work/'))).toBe(
        false,
      );
    } finally {
      window.history.replaceState(null, '', oldUrl);
    }
  },
);

test('a failed Project check only asks for a retry, never another approval', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 429 }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <GuestDeviceOnboarding
        apiBase={apiA}
        principalId={principalA}
        onAccountRequired={vi.fn()}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(screen.queryByText(/approve this browser/)).toBeNull();
});

test('only this account’s admin role on this exact Project opens the independent access read', async () => {
  const project = view('Example');
  const client = new QueryClient();
  const administration = vi.fn();
  let role = 'commenter';
  let actor = principalA;
  let slug = project.slug;
  vi.stubGlobal('fetch', async (input: string) => {
    const path = new URL(input).pathname;
    if (path === '/api/account-auth/session') return account(principalA);
    if (path === '/api/projects') return success([project]);
    if (path === '/api/projects/example') return success(project);
    if (path.endsWith('/shared-work')) return success([]);
    if (path === '/api/tool-library/access')
      return Response.json({
        principalId: principalA,
        success: true,
        data: {
          principalId: actor,
          station: { operator: false, name: 'Pilot' },
          projects: [
            { ...project, id: 'different', role: 'admin' },
            { ...project, slug, role, canManageAgents: false },
          ],
        },
      });
    if (path === '/api/projects/example/access') {
      administration();
      return new Response(null, { status: 403 });
    }
    return new Response(null, { status: 500 });
  });
  render(
    <QueryClientProvider client={client}>
      <GuestDeviceOnboarding
        apiBase={apiA}
        principalId={principalA}
        destination={{ projectId: project.id }}
        onAccountRequired={vi.fn()}
      />
    </QueryClientProvider>,
  );
  await screen.findByText('Commenter');
  const refresh = screen.getByRole('button', { name: 'Refresh Project' });
  actor = principalB;
  role = 'admin';
  fireEvent.click(refresh);
  await screen.findByText('Access unavailable');
  expect(screen.queryByText('Admin')).toBeNull();
  expect(administration).not.toHaveBeenCalled();
  actor = principalA;
  role = 'commenter';
  fireEvent.click(refresh);
  await screen.findByText('Commenter');
  expect(administration).not.toHaveBeenCalled();
  slug = 'another';
  role = 'admin';
  fireEvent.click(refresh);
  await waitFor(() => expect(screen.getAllByText('Admin')).toHaveLength(2));
  expect(administration).not.toHaveBeenCalled();
  slug = project.slug;
  fireEvent.click(refresh);
  await screen.findByText(/management is limited to Project admins/);
  expect(administration).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: /Invite/ })).toBeNull();
});

const waitingFor = (accountId: string, left = 240_000) =>
  savePendingExchange({
    endpoint: window.location.origin,
    matchNumber: '306156',
    offerId: 'offer-1',
    proof: 'proof-1',
    requestId: 'request-1',
    expiresAt: Date.now() + left,
    browserSession: true,
    requestKind: 'direct',
    clientInstanceId: '11111111-1111-4111-8111-111111111111',
    accountId,
    requireAccountBinding: true,
    requiredAccountBinding: {
      issuer: 'station:test',
      subject: 'subject',
      displayName: 'Casey',
    },
  });

test.each([
  ['the account that asked', principalA, true],
  ['another account in the same browser', principalB, false],
])('after a reload %s: the wait is shown %#', async (_who, asked, shown) => {
  waitingFor(asked);
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL) => {
      const { pathname } = new URL(String(input), window.location.origin);
      calls.push(pathname);
      if (pathname === '/api/account-auth/session')
        return Promise.resolve(account(principalA));
      if (pathname === '/api/projects')
        return Promise.resolve(new Response(null, { status: 401 }));
      return new Promise<Response>(() => {});
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <GuestDeviceOnboarding
        apiBase={apiA}
        principalId={principalA}
        onAccountRequired={vi.fn()}
      />
    </QueryClientProvider>,
  );
  if (shown) {
    expect(await screen.findByText(/^Waiting for approval/)).toBeTruthy();
    expect(screen.getByText(/306\s?156/)).toBeTruthy();
    expect(screen.queryByText(/close this tab/)).toBeNull();
    expect(screen.queryByText(/Keep this page open/)).toBeNull();
    // It asks Station by itself, and doesn't ask for access a second time.
    await waitFor(() =>
      expect(calls.some((path) => path.endsWith('/pairing/exchange'))).toBe(
        true,
      ),
    );
    expect(calls.some((path) => path.endsWith('/access-request'))).toBe(false);
  } else {
    expect(
      await screen.findByRole('button', { name: 'Set up browser' }),
    ).toBeTruthy();
    expect(screen.queryByText(/306\s?156/)).toBeNull();
  }
});

test.each([
  ['the account that asked', principalA, true],
  ['another account in the same browser', principalB, false],
])(
  'a request that ran out while the page was closed, for %s',
  async (_who, asked, said) => {
    waitingFor(asked, -1_000);
    const asks: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL) => {
        const { pathname } = new URL(String(input), window.location.origin);
        if (pathname === '/api/account-auth/session')
          return Promise.resolve(account(principalA));
        if (pathname === '/api/projects')
          return Promise.resolve(new Response(null, { status: 401 }));
        asks.push(pathname);
        return new Promise<Response>(() => {});
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <GuestDeviceOnboarding
          apiBase={apiA}
          principalId={principalA}
          onAccountRequired={vi.fn()}
        />
      </QueryClientProvider>,
    );
    if (!said) {
      await screen.findByRole('button', { name: 'Set up browser' });
      expect(screen.queryByText('This request has expired')).toBeNull();
      return;
    }
    expect(await screen.findByText('This request has expired')).toBeTruthy();
    expect(asks).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    // It asks the Station what it can do, and then for access.
    await waitFor(() => expect(asks).not.toEqual([]));
    expect(
      await screen.findByRole('button', { name: 'Sending request…' }),
    ).toBeTruthy();
    expect(screen.queryByText('This request has expired')).toBeNull();
  },
);
