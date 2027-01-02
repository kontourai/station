/** @vitest-environment jsdom */
import type { ProjectPortableIdentity } from '@kontourai/station-contracts/project-identity';
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ProjectRepositorySources } from '../ProjectRepositorySources';

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

const original = 'git.example/acme/fork';
const replacement = 'git.example/acme/site';
function manifest(id: string): ProjectPortableIdentity {
  return {
    schemaVersion: 1,
    id: 'prj_local',
    createdAt: '2026-09-12T00:00:00.000Z',
    updatedAt: '2026-09-12T00:00:00.000Z',
    repos: [{ kind: 'git', id, canonicalRemote: id, role: 'primary' }],
  };
}

function mount(
  mode: 'ready' | 'older' | 'changed' | 'conflict' | 'unavailable',
) {
  const authority = {
    apiBase: 'http://station.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  };
  _setApiBase(authority.apiBase);
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  const other = [
    'projects',
    'notes',
    'identity',
    authority.apiBase,
    'another',
    'local',
  ];
  client.setQueryData(other, { untouched: true });
  const calls: unknown[] = [];
  const reads: string[] = [];
  let repo = original;
  let localProjectId = 'local';
  const view = () => ({
    identity: manifest(repo),
    association: {
      portableProjectId: 'prj_local',
      localProjectId,
      localProjectSlug: 'notes',
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const { pathname, search } = new URL(String(url));
      const reply = (data: unknown) => Response.json({ success: true, data });
      if (pathname === '/api/feature-previews') return reply([]);
      if (pathname.endsWith('/resolution'))
        return reply({
          posture: 'backing',
          resources: [{ state: 'bound', resourceId: repo, path: '/checkout' }],
          primary: { named: true, resourceId: repo },
        });
      if (pathname.endsWith('/identity')) {
        if (!search) return reply(view());
        reads.push(search);
        if (mode === 'unavailable' && reads.length === 1)
          return Response.json(
            { success: false, error: 'Verification unavailable.' },
            { status: 503 },
          );
        const result = view();
        if (mode === 'changed') result.association.localProjectId = 'different';
        return reply(
          mode === 'older'
            ? result
            : {
                ...result,
                repositoryChoices: ['git.example/acme/other', replacement],
              },
        );
      }
      if (
        pathname === '/api/projects/notes/identity/repositories' &&
        init?.method === 'POST'
      ) {
        calls.push(JSON.parse(String(init.body)));
        if (mode === 'conflict')
          return Response.json(
            { success: false, error: 'Changed' },
            { status: 409 },
          );
        repo = replacement;
        return reply(view());
      }
      throw new Error(`Unexpected request ${pathname}`);
    }),
  );
  const card = () => (
    <QueryClientProvider client={client}>
      <ProjectRepositorySources
        slug="notes"
        projectId={localProjectId}
        authority={authority}
        stationName="Here"
      />
    </QueryClientProvider>
  );
  const { rerender } = render(card());
  const replaceProject = () => {
    localProjectId = 'replacement';
    rerender(card());
  };
  return { calls, reads, other, client, replaceProject };
}

async function open() {
  fireEvent.click(await screen.findByText('Checkout and access details'));
}

async function chooseRepository() {
  const input = await screen.findByLabelText('Repository for this Project');
  fireEvent.click(input);
  fireEvent.click(
    await screen.findByRole('menuitemradio', { name: replacement }),
  );
  expect(input.textContent).toContain(replacement);
}

test('only an explicit choice changes the repository and refreshes its card', async () => {
  const { calls, reads, other, client } = mount('ready');
  await screen.findByRole('link', { name: /acme\/fork/ });
  expect(reads).toEqual([]);
  await open();
  await screen.findByLabelText('Repository for this Project');
  expect(reads).toEqual(['?repositoryChoices=1']);
  const change = screen.getByRole('button', { name: 'Change repository' });
  expect(change).toHaveProperty('disabled', true);
  await chooseRepository();
  expect(calls).toEqual([]);
  fireEvent.click(change);
  await screen.findByRole('link', { name: /acme\/site/ });
  expect(reads).toHaveLength(1);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
  expect(calls).toEqual([
    {
      expectedIdentity: manifest(original),
      expectedLocalProjectId: 'local',
      replaceWith: replacement,
    },
  ]);
});

test.each(['older', 'changed'] as const)(
  'no write on a %s Station response',
  async (mode) => {
    const { calls, reads } = mount(mode);
    await open();
    await waitFor(() => expect(reads).toHaveLength(1));
    if (mode === 'changed') await screen.findByText(/Couldn’t check the other/);
    await waitFor(() =>
      expect(
        screen.queryByRole('status', {
          name: 'Checking for other repositories',
        }),
      ).toBeNull(),
    );
    expect(screen.queryByLabelText('Repository for this Project')).toBeNull();
    expect(calls).toEqual([]);
  },
);

test('a conflict requires a fresh choice and never retries the write', async () => {
  const { calls, reads } = mount('conflict');
  await open();
  await chooseRepository();
  fireEvent.click(screen.getByRole('button', { name: 'Change repository' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(
    await screen.findByLabelText('Repository for this Project'),
  ).toHaveProperty('textContent', 'Choose another repository');
  expect(calls).toHaveLength(1);
});

test('checking an unavailable checkout again only reads the choices', async () => {
  const { calls, reads } = mount('unavailable');
  await open();
  fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
  expect(
    await screen.findByLabelText('Repository for this Project'),
  ).toHaveProperty('textContent', 'Choose another repository');
  expect(reads).toEqual(['?repositoryChoices=1', '?repositoryChoices=1']);
  expect(calls).toEqual([]);
});

test('a replacement Project with the same slug needs its own choice', async () => {
  const { calls, reads, replaceProject } = mount('ready');
  await open();
  await chooseRepository();
  expect(
    screen.getByRole('button', { name: 'Change repository' }),
  ).toHaveProperty('disabled', false);
  replaceProject();
  const details = await screen.findByText('Checkout and access details');
  if (!details.closest('details')?.open) fireEvent.click(details);
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(
    await screen.findByLabelText('Repository for this Project'),
  ).toHaveProperty('textContent', 'Choose another repository');
  expect(
    screen.getByRole('button', { name: 'Change repository' }),
  ).toHaveProperty('disabled', true);
  expect(calls).toEqual([]);
});
