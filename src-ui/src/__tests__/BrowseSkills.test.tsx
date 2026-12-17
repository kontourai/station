/** @vitest-environment jsdom */
import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../contexts/NavigationContext';
import { BrowseSkills } from '../views/skills/BrowseSkills';

const clients: QueryClient[] = [];
const digest = 'e'.repeat(64);
const markdown =
  '## Check release\n\n![remote pixel](https://example.test/unused.png)';
const catalogue = [
  {
    id: 'catalog.available',
    displayName: 'Check release',
    description: 'Verify the version tag before shipping',
    catalogSourceName: 'Release fixtures',
    installed: false,
    catalog: {
      kind: 'skills',
      sourceId: 'fixture',
      itemId: 'check-release',
      revision: '1',
    },
  },
  {
    id: 'catalog.added',
    displayName: 'Review notes',
    catalogSourceName: 'Release fixtures',
    installed: true,
    catalog: {
      kind: 'skills',
      sourceId: 'fixture',
      itemId: 'review-notes',
      revision: '1',
    },
  },
];

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

function mount() {
  let items = catalogue.map((item) => ({ ...item }));
  const writes: Array<{ method: string; body?: unknown }> = [];
  const request = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    if (method === 'GET' && url.pathname === '/api/registry/skills') {
      return Response.json({ success: true, data: items });
    }
    if (
      method === 'GET' &&
      url.pathname.endsWith('/content') &&
      url.searchParams.get('review') === '1'
    ) {
      return Response.json({ success: true, data: { markdown, digest } });
    }
    if (method === 'POST' && url.pathname === '/api/registry/skills/install') {
      const body = JSON.parse(String(init?.body));
      writes.push({ method, body });
      items = items.map((item) =>
        item.id === body.id ? { ...item, installed: true } : item,
      );
      return Response.json({ success: true });
    }
    if (
      method === 'DELETE' &&
      url.pathname === '/api/registry/skills/catalog.added'
    ) {
      writes.push({ method });
      items = items.map((item) =>
        item.id === 'catalog.added' ? { ...item, installed: false } : item,
      );
      return Response.json({ success: true });
    }
    throw new Error(`Unexpected fixture request ${method} ${url.pathname}`);
  });
  _setApiBase('http://station.test');
  vi.stubGlobal('fetch', request);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  render(
    <NavigationProvider>
      <QueryClientProvider client={client}>
        <BrowseSkills />
      </QueryClientProvider>
    </NavigationProvider>,
  );
  return { writes, request };
}

test('Browse shows catalogue skills, the Added marker and the shared source explanation', async () => {
  mount();
  expect(
    await screen.findByRole('button', {
      name: 'Review notes',
      description: /Added/,
    }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Check release' })).toBeTruthy();
  expect(
    screen.getByText('Adding a skill doesn’t give it to any agent yet.'),
  ).toBeTruthy();
  expect(
    screen.getByText('From the same sources as Apps › Discover.'),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Sources…' })).toBeTruthy();
});

test('Add follows the inert preview and submits the identity and digest that were reviewed', async () => {
  const { writes } = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Check release' }));
  const text = await screen.findByRole('heading', {
    name: 'Check release',
    level: 2,
  });
  const action = screen.getByRole('button', { name: 'Add to my skills' });
  expect(
    text.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.queryByRole('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Source' }));
  expect(screen.getByText(/## Check release/)).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(action);
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: 'POST',
        body: { id: 'catalog.available', reviewedMarkdownDigest: digest },
      },
    ]),
  );
});

test('Remove asks first and Cancel leaves the skill installed', async () => {
  const { writes } = mount();
  fireEvent.click(await screen.findByRole('button', { name: /Review notes/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  const prompt = screen.getByRole('alertdialog', {
    name: 'Remove Review notes?',
  });
  expect(
    within(prompt).getByText('Agents that use it lose it in new chats.'),
  ).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }));
  expect(
    screen.getByRole('button', { name: 'Review notes', description: /Added/ }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Remove',
    }),
  );
  await waitFor(() => expect(writes).toEqual([{ method: 'DELETE' }]));
});

test('search puts the best name match first and still finds a skill by its description', async () => {
  mount();
  await screen.findByRole('button', { name: 'Check release' });
  const search = screen.getByPlaceholderText('Search published skills…');
  const listed = () =>
    screen
      .queryAllByRole('button', { name: /^(Check release|Review notes)$/ })
      .map((button) => button.textContent?.trim());

  // `re` starts "Review" and starts a word in "Check release"; the name
  // that begins with it comes first, against the catalogue order.
  fireEvent.change(search, { target: { value: 're' } });
  await waitFor(() =>
    expect(listed()).toEqual([
      expect.stringContaining('Review notes'),
      expect.stringContaining('Check release'),
    ]),
  );
  fireEvent.change(search, { target: { value: 'notes' } });
  await waitFor(() =>
    expect(listed()).toEqual([expect.stringContaining('Review notes')]),
  );
  // Only the description says it.
  fireEvent.change(search, { target: { value: 'shipping' } });
  await waitFor(() =>
    expect(listed()).toEqual([expect.stringContaining('Check release')]),
  );
});
