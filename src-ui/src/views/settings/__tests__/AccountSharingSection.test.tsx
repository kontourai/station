/** @vitest-environment jsdom */
import {
  DEPLOYMENT_AUTHENTICATION_BASE_PATH,
  DEPLOYMENT_AUTHENTICATION_VERSION,
} from '@kontourai/station-contracts/deployment-authentication';
import type { AccountSharingSettingView } from '@kontourai/station-contracts/local-accounts';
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
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { stationMutationDefaults } from '../../../lib/queryDefaults';
import { AccountSharingSection } from '../AccountSharingSection';
import { LocalAccountsSection } from '../LocalAccountsSection';
import { SETTINGS_CATALOG } from '../settings-catalog';

const host = vi.hoisted(() => ({
  apiBase: 'https://station.example.test',
  authorityKey: 'operator-one',
}));
const review = vi.hoisted(() => ({
  show: vi.fn<
    (
      ...args: string[]
    ) => Promise<string | { code?: string; message: string } | undefined>
  >(),
  close: vi.fn(),
  mode: vi.fn<() => 'native' | 'browser'>(() => 'browser'),
}));
vi.mock('../../../platform/native/accountSharingConsent', () => ({
  prepareAccountSharingConsentReview: () => review,
  accountSharingConsentReviewMode: () => review.mode(),
}));
const previews = vi.hoisted(() => ({
  data: [{ id: 'project-sharing-setting', enabled: true }] as
    | Array<{ id: string; enabled: boolean }>
    | undefined,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({ data: previews.data }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({ ...host }),
}));
const clients: QueryClient[] = [];
beforeEach(() => {
  review.show.mockReset().mockResolvedValue(undefined);
  review.close.mockReset();
  review.mode.mockReturnValue('browser');
  previews.data = [{ id: 'project-sharing-setting', enabled: true }];
  setClientCredentialResolver(() => ({
    origin: host.apiBase,
    requestAuthority: { ...host, isCurrent: () => true },
  }));
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function mount(accounts = false) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { ...stationMutationDefaults(), retry: false },
    },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      {accounts ? <LocalAccountsSection /> : <AccountSharingSection />}
    </QueryClientProvider>,
  );
}
const reply = (data: unknown) => Response.json({ success: true, data });
const OFFERED = 'https://station.tailnet.ts.net';
const off: AccountSharingSettingView = {
  source: 'setting',
  lockedBy: [],
  active: {
    projectSharing: false,
    localAccounts: false,
    externalProvider: false,
  },
  stored: { enabled: false },
  origins: [
    { origin: OFFERED, sources: ['tailscale-serve', 'allowed-origin'] },
    {
      origin: 'http://192.168.1.20:3000',
      sources: ['allowed-origin'],
      unavailable: 'requires-https',
    },
    { origin: 'http://localhost:3000', sources: ['station-loopback'] },
  ],
  restart: 'supervised',
};

test('prefers a reachable HTTPS address and labels loopback as local only', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      reply({ ...off, origins: [off.origins[2], off.origins[0]] }),
    ),
  );
  mount();
  fireEvent.click(
    await screen.findByRole('switch', {
      name: 'Project sharing with local accounts',
    }),
  );
  expect(
    (
      screen.getByRole('radio', {
        name: new RegExp(OFFERED),
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(
    screen.getByText('Only people on this computer can use this address.'),
  ).toBeTruthy();
});

test('retains a remembered loopback address with its reachability warning', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      reply({
        ...off,
        stored: { enabled: true, publicOrigin: 'http://localhost:3000' },
      }),
    ),
  );
  mount();
  fireEvent.click(
    await screen.findByRole('switch', {
      name: 'Project sharing with local accounts',
    }),
  );
  expect(
    (screen.getByRole('radio', { name: /localhost:3000/ }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  expect(
    screen.getByText('Only people on this computer can use this address.'),
  ).toBeTruthy();
});

test.each([false, true])(
  'keeps a genuinely pending change informative (ready=%s)',
  async (ready) => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () =>
      reply({
        ...off,
        pending: { choice: { enabled: true, publicOrigin: OFFERED }, ready },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    mount();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(
      screen.getByText(
        ready ? /A change is still pending/ : /Apply again to finish it/,
      ),
    ).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(fetch).toHaveBeenCalledTimes(ready ? 4 : 1);
  },
);

const on: AccountSharingSettingView = {
  ...off,
  active: {
    projectSharing: true,
    localAccounts: true,
    externalProvider: false,
    publicOrigin: OFFERED,
  },
  stored: { enabled: true, publicOrigin: OFFERED },
};

test('refreshes an already active choice until its pending commit clears, then stops', async () => {
  vi.useFakeTimers();
  let current: AccountSharingSettingView = {
    ...on,
    pending: { choice: { enabled: true, publicOrigin: OFFERED }, ready: true },
  };
  const fetch = vi.fn(async () => reply(current));
  vi.stubGlobal('fetch', fetch);
  mount();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText('Saving')).toBeTruthy();
  expect(screen.getByRole('switch')).toHaveProperty('disabled', true);
  expect(screen.queryByText(/Restart Station/)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);

  current = {
    ...on,
    lastApply: {
      outcome: 'applied',
      choice: { enabled: true, publicOrigin: OFFERED },
      at: new Date().toISOString(),
    },
  };
  await act(() => vi.advanceTimersByTimeAsync(1_500));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Saving')).toBeNull();
  expect(screen.getByRole('switch')).toHaveProperty('disabled', false);
  expect(screen.getByText('On')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(45_000));
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('a stalled save confirms persistence automatically without another write', async () => {
  const choice = { enabled: true as const, publicOrigin: OFFERED };
  let saved = false;
  const read = vi.fn(async (_url: string, _init?: RequestInit) => {
    return reply(saved ? on : { ...on, pending: { choice, ready: true } });
  });
  vi.stubGlobal('fetch', read);
  vi.useFakeTimers();
  mount();
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(screen.getByText('Saving')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  const count = read.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(read).toHaveBeenCalledTimes(count);
  saved = true;
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(screen.getByText('On')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(count + 1);
  expect(read.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(
    false,
  );
});

function signInMethods() {
  return reply({
    version: DEPLOYMENT_AUTHENTICATION_VERSION,
    issuer: 'station:test',
    displayName: 'Station account',
    sessionCookies: ['station-account'],
    login: { kind: 'username-password', signInPath: '/sign-in/username' },
    endpoints: [],
  });
}

test.each([
  ['enable', off, on],
  ['disable', on, off],
] as const)(
  'refreshes the neighboring accounts caller only after the server confirms %s',
  async (_label, initial, changed) => {
    let current = initial;
    let accountsEnabled = initial.active.localAccounts;
    const fetch = vi.fn(async (url: string) =>
      url.endsWith(DEPLOYMENT_AUTHENTICATION_BASE_PATH)
        ? signInMethods()
        : url.endsWith('/api/operator/accounts')
          ? reply(
              accountsEnabled
                ? { kind: 'local', accounts: [] }
                : { kind: 'none' },
            )
          : reply(current),
    );
    vi.stubGlobal('fetch', fetch);
    mount(true);
    const invitation = /Invite someone from Project settings/;
    await screen.findByRole('switch');
    const expectAccounts = (enabled: boolean) => {
      expect(!!screen.queryByText(invitation)).toBe(enabled);
      expect(!!screen.queryByText('Username and password')).toBe(enabled);
    };
    await waitFor(() => expectAccounts(initial.active.localAccounts));
    const client = clients[clients.length - 1];
    const sharingKey = [
      'operator-account-sharing',
      host.apiBase,
      host.authorityKey,
    ];
    const otherAuthority = [
      'operator-accounts',
      host.apiBase,
      'another-operator',
    ];
    const otherStation = [
      'operator-accounts',
      'https://other.example.test',
      host.authorityKey,
    ];
    const accountsSubquery = [
      'operator-accounts',
      host.apiBase,
      host.authorityKey,
      'detail',
    ];
    for (const key of [otherAuthority, otherStation, accountsSubquery])
      client.setQueryData(key, { kind: 'none' });
    const accountReads = () =>
      fetch.mock.calls.filter(([url]) => url.endsWith('/api/operator/accounts'))
        .length;
    expect(accountReads()).toBe(1);

    accountsEnabled = changed.active.localAccounts;
    current = {
      ...initial,
      pending: { choice: changed.stored ?? { enabled: false }, ready: true },
    };
    await act(() =>
      client.invalidateQueries({ queryKey: sharingKey, exact: true }),
    );
    expect(accountReads()).toBe(1);
    expectAccounts(initial.active.localAccounts);

    current = changed;
    await act(() =>
      client.invalidateQueries({ queryKey: sharingKey, exact: true }),
    );
    await waitFor(() => expectAccounts(changed.active.localAccounts));
    expect(accountReads()).toBe(2);
    await act(() =>
      client.invalidateQueries({ queryKey: sharingKey, exact: true }),
    );
    expect(accountReads()).toBe(2);
    for (const key of [otherAuthority, otherStation, accountsSubquery])
      expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  },
);

test('reports an uncertain publication while Station restarts', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? reply({ changed: true, restarting: true, durabilityUncertain: true })
        : reply(off),
    ),
  );
  mount();
  fireEvent.click(
    await screen.findByRole('switch', {
      name: 'Project sharing with local accounts',
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review change' }));
  expect(
    await screen.findByText(/durability could not be confirmed/),
  ).toBeTruthy();
});

test.each([
  ['browser', undefined],
  ['native approval', 'approved'],
  ['native cancellation', 'denied'],
])(
  'hands the sharing transaction to requester review: %s',
  async (_label, outcome) => {
    review.show.mockResolvedValue(outcome);
    review.mode.mockReturnValue(outcome === undefined ? 'browser' : 'native');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === 'PUT'
          ? reply({
              changed: true,
              confirmation: {
                id: '12345678-1234-4123-8123-123456789abc',
                reviewUrl:
                  'http://localhost:3144/consent/12345678-1234-4123-8123-123456789abc',
                expiresAt: Date.now() + 300_000,
              },
            })
          : reply(off),
      ),
    );
    mount();
    fireEvent.click(
      await screen.findByRole('switch', {
        name: 'Project sharing with local accounts',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Review change' }));
    const link = await screen.findByRole(
      outcome === undefined ? 'link' : 'button',
      {
        name:
          outcome === undefined ? 'Open review' : 'Review in the app dialog',
      },
    );
    if (outcome === undefined)
      expect(link.getAttribute('href')).toContain(
        '/consent/12345678-1234-4123-8123-123456789abc',
      );
    expect(screen.queryByText('Restarting')).toBeNull();
    if (outcome === undefined)
      expect(link.getAttribute('target')).toBe('_blank');
    expect(link.closest('.account-sharing__actions')).toBeTruthy();
    expect(screen.getByText('Awaiting review')).toBeTruthy();
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(screen.getByRole('switch')).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: 'Review change' })).toBeNull();
    fireEvent.click(link);
    await waitFor(() =>
      expect(review.show).toHaveBeenCalledWith(
        '12345678-1234-4123-8123-123456789abc',
        'http://localhost:3144/consent/12345678-1234-4123-8123-123456789abc',
      ),
    );
    if (outcome !== undefined) {
      await waitFor(() =>
        expect(
          screen.queryByRole('button', {
            name: 'Review in the app dialog',
          }),
        ).toBeNull(),
      );
      expect(review.close).not.toHaveBeenCalled();
      if (outcome === 'approved') {
        expect(await screen.findByText('Restarting')).toBeTruthy();
      } else {
        expect(screen.queryByText('Restarting')).toBeNull();
      }
    } else {
      expect(
        screen.getByRole('link', {
          name: 'Open review',
        }),
      ).toBeTruthy();
    }
  },
);

async function beginNativeReview() {
  await act(() => vi.advanceTimersByTimeAsync(1));
  fireEvent.click(
    screen.getByRole('switch', { name: 'Project sharing with local accounts' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review change' }));
  await act(() => vi.advanceTimersByTimeAsync(1));
  fireEvent.click(
    screen.getByRole('button', { name: 'Review in the app dialog' }),
  );
  await act(() => vi.advanceTimersByTimeAsync(1));
}

function confirmationReply(
  expiresAt = Date.now() + 300_000,
  origin = 'http://localhost:3144',
) {
  return reply({
    changed: true,
    confirmation: {
      id: '12345678-1234-4123-8123-123456789abc',
      reviewUrl: `${origin}/consent/12345678-1234-4123-8123-123456789abc`,
      expiresAt,
    },
  });
}

test.each([
  [
    'another open approval',
    { code: 'consent_review_in_progress', message: 'host copy' },
    undefined,
    ['Another approval is open', 'Finish it, then review the change again.'],
  ],
  [
    'Station refused it',
    { code: 'consent_broker_refused', message: 'The subject changed.' },
    undefined,
    ['The subject changed.'],
  ],
  [
    'the app lost its credential',
    { code: 'credential_missing', message: 'credential_missing' },
    undefined,
    ['Reconnect this app to your Station', 'Then review the change again.'],
  ],
  [
    'the local Station does not match its pinned identity',
    { code: 'transport_tls', message: 'transport_tls' },
    undefined,
    ['Reconnect this app to your Station', 'Then review the change again.'],
  ],
  [
    'an approval origin on another host',
    { code: 'requester_session_missing', message: 'host copy' },
    'https://approvals.example.test:8443',
    [
      'Connect to this Station at approvals.example.test',
      'Then review the change again.',
    ],
  ],
  [
    'a session this app no longer holds',
    { code: 'requester_session_missing', message: 'host copy' },
    undefined,
    ['This review is no longer available', 'Review the change again.'],
  ],
])(
  'says at once why a native review could not start: %s',
  async (_label, refusal, origin, message) => {
    vi.useFakeTimers();
    review.mode.mockReturnValue('native');
    review.show.mockResolvedValue(refusal);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === 'PUT'
          ? confirmationReply(undefined, origin)
          : reply(off),
      ),
    );
    mount();
    await beginNativeReview();
    expect(screen.getByRole('alert').textContent).toBe(message.join(''));
    expect(screen.queryByText('Checking')).toBeNull();
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(
      screen.getByRole('button', { name: 'Review change' }),
    ).toHaveProperty('disabled', false);
  },
);

test.each([
  [
    'the network fails',
    () => {
      throw new TypeError('Failed to fetch');
    },
  ],
  [
    'a gateway answers for a stopped Station',
    () =>
      Response.json({ ready: false, status: 'unavailable' }, { status: 503 }),
  ],
])(
  'keeps the reason and draft, and recovers on Retry, when %s',
  async (_label, fail) => {
    vi.useFakeTimers();
    review.mode.mockReturnValue('native');
    let offline = false;
    review.show.mockImplementation(async () => {
      offline = true;
      return {
        code: 'consent_review_unreachable',
        message: 'Station is not responding.',
      };
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (offline) return fail();
        return init?.method === 'PUT' ? confirmationReply() : reply(off);
      }),
    );
    mount();
    await beginNativeReview();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    const alert = screen.getByRole('alert').textContent;
    expect(alert).toContain('Station is not responding.');
    expect(alert).toContain('Check that Station is running, then try again.');
    expect(screen.queryByText('Project sharing unavailable')).toBeNull();
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'true',
    );
    offline = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Review change' }),
    ).toHaveProperty('disabled', false);
  },
);

test('an operator refusal after a failed review still replaces the section', async () => {
  vi.useFakeTimers();
  review.mode.mockReturnValue('native');
  let revoked = false;
  review.show.mockImplementation(async () => {
    revoked = true;
    return { code: 'consent_broker_refused', message: 'Refused.' };
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (revoked)
        return Response.json(
          { success: false, code: 'operator_required', error: 'No' },
          { status: 403 },
        );
      return init?.method === 'PUT' ? confirmationReply() : reply(off);
    }),
  );
  mount();
  await beginNativeReview();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText(/Only the Station operator can change/)).toBeTruthy();
  expect(screen.queryByRole('switch')).toBeNull();
});

test('offers the review while the browser reports no network', async () => {
  vi.useFakeTimers();
  review.mode.mockReturnValue('native');
  review.show.mockResolvedValue('denied');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'PUT' ? confirmationReply() : reply(off),
    ),
  );
  mount();
  await act(() => vi.advanceTimersByTimeAsync(1));
  onlineManager.setOnline(false);
  await beginNativeReview();
  expect(review.show).toHaveBeenCalledOnce();
});

test('a section that could not load offline recovers when the network returns', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      if (!onlineManager.isOnline()) throw new TypeError('Failed to fetch');
      return reply(off);
    }),
  );
  onlineManager.setOnline(false);
  mount();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText('Project sharing unavailable')).toBeTruthy();
  onlineManager.setOnline(true);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('switch')).toBeTruthy();
});

test('Cancel clears a refused review with its draft', async () => {
  vi.useFakeTimers();
  review.mode.mockReturnValue('native');
  review.show.mockResolvedValue({
    code: 'consent_broker_refused',
    message: 'The subject changed.',
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'PUT' ? confirmationReply() : reply(off),
    ),
  );
  mount();
  await beginNativeReview();
  expect(screen.getByRole('alert')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Off')).toBeTruthy();
});

test('a refusal that arrives after the change is active raises no alert', async () => {
  vi.useFakeTimers();
  review.mode.mockReturnValue('native');
  let current = off;
  let refuse: (value: { code: string; message: string }) => void = () => {};
  review.show.mockImplementation(
    () =>
      new Promise((resolve) => {
        refuse = resolve;
      }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'PUT' ? confirmationReply() : reply(current),
    ),
  );
  mount();
  await beginNativeReview();
  current = on;
  await act(() => vi.advanceTimersByTimeAsync(1_500));
  await act(async () =>
    refuse({ code: 'consent_broker_refused', message: 'Already decided.' }),
  );
  await act(() => vi.advanceTimersByTimeAsync(1_500));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('On')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Review change' })).toBeNull();
});

test('reconciles a lost native decision reply with late success without resubmission', async () => {
  vi.useFakeTimers();
  review.mode.mockReturnValue('native');
  review.show.mockImplementation(
    () =>
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), 20_000),
      ),
  );
  let current = off;
  let writes = 0;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      writes++;
      return confirmationReply();
    }
    if (url.endsWith(DEPLOYMENT_AUTHENTICATION_BASE_PATH))
      return signInMethods();
    if (url.endsWith('/api/operator/accounts'))
      return reply(
        current.active.localAccounts
          ? { kind: 'local', accounts: [] }
          : { kind: 'none' },
      );
    return reply(current);
  });
  vi.stubGlobal('fetch', fetch);
  mount(true);
  await beginNativeReview();
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(screen.getByText('Checking')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Review change' })).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(screen.queryByText(/Invite someone from Project settings/)).toBeNull();
  current = {
    ...on,
    pending: { choice: { enabled: true, publicOrigin: OFFERED }, ready: true },
  };
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(screen.getByText('Saving')).toBeTruthy();
  expect(screen.getByRole('switch')).toHaveProperty('disabled', true);
  expect(screen.queryByText(/Restart Station/)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText(/Invite someone from Project settings/)).toBeTruthy();
  current = on;
  await act(() => vi.advanceTimersByTimeAsync(1_500));
  expect(screen.queryByText('Saving')).toBeNull();
  expect(screen.getByRole('switch')).toHaveProperty('disabled', false);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Review change' })).toBeNull();
  const reads = fetch.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(90_000));
  expect(fetch).toHaveBeenCalledTimes(reads);
  expect(writes).toBe(1);
});

test.each(['approved', 'lost-reply'] as const)(
  'slows down checks after %s and allows a fresh review without automatically resubmitting',
  async (outcome) => {
    vi.useFakeTimers();
    review.mode.mockReturnValue('native');
    if (outcome === 'approved') review.show.mockResolvedValue('approved');
    else review.show.mockRejectedValue(new Error('Review unavailable'));
    let writes = 0;
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        writes++;
        return confirmationReply();
      }
      return reply(off);
    });
    vi.stubGlobal('fetch', fetch);
    mount();
    await beginNativeReview();
    expect(screen.queryByRole('alert')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByText('Still checking')).toBeTruthy();
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(
      screen.getByRole('button', { name: 'Review change' }),
    ).toHaveProperty('disabled', false);
    const reads = fetch.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(fetch).toHaveBeenCalledTimes(reads + 6);
    expect(writes).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Review change' }));
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(writes).toBe(2);
    expect(
      screen.getByRole('button', { name: 'Review in the app dialog' }),
    ).toBeTruthy();
  },
);

test('a confirmed native cancellation stops watching without changing the stored choice', async () => {
  vi.useFakeTimers();
  review.mode.mockReturnValue('native');
  review.show.mockResolvedValue('denied');
  let writes = 0;
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      writes++;
      return confirmationReply();
    }
    return reply(off);
  });
  vi.stubGlobal('fetch', fetch);
  mount();
  await beginNativeReview();
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Review in the app dialog' }),
  ).toBeNull();
  const reads = fetch.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(90_000));
  expect(fetch).toHaveBeenCalledTimes(reads);
  expect(writes).toBe(1);
});

test('a refused creation preserves draft and retry without watching for an apply', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === 'PUT'
      ? Response.json(
          {
            success: false,
            code: 'operator_required',
            error: 'Operator required.',
          },
          { status: 403 },
        )
      : reply(off),
  );
  vi.stubGlobal('fetch', fetch);
  mount();
  await act(() => vi.advanceTimersByTimeAsync(1));
  fireEvent.click(screen.getByRole('switch'));
  fireEvent.click(screen.getByRole('button', { name: 'Review change' }));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('button', { name: 'Review change' })).toHaveProperty(
    'disabled',
    false,
  );
  expect(screen.queryByText('Checking')).toBeNull();
  const reads = fetch.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(90_000));
  expect(fetch).toHaveBeenCalledTimes(reads);
});

test('says at once that no review could be opened, without watching for an apply', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? Response.json(
            {
              success: false,
              code: 'consent_unavailable',
              error: 'The consent page is unavailable.',
            },
            { status: 503 },
          )
        : reply(off),
    ),
  );
  mount();
  await act(() => vi.advanceTimersByTimeAsync(1));
  fireEvent.click(screen.getByRole('switch'));
  fireEvent.click(screen.getByRole('button', { name: 'Review change' }));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByRole('alert').textContent).toBe(
    'Station could not open the reviewNothing changed. Try again in a minute, or restart Station if this continues.',
  );
  expect(screen.queryByText('Checking')).toBeNull();
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
});

test.each([
  ['settled automatically', undefined, false],
  ['settled by Cancel', 'Cancel', false],
  ['kept while the change can still apply', undefined, true],
  ['kept on Cancel while the change can still apply', 'Cancel', true],
  ['kept on a new review while it can still apply', 'Review change', true],
])(
  'an unconfirmed change has its warning %s',
  async (_label, button, armed) => {
    vi.useFakeTimers();
    review.mode.mockReturnValue('native');
    review.show.mockRejectedValue(new Error('lost reply'));
    let current = off;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === 'PUT' ? confirmationReply() : reply(current),
      ),
    );
    mount();
    await beginNativeReview();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByText('Still checking')).toBeTruthy();
    const choice = { enabled: true as const, publicOrigin: OFFERED };
    current = armed
      ? { ...off, pending: { choice, ready: true } }
      : {
          ...off,
          lastApply: {
            at: new Date().toISOString(),
            choice,
            outcome: 'rolled-back',
            reason: 'Station did not start with this setting.',
          },
        };
    // The poll fires at 15 seconds. React Query notifies the screen on the next tick.
    if (button) fireEvent.click(screen.getByRole('button', { name: button }));
    await act(() => vi.advanceTimersByTimeAsync(15_001));
    if (armed) {
      expect(screen.getByText('Still checking')).toBeTruthy();
      return;
    }
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/last change was rolled back/)).toBeTruthy();
    expect(screen.queryByText('Still checking')).toBeNull();
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      String(button !== 'Cancel'),
    );
  },
);

test('Cancel while offline stops checking when a fresh read rules out a pending restart', async () => {
  vi.useFakeTimers();
  review.mode.mockReturnValue('native');
  review.show.mockRejectedValue(new Error('lost reply'));
  let offline = false;
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (offline) throw new TypeError('Failed to fetch');
    return init?.method === 'PUT' ? confirmationReply() : reply(off);
  });
  vi.stubGlobal('fetch', fetch);
  mount();
  await beginNativeReview();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  offline = true;
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText('Still checking')).toBeTruthy();
  offline = false;
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(screen.getByText('Off')).toBeTruthy();
  const count = fetch.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(fetch).toHaveBeenCalledTimes(count);
});

test.each(['automatic check', 'Review change'])(
  'an unconfirmed change keeps its warning when %s cannot read Station',
  async (button) => {
    vi.useFakeTimers();
    review.mode.mockReturnValue('native');
    review.show.mockRejectedValue(new Error('lost reply'));
    let offline = false;
    let writes = 0;
    let offlineReads = 0;
    let current = off;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          writes++;
          return confirmationReply();
        }
        if (offline) {
          offlineReads++;
          throw new TypeError('Failed to fetch');
        }
        return reply(current);
      }),
    );
    mount();
    await beginNativeReview();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    offline = true;
    if (button === 'Review change')
      fireEvent.click(screen.getByRole('button', { name: button }));
    await act(() => vi.advanceTimersByTimeAsync(15_001));
    expect(screen.getByText('Still checking')).toBeTruthy();
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(offlineReads).toBeGreaterThan(0);
    offline = false;
    current = on;
    await act(() => vi.advanceTimersByTimeAsync(15_001));
    expect(screen.getByText('On')).toBeTruthy();
    expect(writes).toBe(1);
  },
);

test.each([
  ['was read before the review', 'read'],
  ['could not be read before the review', 'failed'],
  ['was unreadable to Station before the review', 'unreadable'],
])(
  'does not take an outcome another device left meanwhile for this change: it %s',
  async (_label, firstRead) => {
    vi.useFakeTimers();
    review.mode.mockReturnValue('native');
    review.show.mockResolvedValue('approved');
    const choice = { enabled: true as const, publicOrigin: OFFERED };
    let current = off;
    let reviewing = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          // Recorded after this page last read the setting.
          current = {
            ...off,
            lastApply: {
              at: new Date().toISOString(),
              choice,
              outcome: 'withdrawn',
              reason: 'The earlier attempt was withdrawn.',
            },
          };
          reviewing = true;
          return confirmationReply();
        }
        if (reviewing && firstRead === 'failed')
          throw new TypeError('Failed to fetch');
        return reply(
          reviewing && firstRead === 'unreadable'
            ? { ...off, storedUnreadable: true }
            : current,
        );
      }),
    );
    mount();
    await beginNativeReview();
    reviewing = false;
    await act(() => vi.advanceTimersByTimeAsync(4_500));
    expect(screen.getByText('Restarting')).toBeTruthy();
    current = on;
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(screen.getByText('On')).toBeTruthy();
  },
);

test('a fresh review rechecks server state and does not resubmit a late success', async () => {
  vi.useFakeTimers();
  review.mode.mockReturnValue('native');
  review.show.mockRejectedValue(new Error('lost reply'));
  let checking = false;
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  let writes = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        writes++;
        return confirmationReply();
      }
      return checking ? pending : reply(off);
    }),
  );
  mount();
  await beginNativeReview();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(screen.getByText('Still checking')).toBeTruthy();
  checking = true;
  fireEvent.click(screen.getByRole('button', { name: 'Review change' }));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByRole('button', { name: 'Cancel' })).toHaveProperty(
    'disabled',
    true,
  );
  expect(screen.getByRole('switch')).toHaveProperty('disabled', true);
  expect(
    screen.getByRole('radio', { name: /localhost:3000/ }).matches(':disabled'),
  ).toBe(true);
  finish(reply(on));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText('On')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Review change' })).toBeNull();
  expect(writes).toBe(1);
});

test.each(['withdrawn', 'rolled-back'] as const)(
  'a confirmed %s outcome preserves draft and retry after an uncertain decision',
  async (outcome) => {
    vi.useFakeTimers();
    review.mode.mockReturnValue('native');
    review.show.mockRejectedValue(new Error('lost reply'));
    let current = off;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === 'PUT' ? confirmationReply() : reply(current),
      ),
    );
    mount();
    await beginNativeReview();
    current = {
      ...off,
      lastApply: {
        // Station's clock can be behind this device's.
        at: new Date(Date.now() - 600_000).toISOString(),
        choice: { enabled: true, publicOrigin: OFFERED },
        outcome,
        reason: 'The supervisor did not apply this change.',
      },
    };
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(
      screen.getByText(/The supervisor did not apply this change/),
    ).toBeTruthy();
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(
      screen.getByRole('button', { name: 'Review change' }),
    ).toHaveProperty('disabled', false);
    expect(screen.queryByText('Checking')).toBeNull();
  },
);

test.each([
  ['already reported before the review', true, undefined],
  ['kept beside a newer pending change', false, { ready: true }],
])(
  'keeps watching past an outcome %s, whatever the device clock says',
  async (_label, before, pending) => {
    vi.useFakeTimers();
    review.mode.mockReturnValue('native');
    review.show.mockRejectedValue(new Error('lost reply'));
    const choice = { enabled: true as const, publicOrigin: OFFERED };
    const earlier: AccountSharingSettingView = {
      ...off,
      lastApply: {
        // Station's clock is ahead of this device's.
        at: new Date(Date.now() + 600_000).toISOString(),
        choice,
        outcome: 'withdrawn',
        reason: 'The earlier attempt was withdrawn.',
      },
    };
    let current = before ? earlier : off;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === 'PUT' ? confirmationReply() : reply(current),
      ),
    );
    mount();
    await beginNativeReview();
    current = {
      ...earlier,
      ...(pending ? { pending: { choice, ...pending } } : {}),
    };
    await act(() => vi.advanceTimersByTimeAsync(4_500));
    expect(screen.getByText('Checking')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review change' })).toBeNull();
    current = on;
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(screen.getByText('On')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

test.each([false, true])(
  'an expired browser confirmation keeps checking only when opened (opened=%s)',
  async (opened) => {
    vi.useFakeTimers();
    let writes = 0;
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        writes++;
        return confirmationReply(Date.now() + 3_000);
      }
      return reply(off);
    });
    vi.stubGlobal('fetch', fetch);
    mount();
    await act(() => vi.advanceTimersByTimeAsync(1));
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'Review change' }));
    await act(() => vi.advanceTimersByTimeAsync(1));
    if (opened)
      fireEvent.click(
        screen.getByRole('link', {
          name: 'Open review',
        }),
      );
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    if (opened) {
      expect(screen.getByText('Checking')).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
    }
    expect(
      screen.getByText(opened ? 'Still checking' : /Confirmation expired/),
    ).toBeTruthy();
    expect(
      screen.queryByRole('link', {
        name: 'Open review',
      }),
    ).toBeNull();
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(
      screen.getByRole('button', { name: 'Review change' }),
    ).toHaveProperty('disabled', false);
    const reads = fetch.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(fetch).toHaveBeenCalledTimes(reads + (opened ? 6 : 0));
    expect(writes).toBe(1);
  },
);

test('the operator picks an offered address, confirms, and Station restarts into it', async () => {
  const writes: unknown[] = [];
  let current = off;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        writes.push(JSON.parse(String(init.body)));
        current = {
          ...off,
          active: {
            projectSharing: true,
            localAccounts: true,
            externalProvider: false,
            publicOrigin: OFFERED,
          },
          stored: { enabled: true, publicOrigin: OFFERED },
        };
        return reply({ changed: true, restarting: true });
      }
      return reply(current);
    }),
  );
  mount();
  fireEvent.click(
    await screen.findByRole('switch', {
      name: 'Project sharing with local accounts',
    }),
  );
  // An address that cannot work is listed but not selectable.
  const lan = screen.getByRole('radio', { name: /192\.168\.1\.20/ });
  expect((lan as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByText(/Needs HTTPS/)).toBeTruthy();
  // The first selectable address is preselected; pick another, then back.
  const tailnet = screen.getByRole('radio', { name: new RegExp(OFFERED) });
  expect((tailnet as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: /localhost:3000/ }));
  fireEvent.click(tailnet);
  fireEvent.click(screen.getByRole('button', { name: 'Review change' }));
  await waitFor(() =>
    expect(writes).toEqual([{ enabled: true, publicOrigin: OFFERED }]),
  );
  expect(await screen.findByText('On')).toBeTruthy();
});

test('a deployment-set Station shows the lock and offers no control', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      reply({
        ...off,
        source: 'deployment',
        lockedBy: ['STATION_PROJECT_SHARING', 'STATION_LOCAL_ACCOUNTS'],
        active: {
          projectSharing: true,
          localAccounts: true,
          externalProvider: false,
          publicOrigin: OFFERED,
        },
        stored: undefined,
        origins: [],
      }),
    ),
  );
  mount();
  expect(await screen.findByText('Set by the deployment')).toBeTruthy();
  expect(
    screen.getByText(/STATION_PROJECT_SHARING, STATION_LOCAL_ACCOUNTS/),
  ).toBeTruthy();
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Review change' })).toBeNull();
});

test('an unsupervised Station cannot apply, and a rolled-back change is reported', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      reply({
        ...off,
        restart: 'unavailable',
        lastApply: {
          outcome: 'rolled-back',
          choice: { enabled: true, publicOrigin: OFFERED },
          at: '2026-10-28T12:00:00.000Z',
          reason: 'Station did not start with this setting.',
        },
      }),
    ),
  );
  mount();
  fireEvent.click(
    await screen.findByRole('switch', {
      name: 'Project sharing with local accounts',
    }),
  );
  const apply = screen.getByRole('button', { name: 'Review change' });
  expect((apply as HTMLButtonElement).disabled).toBe(true);
  expect(
    screen.getByText(/only when its process supervisor runs it/),
  ).toBeTruthy();
  expect(screen.getByText(/last change was rolled back/)).toBeTruthy();
});

test('a caller that is not the operator is told so, and an uncertain apply is checked', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        {
          success: false,
          code: 'operator_required',
          error: 'Only the Station operator can change Project sharing.',
        },
        { status: 403 },
      ),
    ),
  );
  mount();
  expect(
    await screen.findByText(/Only the Station operator can change this/),
  ).toBeTruthy();
  cleanup();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? Response.json(
            {
              success: false,
              code: 'restart_failed',
              error: 'Nothing changed: the supervisor did not answer.',
            },
            { status: 504 },
          )
        : reply(off),
    ),
  );
  mount();
  fireEvent.click(
    await screen.findByRole('switch', {
      name: 'Project sharing with local accounts',
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review change' }));
  expect(await screen.findByText('Checking')).toBeTruthy();
});

test('the section is absent until its Feature Preview is on, and asks for nothing', async () => {
  const fetch = vi.fn(async () => reply(off));
  vi.stubGlobal('fetch', fetch);
  for (const data of [
    undefined,
    [],
    [{ id: 'project-sharing-setting', enabled: false }],
  ]) {
    previews.data = data;
    const rendered = mount();
    expect(
      screen.queryByText('Project sharing with local accounts'),
    ).toBeNull();
    rendered.unmount();
  }
  expect(fetch).not.toHaveBeenCalled();
});

test('a server that refuses the preview says where to turn it on', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        {
          success: false,
          error:
            'Enable Project sharing setting in Settings → Advanced → Feature previews.',
          code: 'feature_preview_disabled',
          previewId: 'project-sharing-setting',
          settingsPath:
            '/settings?view=feature-previews&highlight=feature-previews',
        },
        { status: 404 },
      ),
    ),
  );
  mount();
  expect(await screen.findByText(/Advanced → Feature previews/)).toBeTruthy();
  expect(screen.queryByText(/Update Station/)).toBeNull();
});

test('the System sharing highlight identifies the rendered sharing controls', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply(off)),
  );
  mount();
  const link = new URL(
    '/settings?view=system&highlight=project-sharing',
    host.apiBase,
  );
  const highlight = link.searchParams.get('highlight');
  expect(SETTINGS_CATALOG.find(({ id }) => id === highlight)?.section).toBe(
    link.searchParams.get('view'),
  );
  const target = document.getElementById(highlight!);
  const control = await screen.findByRole('switch', {
    name: 'Project sharing with local accounts',
  });
  expect(target?.contains(control)).toBe(true);
  expect(target?.dataset.catalogId).toBe(highlight);
  target?.focus();
  expect(document.activeElement).toBe(target);
});
