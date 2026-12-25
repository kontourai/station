/** @vitest-environment jsdom */
import type { ProjectIdentityView } from '@kontourai/station-contracts/project-identity';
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
import { afterEach, expect, test, vi } from 'vitest';
import { ProjectRepositoryAttachment } from '../ProjectRepositoryAttachment';

vi.mock('../../../components/modals/NewProjectRepositorySource', () => ({
  NewProjectRepositorySource: ({
    onUseCheckout,
  }: {
    onUseCheckout: (path: string, name: string, id: string) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onUseCheckout(
          '/host/checkout',
          'Repo',
          '11111111-1111-4111-8111-111111111111',
        )
      }
    >
      Choose verified repository
    </button>
  ),
}));
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('attachment is separately confirmed and a lost response retries the same identity and explicit code choice', async () => {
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
  const view: ProjectIdentityView = {
    identity: {
      schemaVersion: 1,
      id: 'portable-notes',
      repos: [{ kind: 'local-only', id: 'local:notes' }],
      createdAt: '2026-10-22T00:00:00.000Z',
      updatedAt: '2026-10-22T00:00:00.000Z',
    },
    association: {
      portableProjectId: 'portable-notes',
      localProjectId: 'local-id',
      localProjectSlug: 'notes',
    },
  };
  const posts: unknown[] = [];
  let pauseIdentity = false;
  let resumeIdentity!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) throw new TypeError('response lost');
      }
      if (pauseIdentity && init?.method !== 'POST')
        return new Promise<Response>((resolve) => {
          resumeIdentity = resolve;
        });
      return new Response(JSON.stringify({ success: true, data: view }));
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <ProjectRepositoryAttachment
        slug="notes"
        projectId="local-id"
        authority={authority}
      />
    </QueryClientProvider>,
  );
  const picker = await screen.findByRole('button', {
    name: 'Choose verified repository',
  });
  pauseIdentity = true;
  const refreshing = client.invalidateQueries({
    queryKey: ['projects', 'notes'],
  });
  await waitFor(() => expect(resumeIdentity).toBeTypeOf('function'));
  expect(client.isFetching()).toBeGreaterThan(0);
  expect(picker.isConnected).toBe(true);
  expect(
    screen.getByRole('button', { name: 'Choose verified repository' }),
  ).toBe(picker);
  fireEvent.click(picker);
  expect(
    await screen.findByRole('button', { name: 'Attach repository' }),
  ).toHaveProperty('disabled', true);
  expect(posts).toHaveLength(0);
  pauseIdentity = false;
  resumeIdentity(new Response(JSON.stringify({ success: true, data: view })));
  await refreshing;
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Attach repository' }),
    ).toHaveProperty('disabled', false),
  );
  const confirm = await screen.findByRole('button', {
    name: 'Attach repository',
  });
  expect(posts).toHaveLength(0);
  const codeChoice = screen.getByRole('checkbox', {
    name: 'Use this repository for code work in this Project',
  });
  expect(codeChoice).toHaveProperty('checked', false);
  fireEvent.click(codeChoice);
  fireEvent.click(confirm);
  const retry = await screen.findByRole('button', {
    name: 'Retry saved attachment',
  });
  expect(codeChoice).toHaveProperty('disabled', true);
  fireEvent.click(retry);
  await screen.findByText(
    'Repository attached. Sources reflects its current state.',
  );
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);
  expect(posts[0]).toMatchObject({
    expectedLocalProjectId: 'local-id',
    expectedIdentity: view.identity,
    useForCode: true,
    acquisitionId: '11111111-1111-4111-8111-111111111111',
  });
});

/** A Station that has the Project but no identity for it until it is made. */
function unprepared(prepare: () => Response) {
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
  const at = '2026-10-22T00:00:00.000Z';
  const answer = (status: number, body: object) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const ready = () =>
    answer(200, {
      success: true,
      data: {
        identity: {
          schemaVersion: 1,
          id: 'portable-notes',
          repos: [{ kind: 'local-only', id: 'local:notes' }],
          createdAt: at,
          updatedAt: at,
        },
        association: {
          portableProjectId: 'portable-notes',
          localProjectId: 'local-id',
          localProjectSlug: 'notes',
        },
      },
    });
  let made = false;
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        asked.push(new URL(url).pathname);
        const response = prepare();
        made ||= response.ok;
        return response.ok ? ready() : response;
      }
      return made
        ? ready()
        : answer(404, {
            success: false,
            error: 'This Project has no prepared portable identity.',
            code: 'project_identity_not_prepared',
          });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <ProjectRepositoryAttachment
        slug="notes"
        projectId="local-id"
        authority={authority}
      />
    </QueryClientProvider>,
  );
  return { asked };
}

test('a Project without an identity gets one by itself, and Station asks again while Git does not answer', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let busy = true;
  const { asked } = unprepared(() =>
    busy
      ? new Response(
          JSON.stringify({
            success: false,
            error: 'Git didn’t answer for this Project’s folder.',
            code: 'project_folder_unreadable',
          }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        )
      : new Response('{}'),
  );
  // It says why, and that nobody has to press anything.
  await screen.findByText(
    "Git didn't answer for this Project's folder. Station keeps trying.",
  );
  expect(screen.queryByRole('button')).toBeNull();
  expect(asked).toEqual(['/api/projects/notes/identity/prepare']);
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  await waitFor(() => expect(asked).toHaveLength(2));
  // The reason stays while Station asks: nothing on the page comes and goes.
  expect(screen.getByText(/Station keeps trying\./)).toBeTruthy();
  busy = false;
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  await screen.findByRole('button', { name: 'Choose verified repository' });
  expect(asked).toHaveLength(3);
});

test('a folder only a person can sort out says what to do and is asked again on request', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let named = false;
  const { asked } = unprepared(() =>
    named
      ? new Response('{}')
      : new Response(
          JSON.stringify({
            success: false,
            error: 'A sentence of the server, which is not what a page shows.',
            code: 'project_origin_missing',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
  );
  await screen.findByText(
    "This Project's folder has several Git remotes and none is named origin. Name one of them origin, then try again.",
  );
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(asked).toHaveLength(1);
  named = true;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('button', { name: 'Choose verified repository' });
});
