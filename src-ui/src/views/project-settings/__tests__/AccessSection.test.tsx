/** @vitest-environment jsdom */
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import {
  PROJECT_MEMBER_ROLES,
  PROJECT_MEMBERSHIP_VERSION,
  type ProjectAccessAdministrationView,
} from '@kontourai/station-contracts/project-membership';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';
import { AccessSection } from '../AccessSection';

const host = vi.hoisted(() => ({
  apiBase: 'https://station.example.test',
  authorityKey: 'device-one',
}));
const preview = vi.hoisted(() => ({ stationRoutes: false }));
vi.mock('../../../hooks/useDeveloperFeatures', () => ({
  useDeveloperFeatures: () => ({ stationRoutes: preview.stationRoutes }),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set<string>(),
}));
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    activeConnection: {
      environmentId: 'station-one',
      endpoints: [
        { url: 'https://lan.example' },
        { url: 'https://saved-only.example' },
      ],
    },
  }),
}));
const navigation = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => navigation,
}));

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({ ...host, isCurrent: () => true }),
}));
vi.mock('../../../hooks/useUnsavedGuard', () => ({
  useUnsavedGuard: () => ({ DiscardModal: () => null }),
}));
vi.mock('../../../components/modals/ConfirmModal', () => ({
  ConfirmModal: ({
    isOpen,
    title,
    onConfirm,
    onCancel,
  }: {
    isOpen: boolean;
    title: string;
    onConfirm: () => void;
    onCancel: () => void;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        <button type="button" onClick={onConfirm}>
          Confirm change
        </button>
        <button type="button" onClick={onCancel}>
          Cancel change
        </button>
      </div>
    ) : null,
}));
const owner = humanPrincipal('deployment', 'owner', 'Owner');
const person = humanPrincipal('deployment', 'person', 'Collaborator');
function view(): ProjectAccessAdministrationView {
  const at = '2026-09-12T12:00:00.000Z';
  return {
    version: PROJECT_MEMBERSHIP_VERSION,
    actingPrincipal: owner,
    invitationOrigin: host.apiBase,
    scope: {
      stationId: 'station-one',
      localProjectId: 'local-one',
      localProjectSlug: 'example',
      portableProjectId: 'prj_shared',
    },
    members: [
      {
        principal: owner,
        role: 'owner',
        actions: [...PROJECT_MEMBER_ROLES.owner],
        status: 'active',
        revision: 1,
        grantedBy: owner,
        updatedAt: at,
      },
      {
        principal: person,
        role: 'viewer',
        actions: [...PROJECT_MEMBER_ROLES.viewer],
        status: 'active',
        revision: 2,
        grantedBy: owner,
        updatedAt: at,
      },
    ],
    invitations: [],
  };
}
const clients: QueryClient[] = [];
beforeEach(() => {
  preview.stationRoutes = false;
  navigation.navigate.mockClear();
  host.authorityKey = 'device-one';
  setClientCredentialResolver(() => ({
    origin: host.apiBase,
    requestAuthority: { ...host, isCurrent: () => true },
  }));
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
function mount(invitationShareId?: string, onSharingEnabled?: () => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <AccessSection
        slug="example"
        projectId="local-one"
        invitationShareId={invitationShareId}
        onSharingEnabled={onSharingEnabled}
      />
    </QueryClientProvider>,
  );
}
function reply(data: unknown) {
  return Response.json({ success: true, data });
}

describe('Project access administration UI through SDK queries and mutations', () => {
  test('changing a role sends the exact Project scope and observed member revision', async () => {
    const current = view();
    const writes: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      if (init?.method === 'POST') {
        writes.push(JSON.parse(String(init.body)));
        return reply({ changed: true });
      }
      return reply(current);
    });
    mount();
    const select = await screen.findByLabelText('Role for Collaborator');
    await waitFor(() =>
      expect((select as HTMLSelectElement).disabled).toBe(false),
    );
    fireEvent.change(select, { target: { value: 'contributor' } });
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      scope: current.scope,
      principalId: person.id,
      revision: 2,
      role: 'contributor',
      status: 'active',
    });
  });

  test('revoking access requires the confirmation and never sends an owner-removal command', async () => {
    const writes: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      if (init?.method === 'POST') {
        writes.push(JSON.parse(String(init.body)));
        return reply({ changed: true });
      }
      return reply(view());
    });
    mount();
    const revoke = await screen.findByRole('button', { name: 'Revoke access' });
    await waitFor(() =>
      expect((revoke as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(revoke);
    expect(writes).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm change' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      principalId: person.id,
      status: 'revoked',
      revision: 2,
    });
  });

  test('a forbidden refresh hides stale member data and a Station authority change clears the invite draft', async () => {
    vi.mocked(fetch).mockResolvedValue(reply(view()));
    const rendered = mount();
    await screen.findByText('Collaborator');
    fireEvent.click(screen.getByLabelText('Require a verified email address'));
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'private@example.test' },
    });
    vi.mocked(fetch).mockResolvedValue(
      Response.json(
        { error: { code: 'project_access_forbidden' } },
        { status: 403 },
      ),
    );
    host.authorityKey = 'device-two';
    const client = clients[0]!;
    rendered.rerender(
      <QueryClientProvider client={client}>
        <AccessSection slug="example" projectId="local-one" />
      </QueryClientProvider>,
    );
    // A refusal with no details (an older Station) is not shown as an error.
    await screen.findByText('Sharing may be off');
    expect(screen.queryByText('Project access is unavailable')).toBeNull();
    expect(screen.queryByText('Collaborator')).toBeNull();
    expect(screen.queryByDisplayValue('private@example.test')).toBeNull();
  });

  test('an identity conflict preserves the Device and offers account-only sign-out', async () => {
    let signedIn = true;
    const logout = vi.fn();
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/account-auth/sign-out')) {
        logout();
        signedIn = false;
        return Response.json({ success: true });
      }
      if (init?.method === 'POST' && signedIn)
        return Response.json(
          { error: { code: 'account_identity_conflict' } },
          { status: 403 },
        );
      return reply(view());
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Create link' }));
    expect(
      await screen.findByText(/This browser is signed in to a Station account/),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Sign out of account' }),
    );
    await waitFor(() => expect(logout).toHaveBeenCalledOnce());
    expect(await screen.findByText('Collaborator')).toBeTruthy();
  });

  test('a conflict on the access read offers account sign-out instead of enabling sharing', async () => {
    vi.mocked(fetch).mockResolvedValue(
      Response.json(
        { error: { code: 'account_identity_conflict' } },
        { status: 403 },
      ),
    );
    mount();
    expect(
      await screen.findByRole('button', { name: 'Sign out of account' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enable sharing' })).toBeNull();
  });

  test('sharing off for a caller who can enable it is a neutral state with the Enable action (#4302)', async () => {
    const writes: string[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/access/enablement'))
        return Response.json({ error: 'not_found' }, { status: 404 });
      if (init?.method === 'POST') {
        writes.push(String(url));
        return Response.json(
          { error: { code: 'project_access_forbidden' } },
          { status: 403 },
        );
      }
      return Response.json(
        {
          error: { code: 'project_access_forbidden' },
          details: { sharing: 'off', canEnable: true },
        },
        { status: 403 },
      );
    });
    mount();
    await screen.findByText('Sharing is off');
    expect(screen.queryByText('Project access is unavailable')).toBeNull();
    expect(document.body.textContent).not.toContain('project_access');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Enable sharing' }),
    );
    // The server refused anyway (authority changed): say so in words.
    expect((await screen.findByRole('alert')).textContent).toBe(
      'You can’t turn on sharing from this device. Only the Station operator can, for example on the computer running Station.',
    );
    expect(writes).toEqual([
      `${host.apiBase}/api/projects/example/access/enable`,
    ]);
    expect(document.body.textContent).not.toContain('project_access');
  });

  test('a caller who cannot enable sharing gets an explanation and no Enable action (#4302)', async () => {
    vi.mocked(fetch).mockResolvedValue(
      Response.json(
        {
          error: { code: 'project_access_forbidden' },
          details: { sharing: 'undisclosed', canEnable: false },
        },
        { status: 403 },
      ),
    );
    mount();
    await screen.findByText(
      'You can’t manage people for this Project from here',
    );
    expect(
      screen.getByText(
        'A Project Owner or Admin manages access. Only the Station operator can turn sharing on.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enable sharing' })).toBeNull();
    expect(screen.queryByText('Project access is unavailable')).toBeNull();
    expect(document.body.textContent).not.toContain('project_access');
  });

  test('a refused invitation is explained in words, not its code (#4302)', async () => {
    vi.mocked(fetch).mockImplementation(async (_url, init) =>
      init?.method === 'POST'
        ? Response.json(
            { error: { code: 'project_access_forbidden' } },
            { status: 403 },
          )
        : reply(view()),
    );
    mount();
    const create = await screen.findByRole('button', {
      name: 'Create link',
    });
    await waitFor(() =>
      expect((create as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(create);
    await screen.findByText(
      'You don’t have permission to change who can access this Project.',
    );
    expect(document.body.textContent).not.toContain('project_access');
  });

  test('invitation creation requires configured account sign-in', async () => {
    const current = view();
    delete current.invitationOrigin;
    vi.mocked(fetch).mockResolvedValue(reply(current));
    mount();
    await screen.findByRole('button', { name: 'Sign-in address' });
    expect(screen.getByText('Set up sharing')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
    expect(
      vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST'),
    ).toBe(false);
  });
});

describe('enabling sharing with an operator passkey step-up (#4306)', () => {
  const REVIEW = 'https://station.example.test:8443/consent/tx-1';
  function route(
    enablement: Response | (() => Response),
    statuses: string[],
    enableResponse?: Response,
    discloseOff = false,
  ) {
    let shared = false;
    const calls: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname === '/api/projects/example/access/enablement')
        return typeof enablement === 'function'
          ? enablement()
          : enablement.clone();
      if (url.pathname === '/api/projects/example/access')
        return shared
          ? reply(view())
          : Response.json(
              {
                error: { code: 'project_access_forbidden' },
                ...(discloseOff
                  ? { details: { sharing: 'off', canEnable: true } }
                  : {}),
              },
              { status: 403 },
            );
      if (url.pathname === '/api/projects/example/access/enable')
        return (
          enableResponse?.clone() ??
          Response.json(
            {
              status: 'step_up_required',
              transaction: { id: 'tx-1', reviewUrl: REVIEW, expiresAt: 1 },
            },
            { status: 202 },
          )
        );
      if (url.pathname === '/api/pairing/device-access-transactions/tx-1') {
        const status = statuses.shift() ?? 'pending';
        if (status === 'approved') shared = true;
        return Response.json({ status });
      }
      throw new Error(`unexpected ${method} ${url.pathname}`);
    });
    return calls;
  }

  test('opens the consent-origin review during the click and shows People and access once approved', async () => {
    const calls = route(reply({ enable: 'operator-passkey' }), [
      'pending',
      'approved',
    ]);
    const replace = vi.fn();
    const close = vi.fn();
    const open = vi.fn(() => ({ location: { replace }, close }));
    vi.stubGlobal('open', open);
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Enable sharing' }),
    );
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    await waitFor(() => expect(replace).toHaveBeenCalledWith(REVIEW));
    expect(close).not.toHaveBeenCalled();
    expect(
      await screen.findByRole('link', { name: 'Review sharing change' }),
    ).toHaveProperty('href', REVIEW);
    expect(
      await screen.findByText('Collaborator', {}, { timeout: 5000 }),
    ).toBeTruthy();
    expect(calls).toContain('GET /api/pairing/device-access-transactions/tx-1');
  }, 10_000);

  test('Task setup returns to publication review only after passkey approval', async () => {
    const calls = route(
      reply({ enable: 'operator-passkey' }),
      ['pending', 'approved'],
      undefined,
      true,
    );
    const onSharingEnabled = vi.fn();
    vi.stubGlobal(
      'open',
      vi.fn(() => ({ location: { replace: vi.fn() }, close: vi.fn() })),
    );
    mount(undefined, onSharingEnabled);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Enable sharing' }),
    );
    await screen.findByRole('link', { name: 'Review sharing change' });
    expect(onSharingEnabled).not.toHaveBeenCalled();
    await waitFor(() => expect(onSharingEnabled).toHaveBeenCalledOnce(), {
      timeout: 5000,
    });
    expect(calls.filter((call) => call.startsWith('POST'))).toEqual([
      'POST /api/projects/example/access/enable',
    ]);
    expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
  }, 10_000);

  test('identity conflict closes the pre-opened review and offers account recovery', async () => {
    route(
      reply({ enable: 'operator-passkey' }),
      [],
      Response.json(
        { error: { code: 'account_identity_conflict' } },
        { status: 403 },
      ),
    );
    const close = vi.fn();
    const replace = vi.fn();
    vi.stubGlobal(
      'open',
      vi.fn(() => ({ location: { replace }, close })),
    );
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Enable sharing' }),
    );
    expect(
      await screen.findByRole('button', { name: 'Sign out of account' }),
    ).toBeTruthy();
    expect(close).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
  });

  test('a cancelled review says nothing was applied', async () => {
    route(reply({ enable: 'operator-passkey' }), ['denied']);
    vi.stubGlobal(
      'open',
      vi.fn(() => ({ location: { replace: vi.fn() }, close: vi.fn() })),
    );
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Enable sharing' }),
    );
    expect(
      await screen.findByText('Cancelled. Nothing was applied.'),
    ).toBeTruthy();
  });

  test('a caller that must sign in first gets the sign-in link, not Enable', async () => {
    route(
      reply({
        enable: 'operator-sign-in',
        signInUrl: 'https://station.example.test:8443/operator/sign-in',
      }),
      [],
    );
    mount();
    expect(
      await screen.findByRole('link', { name: 'Sign in as operator' }),
    ).toHaveProperty(
      'href',
      'https://station.example.test:8443/operator/sign-in',
    );
    expect(screen.queryByRole('button', { name: 'Enable sharing' })).toBeNull();
  });

  test('a caller without any enable path sees no Enable action', async () => {
    const calls = route(reply({ enable: 'unavailable' }), []);
    mount();
    await waitFor(() =>
      expect(calls).toContain('GET /api/projects/example/access/enablement'),
    );
    await screen.findByRole('button', { name: 'Refresh access' });
    expect(screen.queryByRole('button', { name: 'Enable sharing' })).toBeNull();
  });

  test('a host without the enablement read keeps offering Enable', async () => {
    const calls = route(
      () => Response.json({ error: 'not_found' }, { status: 404 }),
      [],
    );
    mount();
    expect(
      await screen.findByRole('button', { name: 'Enable sharing' }),
    ).toBeTruthy();
    expect(calls).toContain('GET /api/projects/example/access/enablement');
  });
});

test('sharing setup opens Accounts and sign-in without a separate preview lookup', async () => {
  const paths: string[] = [];
  vi.mocked(fetch).mockImplementation(async (url) => {
    paths.push(new URL(String(url)).pathname);
    return reply(view());
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Sharing setup' }));
  expect(navigation.navigate).toHaveBeenLastCalledWith('/settings', {
    view: 'system',
    highlight: 'local-accounts',
  });
  expect(paths).not.toContain('/api/feature-previews');
  fireEvent.click(screen.getByRole('button', { name: 'Browser requests' }));
  expect(navigation.navigate).toHaveBeenLastCalledWith('/notifications');
});

test('unconfigured sharing keeps Accounts and sign-in and refresh reachable', async () => {
  vi.mocked(fetch).mockImplementation(async () =>
    Response.json(
      { error: { code: 'project_sharing_disabled' } },
      { status: 501 },
    ),
  );
  mount();
  await screen.findByText('Set up this Station for invitations');
  expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Browser requests' })).toBeNull();
  const setup = screen.getByRole('button', { name: 'Sharing setup' });
  await waitFor(() =>
    expect((setup as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(setup);
  expect(navigation.navigate).toHaveBeenCalledWith('/settings', {
    view: 'system',
    highlight: 'local-accounts',
  });
  vi.mocked(fetch).mockImplementation(async () => reply(view()));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh access' }));
  expect(
    await screen.findByRole('button', { name: 'Create link' }),
  ).toBeTruthy();
});

const share = '9bacc885-381d-4d4d-9432-527405ec7317';
function publication(
  project = view().scope,
  shareId = share,
  title = 'Release notes',
) {
  return {
    version: 'station.shared-project-task/v1',
    project,
    task: {
      id: 'task-a',
      title,
      status: 'ready',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    shareId,
    sharedAt: '2026-01-01T00:00:00.000Z',
  };
}

test('local invitations link to the sign-in address without reading or changing previews', async () => {
  const paths: string[] = [];
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname;
    paths.push(`${init?.method ?? 'GET'} ${path}`);
    if (path.endsWith('/access'))
      return reply({ ...view(), invitationOrigin: 'http://localhost:45678' });
    if (path.endsWith('/shared-work')) return reply([publication()]);
    throw new Error(`Unexpected request to ${path}`);
  });
  mount(share);
  await screen.findByText('This computer only');
  expect(screen.queryByText(/localhost/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
  expect(screen.queryByRole('radio')).toBeNull();
  expect(paths.some((path) => path.endsWith('/shared-work'))).toBe(false);
  const action = await screen.findByRole('button', {
    name: 'Sign-in address',
  });
  fireEvent.click(action);
  expect(navigation.navigate).toHaveBeenCalledWith('/settings', {
    view: 'system',
    highlight: 'local-accounts',
  });
  expect(paths).not.toContain('GET /api/feature-previews');
  expect(paths.every((path) => path.startsWith('GET '))).toBe(true);
});

test('closing an invitation during the final publication check cancels submission', async () => {
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  let reads = 0;
  vi.mocked(fetch).mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/access')) return reply(view());
    if (path.endsWith('/shared-work'))
      return ++reads === 1 ? reply([publication()]) : pending;
    throw new Error(`Unexpected request to ${path}`);
  });
  const dialog = mount(share);
  fireEvent.click(await screen.findByRole('button', { name: 'Create link' }));
  await waitFor(() => expect(reads).toBe(2));
  dialog.unmount();
  await act(async () => {
    finish(reply([publication()]));
  });
  expect(
    vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST'),
  ).toBe(false);
});

test('offline submission fails visibly and does not queue a grant on reconnect', async () => {
  vi.mocked(fetch).mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/access')) return reply(view());
    if (path.endsWith('/shared-work')) {
      if (!onlineManager.isOnline()) throw new TypeError('Offline');
      return reply([publication()]);
    }
    throw new Error(`Unexpected request to ${path}`);
  });
  mount(share);
  const create = await screen.findByRole('button', {
    name: 'Create link',
  });
  fireEvent.click(screen.getByLabelText('Require a verified email address'));
  fireEvent.change(screen.getByLabelText('Email address'), {
    target: { value: 'one@example.test' },
  });
  try {
    onlineManager.setOnline(false);
    fireEvent.click(create);
    expect(
      await screen.findByRole('button', { name: 'Check again' }),
    ).toBeTruthy();
    expect(create).toHaveProperty('disabled', true);
  } finally {
    await act(async () => onlineManager.setOnline(true));
  }
  expect(screen.getByLabelText('Email address')).toHaveProperty(
    'value',
    'one@example.test',
  );
  expect(
    vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST'),
  ).toBe(false);
});

test('a Task invitation requires the original publication and shows only current members', async () => {
  const current = view();
  current.members[1]!.status = 'revoked';
  const original = share;
  let shareId = '10745471-d0cc-498a-a44a-ae68346644ba';
  let scope = current.scope;
  let title = 'Release notes';
  vi.mocked(fetch).mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/access')) return reply(current);
    if (path.endsWith('/shared-work'))
      return reply([publication(scope, shareId, title)]);
    throw new Error(`Unexpected request to ${path}`);
  });
  mount(original);
  const retry = await screen.findByRole('button', { name: 'Check again' });
  expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
  shareId = original;
  scope = { ...current.scope, portableProjectId: 'different' };
  fireEvent.click(retry);
  await waitFor(() =>
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).endsWith('/shared-work')),
    ).toHaveLength(2),
  );
  await waitFor(() => expect(retry).toHaveProperty('disabled', false));
  expect(screen.queryByText('Release notes')).toBeNull();
  scope = current.scope;
  fireEvent.click(retry);
  fireEvent.click(await screen.findByText('1 current member'));
  expect(screen.getByText('Owner', { selector: 'bdi' })).toBeTruthy();
  expect(screen.queryByText('Collaborator')).toBeNull();
  fireEvent.click(screen.getByText('1 published Task'));
  expect(screen.getByText('Release notes')).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'Commenter' })).toHaveProperty(
    'checked',
    true,
  );
  const replyCondition = 'The operator enables replies per browser';
  expect(screen.getByText(replyCondition)).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Viewer' }));
  expect(screen.getByText('Read-only')).toBeTruthy();
  expect(screen.getByText(/messages and files in Project rooms/)).toBeTruthy();
  expect(screen.queryByText(replyCondition)).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Project admin' }));
  expect(
    screen.getByText(
      'Manage members and shared layouts. Only the operator approves browsers.',
    ),
  ).toBeTruthy();
  const create = screen.getByRole('button', { name: 'Create link' });
  title = 'Revised release notes';
  fireEvent.click(create);
  expect(await screen.findByText(/Published Tasks changed/)).toBeTruthy();
  expect(screen.getByText(title)).toBeTruthy();
  shareId = '10745471-d0cc-498a-a44a-ae68346644ba';
  fireEvent.click(create);
  expect(
    await screen.findByRole('button', { name: 'Check again' }),
  ).toBeTruthy();
  expect(create).toHaveProperty('disabled', true);
  expect(
    vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST'),
  ).toBe(false);
  shareId = original;
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  await waitFor(() => expect(create).toHaveProperty('disabled', false));
  expect(screen.getByRole('radio', { name: 'Project admin' })).toHaveProperty(
    'checked',
    true,
  );
});

function inviteViaRoutes() {
  preview.stationRoutes = true;
  const state = {
    environmentId: 'station-one',
    origins: [
      'https://lan.example',
      'https://tail.example',
      'https://not-saved.example',
      'https://127.0.0.1',
    ],
    outcome: 'same-station',
    includePolicy: true,
    routeStatus: 200,
    checks: [] as string[],
    invites: [] as Record<string, unknown>[],
  };
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const target = new URL(String(url));
    if (target.origin !== host.apiBase)
      throw new Error('Unexpected cross-origin request');
    if (target.pathname.endsWith('/access')) return reply(view());
    if (target.pathname.endsWith('/shared-work')) return reply([publication()]);
    if (
      target.pathname === '/api/system/routes' &&
      target.search === '?purpose=invitation'
    ) {
      if (state.routeStatus !== 200)
        return new Response(null, { status: state.routeStatus });
      return Response.json({
        environmentId: state.environmentId,
        routes: [
          { kind: 'tailscale-https', url: 'https://tail.example' },
          { kind: 'lan', url: 'https://127.0.0.1' },
        ],
        invitation: state.includePolicy && {
          defaultOrigin: host.apiBase,
          passwordOrigins: state.origins,
        },
      });
    }
    if (target.pathname === '/api/pairing/endpoint-check') {
      const { endpoint, purpose } = JSON.parse(String(init?.body));
      state.checks.push(endpoint);
      if (state.outcome === 'missing')
        return new Response(null, { status: 404 });
      if (state.outcome === 'wrong-endpoint')
        return Response.json({
          endpoint: host.apiBase,
          purpose: 'invitation',
          result: 'same-station',
        });
      if (state.outcome === 'handshake-only')
        return Response.json({ endpoint, result: 'same-station' });
      return Response.json({ endpoint, purpose, result: state.outcome });
    }
    if (target.pathname.endsWith('/invitations')) {
      const body = JSON.parse(String(init?.body));
      state.invites.push(body);
      return reply({
        invitation: {
          id: 'one',
          recipientEmail: null,
          role: body.role,
          actions: PROJECT_MEMBER_ROLES[body.role as 'viewer' | 'commenter'],
          invitedBy: owner,
          status: 'pending',
          createdAt: new Date().toISOString(),
          expiresAt: body.expiresAt,
        },
        token: 'x'.repeat(43),
      });
    }
    throw new Error('Unexpected request');
  });
  return state;
}

test.each([undefined, share])(
  'a checked route changes only the invitation URL (%s)',
  async (id) => {
    const state = inviteViaRoutes();
    mount(id);
    if (id) fireEvent.click(await screen.findByText('Link settings'));
    const picker = await screen.findByRole('combobox', {
      name: 'Guest sign-in address',
    });
    expect(picker).toHaveProperty('value', host.apiBase);
    expect(
      [...picker.querySelectorAll('option')].map((option) => option.value),
    ).toEqual([host.apiBase, 'https://lan.example', 'https://tail.example']);
    fireEvent.change(picker, { target: { value: 'https://lan.example' } });
    expect(screen.getByText('Password only')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
    const link = (await screen.findByLabelText(
      'Invitation link',
    )) as HTMLInputElement;
    expect(link.value).toBe(
      'https://lan.example/account/join#invitation=' +
        'x'.repeat(43) +
        (id ? `&share=${id}` : ''),
    );
    expect(state.checks).toEqual(['https://lan.example']);
    expect(state.invites).toHaveLength(1);
    expect(state.invites[0]).not.toHaveProperty('route');
    expect(state.invites[0].role).toBe(id ? 'commenter' : 'viewer');
    if (!id) {
      fireEvent.click(screen.getByRole('button', { name: 'Invite another' }));
      expect(
        await screen.findByRole('combobox', { name: 'Guest sign-in address' }),
      ).toHaveProperty('value', host.apiBase);
    }
  },
);

test.each([undefined, share])(
  'retry restores invitation routes without sending or changing the role (%s)',
  async (id) => {
    const state = inviteViaRoutes();
    if (!id) state.routeStatus = 503;
    mount(id);
    if (id) fireEvent.click(await screen.findByText('Link settings'));
    const retry = () => screen.findByRole('button', { name: 'Retry' });
    const create = await screen.findByRole('button', { name: 'Create link' });

    if (id) fireEvent.click(screen.getByRole('radio', { name: 'Viewer' }));
    else {
      const reload = await retry();
      expect(create).toHaveProperty('disabled', false);
      fireEvent.change(screen.getByLabelText('Project role'), {
        target: { value: 'commenter' },
      });
      state.routeStatus = 200;
      fireEvent.click(reload);
    }
    const picker = await screen.findByRole('combobox', {
      name: 'Guest sign-in address',
    });
    const alternate = 'https://tail.example';
    fireEvent.change(picker, { target: { value: alternate } });
    if (id)
      fireEvent.click(screen.getByText('tail.example', { selector: 'bdi' }));
    state.routeStatus = 503;
    fireEvent.click(create);
    const recover = await retry();
    expect(create).toHaveProperty('disabled', true);
    state.routeStatus = 200;
    fireEvent.click(recover);
    await waitFor(() => expect(create).toHaveProperty('disabled', false));
    expect(screen.getByLabelText('Guest sign-in address')).toHaveProperty(
      'value',
      alternate,
    );
    expect(state.checks).toEqual([]);
    expect(state.invites).toEqual([]);
    fireEvent.click(create);
    const link = await screen.findByLabelText('Invitation link');
    expect(link).toHaveProperty(
      'value',
      `${alternate}/account/join#invitation=${'x'.repeat(43)}${id ? `&share=${id}` : ''}`,
    );
    expect(state.checks).toEqual([alternate]);
    expect(state.invites).toMatchObject([
      { role: id ? 'viewer' : 'commenter' },
    ]);
  },
);

test.each([
  'different-station',
  'unreachable',
  'missing',
  'withdrawn',
  'wrong-endpoint',
  'handshake-only',
  'other-host',
])('a %s alternate route cannot create an invitation', async (outcome) => {
  const state = inviteViaRoutes();
  mount();
  const picker = await screen.findByRole('combobox', {
    name: 'Guest sign-in address',
  });
  fireEvent.change(picker, { target: { value: 'https://tail.example' } });
  if (outcome === 'withdrawn') state.origins = [];
  else if (outcome === 'other-host') state.environmentId = 'other';
  else state.outcome = outcome;
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  await screen.findByText(/Couldn’t verify this route|Choose another route/);
  expect(state.checks).toHaveLength(
    outcome === 'withdrawn' || outcome === 'other-host' ? 0 : 1,
  );
  expect(state.invites).toEqual([]);
  expect(screen.queryByLabelText('Invitation link')).toBeNull();
});

test.each([200, 401, 403, 404])(
  'missing route policy keeps the default without a retry or endpoint check (%i)',
  async (status) => {
    const state = inviteViaRoutes();
    state.includePolicy = false;
    state.routeStatus = status;
    mount();
    const create = await screen.findByRole('button', { name: 'Create link' });
    await waitFor(() => expect(clients[0].isFetching()).toBe(0));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(
      screen.queryByRole('combobox', { name: 'Guest sign-in address' }),
    ).toBeNull();
    fireEvent.click(create);
    expect(
      ((await screen.findByLabelText('Invitation link')) as HTMLInputElement)
        .value,
    ).toMatch(/^https:\/\/station\.example\.test\/account\/join#/);
    expect(state.checks).toEqual([]);
    expect(state.invites).toHaveLength(1);
  },
);

test('leaving during the route handshake cancels the invite', async () => {
  const state = inviteViaRoutes();
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((url, init) =>
    String(url).endsWith('/endpoint-check') ? pending : original(url, init),
  );
  const section = mount();
  const picker = await screen.findByRole('combobox', {
    name: 'Guest sign-in address',
  });
  fireEvent.change(picker, { target: { value: 'https://lan.example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  await waitFor(() =>
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([url]) => String(url).endsWith('/endpoint-check')),
    ).toBe(true),
  );
  section.unmount();
  await act(async () => {
    finish(
      Response.json({
        endpoint: 'https://lan.example',
        purpose: 'invitation',
        result: 'same-station',
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(state.invites).toEqual([]);
});

test('switching to a password route preserves an email restriction and requires the default address', async () => {
  const state = inviteViaRoutes();
  mount();
  const picker = await screen.findByRole('combobox', {
    name: 'Guest sign-in address',
  });
  fireEvent.click(
    screen.getByRole('checkbox', { name: 'Require a verified email address' }),
  );
  const email = screen.getByRole('textbox', { name: 'Email address' });
  fireEvent.change(email, { target: { value: 'guest@example.test' } });
  fireEvent.change(picker, { target: { value: 'https://lan.example' } });
  expect(
    screen.getByText('Verified email needs the default address.'),
  ).toBeTruthy();
  const create = screen.getByRole('button', { name: 'Create link' });
  expect(create).toHaveProperty('disabled', true);
  expect(state.invites).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Use default' }));
  expect(picker).toHaveProperty('value', host.apiBase);
  expect(document.activeElement).toBe(picker);
  expect(email).toHaveProperty('value', 'guest@example.test');
  expect(state.invites).toEqual([]);
  expect(create).toHaveProperty('disabled', false);
});

test('only actionable account-bound browser requests interrupt the invitation flow', async () => {
  const request = {
    kind: 'device-pairing',
    viewerCanDecide: true,
    requiresAccountBinding: true,
    source: { requestId: 'guest' },
  };
  const items = [
    request,
    { ...request, viewerCanDecide: false },
    { ...request, viewerCanApprove: false, viewerCanDeny: false },
    { ...request, requiresAccountBinding: false },
    { ...request, requestKind: 'delegation' },
  ];
  vi.mocked(fetch).mockImplementation(async (url) =>
    new URL(String(url)).pathname === '/api/attention'
      ? reply({ items })
      : reply(view()),
  );
  mount();
  const review = await screen.findByRole('button', { name: 'Review' });
  expect(screen.getByText('1 browser request')).toBeTruthy();
  expect(screen.getByText('Across this Station')).toBeTruthy();
  expect(
    review.compareDocumentPosition(screen.getByLabelText('Project role')) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(review);
  expect(consumePendingConnectionsModal()).toEqual({
    mode: 'pair-host',
    focusRequestId: 'guest',
  });
  const refresh = () =>
    act(async () => {
      await clients[0].invalidateQueries({ queryKey: ['attention'] });
    });
  items.push({ ...request, source: { requestId: 'second' } });
  await refresh();
  await screen.findByText('2 browser requests');
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  expect(navigation.navigate).toHaveBeenCalledWith('/notifications');
  items.length = 0;
  await refresh();
  await screen.findByRole('button', { name: 'Browser requests' });
  expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
  expect(
    vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST'),
  ).toBe(false);
});

test('pending links sort by expiry ahead of members and finished links stay in history', async () => {
  const invitation = {
    recipientEmail: 'later@example.com',
    role: 'viewer',
    actions: ['view'],
    invitedBy: owner,
    createdAt: '2026-09-12T12:00:00.000Z',
    expiresAt: '2027-02-12T12:00:00.000Z',
    status: 'pending',
    id: 'later',
  };
  vi.mocked(fetch).mockImplementation(async () =>
    reply({
      ...view(),
      invitations: [
        {
          ...invitation,
          status: 'accepted',
          recipientEmail: 'finished@example.com',
          id: 'used',
        },
        invitation,
        {
          ...invitation,
          expiresAt: '2027-01-12T12:00:00.000Z',
          recipientEmail: 'first@example.com',
          id: 'soon',
        },
      ],
    }),
  );
  mount();
  const first = await screen.findByText('first@example.com');
  expect(
    first.compareDocumentPosition(screen.getByText('later@example.com')) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    first.compareDocumentPosition(screen.getByText('Project members')) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.queryByText('finished@example.com')).toBeNull();
  const history = screen.getByRole('button', {
    name: /Invitation history · 1/,
  });
  fireEvent.click(history);
  expect(screen.getByText('finished@example.com')).toBeTruthy();
  expect(screen.getByText('accepted')).toBeTruthy();
  expect(screen.getAllByText(/Expires/)).toHaveLength(2);
  expect(
    screen.getAllByRole('button', { name: 'Cancel invitation' }),
  ).toHaveLength(2);
  fireEvent.click(history);
  expect(screen.queryByText('finished@example.com')).toBeNull();
});
