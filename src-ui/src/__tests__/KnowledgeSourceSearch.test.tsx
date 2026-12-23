// @vitest-environment jsdom
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { KnowledgeSourceSearch } from '../components/KnowledgeSourceSearch';
import {
  KnowledgeSearchPanel,
  useKnowledgeSources,
} from '../views/KnowledgeSearchPanel';

function SearchPanel({ indexReady }: { indexReady: boolean }) {
  const sources = useKnowledgeSources({
    apiBase: 'http://station.test',
    authorityKey: state.authorityKey,
  });
  return (
    sources && (
      <KnowledgeSearchPanel sources={sources} indexReady={indexReady} />
    )
  );
}

const state = vi.hoisted(() => ({
  authorityKey: 'owner',
  enabled: true,
  search: vi.fn(),
  save: vi.fn(),
  roots: vi.fn(),
  copy: vi.fn(),
}));
vi.mock('../lib/clipboard', () => ({ copyToClipboard: state.copy }));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: state.authorityKey,
  }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useKnowledgeRootsQuery: state.roots,
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'scoped-recall', enabled: state.enabled }],
  }),
}));
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  searchKnowledgeIndexWithReport: state.search,
  createKnowledgeRecord: state.save,
}));
const root: KnowledgeStoreRoot = {
  id: 'root:personal',
  registrationId: 'original',
  scope: { kind: 'personal' },
  displayName: 'Personal',
  adapterId: 'kit-default-store',
  storeRoot: '/notes',
  createdAt: '2026-01-01T00:00:00Z',
};
const project: KnowledgeStoreRoot = {
  ...root,
  id: 'root:release',
  registrationId: 'release-v1',
  scope: { kind: 'project', projectSlug: 'atlas' },
  displayName: 'Release',
};

function mountSources(indexReady = false) {
  const client = new QueryClient();
  const panel = () => (
    <QueryClientProvider client={client}>
      <SearchPanel indexReady={indexReady} />
    </QueryClientProvider>
  );
  const view = render(panel());
  return () => view.rerender(panel());
}

function mount() {
  const client = new QueryClient();
  const component = (source: KnowledgeStoreRoot) => (
    <QueryClientProvider client={client}>
      <KnowledgeSourceSearch root={source} />
    </QueryClientProvider>
  );
  const view = render(component(root));
  return (source = root) => view.rerender(component(source));
}
const hit = {
  rootId: root.id,
  recordId: 'item1',
  title: 'Saved title',
  excerpt: 'Original text',
};
beforeEach(() => {
  state.enabled = true;
  state.authorityKey = 'owner';
  state.search.mockReset().mockResolvedValue({
    index: { mode: 'local', skippedRoots: [] },
    results: [hit],
  });
  state.save.mockReset();
});

test('a personal save keeps a failed draft and pins the retry to the same source and account', async () => {
  state.save
    .mockRejectedValueOnce(new Error('Save failed'))
    .mockResolvedValueOnce({ id: hit.recordId, title: hit.title });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
  const title = screen.getByLabelText('Title');
  expect(document.activeElement).toBe(title);
  fireEvent.change(title, { target: { value: hit.title } });
  fireEvent.change(screen.getByLabelText('Note'), {
    target: { value: hit.excerpt },
  });
  const save = screen.getByRole('button', { name: 'Save note' });
  fireEvent.click(save);
  await screen.findByText('Couldn’t save the note');
  expect(state.save).toHaveBeenCalledTimes(1);
  expect(screen.getByDisplayValue(hit.excerpt)).toBeTruthy();
  fireEvent.click(save);
  await screen.findByText(hit.title);
  expect(state.save).toHaveBeenLastCalledWith(
    'http://station.test',
    root.id,
    expect.objectContaining({
      expectedRegistrationId: 'original',
      title: hit.title,
      body: hit.excerpt,
    }),
    { requestScope: expect.objectContaining({ authorityKey: 'owner' }) },
  );
  expect(state.search).toHaveBeenCalledWith(
    'http://station.test',
    expect.objectContaining({
      query: hit.recordId,
      rootIds: [root.id],
      localRegistrationId: 'original',
    }),
    expect.anything(),
  );
});

test('search clears evidence on a changed query, source, or authority and never offers a personal save in a Project', async () => {
  const update = mount();
  async function find() {
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'Original' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText(hit.title);
  }
  await find();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'new' } });
  expect(screen.queryByText(hit.title)).toBeNull();
  await find();
  update({ ...root, registrationId: 'other' });
  expect(screen.queryByText(hit.title)).toBeNull();
  await find();
  state.authorityKey = 'new';
  update({ ...root, registrationId: 'other' });
  expect(screen.queryByText(hit.title)).toBeNull();
  update({
    ...root,
    scope: { kind: 'project', projectSlug: 'demo' },
    projectId: 'project',
  });
  expect(screen.queryByRole('button', { name: 'Add note' })).toBeNull();
  expect(screen.getByRole('searchbox')).toBeTruthy();
  state.enabled = false;
  update();
  expect(screen.queryByRole('searchbox')).toBeNull();
});

test('saving after a hybrid search on an empty index reads the new note through Text before an index rebuild', async () => {
  const authority = { apiBase: 'http://station.test', authorityKey: 'owner' };
  state.roots.mockReturnValue({ data: [root] });
  state.save.mockResolvedValueOnce({ id: hit.recordId, title: hit.title });
  state.search.mockResolvedValueOnce({
    index: { mode: 'local', emptyIndex: true },
    results: [{ ...hit, title: 'Text match' }],
  });
  const client = new QueryClient();
  const panel = (indexReady: boolean) => (
    <QueryClientProvider client={client}>
      <SearchPanel indexReady={indexReady} />
    </QueryClientProvider>
  );
  const view = render(panel(true));
  fireEvent.change(screen.getByLabelText('Search method'), {
    target: { value: 'hybrid' },
  });
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'original' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  await screen.findByText(/Nothing indexed yet/);
  expect(screen.getByText('Text match')).toBeTruthy();
  expect(state.search).toHaveBeenCalledWith(
    authority.apiBase,
    expect.objectContaining({ indexedRegistrationId: ['original'] }),
    { requestScope: authority },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
  expect(screen.getByLabelText('Knowledge source')).toHaveProperty(
    'disabled',
    true,
  );
  expect(screen.getByRole('button', { name: 'Refresh' })).toHaveProperty(
    'disabled',
    true,
  );
  fireEvent.change(screen.getByLabelText('Title'), {
    target: { value: hit.title },
  });
  fireEvent.change(screen.getByLabelText('Note'), {
    target: { value: hit.excerpt },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
  await screen.findByText(hit.title);
  expect(screen.getByLabelText('Search method')).toHaveProperty(
    'value',
    'local',
  );
  expect(screen.getByRole('searchbox')).toHaveProperty('value', hit.recordId);
  expect(screen.queryByText(/Nothing indexed yet/)).toBeNull();
  expect(screen.getByLabelText('Knowledge source')).toHaveProperty(
    'disabled',
    false,
  );
  expect(screen.getByRole('button', { name: 'Refresh' })).toHaveProperty(
    'disabled',
    false,
  );
  expect(state.search).toHaveBeenCalledTimes(2);
  expect(state.search).toHaveBeenLastCalledWith(
    authority.apiBase,
    {
      query: hit.recordId,
      rootIds: [root.id],
      localRegistrationId: root.registrationId,
      topK: 5,
    },
    { requestScope: authority },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
  fireEvent.change(screen.getByLabelText('Title'), {
    target: { value: 'Unsaved draft' },
  });
  view.rerender(panel(false));
  expect(screen.getByDisplayValue('Unsaved draft')).toBeTruthy();
});

test('the source picker pins the selected registration, clears evidence on removal and copies a resolvable citation', async () => {
  const authority = { apiBase: 'http://station.test', authorityKey: 'owner' };
  state.roots.mockReturnValue({
    data: [
      root,
      project,
      {
        ...root,
        readPolicy: { kind: 'author-private' },
        displayName: 'Private',
      },
      { ...root, adapterId: 'conversation-store', displayName: 'Chats' },
    ],
  });
  const update = mountSources(true);
  expect(state.roots).toHaveBeenCalledWith(
    expect.objectContaining({
      requestScope: authority,
      requireRequestScope: true,
      keepPreviousData: false,
    }),
  );
  expect(
    screen.getAllByRole('option').map((option) => option.textContent),
  ).toEqual([
    'All sources (2)',
    'Personal',
    'atlas · Release',
    'Tasks',
    'Chat messages',
    'Text',
    'Text + model',
  ]);
  const source = screen.getByLabelText('Knowledge source');
  fireEvent.change(source, {
    target: {
      value: screen
        .getByRole('option', { name: 'atlas · Release' })
        .getAttribute('value'),
    },
  });
  fireEvent.change(screen.getByLabelText('Search method'), {
    target: { value: 'hybrid' },
  });
  expect(screen.queryByRole('button', { name: 'Add note' })).toBeNull();
  const search = screen.getByRole('searchbox');
  state.search
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({
      index: { mode: 'hybrid', staleRecords: 1 },
      results: [{ ...hit, rootId: project.id }],
    });
  fireEvent.change(search, { target: { value: 'original' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText(/Index out of date/)).toBeTruthy();
  expect(state.search).toHaveBeenLastCalledWith(
    authority.apiBase,
    {
      rootIds: [project.id],
      indexedRegistrationId: [project.registrationId],
      query: 'original',
      topK: 5,
    },
    { requestScope: authority },
  );
  expect(screen.getByText('Original').tagName).toBe('MARK');
  fireEvent.click(screen.getByText(hit.title));
  state.copy.mockResolvedValueOnce(true);
  fireEvent.click(screen.getByRole('button', { name: 'Copy citation' }));
  await screen.findByText('Copied');
  expect(state.copy).toHaveBeenCalledWith('Saved title [root:release / item1]');
  const ids = screen.getByRole('button', { name: 'Source IDs' });
  expect(ids.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText(hit.recordId)).toBeNull();
  fireEvent.click(ids);
  expect(screen.getByText(hit.recordId)).toBeTruthy();
  expect(screen.getByText(project.id)).toBeTruthy();
  state.roots.mockReturnValue({
    data: [root, { ...project, registrationId: 'replacement' }],
  });
  update();
  expect(screen.queryByText(hit.title)).toBeNull();
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.getByText(/Source changed/)).toBeTruthy();
  expect(state.search).toHaveBeenCalledTimes(2);
});

test('a Markdown folder searches current files even with an index, keeping partial matches visible', async () => {
  const authority = { apiBase: 'http://station.test', authorityKey: 'owner' };
  state.roots.mockReturnValue({
    data: [{ ...root, adapterId: 'markdown-folder' }],
  });
  state.search.mockResolvedValueOnce({
    index: { mode: 'local', incompleteRoots: [root.id] },
    results: [hit],
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SearchPanel indexReady />
    </QueryClientProvider>,
  );
  expect(screen.queryByLabelText('Search method')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Add note' })).toBeNull();
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'original' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  await screen.findByText('Partial results. Some files couldn’t be read.');
  expect(screen.getByText(hit.title)).toBeTruthy();
  expect(state.search).toHaveBeenCalledWith(
    authority.apiBase,
    {
      rootIds: [root.id],
      localRegistrationId: root.registrationId,
      query: 'original',
      topK: 5,
    },
    { requestScope: authority },
  );
});

test('never presents a partial scan or an unverified source as a clean miss', async () => {
  state.search
    .mockResolvedValueOnce({
      index: { mode: 'local', scanLimitReached: true },
      results: [],
    })
    .mockResolvedValueOnce({
      index: { mode: 'local' },
      results: [{ ...hit, rootId: 'other' }],
    });
  mount();
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'original' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText(/Partial results/);
  expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText('Couldn’t search this source');
  expect(screen.queryByText(hit.title)).toBeNull();
});

test('one local search pins every eligible source and identifies matching records across scopes', async () => {
  state.roots.mockReturnValue({
    data: [
      root,
      project,
      { ...root, id: 'history', adapterId: 'conversation-store' },
      { ...root, id: 'private', readPolicy: { kind: 'author-private' } },
      { ...root, id: 'unregistered', registrationId: undefined },
    ],
  });
  state.search.mockResolvedValueOnce({
    index: { mode: 'local' },
    results: [hit, { ...hit, rootId: project.id }],
  });
  const update = mountSources();
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'Original' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText('2 matches');
  expect(state.search).toHaveBeenCalledTimes(1);
  expect(state.search).toHaveBeenCalledWith(
    'http://station.test',
    {
      query: 'Original',
      rootIds: [root.id, project.id],
      localRegistrationId: ['original', 'release-v1'],
      topK: 10,
    },
    { requestScope: { apiBase: 'http://station.test', authorityKey: 'owner' } },
  );
  const titles = screen.getAllByText(hit.title);
  expect(titles[0].closest('summary')?.textContent).toContain('Personal');
  expect(titles[1].closest('summary')?.textContent).toContain(
    'atlas · Release',
  );
  expect(titles[1].closest('summary')?.querySelector('mark')?.textContent).toBe(
    'Original',
  );
  fireEvent.click(titles[1]);
  state.copy.mockResolvedValueOnce(true);
  const detail = within(titles[1].closest('details')!);
  fireEvent.click(detail.getByRole('button', { name: 'Copy citation' }));
  await screen.findByText('Copied');
  expect(state.copy).toHaveBeenLastCalledWith(
    'Saved title [root:release / item1]',
  );
  state.roots.mockReturnValue({
    data: [root, { ...project, registrationId: 'release-v2' }],
  });
  update();
  expect(screen.queryByText('2 matches')).toBeNull();
  expect(screen.getByText(/Source changed/)).toBeTruthy();
  expect(state.search).toHaveBeenCalledTimes(1);
});

test('model search is explicit and partial local fallback keeps verified results', async () => {
  state.roots.mockReturnValue({
    data: [root, { ...project, adapterId: 'markdown-folder' }],
  });
  state.search.mockResolvedValueOnce({
    index: {
      mode: 'local',
      semanticUnavailable: true,
      skippedRoots: [project.id],
    },
    results: [hit],
  });
  const update = mountSources(true);
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'original' } });
  fireEvent.change(screen.getByLabelText('Search method'), {
    target: { value: 'hybrid' },
  });
  expect(screen.getByText(/query goes to the search model/i)).toBeTruthy();
  expect(state.search).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText(hit.title);
  expect(screen.getByText(/model unavailable/i)).toBeTruthy();
  expect(screen.getByText(/couldn’t search.*atlas · Release/i)).toBeTruthy();
  expect(state.search).toHaveBeenCalledWith(
    'http://station.test',
    expect.objectContaining({
      rootIds: [root.id, project.id],
      indexedRegistrationId: ['original', 'release-v1'],
    }),
    expect.anything(),
  );
  state.search.mockResolvedValueOnce({
    index: { mode: 'hybrid' },
    results: [{ ...hit, rootId: project.id, title: 'Updated release' }],
  });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText('Updated release');
  expect(screen.queryByText(/model unavailable/i)).toBeNull();
  state.authorityKey = 'guest';
  update();
  expect(screen.queryByText('Updated release')).toBeNull();
  expect(screen.getByRole('searchbox')).toHaveProperty('value', '');
  expect(screen.getByLabelText('Search method')).toHaveProperty(
    'value',
    'local',
  );
});

test('when the model changes, hybrid search keeps local matches with an out-of-date notice', async () => {
  state.roots.mockReturnValue({ data: [root] });
  state.search.mockResolvedValueOnce({
    index: {
      mode: 'local',
      staleRoots: [{ rootId: root.id, reason: 'embedding-changed' }],
    },
    results: [hit],
  });
  mountSources(true);
  fireEvent.change(screen.getByLabelText('Search method'), {
    target: { value: 'hybrid' },
  });
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'original' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText(hit.title);
  expect(screen.getByText(/index out of date.*searched by text/i)).toBeTruthy();
});

test('adding a note across sources verifies it only in the displayed personal destination', async () => {
  state.roots.mockReturnValue({ data: [project, root] });
  state.save.mockResolvedValueOnce({ id: hit.recordId, title: hit.title });
  const update = mountSources();
  fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
  expect(screen.getByDisplayValue('Personal')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Title'), {
    target: { value: hit.title },
  });
  fireEvent.change(screen.getByLabelText('Note'), {
    target: { value: hit.excerpt },
  });
  state.roots.mockReturnValue({
    data: [{ ...project, registrationId: 'refreshed' }, root],
  });
  update();
  expect(screen.getByDisplayValue(hit.excerpt)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
  await screen.findByText(hit.title);
  expect(state.save).toHaveBeenCalledWith(
    'http://station.test',
    root.id,
    expect.objectContaining({ expectedRegistrationId: 'original' }),
    expect.anything(),
  );
  expect(state.search).toHaveBeenLastCalledWith(
    'http://station.test',
    expect.objectContaining({
      rootIds: [root.id],
      localRegistrationId: 'original',
      query: hit.recordId,
    }),
    expect.anything(),
  );
});

test('a grouped search never guesses a write destination or accepts a foreign result', async () => {
  state.roots.mockReturnValue({
    data: [root, { ...root, id: 'root:personal-2', registrationId: 'second' }],
  });
  state.search.mockResolvedValueOnce({
    index: { mode: 'local' },
    results: [hit, { ...hit, rootId: project.id }],
  });
  mountSources();
  expect(screen.queryByRole('button', { name: 'Add note' })).toBeNull();
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'Original' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText('Couldn’t search these sources');
  expect(screen.queryByText(hit.title)).toBeNull();
  fireEvent.change(screen.getByLabelText('Knowledge source'), {
    target: {
      value: screen
        .getByRole('option', { name: 'Personal · root:personal-2' })
        .getAttribute('value'),
    },
  });
  expect(screen.getByRole('button', { name: 'Add note' })).toBeTruthy();
});

test('a disconnect in another client retires the visible citation without repeating a search', async () => {
  const { useKnowledgeRootsQuery } = await vi.importActual<
    typeof import('@kontourai/station-sdk')
  >('@kontourai/station-sdk');
  state.roots.mockImplementation(useKnowledgeRootsQuery);
  const authority = {
    apiBase: 'http://station.test',
    authorityKey: 'owner',
    isCurrent: () => true,
  };
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  let connected = true;
  const registry = vi.fn(async (url: string) => {
    if (url !== `${authority.apiBase}/api/knowledge/roots`)
      throw new Error('Unexpected request');
    return Response.json({
      success: true,
      data: connected ? [root, project] : [project],
    });
  });
  vi.stubGlobal('fetch', registry);
  try {
    mountSources();
    const input = await screen.findByRole('searchbox', {
      name: 'Search all sources',
    });
    fireEvent.change(input, { target: { value: 'Original' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(await screen.findByText(hit.title));
    expect(screen.getByRole('button', { name: 'Copy citation' })).toBeTruthy();
    await waitFor(() => expect(registry.mock.calls.length).toBeGreaterThan(1));
    connected = false;
    await screen.findByText(/Source changed/, {}, { timeout: 8000 });
    expect(screen.queryByText(hit.title)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy citation' })).toBeNull();
    expect(state.search).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    state.roots.mockReset();
    setClientCredentialResolver(undefined);
    vi.unstubAllGlobals();
  }
}, 12000);
