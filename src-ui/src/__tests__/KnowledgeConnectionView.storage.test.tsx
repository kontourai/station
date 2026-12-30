/**
 * @vitest-environment jsdom
 */
// Advanced storage over the real SDK hooks: what the form says while a save or
// a test is refused, slow or out of date.

import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { KnowledgeConnectionView } from '../views/KnowledgeConnectionView';

const authority = { apiBase: 'http://station.test', authorityKey: 'owner' };
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => authority,
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useScopedProjectsQuery: () => ({ data: [] }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../hooks/useCloseShortcut', () => ({ useCloseShortcut: vi.fn() }));

const SAVED = '/data/saved';
let store: { id: string; name: string; config: { dataDir: string } };
/** Saves and tests wait here until the case answers them. */
let writes: Array<{
  path: string;
  body?: typeof store;
  answer(status: number, body: unknown): Promise<void>;
}>;
/** Set to hold the connections read that follows a save. */
let holdReads: Array<() => void> | undefined;
let client: QueryClient;
/** An update from above. After it, a press that sets nothing new draws nothing. */
let settlePage: () => void;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

beforeEach(async () => {
  store = {
    id: 'lancedb-builtin',
    kind: 'model',
    type: 'lancedb',
    name: 'Built-in Vector Store',
    enabled: true,
    capabilities: ['vectordb'],
    config: { dataDir: SAVED },
    status: 'ready',
    prerequisites: [],
    lastCheckedAt: null,
  } as typeof store;
  writes = [];
  holdReads = undefined;
  authority.authorityKey = 'owner';
  _setApiBase(authority.apiBase);
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: { ...authority, isCurrent: () => true },
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string | URL, init?: RequestInit) => {
      const path = new URL(url, authority.apiBase).pathname;
      if ((init?.method ?? 'GET') !== 'GET')
        return new Promise<Response>((resolve) =>
          writes.push({
            path,
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
            answer: (status, body) =>
              act(async () => resolve(json(status, body))),
          }),
        );
      const data =
        path === '/api/connections'
          ? [store]
          : path === '/api/knowledge/status'
            ? { vectorDb: store, embedding: null, stats: null }
            : [];
      const reply = json(200, { success: true, data });
      if (path === '/api/connections' && holdReads)
        return new Promise<Response>((resolve) =>
          holdReads!.push(() => resolve(reply)),
        );
      return Promise.resolve(reply);
    }),
  );
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const page = () => (
    <QueryClientProvider client={client}>
      <KnowledgeConnectionView />
    </QueryClientProvider>
  );
  const view = render(page());
  settlePage = () => view.rerender(page());
  fireEvent.click(screen.getByRole('button', { name: /^Advanced/ }));
  await screen.findByLabelText('Data directory');
});
afterEach(() => {
  cleanup();
  client.clear();
  _setApiBase('');
  vi.unstubAllGlobals();
});

const directory = () =>
  screen.getByLabelText<HTMLInputElement>('Data directory');
const edit = (value: string) =>
  fireEvent.change(directory(), { target: { value } });
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
const testButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: 'Test connection' });
const sent = async (count: number) => {
  await waitFor(() => expect(writes).toHaveLength(count));
  return writes[count - 1]!;
};
const healthy = { success: true, data: { healthy: true } };

test('Healthy describes only the saved directory it checked', async () => {
  press('Test connection');
  await (await sent(1)).answer(200, healthy);
  expect(await screen.findByText('Healthy')).toBeTruthy();

  edit('/data/next');
  expect(screen.queryByText('Healthy')).toBeNull();
  expect(screen.getByText('Save to test this directory.')).toBeTruthy();
  expect(testButton().disabled).toBe(true);

  press('Save');
  const save = await sent(2);
  store = save.body!;
  await save.answer(200, { success: true, data: store });
  await waitFor(() => expect(testButton().disabled).toBe(false));
  expect(directory().value).toBe('/data/next');
  expect(screen.queryByText('Healthy')).toBeNull();

  press('Test connection');
  expect((await sent(3)).path).toBe(
    '/api/providers/lancedb-builtin/test-vectordb',
  );
  await writes[2]!.answer(200, healthy);
  expect(await screen.findByText('Healthy')).toBeTruthy();
});

test('a test answered after the directory changed is not shown for the new one', async () => {
  press('Test connection');
  const check = await sent(1);
  edit('/data/next');
  press('Save');
  const save = await sent(2);
  store = save.body!;
  await save.answer(200, { success: true, data: store });
  await waitFor(() =>
    expect(screen.queryByText('Save to test this directory.')).toBeNull(),
  );
  await check.answer(200, healthy);
  await waitFor(() => expect(testButton().disabled).toBe(false));
  expect(screen.queryByText('Healthy')).toBeNull();
});

async function replaceStore() {
  store = { ...store, id: 'replacement', name: 'Replacement store' };
  await act(async () => {
    await client.refetchQueries({ type: 'active' });
  });
}

test('a late check cannot mark another store at the same directory healthy', async () => {
  press('Test connection');
  const first = await sent(1);
  await replaceStore();
  await screen.findByText('Replacement store');
  await first.answer(200, healthy);
  await waitFor(() => expect(testButton().disabled).toBe(false));
  expect(directory().value).toBe(SAVED);
  expect(screen.queryByText('Healthy')).toBeNull();

  press('Test connection');
  const next = await sent(2);
  expect(next.path).toBe('/api/providers/replacement/test-vectordb');
  await next.answer(200, healthy);
  expect(await screen.findByText('Healthy')).toBeTruthy();
});

test('a store change keeps the old edit separate until its owner discards it', async () => {
  edit('/data/first');
  await replaceStore();
  await screen.findByText('The index store changed');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  press('Discard edit');
  press('Cancel');
  expect(screen.getByText('/data/first')).toBeTruthy();
  expect(writes).toHaveLength(0);

  press('Discard edit');
  press('Discard');
  expect(directory().value).toBe(SAVED);
  edit('/data/second');
  press('Save');
  const save = await sent(1);
  expect(save.path).toBe('/api/connections/replacement');
  expect(save.body!.config.dataDir).toBe('/data/second');
  store = save.body!;
  await save.answer(200, { success: true, data: store });
  await waitFor(() => expect(testButton().disabled).toBe(false));
});

test('a save that finishes after replacement cannot change the new store’s directory', async () => {
  edit('/data/first');
  press('Save');
  const save = await sent(1);
  await replaceStore();
  await screen.findByText('The index store changed');
  holdReads = [];
  await save.answer(200, { success: true, data: save.body });
  await waitFor(() => expect(holdReads!.length).toBeGreaterThan(0));
  expect(
    (await screen.findByLabelText<HTMLInputElement>('Data directory')).value,
  ).toBe(SAVED);
  await act(async () => {
    for (const release of holdReads!) release();
  });
  expect(directory().value).toBe(SAVED);
  expect(writes).toHaveLength(1);
});

test('switching Station access hides the previous draft even for an identical store ID', () => {
  edit('/data/first');
  authority.authorityKey = 'other';
  settlePage();
  expect(screen.getByText('The index store changed')).toBeTruthy();
  expect(screen.queryByDisplayValue('/data/first')).toBeNull();
  expect(screen.queryByText('/data/first')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

  authority.authorityKey = 'owner';
  settlePage();
  expect(directory().value).toBe('/data/first');
  expect(writes).toHaveLength(0);
});

test('a refused save says so, keeps the draft and can be saved again', async () => {
  edit('/data/next');
  press('Save');
  await (await sent(1)).answer(403, { success: false, error: 'forbidden' });
  const alert = (await screen.findByRole('alert')).textContent;
  expect(alert).toContain("Couldn't save the data directory");
  expect(alert).toContain('refused to save the data directory');
  expect(directory().value).toBe('/data/next');

  // A different draft has not failed yet.
  edit(SAVED);
  expect(screen.queryByRole('alert')).toBeNull();
  edit('/data/next');

  press('Save');
  const retry = await sent(2);
  expect(retry.body!.config.dataDir).toBe('/data/next');
  store = retry.body!;
  await retry.answer(200, { success: true, data: store });
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

test('text typed while a save runs stays as an unsaved draft', async () => {
  edit('/data/first');
  press('Save');
  const save = await sent(1);
  edit('/data/second');
  store = save.body!;
  await save.answer(200, { success: true, data: store });
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled,
    ).toBe(false),
  );
  expect(save.body!.config.dataDir).toBe('/data/first');
  expect(directory().value).toBe('/data/second');
  expect(testButton().disabled).toBe(true);
});

test('the saved directory stays put while the connections are read again', async () => {
  edit('/data/next');
  press('Save');
  const save = await sent(1);
  store = save.body!;
  holdReads = [];
  await save.answer(200, { success: true, data: store });
  await waitFor(() => expect(holdReads!.length).toBeGreaterThan(0));
  expect(directory().value).toBe('/data/next');

  // A test here checks the new directory, and says so before and after the read.
  press('Test connection');
  await (await sent(2)).answer(200, healthy);
  expect(await screen.findByText('Healthy')).toBeTruthy();
  await act(async () => {
    for (const release of holdReads!) release();
  });
  expect(directory().value).toBe('/data/next');
  expect(screen.getByText('Healthy')).toBeTruthy();
});

test.each([
  { label: 'a first save pressed twice', refusedFirst: false, presses: 2 },
  { label: 'a retry pressed twice', refusedFirst: true, presses: 2 },
  { label: 'a retry pressed once', refusedFirst: true, presses: 1 },
])(
  '$label stays unavailable and reports its own failure while the person types',
  async ({ refusedFirst, presses }) => {
    edit('/data/first');
    if (refusedFirst) {
      press('Save');
      await (await sent(1)).answer(500, { success: false, error: 'refused' });
      await screen.findByRole('alert');
    }
    const before = writes.length;
    settlePage();

    // Every press and the edit land before the page shows that a save started.
    for (let count = 0; count < presses; count += 1) press('Save');
    edit('/data/second');
    const save = await sent(before + 1);
    const button = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Save',
    });
    for (const value of ['/data/third', '/data/fourth']) {
      edit(value);
      press('Save');
      expect(button.getAttribute('aria-busy')).toBe('true');
      expect(button.disabled).toBe(true);
      expect(testButton().disabled).toBe(true);
    }
    expect(screen.queryByRole('alert')).toBeNull();

    await save.answer(500, { success: false, error: 'refused' });
    expect((await screen.findByRole('alert')).textContent).toContain(
      "Couldn't save the data directory",
    );
    expect(directory().value).toBe('/data/fourth');
    expect(button.disabled).toBe(false);
    expect(writes).toHaveLength(before + 1);
  },
);
