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
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  accountConflict,
  otherPersonsDevice,
  signedInOwnerDevice,
} from '../../../../../tests/helpers/account-replies';
import { AccessSection } from '../AccessSection';

const host = vi.hoisted(() => ({
  apiBase: 'https://station.example.test',
  authorityKey: 'device-one',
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
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      principalId: person.id,
      status: 'revoked',
      revision: 2,
    });
  });

  describe('links that would still let somebody in after a removal', () => {
    const invitation = (
      id: string,
      change: Partial<ProjectAccessAdministrationView['invitations'][number]>,
    ): ProjectAccessAdministrationView['invitations'][number] => ({
      id,
      recipientEmail: null,
      role: 'viewer',
      actions: [...PROJECT_MEMBER_ROLES.viewer],
      invitedBy: owner,
      status: 'pending',
      expiresAt: '2026-09-19T12:00:00.000Z',
      createdAt: '2026-09-12T12:00:00.000Z',
      ...change,
    });
    async function ask(
      invitations: ProjectAccessAdministrationView['invitations'],
    ) {
      const writes: unknown[] = [];
      vi.mocked(fetch).mockImplementation(async (_url, init) => {
        if (init?.method === 'POST') {
          writes.push(JSON.parse(String(init.body)));
          return reply({ changed: true });
        }
        return reply({ ...view(), invitations });
      });
      mount();
      const revoke = await screen.findByRole('button', {
        name: 'Revoke access',
      });
      await waitFor(() =>
        expect((revoke as HTMLButtonElement).disabled).toBe(false),
      );
      fireEvent.click(revoke);
      return { writes, dialog: screen.getByRole('dialog') };
    }
    const open = [
      invitation('open', {}),
      invitation('theirs', {
        recipientEmail: 'friend@example.test',
        invitedBy: person,
      }),
    ];
    const untouched = [
      invitation('tom', { recipientEmail: 'tom@example.test' }),
      invitation('used', { status: 'accepted' }),
      invitation('old', { status: 'expired' }),
    ];

    const cancelLinks = 'Cancel these links too';
    const revokeOnly = {
      scope: view().scope,
      principalId: person.id,
      revision: 2,
      role: 'viewer',
      status: 'revoked',
    };

    test('are named in the question and canceled by default on revoke', async () => {
      const { writes, dialog } = await ask([...open, ...untouched]);
      expect(dialog.textContent).toContain(
        '2 invitation links are still open. Collaborator can’t use them, but others can.',
      );
      expect(dialog.textContent).toContain('For whoever has the link');
      expect(dialog.textContent).toContain('For friend@example.test');
      expect(dialog.textContent).toContain('Sent by Collaborator');
      expect(dialog.textContent).toContain(
        'Works again only with their access',
      );
      expect(dialog.textContent).not.toContain('tom@example.test');
      expect(
        within(dialog).getByRole('checkbox', {
          name: cancelLinks,
          checked: true,
        }),
      ).toBeTruthy();
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Revoke access' }),
      );
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toEqual({ ...revokeOnly, cancelInvitations: true });
    });

    test('say so when one is left, and when only the removed person sent them', async () => {
      const first = await ask([open[0]!]);
      expect(first.dialog.textContent).toContain(
        '1 invitation link is still open. Collaborator can’t use it, but others can.',
      );
      expect(first.dialog.textContent).not.toContain('Works again');
      cleanup();
      const second = await ask([open[1]!]);
      expect(second.dialog.textContent).toContain(
        '1 invitation link is still open. Nobody can use it until Collaborator has access again.',
      );
    });

    test('stay open when the owner only revokes access', async () => {
      const { writes, dialog } = await ask(open);
      fireEvent.click(
        within(dialog).getByRole('checkbox', { name: cancelLinks }),
      );
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Revoke access' }),
      );
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toEqual(revokeOnly);
    });

    test('Keep access sends nothing and reopening starts with cancellation checked', async () => {
      const { writes, dialog } = await ask(open);
      fireEvent.click(
        within(dialog).getByRole('checkbox', { name: cancelLinks }),
      );
      await act(async () => {
        fireEvent.click(
          within(dialog).getByRole('button', { name: 'Keep access' }),
        );
      });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(writes).toHaveLength(0);
      fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }));
      expect(
        screen.getByRole('checkbox', { name: cancelLinks, checked: true }),
      ).toBeTruthy();
    });

    test('are not asked about when there are none', async () => {
      const { dialog } = await ask(untouched);
      expect(dialog.textContent).not.toContain('still open');
      expect(within(dialog).queryByRole('checkbox')).toBeNull();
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
        return Response.json(accountConflict.body, {
          status: accountConflict.status,
        });
      return reply(view());
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Create link' }));
    expect(
      await screen.findByText('An account is signed in here'),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Sign out on this device' }),
    );
    await waitFor(() => expect(logout).toHaveBeenCalledOnce());
    expect(await screen.findByText('Collaborator')).toBeTruthy();
  });

  test('a device connected for someone else is not offered owner recovery', async () => {
    vi.mocked(fetch).mockImplementation(async () =>
      Response.json(otherPersonsDevice.body, {
        status: otherPersonsDevice.status,
      }),
    );
    mount();
    expect(
      await screen.findByText('Project access is unavailable'),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Sign out on this device' }),
    ).toBeNull();
  });

  test('a conflict on the access read offers account sign-out instead of enabling sharing', async () => {
    vi.mocked(fetch).mockResolvedValue(
      Response.json(accountConflict.body, { status: accountConflict.status }),
    );
    mount();
    expect(
      await screen.findByRole('button', { name: 'Sign out on this device' }),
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
    expect(
      (
        (await screen.findByRole('button', {
          name: 'Create link',
        })) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      screen.getByText(
        'Configure account sign-in on this Station before creating a link.',
      ),
    ).toBeTruthy();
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
      Response.json(signedInOwnerDevice.body, {
        status: signedInOwnerDevice.status,
      }),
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
      await screen.findByRole('button', { name: 'Sign out on this device' }),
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

test.each([true, false])(
  'shows only the next setup step and browser requests (preview enabled=%s)',
  async (enabled) => {
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).endsWith('/api/feature-previews')
        ? reply([{ id: 'project-sharing-setting', enabled }])
        : reply(view()),
    );
    mount();
    const action = await screen.findByRole('button', {
      name: enabled ? 'Sharing setup' : 'Feature previews',
    });
    await waitFor(() =>
      expect((action as HTMLButtonElement).disabled).toBe(false),
    );
    expect(
      screen.queryByRole('button', {
        name: enabled ? 'Feature previews' : 'Sharing setup',
      }),
    ).toBeNull();
    fireEvent.click(action);
    expect(navigation.navigate).toHaveBeenLastCalledWith(
      '/settings',
      enabled
        ? { view: 'system' }
        : { view: 'feature-previews', highlight: 'feature-previews' },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Browser requests' }));
    expect(navigation.navigate).toHaveBeenLastCalledWith('/inbox');
  },
);

test('unconfigured sharing keeps System and refresh reachable if previews cannot load', async () => {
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

test.each([true, false])(
  'local invitation names the limitation and links to the right settings when the sharing preview is enabled=%s',
  async (enabled) => {
    const paths: string[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const path = new URL(String(url)).pathname;
      paths.push(`${init?.method ?? 'GET'} ${path}`);
      if (path.endsWith('/access'))
        return reply({ ...view(), invitationOrigin: 'http://localhost:45678' });
      if (path.endsWith('/shared-work')) return reply([publication()]);
      if (path === '/api/feature-previews')
        return reply([{ id: 'project-sharing-setting', enabled }]);
      throw new Error(`Unexpected request to ${path}`);
    });
    mount(share);
    await screen.findByText('This computer only');
    const action = await screen.findByRole('button', {
      name: enabled ? 'Sign-in address' : 'Feature previews',
    });
    fireEvent.click(action);
    expect(navigation.navigate).toHaveBeenCalledWith(
      '/settings',
      enabled
        ? { view: 'system' }
        : { view: 'feature-previews', highlight: 'feature-previews' },
    );
    expect(paths).toContain('GET /api/feature-previews');
    expect(paths.every((path) => path.startsWith('GET '))).toBe(true);
  },
);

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

function inviteViaRoutes(enabled = true) {
  const state = {
    environmentId: 'station-one',
    origins: [
      'https://lan.example',
      'https://tail.example',
      'http://plain.example',
      'https://127.0.0.1',
    ],
    outcome: 'same-station',
    includePolicy: true,
    routeStatus: 200,
    reads: 0,
    checks: [] as string[],
    invites: [] as Record<string, unknown>[],
  };
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const target = new URL(String(url));
    if (target.origin !== host.apiBase)
      throw new Error('Unexpected cross-origin request');
    if (target.pathname === '/api/feature-previews')
      return reply([{ id: 'dynamic-route-publications', enabled }]);
    if (target.pathname.endsWith('/access')) return reply(view());
    if (target.pathname.endsWith('/shared-work')) return reply([publication()]);
    if (
      target.pathname === '/api/system/routes' &&
      target.search === '?purpose=invitation'
    ) {
      state.reads++;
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
    expect(
      screen.getByRole('combobox', {
        name: 'Guest sign-in address',
        description: 'Guests must be able to reach this address. Password only',
      }),
    ).toBe(picker);
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
    const link = (await screen.findByLabelText(
      'Invitation link',
    )) as HTMLInputElement;
    expect(link.value).toBe(
      `https://lan.example/account/join#invitation=${'x'.repeat(43)}${id ? `&share=${id}` : ''}`,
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

test('Dynamic HTTPS routes off keeps the configured invitation address and makes no route requests', async () => {
  const state = inviteViaRoutes(false);
  mount();
  const create = await screen.findByRole('button', { name: 'Create link' });
  await waitFor(() => expect(clients[0]!.isFetching()).toBe(0));
  expect(screen.queryByLabelText('Guest sign-in address')).toBeNull();
  fireEvent.click(create);
  expect(await screen.findByLabelText('Invitation link')).toHaveProperty(
    'value',
    `${host.apiBase}/account/join#invitation=${'x'.repeat(43)}`,
  );
  expect(state.reads).toBe(0);
  expect(state.checks).toEqual([]);
  expect(state.invites).toHaveLength(1);
});

test('turning off Dynamic HTTPS routes clears a selected address without losing the role', async () => {
  const state = inviteViaRoutes();
  mount();
  const picker = await screen.findByRole('combobox', {
    name: 'Guest sign-in address',
  });
  fireEvent.change(picker, { target: { value: 'https://lan.example' } });
  fireEvent.change(screen.getByLabelText('Project role'), {
    target: { value: 'commenter' },
  });
  act(() => {
    clients[0]!.setQueryData(
      ['feature-previews', host.apiBase, host.authorityKey],
      [{ id: 'dynamic-route-publications', enabled: false }],
    );
  });
  await waitFor(() =>
    expect(screen.queryByLabelText('Guest sign-in address')).toBeNull(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  expect(await screen.findByLabelText('Invitation link')).toHaveProperty(
    'value',
    `${host.apiBase}/account/join#invitation=${'x'.repeat(43)}`,
  );
  expect(state.checks).toEqual([]);
  expect(state.invites).toMatchObject([{ role: 'commenter' }]);
});
