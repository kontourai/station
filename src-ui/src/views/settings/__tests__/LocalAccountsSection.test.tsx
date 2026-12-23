/** @vitest-environment jsdom */
import { DEPLOYMENT_AUTHENTICATION_VERSION } from '@kontourai/station-contracts/deployment-authentication';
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
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  openOverflow,
  overflowItems,
} from '../../../__tests__/helpers/overflow-menu';
import { LocalAccountsSection } from '../LocalAccountsSection';

const previews = vi.hoisted(() => ({
  data: [] as Array<{
    id: string;
    label: string;
    description: string;
    enabled: boolean;
  }>,
  mutate: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({ data: previews.data }),
  useUpdateFeaturePreviewMutation: () => ({ mutate: previews.mutate }),
}));
const host = vi.hoisted(() => ({
  apiBase: 'https://station.example.test',
  authorityKey: 'operator-one',
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({ ...host }),
}));
vi.mock('../../../components/modals/ConfirmModal', () => ({
  ConfirmModal: ({
    isOpen,
    onConfirm,
    pending,
    title,
  }: {
    isOpen: boolean;
    onConfirm: () => void;
    pending: boolean;
    title: string;
  }) =>
    isOpen ? (
      <div role="dialog">
        <h2>{title}</h2>
        <button type="button" disabled={pending} onClick={onConfirm}>
          Confirm change
        </button>
      </div>
    ) : null,
}));
const clients: QueryClient[] = [];
beforeEach(() => {
  previews.data = [];
  previews.mutate.mockReset();
  host.authorityKey = 'operator-one';
  setClientCredentialResolver(() => ({
    origin: host.apiBase,
    requestAuthority: { ...host, isCurrent: () => true },
  }));
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
function mount(props: Parameters<typeof LocalAccountsSection>[0] = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <LocalAccountsSection {...props} />
    </QueryClientProvider>,
  );
}
const reply = (data: unknown) => Response.json({ success: true, data });
const view = {
  kind: 'local',
  accounts: [
    {
      accountId: 'account-one',
      name: 'Collaborator',
      username: 'collaborator',
      emailVerified: false,
      disabled: false,
    },
  ],
};
test.each([
  ['a second person has an account', view.accounts, true],
  ['only the operator', [], false],
] as const)(
  'Member passkeys shows beside Project sharing only when %s',
  async (_label, accounts, shown) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ ...view, accounts })),
    );
    mount({ memberPasskeys: <p>Member passkeys row</p> });
    // The account list has loaded either way.
    await screen.findByText(
      shown
        ? 'Collaborator'
        : 'Invite someone from Project settings → People and access.',
    );
    expect(screen.queryByText('Member passkeys row') !== null).toBe(shown);
  },
);

test('recovery requires confirmation and its link is cleared on a Station authority change', async () => {
  const writes: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        writes.push(JSON.parse(String(init.body)));
        return reply({
          recoveryUrl: `${host.apiBase}/account/reset#token=operator-issued-test-recovery`,
        });
      }
      return reply(view);
    }),
  );
  const rendered = mount();
  // #3045: the row shows one labelled action; recovery is a menu row.
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'More actions for Collaborator',
    }),
  );
  fireEvent.click(
    screen.getByRole('menuitem', { name: 'Create recovery link' }),
  );
  expect(writes).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm change' }));
  const link = await screen.findByLabelText('Single-use recovery link');
  expect((link as HTMLInputElement).value).toContain(
    '#token=operator-issued-test-recovery',
  );
  expect(writes).toEqual([{ action: 'create-recovery' }]);
  host.authorityKey = 'operator-two';
  rendered.rerender(
    <QueryClientProvider client={clients[0]!}>
      <LocalAccountsSection />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(screen.queryByLabelText('Single-use recovery link')).toBeNull(),
  );
});
// Review M3: both folded commands are present, signing everyone out is
// destructive and last, and its confirm names the action it is confirming.
test('the account menu holds recovery and a destructive sign-out, and the confirm names the action', async () => {
  const writes: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        writes.push(JSON.parse(String(init.body)));
        return reply({});
      }
      return reply(view);
    }),
  );
  mount();
  await screen.findByText('Collaborator');

  expect(overflowItems(openOverflow('More actions for Collaborator'))).toEqual([
    { name: 'Create recovery link', danger: false },
    { name: 'Sign out all sessions', danger: true },
  ]);
  fireEvent.click(
    screen.getByRole('menuitem', { name: 'Sign out all sessions' }),
  );
  expect(screen.getByRole('dialog').textContent).toContain(
    'Sign out all sessions for Collaborator?',
  );
  expect(writes).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm change' }));
  await waitFor(() => expect(writes).toEqual([{ action: 'revoke-sessions' }]));
});

test('a disabled account explains why recovery is refused, on a row a keyboard can reach', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      reply({
        ...view,
        accounts: [{ ...view.accounts[0], disabled: true }],
      }),
    ),
  );
  mount();
  await screen.findByText('Collaborator');
  const menu = openOverflow('More actions for Collaborator');

  const recovery = screen.getByRole('menuitem', {
    name: 'Create recovery link',
  });
  // Refused but reachable: `aria-disabled`, not `disabled`.
  expect(recovery.getAttribute('aria-disabled')).toBe('true');
  expect((recovery as HTMLButtonElement).disabled).toBe(false);
  const reasonId = recovery.getAttribute('aria-describedby');
  expect(reasonId).toBeTruthy();
  expect(document.getElementById(reasonId!)?.textContent).toBe(
    'Sign-in is disabled',
  );
  recovery.focus();
  expect(document.activeElement).toBe(recovery);

  fireEvent.click(recovery);
  expect(screen.queryByRole('dialog')).toBeNull();
  // The menu stays open on the row that says why.
  expect(menu.isConnected).toBe(true);
});

test('external account management exposes provider guidance instead of local mutations', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      reply({ kind: 'external', provider: 'Example identity provider' }),
    ),
  );
  mount();
  await screen.findByText(/Accounts are managed by Example identity provider/);
  expect(
    screen.queryByRole('button', { name: 'Create recovery link' }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Disable sign-in' })).toBeNull();
});

test('a refused connection explains account-management access without exposing raw scope codes or mutation controls', async () => {
  const requests = vi.fn(async (_url: string) =>
    Response.json(
      { success: false, error: 'insufficient_scope' },
      { status: 403 },
    ),
  );
  vi.stubGlobal('fetch', requests);
  mount();
  // Project sharing, above the accounts, reports its own refusal.
  const refusal = await screen.findByText(/This device can’t manage accounts/);
  expect(refusal.getAttribute('role')).toBe('status');
  expect(refusal.textContent).toContain(
    'Open Settings on the computer running Station',
  );
  expect(screen.queryByText('insufficient_scope')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Disable sign-in' })).toBeNull();
  expect(
    requests.mock.calls.filter(([url]) =>
      url.endsWith('/api/operator/accounts'),
    ),
  ).toHaveLength(1);
});

test('an operator can reveal setup from Accounts without enabling sign-in or sharing a Project', async () => {
  const preview = {
    id: 'project-sharing-setting',
    label: 'Project sharing setting',
    description: 'Show setup',
    enabled: false,
  };
  previews.data = [preview];
  const requests = vi.fn(async (url: string) =>
    url.endsWith('/api/operator/accounts')
      ? reply({ kind: 'none' })
      : reply({
          source: 'setting',
          lockedBy: [],
          active: {
            projectSharing: false,
            localAccounts: false,
            externalProvider: false,
          },
          origins: [
            {
              origin: 'https://team.example.test',
              sources: ['allowed-origin'],
            },
          ],
          restart: 'supervised',
        }),
  );
  vi.stubGlobal('fetch', requests);
  const rendered = mount();
  const setup = await screen.findByRole('button', {
    name: 'Show setup',
  });
  expect(requests).toHaveBeenCalledTimes(1);
  fireEvent.click(setup);
  expect(previews.mutate).toHaveBeenCalledWith(
    { id: preview.id, enabled: true },
    expect.anything(),
  );
  expect(
    screen.queryByRole('switch', {
      name: 'Project sharing with local accounts',
    }),
  ).toBeNull();
  previews.data = [{ ...preview, enabled: true }];
  rendered.rerender(
    <QueryClientProvider client={clients[0]!}>
      <LocalAccountsSection />
    </QueryClientProvider>,
  );
  const toggle = await screen.findByRole('switch', {
    name: 'Project sharing with local accounts',
  });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  expect(screen.getByRole('radio', { name: /team.example.test/ })).toBeTruthy();
  expect(screen.getByText('Unsaved')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Show setup' })).toBeNull();
  expect(requests).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(screen.queryByRole('radio')).toBeNull();
});

test('the operator sees the sign-in choices advertised to members and can retry without losing account controls', async () => {
  let ready = false;
  const requests = vi.fn(async (url: string) => {
    if (url.endsWith('/api/operator/accounts')) return reply(view);
    if (!ready) return new Response(null, { status: 503 });
    return reply({
      version: DEPLOYMENT_AUTHENTICATION_VERSION,
      issuer: 'station:test',
      displayName: 'Station account',
      sessionCookies: ['station-account'],
      login: { kind: 'username-password', signInPath: '/sign-in/username' },
      endpoints: [
        {
          operation: 'passkey-sign-in',
          methods: ['POST'],
          path: '/passkey/sign-in',
        },
      ],
      externalLogins: [
        {
          id: 'company',
          displayName: 'Company ID',
          startPath: '/oidc/company/begin',
          available: true,
        },
        {
          id: 'team',
          displayName: 'Team ID',
          startPath: '/oidc/team/begin',
          available: false,
        },
      ],
    });
  });
  vi.stubGlobal('fetch', requests);
  mount();
  // Project sharing, above, has a Retry of its own for its failed read.
  const methodsFailure = (
    await screen.findByText("Couldn't load sign-in methods")
  ).closest('.error-state') as HTMLElement;
  const retry = within(methodsFailure).getByRole('button', { name: 'Retry' });
  expect(screen.getByRole('button', { name: 'Disable sign-in' })).toBeTruthy();
  ready = true;
  fireEvent.click(retry);
  expect(await screen.findByText('Username and password')).toBeTruthy();
  expect(screen.getByText('Passkey')).toBeTruthy();
  expect(screen.getByText('Company ID')).toBeTruthy();
  expect(screen.getByText('Team ID').parentElement?.textContent).toContain(
    'Unavailable',
  );
  expect(
    screen.getByText('Company ID').parentElement?.textContent,
  ).not.toContain('Unavailable');
  expect(
    requests.mock.calls.filter(([url]) => url.endsWith('/api/account-auth')),
  ).toHaveLength(2);
});
