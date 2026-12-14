/** @vitest-environment jsdom */

import { humanPrincipal } from '@kontourai/station-contracts/principal';
import {
  PROJECT_MEMBER_ROLES,
  PROJECT_MEMBERSHIP_VERSION,
  type ProjectAccessAdministrationView,
} from '@kontourai/station-contracts/project-membership';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { GuestProjectAccessView } from '../GuestProjectAccessView';
import { GuestReviewLink } from '../GuestReviewLink';

const apiBase = 'https://station.example.test';
const owner = humanPrincipal('deployment', 'owner', 'Owner');
const admin = humanPrincipal('deployment', 'guest-admin', 'Guest Admin');
const at = '2026-09-20T12:00:00.000Z';
const scope = {
  stationId: 'station-one',
  localProjectId: 'local-one',
  localProjectSlug: 'example',
  portableProjectId: 'prj_shared',
};
const project = { id: 'local-one', slug: 'example' };

function adminView(
  overrides: Partial<ProjectAccessAdministrationView> = {},
): ProjectAccessAdministrationView {
  return {
    version: PROJECT_MEMBERSHIP_VERSION,
    actingPrincipal: admin,
    invitationOrigin: apiBase,
    scope: { ...scope },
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
        principal: admin,
        role: 'admin',
        actions: [...PROJECT_MEMBER_ROLES.admin],
        status: 'active',
        revision: 2,
        grantedBy: owner,
        updatedAt: at,
      },
    ],
    invitations: [],
    ...overrides,
  };
}

const observation = (scopes: readonly string[]) =>
  Response.json({
    schemaVersion: 'station.authority-observation/v1',
    environmentId: 'env-one',
    principal: { kind: 'human', id: admin.id },
    grant: {
      kind: 'device',
      deviceId: 'device-one',
      grantedScopes: [...scopes],
    },
  });

const account = (id: string) =>
  Response.json({
    data: {
      principal: { id, kind: 'human', display: id },
      issuer: 'station:test',
      expiresAt: '2099-01-01T00:00:00.000Z',
      contacts: [],
    },
  });

const envelope = (data: unknown) => Response.json({ success: true, data });

interface Stub {
  posts: Array<{ url: string; body: Record<string, unknown> }>;
  access: () => Response;
  observe: () => Response;
  mutate: (url: string, body: Record<string, unknown>) => Response;
}

function invitationResponse(body: Record<string, unknown>) {
  return envelope({
    invitation: {
      id: 'inv-1',
      recipientEmail: null,
      role: body.role,
      actions: [
        ...(PROJECT_MEMBER_ROLES[
          body.role as keyof typeof PROJECT_MEMBER_ROLES
        ] as readonly string[]),
      ],
      invitedBy: admin,
      status: 'pending',
      expiresAt: body.expiresAt,
      createdAt: at,
    },
    token: 't'.repeat(43),
  });
}

function stubFetch(stub: Stub) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === '/api/account-auth/session')
        return account(admin.id);
      if (url.pathname === '/api/auth/authority') return stub.observe();
      if (url.pathname === `/api/projects/${project.slug}/access`)
        return stub.access();
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'));
        stub.posts.push({ url: url.pathname, body });
        return stub.mutate(url.pathname, body);
      }
      return new Response('unexpected request', { status: 500 });
    }),
  );
}

const accessKey = [
  'guest-project-access',
  apiBase,
  admin.id,
  project.id,
  project.slug,
] as const;

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const onAccountRequired = vi.fn();
  const onAccessLost = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <GuestProjectAccessView
        apiBase={apiBase}
        principalId={admin.id}
        project={project}
        onAccountRequired={onAccountRequired}
        onAccessLost={onAccessLost}
      />
    </QueryClientProvider>,
  );
  return { client, onAccountRequired, onAccessLost };
}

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
vi.mock('../../../hooks/useUnsavedGuard', () => ({
  useUnsavedGuard: () => ({ DiscardModal: () => null }),
}));

afterEach(() => vi.unstubAllGlobals());

test('a local guest can manage access without exposing a link or operator controls', async () => {
  const stub: Stub = {
    posts: [],
    access: () => envelope(adminView({ invitationOrigin: 'https://[::1]' })),
    observe: () => observation(['orchestration:read', 'orchestration:operate']),
    mutate: () => {
      throw new Error('Unexpected write');
    },
  };
  stubFetch(stub);
  mount();
  await screen.findByText(/Ask the Station operator to set an HTTPS/);
  expect(screen.getByText('Project members')).toBeTruthy();
  expect(
    screen.queryByRole('button', {
      name: /Sign-in address|Create link|Copy link/,
    }),
  ).toBeNull();
  expect(stub.posts).toEqual([]);
});

test('no thread link is offered from a loopback browser', () => {
  expect(window.location.hostname).toBe('localhost');
  render(<GuestReviewLink number={1} getLink={vi.fn()} />);
  expect(
    screen.queryByRole('button', { name: 'Copy link to thread 1' }),
  ).toBeNull();
});

test('an approved admin creates a manual invitation link stamped with the captured actor', async () => {
  const stub: Stub = {
    posts: [],
    access: () => envelope(adminView()),
    observe: () => observation(['orchestration:read', 'orchestration:operate']),
    mutate: (url, body) =>
      url.endsWith('/invitations')
        ? invitationResponse(body)
        : envelope({ changed: true }),
  };
  stubFetch(stub);
  mount();

  expect((await screen.findAllByText('Guest Admin')).length).toBeGreaterThan(0);
  expect(screen.getByText('Can manage')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  const link = (await screen.findByDisplayValue(
    /\/account\/join#invitation=/,
  )) as HTMLInputElement;
  expect(link.value).toContain('/account/join#invitation=');
  expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
  expect(stub.posts).toHaveLength(1);
  expect(stub.posts[0].body).toMatchObject({ expectedActor: admin.id });
});

test('a read-only admin device inspects but cannot submit, with the operator-approval reason', async () => {
  const stub: Stub = {
    posts: [],
    access: () => envelope(adminView()),
    observe: () => observation(['orchestration:read']),
    mutate: () => envelope({ changed: true }),
  };
  stubFetch(stub);
  mount();

  expect((await screen.findAllByText('Guest Admin')).length).toBeGreaterThan(0);
  expect(screen.getByText('View only')).toBeTruthy();
  expect(
    screen.getByText(
      'Ask the operator to check “Participate in shared Projects” for this browser.',
    ),
  ).toBeTruthy();
  const create = screen.getByRole('button', {
    name: 'Create link',
  }) as HTMLButtonElement;
  expect(create.disabled).toBe(true);
  expect(stub.posts).toHaveLength(0);
});

test('an unconfirmed browser prompts a refresh before suggesting any access change', async () => {
  const stub: Stub = {
    posts: [],
    access: () => envelope(adminView()),
    observe: () => new Response('offline', { status: 503 }),
    mutate: () => envelope({ changed: true }),
  };
  stubFetch(stub);
  mount();
  await screen.findByText(
    'Couldn’t check browser access. Refresh to try again.',
  );
  expect(screen.getByRole('button', { name: 'Create link' })).toHaveProperty(
    'disabled',
    true,
  );
  stub.observe = () =>
    observation(['orchestration:read', 'orchestration:operate']);
  fireEvent.click(
    screen.getByRole('button', { name: 'Refresh people and access' }),
  );
  await screen.findByText('Can manage');
  expect(screen.queryByText(/Participate in shared Projects/)).toBeNull();
  expect(stub.posts).toEqual([]);
});

test.each([false, true])(
  'a non-admin with browser participation %s sees the role limit after a 403',
  async (participates) => {
    const stub: Stub = {
      posts: [],
      access: () => new Response('forbidden', { status: 403 }),
      observe: () =>
        observation(
          participates
            ? ['orchestration:read', 'orchestration:operate']
            : ['orchestration:read'],
        ),
      mutate: () => envelope({ changed: true }),
    };
    stubFetch(stub);
    const { onAccessLost } = mount();

    expect(await screen.findByText(/limited to Project admins/)).toBeTruthy();
    if (participates)
      expect(screen.queryByText(/Participate in shared Projects/)).toBeNull();
    else await screen.findByText(/Participate in shared Projects/);
    expect(screen.queryByRole('button', { name: 'Enable sharing' })).toBeNull();
    expect(onAccessLost).not.toHaveBeenCalled();
  },
);

test('self-demotion acknowledges without content and hands back the view-only section without claiming a refresh', async () => {
  let demoted = false;
  const stub: Stub = {
    posts: [],
    access: () =>
      demoted
        ? new Response('forbidden', { status: 403 })
        : envelope(adminView()),
    observe: () => observation(['orchestration:read', 'orchestration:operate']),
    mutate: () => {
      demoted = true;
      return envelope({ changed: true });
    },
  };
  stubFetch(stub);
  mount();

  expect((await screen.findAllByText('Guest Admin')).length).toBeGreaterThan(0);
  const select = screen.getByRole('combobox', {
    name: 'Role for Guest Admin',
  }) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: 'contributor' } });
  await waitFor(() => expect(stub.posts).toHaveLength(1));
  expect(stub.posts[0].body).toMatchObject({
    principalId: admin.id,
    role: 'contributor',
    expectedActor: admin.id,
  });
  expect(
    (await screen.findByText(/You changed your own Project role/)).textContent,
  ).toBe(
    "You changed your own Project role. You can still read the Project, but can't change people or invitations.",
  );
  expect(await screen.findByText(/limited to Project admins/)).toBeTruthy();
  // The re-read after demotion was refused (403), so no refresh is claimed.
  expect(screen.queryByText(/List refreshed/)).toBeNull();
  expect(stub.posts).toHaveLength(1);
});

test('a stale revision refuses honestly, refreshes, and never retries the mutation', async () => {
  const stub: Stub = {
    posts: [],
    access: () => envelope(adminView()),
    observe: () => observation(['orchestration:read', 'orchestration:operate']),
    mutate: () => new Response('conflict', { status: 409 }),
  };
  stubFetch(stub);
  mount();

  expect((await screen.findAllByText('Guest Admin')).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Confirm change' }),
  );
  expect(await screen.findByText(/Try again in a moment/)).toBeTruthy();
  expect(stub.posts).toHaveLength(1);
});

test('a 401 refusal whose re-read is refused never claims the list was refreshed', async () => {
  let refused = false;
  const stub: Stub = {
    posts: [],
    access: () =>
      refused
        ? new Response('forbidden', { status: 403 })
        : envelope(adminView()),
    observe: () => observation(['orchestration:read', 'orchestration:operate']),
    mutate: () => {
      refused = true;
      return new Response('unauthorized', { status: 401 });
    },
  };
  stubFetch(stub);
  mount();

  expect((await screen.findAllByText('Guest Admin')).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Confirm change' }),
  );
  const banner = await screen.findByText(
    /refused this change for this browser/,
  );
  expect(banner.textContent).toBe(
    "Station refused this change for this browser. If the list doesn't let you change people, request browser access again.",
  );
  expect(screen.queryByText(/List refreshed/)).toBeNull();
});

test('losing administration on a refetch names the cause without claiming a refresh', async () => {
  let lost = false;
  const stub: Stub = {
    posts: [],
    access: () =>
      lost ? new Response('forbidden', { status: 403 }) : envelope(adminView()),
    observe: () => observation(['orchestration:read', 'orchestration:operate']),
    mutate: () => envelope({ changed: true }),
  };
  stubFetch(stub);
  mount();

  expect((await screen.findAllByText('Guest Admin')).length).toBeGreaterThan(0);
  lost = true;
  fireEvent.click(
    screen.getByRole('button', { name: 'Refresh people and access' }),
  );
  const banner = await screen.findByText(/administration access changed/);
  expect(banner.textContent).toBe(
    "Your administration access changed. You can still read the Project, but can't change people or invitations.",
  );
  expect(screen.queryByText(/List refreshed/)).toBeNull();
});

test("a 401 refusal re-reads the list and points at this browser's approval, not sign-in", async () => {
  const stub: Stub = {
    posts: [],
    access: () => envelope(adminView()),
    observe: () => observation(['orchestration:read', 'orchestration:operate']),
    mutate: () => new Response('unauthorized', { status: 401 }),
  };
  stubFetch(stub);
  mount();

  expect((await screen.findAllByText('Guest Admin')).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Confirm change' }),
  );
  const banner = await screen.findByText(
    /refused this change for this browser/,
  );
  expect(banner.textContent).toBe(
    "List refreshed. Station refused this change for this browser. If the list doesn't let you change people, request browser access again.",
  );
  expect(banner.textContent).not.toMatch(/Sign in again/);
  expect(stub.posts).toHaveLength(1);
});

test('a confirmation opened under one scope never submits as a newer cached scope', async () => {
  // The capture seam: a revoke confirmation holds scope A, then a refresh
  // replaces the cached administration with scope B (same local id/slug,
  // different station identity) before Confirm. The client must send A's
  // captured intent — never silently retarget onto B. Server scope/actor
  // checks stay the authority; this only proves no B mutation is sent.
  const contributor = humanPrincipal(
    'deployment',
    'guest-contributor',
    'Guest Contributor',
  );
  const viewA = adminView({
    members: [
      ...adminView().members,
      {
        principal: contributor,
        role: 'contributor',
        actions: [...PROJECT_MEMBER_ROLES.contributor],
        status: 'active',
        revision: 7,
        grantedBy: owner,
        updatedAt: at,
      },
    ],
  });
  let current: ProjectAccessAdministrationView = viewA;
  const stub: Stub = {
    posts: [],
    access: () => envelope(current),
    observe: () => observation(['orchestration:read', 'orchestration:operate']),
    mutate: () => envelope({ changed: true }),
  };
  stubFetch(stub);
  const { client } = mount();

  expect(await screen.findByText('Guest Contributor')).toBeTruthy();
  // Owner has no revoke control; admin self-row revokes first, so the
  // contributor's control is the last one.
  const revokes = screen.getAllByRole('button', { name: 'Revoke access' });
  fireEvent.click(revokes[revokes.length - 1]);
  await screen.findByRole('button', { name: 'Confirm change' });

  const cached =
    client.getQueryData<ProjectAccessAdministrationView>(accessKey)!;
  // An in-place refresh must not alter the command already held by the dialog.
  Object.assign(cached.scope, {
    stationId: 'station-two',
    portableProjectId: 'prj_replaced',
  });
  current = {
    ...viewA,
    scope: { ...viewA.scope, stationId: 'station-two' },
  };
  client.setQueryData(accessKey, current);
  // Only the station identity changed, so the stale confirmation stays
  // open; confirming it must still send scope A with actor A.
  fireEvent.click(
    await screen.findByRole('button', { name: 'Confirm change' }),
  );
  await waitFor(() => expect(stub.posts).toHaveLength(1));
  expect(stub.posts[0].body).toMatchObject({
    principalId: contributor.id,
    revision: 7,
    status: 'revoked',
    expectedActor: admin.id,
  });
  const sentScope = stub.posts[0].body.scope as Record<string, string>;
  expect(sentScope.stationId).toBe('station-one');
  expect(sentScope.portableProjectId).toBe('prj_shared');
  expect(sentScope.localProjectId).toBe('local-one');
});

test('switching accounts clears the one-time invitation link', async () => {
  const stub: Stub = {
    posts: [],
    access: () => envelope(adminView()),
    observe: () => observation(['orchestration:read', 'orchestration:operate']),
    mutate: (url, body) =>
      url.endsWith('/invitations')
        ? invitationResponse(body)
        : envelope({ changed: true }),
  };
  stubFetch(stub);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const other = humanPrincipal('deployment', 'other-admin', 'Other Admin');
  const { rerender } = render(
    <QueryClientProvider client={client}>
      <GuestProjectAccessView
        apiBase={apiBase}
        principalId={admin.id}
        project={project}
        onAccountRequired={vi.fn()}
        onAccessLost={vi.fn()}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Create link' }));
  await screen.findByDisplayValue(/\/account\/join#invitation=/);
  rerender(
    <QueryClientProvider client={client}>
      <GuestProjectAccessView
        apiBase={apiBase}
        principalId={other.id}
        project={project}
        onAccountRequired={vi.fn()}
        onAccessLost={vi.fn()}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      screen.queryByDisplayValue(/\/account\/join#invitation=/),
    ).toBeNull(),
  );
});
