/** @vitest-environment jsdom */
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import {
  GRANTABLE_PROJECT_ROLES,
  PROJECT_MEMBER_ROLES,
  PROJECT_MEMBERSHIP_VERSION,
  type ProjectAccessAdministrationView,
} from '@kontourai/station-contracts/project-membership';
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
import { AccessSection } from '../../../views/project-settings/AccessSection';
import { InviteFlow } from '../InviteFlow';

/**
 * #3586: InviteFlow as its consumer mounts it — the Project access panel over
 * the REAL SDK query and mutation, against a stubbed `fetch` — so the
 * assertions reach the request a Station receives and the link it answers.
 */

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

const owner = humanPrincipal('deployment', 'owner', 'Owner');
const at = '2026-09-12T12:00:00.000Z';
const view: ProjectAccessAdministrationView = {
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
  ],
  invitations: [],
};
const TOKEN = 'k'.repeat(43);
const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
const clients: QueryClient[] = [];
const writeText = vi.fn(async (_text: string) => {});

beforeEach(() => {
  navigation.navigate.mockClear();
  posts.length = 0;
  writeText.mockClear();
  setClientCredentialResolver(() => ({
    origin: host.apiBase,
    requestAuthority: { ...host, isCurrent: () => true },
  }));
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        const role = GRANTABLE_PROJECT_ROLES.find(
          (candidate) => candidate === body.role,
        );
        if (!role) throw new Error('Unexpected invitation role');
        posts.push({ path: url.pathname, body });
        return Response.json({
          success: true,
          data: {
            invitation: {
              id: 'inv-1',
              recipientEmail: body.email,
              role,
              actions: [...PROJECT_MEMBER_ROLES[role]],
              invitedBy: owner,
              status: 'pending',
              expiresAt: body.expiresAt,
              createdAt: at,
            },
            token: TOKEN,
          },
        });
      }
      return Response.json({ success: true, data: view });
    }),
  );
});

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

function renderAccess() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <AccessSection slug="example" projectId="local-one" />
    </QueryClientProvider>,
  );
}

test('creates an email-restricted invitation and reveals its link to copy', async () => {
  renderAccess();
  const create = (await screen.findByRole('button', {
    name: 'Create link',
  })) as HTMLButtonElement;
  await waitFor(() => expect(create.disabled).toBe(false));
  expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();

  fireEvent.click(screen.getByLabelText('Require a verified email address'));
  expect(screen.getByText(/A local username alone/)).toBeTruthy();
  // A required email that is still empty holds the form back.
  expect(create.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Email address'), {
    target: { value: '  mei@example.test ' },
  });
  fireEvent.change(screen.getByLabelText('Project role'), {
    target: { value: 'contributor' },
  });
  expect(
    screen.getByText('Edit room notes and channels, but not Task briefs.'),
  ).toBeTruthy();
  expect(screen.getByText(/separate compute access/)).toBeTruthy();
  expect(screen.queryByText(/Manage members/)).toBeNull();
  fireEvent.click(create);

  const link = (await screen.findByRole('textbox', {
    name: 'Invitation link',
  })) as HTMLInputElement;
  expect(link.value).toBe(`${host.apiBase}/account/join#invitation=${TOKEN}`);
  expect(screen.getByText(/Single-use · Expires/).textContent).toContain(
    'Contributor',
  );
  expect(posts).toHaveLength(1);
  expect(posts[0]?.path).toMatch(/\/invitations$/);
  expect(posts[0]?.body).toMatchObject({
    scope: view.scope,
    email: 'mei@example.test',
    role: 'contributor',
  });
  expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
  expect(screen.queryByLabelText('Email address')).toBeNull();
  const copy = screen.getByRole('button', { name: 'Copy link' });
  expect(document.activeElement).toBe(copy);
  fireEvent.click(copy);
  await screen.findByText('Invitation copied.');
  expect(writeText).toHaveBeenCalledWith(link.value);

  fireEvent.click(screen.getByRole('button', { name: 'Invite another' }));
  expect(document.activeElement).toBe(
    screen.getByRole('heading', { name: 'Invite a person' }),
  );
  expect(screen.queryByText('Invitation copied.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
  expect(screen.queryByLabelText('Invitation link')).toBeNull();
  expect(
    (screen.getByLabelText('Project role') as HTMLSelectElement).value,
  ).toBe('viewer');
  expect(screen.queryByLabelText('Email address')).toBeNull();
  fireEvent.click(screen.getByLabelText('Require a verified email address'));
  expect(
    (screen.getByLabelText('Email address') as HTMLInputElement).value,
  ).toBe('');
  expect(posts).toHaveLength(1);
});

test('clipboard refusal keeps the private link available without revealing it or creating another', async () => {
  writeText.mockRejectedValueOnce(new Error('Clipboard denied'));
  renderAccess();
  const create = await screen.findByRole('button', { name: 'Create link' });
  await waitFor(() =>
    expect((create as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(create);
  fireEvent.click(await screen.findByRole('button', { name: 'Copy link' }));
  await screen.findByText('Open the invitation link to copy it manually.');
  expect(screen.queryByText('Invitation copied.')).toBeNull();
  const link = screen.getByLabelText('Invitation link') as HTMLInputElement;
  expect(link.closest('details')?.open).toBe(false);
  fireEvent.click(screen.getByText('Invitation link'));
  expect(link.closest('details')?.open).toBe(true);
  link.focus();
  expect(link.selectionStart).toBe(0);
  expect(link.selectionEnd).toBe(link.value.length);
  expect(link.value).toBe(`${host.apiBase}/account/join#invitation=${TOKEN}`);
  expect(posts).toHaveLength(1);
});

test.each([
  'http://127.0.0.1:45678',
  'http://127.2.3.4:45678',
  'http://localhost:45678',
  'http://dev.localhost:45678',
  'http://[::1]:45678',
  'https://guest.localhost.',
  'https://127.1',
  'https://2130706433',
  'https://127.23.0.9',
  'https://[::ffff:7f00:1]',
  'https://0.0.0.0',
  'https://[::]',
  'https://[::ffff:0:0]',
])('replaces the Project form at %s with sign-in setup', async (origin) => {
  const read = vi.fn(async (_input: unknown, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET')
      throw new Error('Unexpected write');
    return Response.json({
      success: true,
      data: { ...view, invitationOrigin: origin },
    });
  });
  vi.stubGlobal('fetch', read);
  renderAccess();
  await screen.findByText('This computer only');
  expect(screen.queryByText(origin)).toBeNull();
  expect(
    screen.queryByRole('button', {
      name: /Create link|Copy link|Sharing setup/,
    }),
  ).toBeNull();
  expect(screen.queryByLabelText('Project role')).toBeNull();
  expect(screen.getByText('Project members')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Sign-in address' }));
  expect(navigation.navigate).toHaveBeenCalledWith('/settings', {
    view: 'system',
    highlight: 'local-accounts',
  });
  expect(
    read.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET'),
  ).toBe(true);
  expect(writeText).not.toHaveBeenCalled();
});

test('a LAN address without HTTPS needs a secure address, not a different network', async () => {
  const origin = 'http://192.168.0.22:8080';
  vi.stubGlobal('fetch', async () =>
    Response.json({
      success: true,
      data: { ...view, invitationOrigin: origin },
    }),
  );
  renderAccess();
  await screen.findByText('HTTPS required');
  expect(screen.queryByText('This computer only')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Sign-in address' })).toBeTruthy();
});

test.each([
  'https://192.168.0.22:8443',
  'https://[fd00::7]',
  'https://station.tailnet.ts.net',
  'https://127.example.com',
])('allows the configured HTTPS destination %s', async (origin) => {
  const create = vi.fn(async () => true);
  const { rerender } = render(
    <InviteFlow
      invitationOrigin={origin}
      busy={false}
      canGrant={() => true}
      create={create}
    />,
  );
  expect(screen.getByText(origin)).toBeTruthy();
  const submit = screen.getByRole('button', { name: 'Create link' });
  fireEvent.click(submit);
  expect(create).toHaveBeenCalledOnce();
  rerender(
    <InviteFlow
      invitationOrigin="https://localhost"
      busy={false}
      canGrant={() => true}
      create={create}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
  expect(screen.queryByText(origin)).toBeNull();
});

test('missing account sign-in offers Station setup without an invitation form', async () => {
  const { invitationOrigin: _origin, ...withoutSignIn } = view;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ success: true, data: withoutSignIn })),
  );
  renderAccess();
  const setup = await screen.findByRole('button', { name: 'Sign-in address' });
  expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
  await waitFor(() =>
    expect((setup as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(setup);
  expect(navigation.navigate).toHaveBeenCalledWith('/settings', {
    view: 'system',
    highlight: 'local-accounts',
  });
  expect(posts).toHaveLength(0);
});

test('a selected role that becomes unavailable cannot be submitted', () => {
  const create = vi.fn(async () => true);
  const props = { invitationOrigin: host.apiBase, busy: false, create };
  const { rerender } = render(<InviteFlow {...props} canGrant={() => true} />);
  const role = screen.getByLabelText('Project role');
  fireEvent.change(role, { target: { value: 'admin' } });
  const submit = screen.getByRole('button', { name: 'Create link' });
  expect(submit).toHaveProperty('disabled', false);
  rerender(
    <InviteFlow {...props} canGrant={(candidate) => candidate === 'viewer'} />,
  );
  expect(submit).toHaveProperty('disabled', true);
  expect(screen.getByText(/You cannot assign this role/)).toBeTruthy();
  fireEvent.submit(submit.closest('form')!);
  expect(create).not.toHaveBeenCalled();
  fireEvent.change(role, { target: { value: 'viewer' } });
  expect(submit).toHaveProperty('disabled', false);
  fireEvent.click(submit);
  expect(create).toHaveBeenCalledWith({ email: null, role: 'viewer' });
});
