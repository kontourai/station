// @vitest-environment jsdom
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { KnowledgeSourceSearch } from '../components/KnowledgeSourceSearch';

const state = vi.hoisted(() => ({
  authorityKey: 'owner',
  enabled: true,
  search: vi.fn(),
  save: vi.fn(),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: state.authorityKey,
  }),
}));
vi.mock('@kontourai/station-sdk', () => ({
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
