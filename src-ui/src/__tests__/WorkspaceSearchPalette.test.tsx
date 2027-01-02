// @vitest-environment jsdom
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import WorkspaceSearchPalette, {
  type GlobalFindShell,
} from '../components/search/WorkspaceSearchPalette';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { stationQueryDefaults } from '../lib/queryDefaults';
import {
  KnowledgeSearchPanel,
  useKnowledgeSources,
} from '../views/KnowledgeSearchPanel';

let active: { apiBase: string; authorityKey: string; isCurrent: () => boolean };
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => active,
}));
vi.mock('../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Fixture Station',
}));
const clients: QueryClient[] = [];
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status === 200, data }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const scope = (authorityKey: string) => {
  const captured = {
    apiBase: 'https://station.test',
    authorityKey,
    isCurrent: () => active === captured,
  };
  return captured;
};
beforeEach(() => {
  active = scope('epoch-a');
  window.history.replaceState({}, '', '/');
  setClientCredentialResolver(() => ({
    origin: active.apiBase,
    requestAuthority: active,
  }));
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function result(kind: 'task' | 'message' = 'message') {
  return {
    version: UNIFIED_SEARCH_V1,
    key: `${kind}:qualified`,
    providerId: kind === 'task' ? 'station.tasks' : 'station.messages',
    owner: { kind: 'station', stationId: 'station-a' },
    id: 'exact-event',
    kind,
    scope: {
      projectId: 'alpha',
      ...(kind === 'message'
        ? { sessionId: 'historical-a' }
        : { taskId: 'task-a' }),
    },
    title: kind === 'task' ? 'Task with no query in title' : 'Agent response',
    snippet: 'cobalt excerpt',
    matchedFields: ['snippet'],
    currentness: { state: 'current', observedAt: '2026-09-04T00:00:00Z' },
    relevance: 0.8,
    openIntent:
      kind === 'message'
        ? {
            kind: 'session-message',
            sessionId: 'historical-a',
            matchedEventId: 'exact-event',
            messageId: 'legacy-anchor',
          }
        : { kind: 'task', taskId: 'task-a', projectId: 'alpha' },
  };
}
function search(kind: 'task' | 'message' = 'message') {
  return {
    version: UNIFIED_SEARCH_V1,
    state: 'partial',
    results: [result(kind)],
    sources: [
      {
        providerId: 'station.tasks',
        owner: { kind: 'station', stationId: 'station-a' },
        state: 'unavailable',
        reason: 'source-unavailable',
      },
      {
        providerId: 'station.messages',
        owner: { kind: 'station', stationId: 'station-a' },
        state: 'available',
      },
    ],
  };
}
function page(text = 'Canonical historical A text', nextContinuation?: string) {
  return {
    state: 'available',
    page: {
      sessionId: 'historical-a',
      matchedEventId: 'exact-event',
      role: 'assistant',
      text,
      contentRevision: 'a'.repeat(64),
      offset: 0,
      ...(nextContinuation ? { nextContinuation } : {}),
    },
  };
}
function Harness({
  onClose = vi.fn(),
  projectId,
  find,
}: {
  onClose?: () => void;
  projectId?: string;
  find?: GlobalFindShell;
}) {
  const [query, setQuery] = useState('cobalt');
  return (
    <WorkspaceSearchPalette
      find={find}
      projectId={projectId}
      projects={findShell.projects}
      query={query}
      onQueryChange={setQuery}
      onClose={onClose}
      onCommands={vi.fn()}
    />
  );
}
function mount(
  onClose?: () => void,
  projectId?: string,
  find?: GlobalFindShell,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <Harness onClose={onClose} projectId={projectId} find={find} />
    </QueryClientProvider>,
  );
}
test('an unknown Project names the scope problem without a Retry', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        {
          success: false,
          error: 'Unknown project',
          code: 'project_not_found',
        },
        { status: 400 },
      ),
    ),
  );
  mount(undefined, 'missing');
  expect(
    await screen.findByText("Can't find that project on this Station."),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
});

test('search rows use the labeled field and show Partial for the source that returned them', async () => {
  const page = search();
  page.results.push({
    ...page.results[0]!,
    key: 'second',
    title: 'Second message',
  });
  page.sources[1]!.state = 'partial';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(page)),
  );
  mount(undefined, 'alpha');
  expect(
    screen.getByRole('combobox', { name: "Search this project's work" }),
  ).toBeTruthy();
  const results = await screen.findAllByRole('option');
  expect(results).toHaveLength(2);
  expect(results.every((result) => result.classList.contains('menu-row'))).toBe(
    true,
  );
  expect(screen.getAllByText('Partial')).toHaveLength(1);
  expect(within(screen.getByRole('listbox')).queryByText('Partial')).toBeNull();
});

test('an unavailable search retries on the same Station', async () => {
  const transport = vi
    .fn()
    .mockImplementationOnce(async () => reply({}, 503))
    .mockImplementationOnce(async () => reply(search()));
  vi.stubGlobal('fetch', transport);
  mount();
  expect(
    await screen.findByText("Couldn't search Fixture Station"),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('option')).toBeTruthy();
});

test('server-ranked message survives local text mismatch, names partial source, resolves exact event and pages canonical text', async () => {
  let secondPageAttempts = 0;
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/search') return reply(search());
    const body = JSON.parse(String(init?.body));
    expect(body.sessionId).toBe('historical-a');
    expect(body.matchedEventId).toBe('exact-event');
    expect(body.messageId).toBeUndefined();
    if (path.endsWith('/resolve-open'))
      return reply({
        state: 'resolved',
        target: {
          kind: 'session-message',
          sessionId: body.sessionId,
          matchedEventId: body.matchedEventId,
          navigationMessageId: 'legacy-anchor',
        },
      });
    expect(path).toBe('/api/search/read-message');
    expect(body).toEqual({
      sessionId: 'historical-a',
      matchedEventId: 'exact-event',
      ...(body.continuation ? { continuation: 'next-page' } : {}),
    });
    if (body.continuation && secondPageAttempts++ === 0)
      return reply({ state: 'unavailable' });
    return reply(
      body.continuation
        ? page('Second canonical page')
        : page(undefined, 'next-page'),
    );
  });
  vi.stubGlobal('fetch', fetch);
  mount();
  expect(await screen.findByRole('option')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('combobox'));
  expect(screen.getByText('Tasks: unavailable')).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
  expect(
    (await screen.findByRole('region', { name: 'Exact matched message' }))
      .textContent,
  ).toContain('Canonical historical A text');
  expect(screen.queryByText(/Agent:/)).toBeNull();
  expect(screen.getByText(/Text page 1/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.queryByText('Canonical historical A text')).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByText('Second canonical page')).toBeTruthy();
  expect(secondPageAttempts).toBe(2);
  expect(screen.queryByText('Canonical historical A text')).toBeNull();
  expect(
    fetch.mock.calls.every(([url]) => !String(url).includes('/conversations/')),
  ).toBe(true);
});
test('query change and repeated Enter cannot publish a superseded message open', async () => {
  let finish!: (response: Response) => void;
  const fetch = vi.fn((input: RequestInfo | URL) =>
    String(input).endsWith('/resolve-open')
      ? new Promise<Response>((resolve) => {
          finish = resolve;
        })
      : Promise.resolve(reply(search())),
  );
  vi.stubGlobal('fetch', fetch);
  mount();
  await screen.findByRole('option');
  const input = screen.getByRole('combobox');
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  expect(
    fetch.mock.calls.filter(([url]) => String(url).endsWith('/resolve-open')),
  ).toHaveLength(1);
  fireEvent.change(input, { target: { value: 'different' } });
  await act(async () => {
    finish(
      reply({
        state: 'resolved',
        target: {
          kind: 'session-message',
          sessionId: 'historical-a',
          matchedEventId: 'exact-event',
          navigationMessageId: 'legacy-anchor',
        },
      }),
    );
  });
  expect(screen.queryByText('Matched message')).toBeNull();
  expect(
    fetch.mock.calls.some(([url]) => String(url).endsWith('/read-message')),
  ).toBe(false);
});
test('a delayed dirty-state guard checks authority before requesting an exact Task open', async () => {
  let proceed!: () => void;
  const unregister = navigationStore.registerNavigationGuard(
    Symbol('search-dirty'),
    (next) => {
      proceed = next;
    },
  );
  const fetch = vi.fn().mockImplementation(async () => reply(search('task')));
  vi.stubGlobal('fetch', fetch);
  try {
    mount();
    await screen.findByRole('option');
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    await waitFor(() => expect(proceed).toBeTypeOf('function'));
    active = scope('epoch-b');
    await act(async () => {
      proceed();
    });
    expect(
      fetch.mock.calls.some(([url]) => String(url).endsWith('/resolve-open')),
    ).toBe(false);
    expect(window.location.pathname).toBe('/');
  } finally {
    unregister();
  }
});

test('authority replacement during exact-page read suppresses old text and permits a fresh scoped search', async () => {
  let finish!: (response: Response) => void;
  const fetch = vi.fn((input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/read-message'))
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    if (path.endsWith('/resolve-open'))
      return Promise.resolve(
        reply({
          state: 'resolved',
          target: {
            kind: 'session-message',
            sessionId: 'historical-a',
            matchedEventId: 'exact-event',
            navigationMessageId: 'legacy-anchor',
          },
        }),
      );
    return Promise.resolve(reply(search()));
  });
  vi.stubGlobal('fetch', fetch);
  const view = mount();
  await screen.findByRole('option');
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  active = scope('epoch-b');
  view.rerender(
    <QueryClientProvider client={clients[0]!}>
      <Harness />
    </QueryClientProvider>,
  );
  await act(async () => {
    finish(reply(page('SECRET FROM OLD AUTHORITY')));
  });
  expect(screen.queryByText('SECRET FROM OLD AUTHORITY')).toBeNull();
  expect(screen.queryByText('Matched message')).toBeNull();
  expect(await screen.findByRole('option')).toBeTruthy();
});

test('a denied exact open keeps the palette and does not read another message', async () => {
  const fetch = vi.fn((input: RequestInfo | URL) =>
    Promise.resolve(
      reply(
        String(input).endsWith('/resolve-open')
          ? { state: 'not-found' }
          : search(),
      ),
    ),
  );
  vi.stubGlobal('fetch', fetch);
  mount();
  await screen.findByRole('option');
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
  expect(
    await screen.findByText(
      'Couldn’t open this message. You may no longer have access to it.',
    ),
  ).toBeTruthy();
  expect(
    fetch.mock.calls.some(([url]) => String(url).endsWith('/read-message')),
  ).toBe(false);
});

test('a new query never inherits completed source or empty verdicts during debounce', async () => {
  let finish!: (response: Response) => void;
  const complete = {
    ...search(),
    state: 'complete',
    sources: search().sources.map(({ providerId, owner }) => ({
      providerId,
      owner,
      state: 'available',
    })),
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(reply(search()))
    .mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
  vi.stubGlobal('fetch', fetch);
  mount();
  await screen.findByRole('option');
  expect(screen.getByText('Tasks: unavailable')).toBeTruthy();
  expect(screen.queryByText('Messages: available')).toBeNull();
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'new query' },
  });
  expect(screen.queryByRole('option')).toBeNull();
  expect(screen.queryByText('Tasks: unavailable')).toBeNull();
  expect(screen.queryByText('No matching work on this Station')).toBeNull();
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  expect(screen.queryByText('No matching work on this Station')).toBeNull();
  await act(async () => {
    finish(reply({ ...complete, results: [] }));
  });
  expect(
    await screen.findByText('No matching work on this Station'),
  ).toBeTruthy();
});

test.each([
  ['restricted', 'Access to these results is restricted.'],
  ['stale', 'Search results may be out of date.'],
  ['partial', 'Only some results are available.'],
])(
  'Project search explains a %s response without source warnings',
  async (state, message) => {
    vi.stubGlobal('fetch', async () =>
      reply({ ...search(), state, results: [], sources: [] }),
    );
    mount(undefined, 'alpha');
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/No matching work/)).toBeNull();
  },
);

test('a Project search can retry an unavailable response without losing its scope', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      reply({
        version: UNIFIED_SEARCH_V1,
        state: 'unavailable',
        sources: [],
        results: [],
      }),
    )
    .mockResolvedValueOnce(reply(search()));
  vi.stubGlobal('fetch', fetch);
  mount(undefined, 'alpha');
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByRole('option', { name: /Agent response/ });
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({
    query: 'cobalt',
    filters: { projectId: 'alpha' },
  });
});

test('Project search sends its scope to the authoritative search route', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(new URL(String(input)).pathname).toBe('/api/search');
    expect(JSON.parse(String(init?.body)).filters.projectId).toBe('alpha');
    return reply(search());
  });
  vi.stubGlobal('fetch', fetch);
  mount(undefined, 'alpha');
  expect(screen.getByRole('heading', { name: 'Search project' })).toBeTruthy();
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getByRole('option', { name: /Agent response/ })).toBeTruthy(),
  );
});

const findShell: GlobalFindShell = {
  openChats: [],
  showSession: vi.fn(),
  commands: [
    {
      id: 'action:cobalt',
      label: 'Cobalt action',
      group: 'Commands',
      run: vi.fn(),
    },
  ],
  frecency: [],
  runCommand: vi.fn(),
  projects: [
    { id: 'project-alpha-id', slug: 'alpha', name: 'Alpha Project' },
    { slug: 'beta', name: 'Beta Project' },
  ],
  connectedSearch: vi.fn(),
  notice: null,
  settingsState: 'idle',
};
test('the chats are there each time the search opens', async () => {
  const chat = {
    id: 'berth-chat',
    title: 'Berth list',
    agentSlug: 'agent',
    updatedAt: '2026-09-01',
    messageCount: 1,
    mutable: true,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      new URL(String(input)).pathname === '/api/conversations'
        ? reply({ items: [chat], hasMore: false })
        : reply({ ...search(), results: [] }),
    ),
  );
  // The app's own defaults: they decide what a second opening reads.
  const client = new QueryClient({
    defaultOptions: { queries: { ...stationQueryDefaults(), retry: false } },
  });
  clients.push(client);
  for (let opening = 0; opening < 2; opening += 1) {
    const view = render(
      <QueryClientProvider client={client}>
        <Harness find={findShell} />
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Search' }), {
      target: { value: 'berth' },
    });
    await screen.findByRole('option', { name: /Open chat/ });
    view.unmount();
  }
});
test('late work results keep the selected shell row and exact message Back restores the selected option', async () => {
  let finishSearch!: (response: Response) => void;
  const hit = { ...result(), title: 'Cobalt' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/conversations')
        return reply({ items: [], hasMore: false });
      if (path === '/api/search')
        return new Promise<Response>((resolve) => {
          finishSearch = resolve;
        });
      if (path === '/api/search/resolve-open')
        return reply({
          state: 'resolved',
          target: {
            kind: 'session-message',
            sessionId: 'historical-a',
            matchedEventId: 'exact-event',
            navigationMessageId: 'legacy-anchor',
          },
        });
      expect(path).toBe('/api/search/read-message');
      return reply(page());
    }),
  );
  mount(undefined, undefined, findShell);
  const input = screen.getByRole('combobox', { name: 'Search' });
  const command = screen.getByRole('option', { name: /Cobalt action/i });
  expect(input.getAttribute('aria-activedescendant')).toBe(command.id);
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  await waitFor(() => expect(finishSearch).toBeTypeOf('function'));
  await act(async () => finishSearch(reply({ ...search(), results: [hit] })));
  const message = await screen.findByRole('option', {
    name: /read matched message/i,
  });
  expect(
    [...message.querySelectorAll('mark')].map((mark) => mark.textContent),
  ).toContain('cobalt');
  expect(within(screen.getByRole('listbox')).getAllByRole('option')[0]).toBe(
    command,
  );
  expect(input.getAttribute('aria-activedescendant')).toBe(command.id);
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(input.getAttribute('aria-activedescendant')).toBe(message.id);
  const list = screen.getByRole('listbox');
  list.scrollTop = 64;
  fireEvent.scroll(list);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(
    await screen.findByRole('region', { name: 'Exact matched message' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back to search' }));
  const restored = screen.getByRole('combobox', {
    name: 'Search',
  }) as HTMLInputElement;
  expect(restored.value).toBe('cobalt');
  expect(restored.getAttribute('aria-activedescendant')).toBe(
    screen.getByRole('option', { name: /read matched message/i }).id,
  );
  expect(screen.getByRole('listbox').scrollTop).toBe(64);
});
test.each([false, true])(
  'work search shows the Project name in both surfaces (global find %s)',
  async (globalFind) => {
    const page = search('task');
    page.results[0]!.scope.projectId = 'project-alpha-id';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (new URL(String(input)).pathname === '/api/search')
          return reply(page);
        return reply([]);
      }),
    );
    mount(undefined, undefined, globalFind ? findShell : undefined);
    const found = await screen.findByRole('option', {
      name: /Task with no query in title/,
    });
    expect(within(found).getByText('Task · Alpha Project')).toBeTruthy();
    expect(found.textContent).not.toContain('project-alpha-id');
  },
);

test('Global find can widen an unknown Project search without losing its query', async () => {
  const requests: Array<string | undefined> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input)).pathname !== '/api/search') return reply([]);
      const body = JSON.parse(String(init?.body));
      expect(body.query).toBe('cobalt');
      requests.push(body.filters.projectId);
      if (body.filters.projectId)
        return Response.json(
          {
            success: false,
            error: 'Unknown project',
            code: 'project_not_found',
          },
          { status: 400 },
        );
      return reply(search('task'));
    }),
  );
  mount(undefined, 'missing', findShell);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Search all projects' }),
  );
  await screen.findByRole('option', { name: /Task with no query in title/ });
  expect(requests).toEqual(['missing', undefined]);
  expect(
    screen.getByRole('combobox', { name: 'Project scope' }),
  ).toHaveProperty('value', '');
});

test('Project search filters chats by Project, widens in place and preserves the query', async () => {
  const chats = ['alpha', 'beta'].map((slug) => ({
    id: slug,
    source: 'store',
    title: `${slug} cobalt`,
    agentSlug: 'agent',
    projectSlug: slug,
    createdAt: '2026-01-01',
    updatedAt: '2026-02-01',
    messageCount: 1,
    mutable: true,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/conversations')
        return reply({ items: chats, hasMore: false });
      expect(path).toBe('/api/search');
      return reply(search());
    }),
  );
  mount(undefined, 'alpha', {
    ...findShell,
    openChats: [
      {
        sessionId: 'tab-a',
        conversationId: 'alpha',
        label: 'alpha cobalt',
        projectSlug: 'alpha',
      },
    ],
    commands: [
      ...findShell.commands,
      { id: 'chat:tab-a', label: 'alpha cobalt', group: 'Chats', run: vi.fn() },
    ],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Chats' }));
  expect(
    await screen.findByRole('option', { name: /alpha cobalt/i }),
  ).toBeTruthy();
  expect(screen.queryByRole('option', { name: /beta cobalt/i })).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: 'Project scope' }), {
    target: { value: '' },
  });
  expect(
    await screen.findByRole('option', { name: /beta cobalt/i }),
  ).toBeTruthy();
  expect(
    (screen.getByRole('combobox', { name: 'Search' }) as HTMLInputElement)
      .value,
  ).toBe('cobalt');
});

test('an exact Task ID outranks a shell prefix until the user moves the selection', async () => {
  const task = {
    ...result('task'),
    openIntent: { kind: 'task', taskId: 'cobalt', projectId: 'alpha' },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/conversations')
        return reply({ items: [], hasMore: false });
      expect(path).toBe('/api/search');
      return reply({ ...search('task'), results: [task] });
    }),
  );
  mount(undefined, undefined, findShell);
  const input = screen.getByRole('combobox', { name: 'Search' });
  expect(input.getAttribute('aria-activedescendant')).toBe(
    screen.getByRole('option', { name: /Cobalt action/i }).id,
  );
  const row = await screen.findByRole('option', { name: /Open Task/i });
  expect(input.getAttribute('aria-activedescendant')).toBe(row.id);
  expect(within(screen.getByRole('listbox')).getAllByRole('option')[0]).toBe(
    row,
  );
});
test('a Station-wide work search outage reports unavailable with a retry while commands remain usable', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/conversations')
        return reply({ items: [], hasMore: false });
      expect(path).toBe('/api/search');
      return reply({
        version: UNIFIED_SEARCH_V1,
        state: 'unavailable',
        sources: [],
        results: [],
      });
    }),
  );
  mount(undefined, undefined, findShell);
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(screen.queryByText('No matches')).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: /Cobalt action/i }));
  expect(findShell.runCommand).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'action:cobalt' }),
  );
});

test('read-only chat selection opens the authorized current session for that conversation', async () => {
  const chat = {
    id: 'durable-conversation',
    agentSlug: 'retired-agent',
    title: 'Cobalt release',
    source: 'runtime',
    controlMode: 'read-only-attached',
    updatedAt: '2026-09-01',
    messageCount: 2,
    mutable: false,
  };
  const showSession = vi.fn();
  const onClose = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/conversations')
        return reply({ items: [chat], hasMore: false });
      if (path === '/api/search') return reply(search());
      expect(path).toBe('/api/conversations/durable-conversation/open');
      return reply({
        status: 'resolved',
        conversation: chat,
        currentSessionId: 'different-execution',
        canContinue: false,
        recoveryActions: [],
        transcript: { owner: 'runtime', available: true, messageCount: 2 },
        answerability: { answerable: true },
      });
    }),
  );
  mount(onClose, undefined, { ...findShell, showSession });
  fireEvent.click(
    await screen.findByRole('option', {
      name: /cobalt release.*read session/i,
    }),
  );
  await waitFor(() =>
    expect(showSession).toHaveBeenCalledWith('different-execution'),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('a literal command, chat title and matched work precede a Settings keyword hit', async () => {
  const chat = {
    id: 'release-chat',
    title: 'Cobalt release checklist',
    agentSlug: 'reviewer',
    updatedAt: '2026-09-01',
    messageCount: 1,
    mutable: true,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/conversations')
        return reply({ items: [chat], hasMore: false });
      expect(path).toBe('/api/search');
      return reply({
        ...search(),
        state: 'complete',
        sources: search().sources.map((source) => ({
          ...source,
          state: 'available',
          reason: undefined,
        })),
        results: [result('task'), result('message')],
      });
    }),
  );
  mount(undefined, undefined, {
    ...findShell,
    ask: {
      id: 'ask:station',
      label: 'Ask Station about “cobalt”',
      group: 'Ask',
      run: vi.fn(),
    },
    commands: [
      { id: 'action:cobalt', group: 'Commands', label: 'Cobalt', run: vi.fn() },
      {
        id: 'setting:palette',
        group: 'Settings',
        label: 'Default colors',
        keywords: ['cobalt'],
        run: vi.fn(),
      },
    ],
  });
  const results = within(screen.getByRole('listbox'));
  const command = results.getByRole('option', { name: /Run command/ });
  const settings = results.getByRole('option', { name: /Default colors/ });
  const message = await results.findByRole('option', {
    name: /Read matched message/,
  });
  const task = results.getByRole('option', { name: /Open Task/ });
  const title = await results.findByRole('option', { name: /Open chat/ });
  expect(results.getAllByRole('option')).toEqual([
    command,
    title,
    task,
    message,
    settings,
  ]);
  expect(results.queryByRole('option', { name: /^Ask Station/ })).toBeNull();
});

test('a disabled global find option cannot run by click or Enter', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      expect(new URL(String(input)).pathname).toBe('/api/conversations');
      return reply({ items: [], hasMore: false });
    }),
  );
  const runCommand = vi.fn();
  mount(undefined, undefined, {
    ...findShell,
    runCommand,
    commands: [{ ...findShell.commands[0], group: 'Actions', disabled: true }],
  });
  const field = screen.getByRole('combobox', { name: 'Search' });
  fireEvent.change(field, { target: { value: '>cobalt' } });
  const disabled = screen.getByRole('option', { name: /Unavailable/ });
  expect(field.getAttribute('aria-activedescendant')).toBe(disabled.id);
  fireEvent.click(disabled);
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(runCommand).not.toHaveBeenCalled();
});

test('search finds a recorded branch and pages to file history without repeating a continued chat', async () => {
  const recorded = {
    id: 'durable',
    source: 'runtime',
    title: 'Release prep',
    agentSlug: 'writer',
    observedWorkspace: { branch: 'fix/cobalt' },
    updatedAt: '2026-12-02',
  };
  let attempts = 0;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/search')
      return reply({ ...search(), results: [] });
    if (url.pathname !== '/api/conversations') throw new Error(url.pathname);
    if (url.searchParams.get('source') === 'runtime')
      return reply({
        items: [recorded],
        hasMore: false,
        fileHistoryAvailable: true,
      });
    if (
      url.searchParams.get('source') === 'store' &&
      url.searchParams.get('excludeRuntime') === 'true'
    ) {
      if (attempts++ === 0) return reply({}, 503);
      return reply({
        items: [
          {
            id: 'durable',
            source: 'store',
            title: 'Cobalt stale file',
            updatedAt: '2026-12-01',
          },
          {
            id: 'saved',
            source: 'store',
            title: 'Cobalt draft',
            updatedAt: '2026-11-28',
          },
        ],
        hasMore: false,
      });
    }
    return reply({ items: [], hasMore: true });
  });
  mount(undefined, undefined, findShell);
  expect(
    await screen.findByRole('option', { name: /Release prep/ }),
  ).toBeTruthy();
  expect(
    screen.getByRole('option', { name: /Release prep/ }).textContent,
  ).toContain('fix/cobalt');
  fireEvent.click(screen.getByRole('button', { name: 'Load more chats' }));
  const retry = await screen.findByRole('button', { name: 'Retry chats' });
  expect(screen.getByRole('option', { name: /Release prep/ })).toBeTruthy();
  fireEvent.click(retry);
  expect(
    await screen.findByRole('option', { name: /Cobalt draft/ }),
  ).toBeTruthy();
  expect(screen.getByRole('option', { name: /Release prep/ })).toBeTruthy();
  expect(
    screen.queryByRole('option', { name: /Cobalt stale file/ }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Load more chats' })).toBeNull();
});

test('older chats remain visible while the next inventory page loads in All and after clearing the Chats filter', async () => {
  const chat = (index: number) => ({
    id: String(index),
    source: 'store',
    title: `Cobalt chat ${index}`,
    agentSlug: 'agent',
    updatedAt: '2026-12-01',
    createdAt: '2026-12-01',
    messageCount: 1,
    mutable: true,
  });
  let finishPage!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/search') return reply(search());
      if (url.pathname === '/api/tasks') return reply([]);
      expect(url.pathname).toBe('/api/conversations');
      if (url.searchParams.has('cursor'))
        return new Promise<Response>((resolve) => {
          finishPage = resolve;
        });
      return reply({
        items: Array.from({ length: 6 }, (_, i) => chat(i)),
        hasMore: true,
        nextCursor: 'next',
      });
    }),
  );
  mount(undefined, undefined, findShell);
  const input = screen.getByRole('combobox', {
    name: 'Search',
  }) as HTMLInputElement;
  expect(input.value).toBe('cobalt');
  expect(
    screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed'),
  ).toBe('true');
  const older = await screen.findByRole('option', { name: /Cobalt chat 5/ });
  fireEvent.click(screen.getByRole('button', { name: 'Load more chats' }));
  await waitFor(() => expect(finishPage).toBeTypeOf('function'));
  expect(screen.getByRole('option', { name: /Cobalt chat 5/ })).toBe(older);
  await act(async () =>
    finishPage(reply({ items: [chat(6)], hasMore: false })),
  );
  expect(
    await screen.findByRole('option', { name: /Cobalt chat 6/ }),
  ).toBeTruthy();
  fireEvent.change(input, { target: { value: '' } });
  expect(screen.getAllByRole('option', { name: /^Cobalt chat/ })).toHaveLength(
    4,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show all chats' }));
  expect(
    screen.getByRole('button', { name: 'Chats' }).getAttribute('aria-pressed'),
  ).toBe('true');
  expect(screen.getAllByRole('option', { name: /^Cobalt chat/ })).toHaveLength(
    7,
  );
  expect(screen.getByRole('option', { name: /Cobalt chat 6/ })).toBeTruthy();
});

test.each([
  ['5593', true],
  ['#5593', true],
  ['kontourai/station#5593', true],
  ['https://github.com/kontourai/station/pull/5593', true],
  ['dependabot pins', true],
  ['kontourai/website#5593', false],
])(
  'Linked pull requests preview: %s finds the chat that links the pull request (%s)',
  async (query, found) => {
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
    deviceSettingsStore.merge({
      developerToolsEnabled: true,
      experimentalLinkedPullRequestsEnabled: true,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/search')
          return reply({ ...search(), results: [] });
        if (url.pathname === '/api/tasks') return reply([]);
        expect(url.pathname).toBe('/api/conversations');
        return reply({
          items: [
            {
              id: 'linked-chat',
              source: 'store',
              title: 'Tidy the CI config',
              agentSlug: 'codex',
              updatedAt: '2026-12-01',
              createdAt: '2026-12-01',
              messageCount: 1,
              mutable: true,
              pullRequests: [
                {
                  provider: 'github',
                  host: 'github.com',
                  repository: { owner: 'kontourai', name: 'station' },
                  ref: '5593',
                  source: 'task-declared',
                  observedAt: '2026-12-01T00:00:00Z',
                  status: {
                    state: 'current',
                    title: 'Dependabot GitHub Actions pins',
                    pullRequestState: 'MERGED',
                  },
                },
              ],
            },
          ],
          hasMore: false,
        });
      }),
    );
    mount(undefined, undefined, findShell);
    const input = screen.getByRole('combobox', { name: 'Search' });
    // The inventory has loaded: the chat is found by its own title first.
    fireEvent.change(input, { target: { value: 'tidy' } });
    await screen.findByRole('option', { name: /Tidy the CI config.*Chats/ });
    fireEvent.change(input, { target: { value: query } });
    if (!found) {
      await waitFor(() =>
        expect(
          screen.queryByRole('option', { name: /Tidy the CI config/ }),
        ).toBeNull(),
      );
      deviceSettingsStore.merge({
        developerToolsEnabled: false,
        experimentalLinkedPullRequestsEnabled: false,
      });
      return;
    }
    const row = await screen.findByRole('option', {
      name: /Tidy the CI config.*Linked pull request/,
    });
    expect(row.textContent).toContain('Dependabot GitHub Actions pins');
    expect(row.textContent).toContain('#5593');
    expect(
      row.querySelector('.linked-pr-mark')?.getAttribute('data-state'),
    ).toBe('merged');
    deviceSettingsStore.merge({
      developerToolsEnabled: false,
      experimentalLinkedPullRequestsEnabled: false,
    });
  },
);

test.each([
  [['gitlab', 'gitlab'], 'Linked merge requests'],
  [['github', 'github'], 'Linked pull requests'],
  [['github', 'gitlab'], 'Linked pull and merge requests'],
  [['gitlab'], 'Linked merge request'],
  [['github'], 'Linked pull request'],
  // A Station from before the opt-in names no forge: the generic label.
  [[null, null], 'Linked pull requests'],
] as const)(
  'Linked pull requests preview: results linking %j are headed %s (#4834)',
  async (providers, heading) => {
    deviceSettingsStore.merge({
      developerToolsEnabled: true,
      experimentalLinkedPullRequestsEnabled: true,
    });
    const hits = providers.map((provider, index) => {
      const scope = { projectId: 'alpha', sessionId: `session-${index}` };
      return {
        ...result(),
        id: `linked-${index}`,
        key: `qualified-linked-${index}`,
        providerId: 'station.linked-pull-requests',
        kind: 'session',
        title: `Linked chat ${index}`,
        snippet: `${provider === 'github' ? '#' : '!'}5593 Cobalt pins`,
        scope,
        matchedFields: ['label'],
        ...(provider ? { provider } : {}),
        openIntent: {
          kind: 'station-resource',
          resourceKind: 'session',
          resourceId: `linked-${index}`,
          scope,
        },
      };
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        const path = url.pathname;
        if (path === '/api/conversations')
          return reply({ items: [], hasMore: false });
        if (path === '/api/tasks') return reply([]);
        return reply({
          ...search(),
          state: 'complete',
          results: hits,
          sources: [
            {
              providerId: 'station.linked-pull-requests',
              owner: hits[0]!.owner,
              state: 'available',
            },
          ],
        });
      }),
    );
    try {
      mount(undefined, undefined, findShell);
      fireEvent.change(screen.getByRole('combobox', { name: 'Search' }), {
        target: { value: '5593' },
      });
      const rows = await screen.findAllByRole('option', {
        name: /^Linked chat/,
      });
      expect(rows).toHaveLength(providers.length);
      for (const row of rows)
        expect(row.querySelector('.global-find__context')?.textContent).toBe(
          ` ${heading}`,
        );
    } finally {
      deviceSettingsStore.merge({
        developerToolsEnabled: false,
        experimentalLinkedPullRequestsEnabled: false,
      });
    }
  },
);

test('Linked pull requests preview off: a pull request number does not match a chat', async () => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/search')
        return reply({ ...search(), results: [] });
      if (url.pathname === '/api/tasks') return reply([]);
      return reply({
        items: [
          {
            id: 'linked-chat',
            source: 'store',
            title: 'Tidy the CI config',
            agentSlug: 'codex',
            updatedAt: '2026-12-01',
            createdAt: '2026-12-01',
            messageCount: 1,
            mutable: true,
            pullRequests: [
              {
                provider: 'github',
                host: 'github.com',
                repository: { owner: 'kontourai', name: 'station' },
                ref: '5593',
                source: 'explicit',
                observedAt: '2026-12-01T00:00:00Z',
                status: { state: 'unavailable', reason: 'no gh' },
              },
            ],
          },
        ],
        hasMore: false,
      });
    }),
  );
  mount(undefined, undefined, findShell);
  fireEvent.change(screen.getByRole('combobox', { name: 'Search' }), {
    target: { value: '#5593' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Search' }), {
    target: { value: 'tidy' },
  });
  const row = await screen.findByRole('option', { name: /Tidy the CI config/ });
  expect(row.querySelector('.linked-pr-mark')).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: 'Search' }), {
    target: { value: '#5593' },
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('option', { name: /Tidy the CI config/ }),
    ).toBeNull(),
  );
});

test.each(['All', 'Chats', 'Project'])(
  '%s finds an unloaded chat through its linked PR and resolves the conversation again on open',
  async (view) => {
    deviceSettingsStore.merge({
      developerToolsEnabled: true,
      experimentalLinkedPullRequestsEnabled: true,
    });
    const scope = { projectId: 'alpha', sessionId: 'old-session' };
    const hit = {
      ...result(),
      id: 'older-chat',
      key: 'qualified-chat',
      providerId: 'station.linked-pull-requests',
      kind: 'session',
      title: 'Ship builds',
      snippet: '#5593 Cobalt pins · org/repo · Merged',
      scope,
      matchedFields: ['label'],
      openIntent: {
        kind: 'station-resource',
        resourceKind: 'session',
        resourceId: 'older-chat',
        scope,
      },
    };
    const requests: unknown[] = [];
    const showSession = vi.fn();
    const close = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/conversations')
          return reply({ items: [], hasMore: false });
        if (path === '/api/search') {
          requests.push(JSON.parse(String(init?.body)));
          return reply({
            ...search(),
            state: 'complete',
            results: [hit],
            sources: [
              {
                providerId: hit.providerId,
                owner: hit.owner,
                state: 'available',
              },
            ],
          });
        }
        expect(path).toBe('/api/conversations/older-chat/open');
        return reply({
          status: 'resolved',
          conversation: {
            id: 'older-chat',
            agentSlug: 'codex',
            title: hit.title,
            controlMode: 'read-only-attached',
          },
          currentSessionId: 'new-session',
          canContinue: false,
          recoveryActions: [],
          transcript: { owner: 'runtime', available: true, messageCount: 1 },
          answerability: { answerable: true },
        });
      }),
    );
    try {
      mount(
        close,
        'alpha',
        view === 'Project' ? undefined : { ...findShell, showSession },
      );
      if (view === 'Chats')
        fireEvent.click(screen.getByRole('button', { name: 'Chats' }));
      fireEvent.change(
        screen.getByRole('combobox', {
          name: view === 'Project' ? "Search this project's work" : 'Search',
        }),
        { target: { value: '#5593' } },
      );
      const row = await screen.findByRole('option', {
        name: /Ship builds.*Linked pull request.*5593.*Merged/i,
      });
      expect(requests).toEqual([
        {
          version: UNIFIED_SEARCH_V1,
          query: '#5593',
          filters: {
            kinds:
              view === 'Chats' ? ['session'] : ['task', 'message', 'session'],
            projectId: 'alpha',
          },
        },
      ]);
      expect(row.textContent).not.toContain('Open Task');
      fireEvent.click(row);
      await waitFor(() => expect(close).toHaveBeenCalledOnce());
      if (view !== 'Project')
        expect(showSession).toHaveBeenCalledWith('new-session');
      else expect(window.location.search).toContain('new-session');
    } finally {
      act(() =>
        deviceSettingsStore.merge({
          developerToolsEnabled: false,
          experimentalLinkedPullRequestsEnabled: false,
        }),
      );
    }
  },
);

test('Project search treats a single digit as a linked PR and reports an empty result', async () => {
  deviceSettingsStore.merge({
    developerToolsEnabled: true,
    experimentalLinkedPullRequestsEnabled: true,
  });
  try {
    const requests: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(new URL(String(input)).pathname).toBe('/api/search');
        requests.push(JSON.parse(String(init?.body)));
        return reply({
          version: UNIFIED_SEARCH_V1,
          state: 'complete',
          results: [],
          sources: [
            {
              providerId: 'station.linked-pull-requests',
              owner: { kind: 'station', stationId: 'station-a' },
              state: 'available',
            },
          ],
        });
      },
    );
    mount(undefined, 'alpha');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '7' } });
    await screen.findByText('No matching work in this project');
    expect(requests).toEqual([
      {
        version: UNIFIED_SEARCH_V1,
        query: '#7',
        filters: { kinds: ['session'], projectId: 'alpha' },
      },
    ]);
    expect(screen.queryByText('Enter at least 2 characters.')).toBeNull();
    expect(screen.getByText('No matching work in this project')).toBeTruthy();
    expect(screen.queryByText('Linked pull requests: available')).toBeNull();
  } finally {
    act(() =>
      deviceSettingsStore.merge({
        developerToolsEnabled: false,
        experimentalLinkedPullRequestsEnabled: false,
      }),
    );
  }
});

test('a single-digit PR searches only chats and keeps one marked result when chat title, inventory and history all match', async () => {
  deviceSettingsStore.merge({
    developerToolsEnabled: true,
    experimentalLinkedPullRequestsEnabled: true,
  });
  const observedAt = '2026-12-01T00:00:00.000Z';
  const link = {
    provider: 'github',
    host: 'github.com',
    repository: { owner: 'org', name: 'repo' },
    ref: '7',
    source: 'explicit',
    observedAt,
    status: {
      state: 'current',
      title: 'Pin actions',
      pullRequestState: 'OPEN',
      checks: 'passing',
    },
  };
  const chat = {
    id: 'tidy',
    title: 'Release 7',
    agentSlug: 'codex',
    source: 'runtime',
    updatedAt: observedAt,
    createdAt: observedAt,
    messageCount: 1,
    mutable: false,
    pullRequests: [
      {
        ...link,
        ref: '12',
        status: { ...link.status, pullRequestState: 'MERGED' },
      },
      link,
    ],
  };
  const requests: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/conversations')
        return reply({ items: [chat], hasMore: false });
      expect(path).toBe('/api/search');
      requests.push(JSON.parse(String(init?.body)));
      const hit = {
        ...result(),
        kind: 'session',
        providerId: 'station.linked-pull-requests',
        title: chat.title,
        id: chat.id,
        openIntent: {
          kind: 'station-resource',
          resourceKind: 'session',
          resourceId: chat.id,
        },
      };
      return reply({
        ...search(),
        results: [hit],
        sources: [
          {
            providerId: hit.providerId,
            owner: hit.owner,
            state: 'partial',
            reason: 'result-window',
          },
        ],
      });
    }),
  );
  try {
    mount(undefined, undefined, findShell);
    fireEvent.change(screen.getByRole('combobox', { name: 'Search' }), {
      target: { value: '7' },
    });
    await screen.findByText('Linked pull requests: first results only');
    expect(requests).toEqual([
      {
        version: UNIFIED_SEARCH_V1,
        query: '#7',
        filters: { kinds: ['session'] },
      },
    ]);
    const matches = screen.getAllByRole('option', { name: /Release 7/ });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.querySelector('.linked-pr-mark')?.textContent).toBe(
      '#7+1',
    );
    expect(matches[0]?.textContent).toContain('Pin actions');
    for (const name of ['Tasks', 'Messages']) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(
        screen.getByText(
          'Enter at least two characters to search Tasks and messages.',
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole('status', { name: 'Searching Tasks and messages' }),
      ).toBeNull();
      expect(screen.queryByRole('option', { name: /Release 7/ })).toBeNull();
    }
    expect(requests).toHaveLength(1);
  } finally {
    act(() =>
      deviceSettingsStore.merge({
        developerToolsEnabled: false,
        experimentalLinkedPullRequestsEnabled: false,
      }),
    );
  }
});

function KnowledgeSearch() {
  const sources = useKnowledgeSources(active);
  return sources && <KnowledgeSearchPanel sources={sources} indexReady />;
}

test.each([
  ['Tasks', 'task'],
  ['Chat messages', 'message'],
] as const)(
  'Knowledge carries the typed query only to %s on submit',
  async (label, kind) => {
    const setupRequests = ['GET /api/knowledge/roots'];
    if (kind === 'task') setupRequests.push('GET /api/knowledge/capabilities');
    const requests: string[] = [];
    const searches: unknown[] = [];
    const fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname: path, search } = new URL(String(input));
        requests.push(`${init?.method} ${path}${search}`);
        if (path === '/api/knowledge/capabilities')
          return reply({
            canManageSources: true,
            canAttachLegacy: false,
            canCheckHostPaths: false,
          });
        if (path === '/api/knowledge/roots')
          return reply(
            kind === 'task'
              ? []
              : [
                  {
                    id: 'root:personal',
                    registrationId: 'home',
                    scope: { kind: 'personal' },
                    displayName: 'Personal',
                    adapterId: 'kit-default-store',
                    storeRoot: '/personal',
                    createdAt: '2026-01-01T00:00:00Z',
                  },
                ],
          );
        const body = JSON.parse(String(init?.body));
        if (path === '/api/search') {
          searches.push(body);
          const row = result(kind);
          return reply({
            version: UNIFIED_SEARCH_V1,
            state: 'complete',
            results: [row],
            sources: [
              {
                providerId: row.providerId,
                owner: row.owner,
                state: 'available',
              },
            ],
          });
        }
        if (path.endsWith('/resolve-open'))
          return reply({
            state: 'resolved',
            target: { kind: 'task', taskId: 'task-a', projectId: 'alpha' },
          });
        throw new Error(`Unexpected route ${path}`);
      },
    );
    vi.stubGlobal('fetch', fetch);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    const panel = () => (
      <QueryClientProvider client={client}>
        <NavigationProvider>
          <KnowledgeSearch />
        </NavigationProvider>
      </QueryClientProvider>
    );
    const view = render(panel());
    const start = await screen.findByRole('searchbox', {
      name: kind === 'task' ? 'Search chat messages' : 'Search this source',
    });
    if (kind === 'task') {
      expect(
        screen.getByRole('link', { name: 'Connect a source' }),
      ).toBeTruthy();
      await screen.findByRole('button', { name: 'Start notes' });
    }
    fireEvent.change(start, { target: { value: 'cobalt' } });
    fireEvent.change(screen.getByLabelText('Knowledge source'), {
      target: {
        value: screen
          .getByRole('option', { name: label })
          .getAttribute('value'),
      },
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(requests).toEqual(setupRequests);
    const input = screen.getByRole('searchbox');
    expect(input).toHaveProperty('value', 'cobalt');
    fireEvent.keyDown(input, { key: 'Enter' });
    const options = await screen.findByRole('listbox');
    const row = await within(options).findByRole('option');
    expect(searches).toEqual([
      {
        version: UNIFIED_SEARCH_V1,
        query: 'cobalt',
        filters: { kinds: [kind] },
      },
    ]);
    if (kind === 'task') {
      expect(screen.getByRole('dialog', { name: 'Search Tasks' })).toBeTruthy();
      fireEvent.click(row);
      await waitFor(() =>
        expect(window.location.pathname).toBe('/tasks/task-a'),
      );
      expect(requests).toEqual([
        ...setupRequests,
        'POST /api/search',
        'POST /api/search/resolve-open',
      ]);
    } else {
      expect(row.textContent).toContain('Agent response');
      active = scope('epoch-b');
      view.rerender(panel());
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(await screen.findByRole('searchbox')).toHaveProperty('value', '');
      expect(searches).toHaveLength(1);
    }
  },
);
