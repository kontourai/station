/** @vitest-environment jsdom */
import type {
  RepositoryAcquisition,
  RepositoryAcquisitionRequest,
} from '@kontourai/station-contracts/project';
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
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Kontour Station',
}));

const authority = vi.hoisted(() => ({
  scope: {
    apiBase: 'http://station.test',
    authorityKey: 'alice',
    draftRecoveryKey: 'alice-recovery',
    isCurrent: () => true,
  },
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => authority.scope,
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({
    hostName: 'Kontour Station',
    deviceClass: 'host',
  }),
}));

const git = vi.hoisted(() => ({ missing: false }));
vi.mock('../hooks/useGitMissing', () => ({
  useGitMissing: () => git.missing,
}));

import { NewProjectRepositorySource } from '../components/modals/NewProjectRepositorySource';

const clients: QueryClient[] = [];
beforeEach(() => {
  sessionStorage.clear();
  authority.scope = {
    apiBase: 'http://station.test',
    authorityKey: 'alice',
    draftRecoveryKey: 'alice-recovery',
    isCurrent: () => true,
  };
  _setApiBase(authority.scope.apiBase);
  setClientCredentialResolver(() => {
    const captured = authority.scope;
    return {
      origin: captured.apiBase,
      requestAuthority: {
        ...captured,
        isCurrent: () => authority.scope === captured,
      },
    };
  });
});
afterEach(() => {
  git.missing = false;
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
function mount(onUseCheckout = vi.fn(), remoteOnly = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  const onBusyChange = vi.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <NewProjectRepositorySource
        remoteOnly={remoteOnly}
        onUseCheckout={onUseCheckout}
        onBusyChange={onBusyChange}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByText('Start from a Git repository'));
  return { ...view, onUseCheckout, onBusyChange, client };
}
function enterSource() {
  fireEvent.change(screen.getByLabelText('Address of the repository'), {
    target: { value: 'git@github.com:org/research.git' },
  });
  fireEvent.change(screen.getByLabelText('Branch or tag (optional)'), {
    target: { value: 'release' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
}

test('without Git on the Station computer it says so instead of asking for an address', () => {
  git.missing = true;
  mount();
  expect(
    screen.getByText("Git isn't installed on Kontour Station."),
  ).toBeTruthy();
  expect(
    screen.getByText('Install it to copy a repository there.'),
  ).toBeTruthy();
  expect(screen.queryByLabelText('Address of the repository')).toBeNull();
});

test.each([
  '/Users/alice/dev/research',
  '~/dev/research',
  'file:///Users/alice/dev/research',
  'http://localhost:4000/research.git',
])(
  'a Project repository needs an address others can reach: %s is refused before anything is copied',
  async (path) => {
    const fetchMock = vi.fn(async () =>
      Response.json({ success: true, data: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    mount(vi.fn(), true);
    expect(screen.queryByText(/A path to a copy/)).toBeNull();
    const address = screen.getByLabelText('Address of the repository');
    fireEvent.change(address, { target: { value: path } });
    fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'That address only works on Kontour Station. Use one others can reach too, such as https://github.com/owner/repository.git.',
    );
    expect(address.getAttribute('aria-invalid')).toBe('true');
    const sent = fetchMock.mock.calls as unknown as Array<
      [unknown, RequestInit?]
    >;
    expect(sent.filter(([, init]) => init?.method === 'POST')).toEqual([]);
    // Correcting it takes the refusal away.
    fireEvent.change(address, {
      target: { value: 'git@github.com:org/research.git' },
    });
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

test('missing provider CLI offers setup and can retry in the same picker', async () => {
  const fetch = vi.fn(async (url: string) => {
    if (!url.endsWith('/repository-providers/gitlab?page=1'))
      throw new Error(`Unexpected fixture request: ${url}`);
    return new Response(
      JSON.stringify({
        success: false,
        code: 'repository_cli_missing',
        error: 'CLI missing',
      }),
      { status: 503 },
    );
  });
  vi.stubGlobal('fetch', fetch);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'GitLab' }));
  expect(
    await screen.findByRole('button', { name: 'Set up GitLab CLI' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry repositories' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: 'URL' }));
  expect(screen.getByLabelText('Address of the repository')).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: 'Set up GitLab CLI' }),
  ).toBeNull();
});

test('without a GitHub sign-in the picker offers it, and the repositories come by themselves', async () => {
  let signedIn = false;
  let signIn: Record<string, unknown> | null = null;
  const expiresAt = '2026-12-27T20:00:00.000Z';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/repository-providers/github/sign-in')) {
        if (init?.method === 'POST')
          signIn = {
            phase: 'awaiting-approval',
            expiresAt,
            userCode: '4F2A-91CD',
          };
        else if (signIn) {
          signedIn = true;
          signIn = { phase: 'completed', expiresAt };
        }
        return Response.json({
          success: true,
          data: { signIn, gitKeepsOwnSignIn: false },
        });
      }
      if (!url.endsWith('/repository-providers/github?page=1'))
        throw new Error(`Unexpected fixture request: ${url}`);
      if (!signedIn)
        return Response.json(
          {
            success: false,
            code: 'repository_sign_in_required',
            error: 'Sign in to the provider on this Station.',
          },
          { status: 503 },
        );
      return Response.json({
        success: true,
        data: {
          provider: 'github',
          account: { id: '1', login: 'maya' },
          page: 1,
          hasMore: false,
          observedAt: expiresAt,
          repositories: [
            {
              id: '7',
              fullName: 'harbour/menu-board',
              webUrl: 'https://github.com/harbour/menu-board',
              httpsCloneUrl: 'https://github.com/harbour/menu-board.git',
              sshCloneUrl: 'git@github.com:harbour/menu-board.git',
              visibility: 'private',
            },
          ],
        },
      });
    }),
  );
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'GitHub' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Sign in to GitHub' }),
  );
  expect(await screen.findByText('4F2A-91CD')).toBeTruthy();
  expect(
    await screen.findByText('harbour/menu-board', undefined, {
      timeout: 4_000,
    }),
  ).toBeTruthy();
  expect(screen.queryByText('4F2A-91CD')).toBeNull();
});

test("without GitHub's tool one press sets it up, and the code follows by itself", async () => {
  let found = false;
  let signIn: Record<string, unknown> | null = null;
  const presses: string[] = [];
  const expiresAt = '2026-12-27T20:00:00.000Z';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method !== 'GET') presses.push(`${method} ${new URL(url).pathname}`);
      if (new URL(url).pathname === '/api/github-tool') {
        if (method === 'POST') found = true;
        return Response.json({
          success: true,
          data: {
            version: '2.97.0',
            bytes: 14_000_000,
            number: '1',
            ...(found ? { found: 'station' } : {}),
          },
        });
      }
      if (url.endsWith('/repository-providers/github/sign-in')) {
        if (method === 'POST')
          signIn = {
            phase: 'awaiting-approval',
            expiresAt,
            userCode: '4F2A-91CD',
          };
        return Response.json({
          success: true,
          data: { signIn, gitKeepsOwnSignIn: false, onlyForStation: true },
        });
      }
      if (url.endsWith('/repository-providers/github?page=1'))
        return Response.json(
          {
            success: false,
            code: 'repository_cli_missing',
            error: 'The provider CLI is missing on this Station.',
          },
          { status: 503 },
        );
      throw new Error(`Unexpected fixture request: ${url}`);
    }),
  );
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'GitHub' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Set up GitHub' }));
  expect(
    await screen.findByText('4F2A-91CD', undefined, { timeout: 5_000 }),
  ).toBeTruthy();
  expect(presses).toEqual([
    'POST /api/github-tool',
    'POST /api/projects/repository-providers/github/sign-in',
  ]);
});

test.each(['github', 'gitlab'] as const)(
  '%s account selection keeps the chosen provider transport and branch through actual acquisition dispatch',
  async (provider) => {
    const host = provider === 'github' ? 'github.com' : 'gitlab.com';
    let acquired: RepositoryAcquisitionRequest | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes(`/repository-providers/${provider}?page=1`))
          return new Response(
            JSON.stringify({
              success: true,
              data: {
                provider,
                account: { id: '42', login: 'operator' },
                page: 1,
                hasMore: false,
                observedAt: '2026-10-22T00:00:00Z',
                repositories: [
                  {
                    id: '7',
                    fullName: 'org/research',
                    webUrl: `https://${host}/org/research`,
                    httpsCloneUrl: `https://${host}/org/research.git`,
                    sshCloneUrl: `git@${host}:org/research.git`,
                    defaultBranch: 'release',
                    visibility: 'private',
                  },
                ],
              },
            }),
          );
        if (
          url.endsWith('/repository-acquisitions') &&
          init?.method === 'POST'
        ) {
          acquired = JSON.parse(String(init.body));
          return new Response(
            JSON.stringify({ success: true, data: ready(acquired!) }),
          );
        }
        if (
          acquired &&
          url.endsWith(`/repository-acquisitions/${acquired.requestId}`)
        )
          return new Response(
            JSON.stringify({ success: true, data: ready(acquired) }),
          );
        throw new Error(`Unexpected fixture request: ${url}`);
      }),
    );
    mount();
    const tile = screen.getByRole('button', {
      name: provider === 'github' ? 'GitHub' : 'GitLab',
    });
    fireEvent.click(tile);
    expect(tile.getAttribute('aria-pressed')).toBe('true');
    // The repository list says whose it is, without a timestamp. GitHub's
    // sign-in has a page of its own.
    await screen.findByLabelText('Clone protocol');
    expect(screen.getByText(/Signed in as operator/)).toBeTruthy();
    expect(
      screen.queryByRole('link', { name: 'Manage the GitHub sign-in' }) !==
        null,
    ).toBe(provider === 'github');
    expect(screen.queryByText(/2026-10-22/)).toBeNull();
    expect(acquired).toBeUndefined();
    fireEvent.change(screen.getByLabelText('Clone protocol'), {
      target: { value: 'ssh' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Use org/research' }));
    expect(screen.getByLabelText('Address of the repository')).toHaveProperty(
      'value',
      `git@${host}:org/research.git`,
    );
    expect(screen.getByLabelText('Branch or tag (optional)')).toHaveProperty(
      'value',
      'release',
    );
    fireEvent.change(
      screen.getByLabelText('Only one folder of it (optional)'),
      { target: { value: 'apps/web' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    await waitFor(() =>
      expect(acquired).toMatchObject({
        sourceUrl: `git@${host}:org/research.git`,
        sourceRef: 'release',
        subdirectory: 'apps/web',
      }),
    );
  },
);
function ready(request: RepositoryAcquisitionRequest): RepositoryAcquisition {
  return {
    schemaVersion: 1,
    request,
    phase: 'ready',
    attempt: 1,
    checkoutPath: '/host/owned/checkout-1',
    resolvedCommit: 'a'.repeat(40),
    canonicalRemote: 'github.com/org/research',
    updatedAt: '2026-10-22T15:00:00.000Z',
  };
}

test('explicit source and ref reach transport, checkout handoff is deliberate, and reopening recovers the same receipt', async () => {
  let record: RepositoryAcquisition | undefined;
  let posts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (
        url.endsWith('/api/projects/repository-acquisitions') &&
        init?.method === 'POST'
      ) {
        posts++;
        record = ready(JSON.parse(String(init.body)));
        return Response.json({ success: true, data: record });
      }
      if (
        record &&
        url.endsWith(
          `/api/projects/repository-acquisitions/${record.request.requestId}`,
        )
      )
        return Response.json({ success: true, data: record });
      throw new Error(`Unexpected fixture request: ${url}`);
    }),
  );
  const first = mount();
  enterSource();
  await screen.findByRole('button', { name: 'Use this copy' });
  expect(record?.request).toMatchObject({
    sourceUrl: 'git@github.com:org/research.git',
    sourceRef: 'release',
  });
  expect(first.onUseCheckout).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Use this copy' }));
  expect(first.onUseCheckout).toHaveBeenCalledWith(
    '/host/owned/checkout-1',
    'research',
    record?.request.requestId,
  );
  expect(first.onBusyChange).toHaveBeenCalledWith(true);
  first.unmount();
  const reopened = mount();
  await screen.findByRole('button', { name: 'Use this copy' });
  expect(posts).toBe(1);
  expect(reopened.onUseCheckout).not.toHaveBeenCalled();
});

test('a lost POST response is reconciled by reading the retained request, and another authority cannot see its recovery', async () => {
  let record: RepositoryAcquisition | undefined;
  let posts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (
        url.endsWith('/api/projects/repository-acquisitions') &&
        init?.method === 'POST'
      ) {
        posts++;
        record = ready(JSON.parse(String(init.body)));
        throw new TypeError('Connection lost after server commit');
      }
      if (
        record &&
        url.endsWith(
          `/api/projects/repository-acquisitions/${record.request.requestId}`,
        )
      )
        return Response.json({ success: true, data: record });
      throw new Error(`Unexpected fixture request: ${url}`);
    }),
  );
  const view = mount();
  enterSource();
  await screen.findByRole('button', { name: 'Use this copy' });
  expect(posts).toBe(1);
  authority.scope = {
    ...authority.scope,
    authorityKey: 'bob',
    draftRecoveryKey: 'bob-recovery',
  };
  view.rerender(
    <QueryClientProvider client={view.client}>
      <NewProjectRepositorySource
        onUseCheckout={view.onUseCheckout}
        onBusyChange={view.onBusyChange}
      />
    </QueryClientProvider>,
  );
  expect(screen.queryByRole('button', { name: 'Use this copy' })).toBeNull();
  expect(screen.queryByText(/Operation:/)).toBeNull();
});

test('a refused source keeps the form with the reason beside the URL and never reads or polls an operation', async () => {
  // The exact body the acquisition route sends for a source it refuses.
  const reason =
    'Use an HTTPS or SSH repository URL, or an absolute path to a local mirror.';
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (
        init?.method === 'POST' &&
        url.endsWith('/api/projects/repository-acquisitions')
      )
        return Response.json(
          {
            success: false,
            error: reason,
            details: { formErrors: [reason], fieldErrors: {} },
          },
          { status: 400 },
        );
      throw new Error(`Unexpected fixture request: ${url}`);
    }),
  );
  const view = mount();
  fireEvent.change(screen.getByLabelText('Address of the repository'), {
    target: { value: 'not a url' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
  const alert = await screen.findByText(reason);
  const field = screen.getByLabelText('Address of the repository');
  expect(field).toHaveProperty('value', 'not a url');
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(field.getAttribute('aria-describedby')).toBe(alert.id);
  expect(screen.queryByText(/Operation:/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'See how it went' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Add repository' })).toBeTruthy();
  // Nothing was recorded, so nothing is retained to reopen or poll.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls).toEqual([
    'POST http://station.test/api/projects/repository-acquisitions',
  ]);
  expect(Object.keys(sessionStorage)).toEqual([]);
  await waitFor(() =>
    expect(view.onBusyChange).toHaveBeenLastCalledWith(false),
  );
  fireEvent.change(screen.getByLabelText('Address of the repository'), {
    target: { value: 'git@github.com:org/research.git' },
  });
  expect(screen.queryByText(reason)).toBeNull();
});

test.each([
  ['branch', 'Branch or tag (optional)', 'release'],
  ['subdirectory', 'Only one folder of it (optional)', 'apps/web'],
] as const)(
  'a refused source reason clears when the %s is edited',
  async (_, label, value) => {
    // The exact body the route sends for a refused branch.
    const reason =
      'Choose a branch or tag without whitespace or a leading dash.';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (
          init?.method === 'POST' &&
          url.endsWith('/api/projects/repository-acquisitions')
        )
          return Response.json(
            {
              success: false,
              error: reason,
              details: { formErrors: [reason], fieldErrors: {} },
            },
            { status: 400 },
          );
        throw new Error(`Unexpected fixture request: ${url}`);
      }),
    );
    mount();
    fireEvent.change(screen.getByLabelText('Address of the repository'), {
      target: { value: 'git@github.com:org/research.git' },
    });
    fireEvent.change(screen.getByLabelText('Branch or tag (optional)'), {
      target: { value: '-bad' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    await screen.findByText(reason);
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    expect(screen.queryByText(reason)).toBeNull();
    expect(
      screen
        .getByLabelText('Address of the repository')
        .getAttribute('aria-invalid'),
    ).toBeNull();
  },
);

test.each([
  [
    "the route's operator check",
    {
      success: false,
      code: 'repository_operator_required',
      error:
        "Repository acquisition uses this Station's Git credentials and requires its operator.",
    },
    "Cloning uses this Station's Git credentials, so only its operator can do it.",
  ],
  [
    "the runtime's device scope check",
    { error: { code: 'insufficient_scope' } },
    "Station refused this request from this device. Sign in again or check this device's access.",
  ],
] as const)(
  'a 403 from %s keeps the form with a true reason and never reads an operation',
  async (_, body, reason) => {
    // Each body is exactly what that refusal sends.
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${url}`);
        if (
          init?.method === 'POST' &&
          url.endsWith('/api/projects/repository-acquisitions')
        )
          return Response.json(body, { status: 403 });
        throw new Error(`Unexpected fixture request: ${url}`);
      }),
    );
    mount();
    enterSource();
    const alert = await screen.findByText(reason);
    const field = screen.getByLabelText('Address of the repository');
    expect(field).toHaveProperty('value', 'git@github.com:org/research.git');
    expect(field.getAttribute('aria-describedby')).toBe(alert.id);
    expect(screen.queryByText(/Operation:/)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([
      'POST http://station.test/api/projects/repository-acquisitions',
    ]);
    expect(Object.keys(sessionStorage)).toEqual([]);
  },
);

test('a failure brings the URL field with its reason and then Acquire repository into view, and an untouched form does not scroll', async () => {
  const reason =
    'Use an HTTPS or SSH repository URL, or an absolute path to a local mirror.';
  const scrolled: Array<{ text: string | null; options: unknown }> = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (options?: unknown) {
    scrolled.push({ text: this.textContent, options });
  };
  try {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (
          init?.method === 'POST' &&
          url.endsWith('/api/projects/repository-acquisitions')
        )
          return Response.json(
            {
              success: false,
              error: reason,
              details: { formErrors: [reason], fieldErrors: {} },
            },
            { status: 400 },
          );
        throw new Error(`Unexpected fixture request: ${url}`);
      }),
    );
    mount();
    fireEvent.change(screen.getByLabelText('Address of the repository'), {
      target: { value: 'not a url' },
    });
    expect(scrolled).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    await screen.findByText(reason);
    await waitFor(() =>
      expect(scrolled).toEqual([
        // The URL field: its label, the input and the reason.
        {
          text: `Address of the repository${reason}`,
          options: { block: 'nearest' },
        },
        { text: 'Add repository', options: { block: 'nearest' } },
      ]),
    );
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

test('a checkout reused after a failure leaves no old reason, and no scroll, when another source is chosen', async () => {
  const reason =
    'Use an HTTPS or SSH repository URL, or an absolute path to a local mirror.';
  const retained = ready({
    requestId: crypto.randomUUID(),
    sourceUrl: 'git@github.com:org/research.git',
  });
  const scrolled: unknown[] = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = (options?: unknown) => {
    scrolled.push(options);
  };
  try {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (
          init?.method === 'POST' &&
          url.endsWith('/api/projects/repository-acquisitions')
        )
          return Response.json(
            {
              success: false,
              error: reason,
              details: { formErrors: [reason], fieldErrors: {} },
            },
            { status: 400 },
          );
        if (url.includes('/repository-acquisitions?'))
          return Response.json({ success: true, data: [retained] });
        if (
          url.endsWith(
            `/repository-acquisitions/${retained.request.requestId}/reuse`,
          ) ||
          url.endsWith(`/repository-acquisitions/${retained.request.requestId}`)
        )
          return Response.json({ success: true, data: retained });
        throw new Error(`Unexpected fixture request: ${url}`);
      }),
    );
    mount();
    fireEvent.change(screen.getByLabelText('Address of the repository'), {
      target: { value: retained.request.sourceUrl },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    await screen.findByText(reason);
    await waitFor(() => expect(scrolled).toHaveLength(2));
    // Reuse without editing a field, so nothing else clears the reason.
    fireEvent.click(
      screen.getByRole('button', {
        name: "Look for a copy that's already here",
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Check and reuse aaaaaaaaaaaa',
      }),
    );
    await screen.findByRole('button', { name: 'Use this copy' });
    fireEvent.click(
      screen.getByRole('button', { name: 'More actions for this copy' }),
    );
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Choose another repository' }),
    );
    await screen.findByLabelText('Address of the repository');
    expect(screen.queryByText(reason)).toBeNull();
    expect(
      screen
        .getByLabelText('Address of the repository')
        .getAttribute('aria-invalid'),
    ).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scrolled).toHaveLength(2);
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

test('a recorded failed clone returns to the form with its source and reason, and trying again starts a new operation', async () => {
  const records = new Map<string, RepositoryAcquisition>();
  const posts: RepositoryAcquisitionRequest[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (
        init?.method === 'POST' &&
        url.endsWith('/api/projects/repository-acquisitions')
      ) {
        const request = JSON.parse(String(init.body));
        posts.push(request);
        const record: RepositoryAcquisition =
          posts.length === 1
            ? {
                ...ready(request),
                phase: 'failed',
                resolvedCommit: undefined,
                canonicalRemote: undefined,
                error: 'Access refused.',
              }
            : ready(request);
        records.set(request.requestId, record);
        return Response.json({ success: true, data: record });
      }
      const id = decodeURIComponent(url.split('/').pop() ?? '');
      const record = records.get(id);
      if (init?.method !== 'POST' && record)
        return Response.json({ success: true, data: record });
      throw new Error(`Unexpected fixture request: ${url}`);
    }),
  );
  const view = mount();
  enterSource();
  const alert = await screen.findByText('Access refused.');
  const field = screen.getByLabelText('Address of the repository');
  expect(field).toHaveProperty('value', 'git@github.com:org/research.git');
  expect(screen.getByLabelText('Branch or tag (optional)')).toHaveProperty(
    'value',
    'release',
  );
  expect(field.getAttribute('aria-describedby')).toBe(alert.id);
  expect(screen.queryByText(/Operation:/)).toBeNull();
  expect(Object.keys(sessionStorage)).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
  await screen.findByRole('button', { name: 'Use this copy' });
  expect(posts).toHaveLength(2);
  expect(posts[1]?.requestId).not.toBe(posts[0]?.requestId);
  expect(posts[1]).toMatchObject({
    sourceUrl: 'git@github.com:org/research.git',
    sourceRef: 'release',
  });
  expect(screen.queryByText('Access refused.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Use this copy' }));
  expect(view.onUseCheckout).toHaveBeenCalledWith(
    '/host/owned/checkout-1',
    'research',
    posts[1]?.requestId,
  );
});

test('cancellation during acquisition retains the operation and never offers its checkout or an implicit retry', async () => {
  let record: RepositoryAcquisition | undefined;
  let finishAcquisition!: (response: Response) => void;
  let cancels = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/repository-acquisitions') && init?.method === 'POST') {
        record = {
          ...ready(JSON.parse(String(init.body))),
          phase: 'acquiring',
        };
        return new Promise<Response>((resolve) => {
          finishAcquisition = resolve;
        });
      }
      if (url.endsWith('/cancel') && init?.method === 'POST' && record) {
        cancels++;
        record = { ...record, phase: 'cancelled' };
        const response = () =>
          new Response(JSON.stringify({ success: true, data: record }));
        return response();
      }
      return new Response(JSON.stringify({ success: true, data: record }));
    }),
  );
  const view = mount();
  enterSource();
  await screen.findByText('Copying the repository…');
  fireEvent.click(
    screen.getByRole('button', { name: 'More actions for this copy' }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel copying' }));
  await screen.findByText(
    /^Canceled\. Files that were already here stay as they are/,
  );
  expect(cancels).toBe(1);
  expect(screen.queryByRole('button', { name: 'Use this copy' })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: 'Try again' })).toBeNull();
  expect(view.onUseCheckout).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('button', { name: 'More actions for this copy' }),
  );
  expect(
    screen.getByRole('menuitem', { name: 'Choose another repository' }),
  ).not.toHaveProperty('disabled', true);
  expect(screen.queryByRole('menuitem', { name: 'Try again' })).toBeNull();
  await waitFor(() =>
    expect(view.onBusyChange).toHaveBeenLastCalledWith(false),
  );
  finishAcquisition(
    new Response(JSON.stringify({ success: true, data: record })),
  );
});

test('existing checkout selection verifies deliberately and hands off the retained directory without dispatching a clone', async () => {
  const retained = {
    ...ready({
      requestId: crypto.randomUUID(),
      sourceUrl: 'git@github.com:org/research.git',
      sourceRef: 'release',
      subdirectory: 'apps/web',
    }),
    workingDirectory: '/host/owned/checkout-1/apps/web',
  };
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.includes('/repository-acquisitions?'))
        return new Response(
          JSON.stringify({ success: true, data: [retained] }),
        );
      return new Response(JSON.stringify({ success: true, data: retained }));
    }),
  );
  const view = mount();
  fireEvent.change(screen.getByLabelText('Address of the repository'), {
    target: { value: retained.request.sourceUrl },
  });
  fireEvent.change(screen.getByLabelText('Branch or tag (optional)'), {
    target: { value: 'release' },
  });
  fireEvent.change(screen.getByLabelText('Only one folder of it (optional)'), {
    target: { value: 'apps/web' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: "Look for a copy that's already here" }),
  );
  const reuse = await screen.findByRole('button', {
    name: 'Check and reuse aaaaaaaaaaaa',
  });
  expect(calls.some((x) => x.includes('/reuse'))).toBe(false);
  fireEvent.click(reuse);
  await screen.findByRole('button', { name: 'Use this copy' });
  fireEvent.click(screen.getByRole('button', { name: 'Use this copy' }));
  expect(view.onUseCheckout).toHaveBeenCalledWith(
    retained.workingDirectory,
    'research',
    retained.request.requestId,
  );
  expect(
    calls
      .filter((x) => x.startsWith('POST'))
      .every((x) => x.endsWith('/reuse')),
  ).toBe(true);
});
