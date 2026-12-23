// @vitest-environment jsdom
import type { EngineAccountUsage } from '@kontourai/station-contracts/engine-accounts';
import { defaultNotificationPreferences } from '@kontourai/station-contracts/notification-preferences';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import NotificationDeliverySettings from '../views/settings/NotificationDeliverySettings';

const scope = {
  apiBase: 'https://accounts.example.test',
  authorityKey: 'operator-test',
  isCurrent: () => true,
};
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
const openLink = vi.fn();
vi.mock('../platform/openExternalLink', () => ({
  openExternalLink: (url: string) => openLink(url),
}));

import { setShowEstimatedCosts } from '../lib/cost-formatting';
import { formatDateTime } from '../utils/relativeTime';
import {
  EngineAccountCard,
  EngineActivity,
} from '../views/EngineAccountOverview';

/** The account card and the Activity section, as the engine page stacks them. */
function EngineAccountOverview(props: {
  connectionId: string;
  engine: 'claude' | 'codex' | 'muse';
  engineOn?: boolean;
}) {
  return (
    <>
      <EngineAccountCard {...props} />
      <EngineActivity {...props} />
    </>
  );
}

afterEach(() => {
  setShowEstimatedCosts(true);
  setClientCredentialResolver(undefined);
  openLink.mockClear();
});

test.each([
  ['claude', true],
  ['codex', true],
  ['claude', false],
  ['codex', false],
] as const)(
  'the %s account page completes sign-in with management access=%s',
  async (engine, management) => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const calls: Array<{ path: string; method: string; body?: string }> = [];
    let manageAccess = management;
    let allowanceEnabled = false;
    const accountKey = 'a'.repeat(64);
    const allowanceProvider = engine === 'claude' ? 'Anthropic' : 'OpenAI';
    const allowanceNotice = `Station reads this from an undocumented ${allowanceProvider} endpoint using this account's saved sign-in. It identifies as Station. The provider may change or block it.`;
    const observedAt = new Date(Date.now() - 3600000).toISOString();
    const reset = new Date(Date.now() + 3600000).toISOString();
    const sourceThrough = '2026-10-01T00:05:00Z';
    const providerThrough = '2026-09-30T21:45:00Z';
    let mixedCurrencies = false;
    let limitsReported = true;
    // The account Station's chats use: the card shows this one, and there is no
    // select to view another.
    let activeProfileRef: string | null = null;
    let started = false,
      done = false,
      refused = true,
      workExists = true;
    const reply = (data: unknown) =>
      new Response(JSON.stringify(data), {
        headers: { 'Content-Type': 'application/json' },
      });
    setClientCredentialResolver(() => ({
      origin: scope.apiBase,
      requestAuthority: scope,
      transport: async (url, init) => {
        const u = new URL(String(url));
        const method = init?.method ?? 'GET';
        calls.push({
          path: u.pathname + u.search,
          method,
          body: typeof init?.body === 'string' ? init.body : undefined,
        });
        if (u.pathname === '/api/auth/authority')
          return reply({
            schemaVersion: 'station.authority-observation/v1',
            environmentId: 'test',
            principal: { kind: 'human', id: 'human:local:operator' },
            grant: manageAccess
              ? { kind: 'operator' }
              : {
                  kind: 'device',
                  deviceId: 'login-device',
                  grantedScopes: ['orchestration:read', 'engine:login'],
                },
          });
        if (u.pathname === '/config/app' && method === 'PUT') {
          expect(manageAccess).toBe(true);
          const revision = JSON.parse(String(init?.body))
            .providerAllowanceReceipts[accountKey];
          expect(revision).toBe(allowanceEnabled ? null : '1');
          allowanceEnabled = revision === '1';
          return reply({ success: true });
        }
        if (u.pathname.endsWith('/accounts'))
          return reply({
            success: true,
            data: {
              engine,
              activeProfileRef,
              accounts: [
                {
                  ref: null,
                  label: 'Default account',
                  providerAllowance: {
                    provider: allowanceProvider,
                    accountKey,
                    notice: allowanceNotice,
                    noticeRevision: '1',
                    enabled: allowanceEnabled,
                  },
                  authState: 'authenticated',
                  login: engine === 'claude' ? 'browser-code' : 'device-code',
                },
                {
                  ref: 'work',
                  label: 'Work',
                  authState: done ? 'authenticated' : 'unauthenticated',
                  login: engine === 'claude' ? 'browser-code' : 'device-code',
                },
              ].filter((account) => workExists || account.ref !== 'work'),
            },
          });
        if (u.pathname.endsWith('/account-usage') && !limitsReported)
          return reply({
            success: true,
            data: {
              status: 'unknown',
              fetchedAt: '2026-10-01T12:01:00Z',
              reason:
                'Station has no official reading for this account’s limits.',
            },
          });
        if (u.pathname.endsWith('/account-usage'))
          return reply({
            success: true,
            data: {
              status: 'ok',
              fetchedAt: '2026-10-01T12:00:00Z',
              planLabel: 'Team',
              history: {
                status: 'ok',
                retentionDays: 30,
                observations: [
                  {
                    fetchedAt: new Date(Date.now() - 14400000).toISOString(),
                    status: 'ok',
                    windows: [
                      {
                        id: 'primary',
                        label: 'Primary',
                        durationSeconds: 86400,
                        usedPercent: 60,
                      },
                    ],
                  },
                  {
                    fetchedAt: new Date(Date.now() - 10800000).toISOString(),
                    status: 'ok',
                    windows: [
                      {
                        id: 'primary',
                        label: 'Primary',
                        durationSeconds: 3600,
                        usedPercent: 40,
                      },
                    ],
                  },
                  {
                    fetchedAt: new Date(Date.now() - 7200000).toISOString(),
                    status: 'ok',
                    windows: [
                      {
                        id: 'five-hour',
                        label: 'Weekly',
                        durationSeconds: 604800,
                        usedPercent: 50,
                      },
                    ],
                  },
                  {
                    fetchedAt: observedAt,
                    status: 'ok',
                    windows: [
                      {
                        id: 'five-hour',
                        label: '5 hour',
                        resetsAt: engine === 'claude' ? reset : 'invalid',
                        usedPercent: u.searchParams.has('profileRef') ? 70 : 10,
                      },
                    ],
                  },
                  {
                    fetchedAt: new Date().toISOString(),
                    status: 'unknown',
                    windows: [],
                  },
                ],
              },
              exhausted: false,
              metadata: {
                identity: {
                  email: 'viewer@example.test',
                  accountId: 'account-test',
                },
                credits: { balance: 12.5, available: true, unlimited: false },
                models: [
                  {
                    id: 'test-model',
                    available: false,
                    creditsWouldEnable: true,
                  },
                ],
                ...(engine === 'claude'
                  ? {
                      extraUsage: { userDisabled: false, everEnabled: true },
                      spending: {
                        used: {
                          amountMinor: 1234,
                          currency: 'USD',
                          exponent: 2,
                        },
                        enabled: false,
                      },
                      weeklyBreakdown: {
                        asOf: '2026-10-01T12:00:00Z',
                        rows: [
                          {
                            key: 'code',
                            label: 'Claude Code',
                            usedPercent: 12.5,
                          },
                        ],
                      },
                      limitDetails: [
                        {
                          kind: 'session',
                          group: 'included',
                          active: true,
                          usedPercent: 20,
                        },
                      ],
                    }
                  : {}),
                capture: {
                  source:
                    engine === 'codex'
                      ? 'codex-wham-usage'
                      : 'claude-oauth-usage',
                  unhandledFields: ['future.window'],
                  excludedFields: [],
                  truncated: false,
                },
              },
              windows: [
                {
                  id: 'five-hour',
                  label: '5 hour',
                  usedPercent: u.searchParams.has('profileRef') ? 80 : 73.2,
                  resetsAt: '2026-10-01T18:00:00Z',
                },
              ],
            },
          });
        if (u.pathname.endsWith('/account-login')) {
          if (method === 'POST' && refused) {
            refused = false;
            return new Response(
              JSON.stringify({
                success: false,
                error: 'Another sign-in is starting. Try again shortly.',
                data: { outcome: 'busy' },
              }),
              { status: 409, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (method === 'POST') {
            const body = JSON.parse(String(init?.body));
            started = true;
            if (engine === 'claude' && body.code === 'AUTH#STATE') done = true;
          }
          return reply({
            success: true,
            data: {
              login: !started
                ? null
                : {
                    engine,
                    mechanism:
                      engine === 'claude' ? 'browser-code' : 'device-code',
                    phase: done
                      ? 'completed'
                      : engine === 'claude'
                        ? 'awaiting-code'
                        : 'awaiting-approval',
                    startedAt: '2026-10-01T12:00:00Z',
                    expiresAt: '2026-10-01T12:15:00Z',
                    verificationUri:
                      'https://claude.com/cai/oauth/authorize?state=fixture',
                    ...(engine === 'codex' ? { userCode: 'ABCD-1234' } : {}),
                  },
            },
          });
        }
        if (u.pathname === '/api/analytics/usage-rollup') {
          expect(u.searchParams.get('provider')).toBe(engine);
          expect(u.searchParams.get('localOnly')).toBe('1');
          if (u.searchParams.has('credentialProfileRef'))
            expect(['', 'work']).toContain(
              u.searchParams.get('credentialProfileRef'),
            );
          return reply({
            success: true,
            data: {
              window: { from: '2026-09-25', to: '2026-10-01' },
              coverage: [
                {
                  stationId: 'test',
                  state: 'partial',
                  observedThrough:
                    engine === 'claude' ? sourceThrough : undefined,
                  providers: [
                    {
                      provider: engine,
                      state: 'partial',
                      observedThrough:
                        engine === 'claude' ? providerThrough : 'invalid',
                      window: { from: '2026-09-25', to: '2026-10-01' },
                    },
                  ],
                  window: { from: '2026-09-25', to: '2026-10-01' },
                },
              ],
              receipts: [],
              rows: [
                {
                  key: 'day1',
                  stationId: 'test',
                  provider: engine,
                  day: '2026-09-30',
                  inputTokens: 100,
                  cacheReadTokens: 40,
                  cacheWriteTokens: 0,
                  outputTokens: 20,
                  ...(mixedCurrencies
                    ? {
                        reportedCostBuckets: [
                          { amount: 2, currency: 'USD' },
                          { amount: 3, currency: 'EUR' },
                        ],
                      }
                    : engine === 'claude'
                      ? { reportedCost: { amount: 2, currency: 'USD' } }
                      : {
                          estimatedCost: {
                            amount: 2,
                            currency: 'USD',
                            pricingSnapshotId: 'fixture-snapshot',
                            pricingSnapshotObservedAt: '2026-09-30T00:00:00Z',
                            pricingSnapshotSource: 'fixture-catalog',
                          },
                        }),
                  pricingStatus:
                    !mixedCurrencies && engine === 'codex'
                      ? 'partial'
                      : 'unpriced',
                  receiptCount: 1,
                },
              ],
            },
          });
        }
        throw new Error(`Unexpected request ${method} ${u.pathname}`);
      },
    }));
    const mounted = render(
      <QueryClientProvider client={client}>
        <EngineAccountOverview engine={engine} connectionId={engine} />
      </QueryClientProvider>,
    );
    const allowanceSwitch = await screen.findByRole('switch', {
      name: `Show allowance from ${allowanceProvider}`,
    });
    expect(screen.getByText(allowanceNotice).id).toBe(
      allowanceSwitch.getAttribute('aria-describedby'),
    );
    expect((allowanceSwitch as HTMLInputElement).checked).toBe(false);
    if (management) {
      fireEvent.click(allowanceSwitch);
      await waitFor(() =>
        expect((allowanceSwitch as HTMLInputElement).checked).toBe(true),
      );
      fireEvent.click(allowanceSwitch);
      await waitFor(() =>
        expect((allowanceSwitch as HTMLInputElement).checked).toBe(false),
      );
    } else {
      expect((allowanceSwitch as HTMLInputElement).disabled).toBe(true);
    }
    if (management) {
      await screen.findByText('27% left');
      // Every window the account reports is the shared list, with the meter
      // the Providers page's subscription cards use.
      const meter = document.querySelector('.account-windows .allowance-meter');
      expect(meter?.getAttribute('aria-label')).toMatch(/: 27% left$/);
      // The card names the account and its plan, and how fresh the reading is.
      expect(
        screen.getByRole('heading', { name: 'Default account' }),
      ).toBeTruthy();
      expect(screen.getByText(/^Team · checked /)).toBeTruthy();
      // Account facts moved to the subscription's page.
      expect(screen.queryByText('viewer@example.test')).toBeNull();
      expect(screen.queryByText('Account & credits')).toBeNull();
      // The allowance history is folded under Activity.
      const history = screen.getByRole('button', {
        name: 'Allowance history',
      });
      expect(history.getAttribute('aria-expanded')).toBe('false');
      expect(history.closest('details')).toBeNull();
      fireEvent.click(history);
      expect(history.getAttribute('aria-expanded')).toBe('true');
      // The table folds behind the same toggle, never a native summary.
      const historyRegion = document.getElementById(
        history.getAttribute('aria-controls') ?? '',
      ) as HTMLElement;
      const observations = within(historyRegion).getByRole('button', {
        name: 'View observations',
      });
      expect(observations.getAttribute('aria-expanded')).toBe('false');
      expect(observations.className).toContain('disclosure-toggle');
      expect(historyRegion.querySelector('summary, details')).toBeNull();
      fireEvent.click(observations);
      expect(observations.getAttribute('aria-expanded')).toBe('true');
      expect(
        document
          .getElementById(observations.getAttribute('aria-controls') ?? '')
          ?.querySelector('table'),
      ).toBeTruthy();
      expect(historyRegion.querySelector('summary, details')).toBeNull();
      expect((await screen.findByRole('table')).textContent).toContain('90%');
      expect(screen.getByRole('table').textContent).toContain('Not reported');
      expect(screen.getByRole('table').textContent).not.toContain('50%');
      const row = within(screen.getByRole('table'))
        .getByText('90%')
        .closest('tr');
      expect(row?.cells[0].textContent).toBe(formatDateTime(observedAt));
      expect(row?.cells[2].textContent).toBe(
        engine === 'claude' ? formatDateTime(reset) : 'Not reported',
      );
      const limit = screen.getByRole('combobox', { name: 'Limit' });
      fireEvent.change(limit, {
        target: {
          value: screen
            .getByRole('option', { name: 'Primary · 1h' })
            .getAttribute('value'),
        },
      });
      expect(screen.getByRole('table').textContent).toContain('60%');
      expect(screen.getByRole('table').textContent).not.toContain('40%');
      fireEvent.change(limit, {
        target: {
          value: screen
            .getByRole('option', { name: 'Primary · 24h' })
            .getAttribute('value'),
        },
      });
      expect(screen.getByRole('table').textContent).toContain('40%');
      expect(screen.getByRole('table').textContent).not.toContain('60%');
      fireEvent.change(limit, {
        target: {
          value: screen
            .getByRole('option', { name: 'Weekly' })
            .getAttribute('value'),
        },
      });
      expect(screen.getByRole('table').textContent).toContain('50%');
      expect(screen.getByRole('table').textContent).not.toContain('90%');
      fireEvent.click(screen.getByText('Token breakdown & capture coverage'));
      expect(screen.getByText('40')).toBeTruthy();
      for (const [name, timestamp] of [
        ['Source observed through', sourceThrough],
        ['Observed through', providerThrough],
      ] as const) {
        expect(screen.getByText(name).nextElementSibling?.textContent).toBe(
          engine === 'claude' ? formatDateTime(timestamp) : 'Not reported',
        );
      }
      expect(
        screen.getByRole('img', { name: /from 2026-09-25 to 2026-10-01 UTC$/ }),
      ).toBeTruthy();
      expect(screen.getByText('UTC')).toBeTruthy();
      expect(screen.getAllByText('Not reported').length).toBeGreaterThan(0);
    } else
      await screen.findByText(
        'Limit access requires credential-management permission.',
      );
    expect(
      screen.getByText('This Station · this engine · all accounts'),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Activity for' }), {
      target: { value: 'account' },
    });
    // There is one Account control on the page, under Runs through: the card
    // has no select of its own.
    expect(screen.queryByRole('combobox', { name: 'Account' })).toBeNull();
    // Station's chats move to the Work account, which is signed out.
    activeProfileRef = 'work';
    await client.invalidateQueries();
    expect(await screen.findByRole('heading', { name: 'Work' })).toBeTruthy();
    expect(screen.queryByText(/% left$/)).toBeNull();
    const signIn = await screen.findByRole('button', { name: 'Sign in' });
    await waitFor(() => expect(signIn).toHaveProperty('disabled', false));
    fireEvent.click(signIn);
    await screen.findByText('Another sign-in is starting. Try again shortly.');
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(signIn).toHaveProperty('disabled', false));
    fireEvent.click(signIn);
    await screen.findByRole('button', {
      name: `Open ${engine === 'claude' ? 'Claude' : 'OpenAI'} sign-in`,
    });
    if (engine === 'claude') {
      fireEvent.change(screen.getByLabelText('Code from Claude'), {
        target: { value: 'AUTH#STATE' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
      await screen.findByText('Signed in.');
      expect(
        calls.some(
          (c) =>
            c.body?.includes('AUTH#STATE') &&
            c.path.includes('profileRef=work'),
        ),
      ).toBe(true);
      if (management) await screen.findByText('20% left');
      // The sign-in code never reaches browser storage. The device-settings
      // envelope is the only key allowed: every dialog reads that store, and
      // the store writes its own envelope when it loads.
      const stored = Object.keys(window.localStorage);
      expect(
        stored.filter((key) => key !== 'station-device-settings-v1'),
      ).toEqual([]);
      for (const key of stored)
        expect(window.localStorage.getItem(key)).not.toContain('AUTH#STATE');
    } else expect(await screen.findByText('ABCD-1234')).toBeTruthy();
    if (management) {
      expect(
        await screen.findByText(engine === 'claude' ? '$2.00' : '$2.00 est.'),
      ).toBeTruthy();
      expect(screen.getByTitle('2026-09-25: Not reported')).toBeTruthy();
      expect(
        screen.getByText(
          engine === 'claude' ? 'Daily reported cost' : 'Daily estimated cost',
        ),
      ).toBeTruthy();
      act(() => setShowEstimatedCosts(false));
      expect(
        screen.queryByRole('button', { name: 'Estimated cost' }),
      ).toBeNull();
      expect(screen.queryByText('$2.00 est.')).toBeNull();
      expect(
        screen.getByText(
          engine === 'claude' ? 'Daily reported cost' : 'Daily tokens',
        ),
      ).toBeTruthy();
      if (engine === 'claude') expect(screen.getByText('$2.00')).toBeTruthy();
      act(() => setShowEstimatedCosts(true));
      mixedCurrencies = true;
      await client.invalidateQueries();
      await screen.findByText('$2.00 · 3.00 EUR');
      fireEvent.change(screen.getByRole('combobox', { name: 'Currency' }), {
        target: { value: 'EUR' },
      });
      expect(screen.getByTitle('2026-09-30: 3.00 EUR')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Tokens' }));
      expect(screen.getByText('Daily tokens')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Estimated cost' }));
      expect(
        screen.getByText('No estimated cost observations in this period.'),
      ).toBeTruthy();
    } else {
      expect(
        calls.filter((c) => c.path.includes('account-usage')),
      ).toHaveLength(0);
      expect(calls.filter((c) => c.path.includes('usage-rollup'))).toHaveLength(
        0,
      );
    }
    expect(
      screen.getByText('This Station · selected account · attributed runs'),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Activity for' }), {
      target: { value: 'engine' },
    });
    expect(
      screen.getByText('This Station · this engine · all accounts'),
    ).toBeTruthy();
    if (management)
      expect(await screen.findByText('Some activity is missing.')).toBeTruthy();
    if (management) {
      workExists = false;
      activeProfileRef = null;
      await client.invalidateQueries();
      await screen.findByText('27% left');
      limitsReported = false;
      await client.invalidateQueries();
      await screen.findByText(/^Not visible to Station/);
      expect(screen.queryByText(/% left$/)).toBeNull();
      manageAccess = false;
      await client.invalidateQueries({
        queryKey: ['engine-account-authority'],
      });
      await screen.findByText(
        'Limit access requires credential-management permission.',
      );
      expect(screen.queryByText('viewer@example.test')).toBeNull();
      expect(screen.queryByText('Team')).toBeNull();
      expect(screen.queryByText('Allowance history')).toBeNull();
    }
    mounted.unmount();
    client.clear();
  },
);

/** An account page that has opted into the provider's allowance reading. */
function WarningPreviewFromQuery({ children }: { children: React.ReactNode }) {
  const { data } = useFeaturePreviewsQuery();
  return (
    <HiddenWarningsPreviewContext.Provider
      value={
        data?.some(({ id, enabled }) => id === 'hidden-warnings' && enabled) ??
        false
      }
    >
      {children}
    </HiddenWarningsPreviewContext.Provider>
  );
}

async function renderOptedInAccount(
  engineOn: boolean,
  warningScenario?: {
    readUsage: () => EngineAccountUsage | Response;
    providerAllowanceEnabled?: boolean;
  },
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  if (warningScenario) {
    client.setQueryData(
      ['feature-previews', 'default'],
      [{ id: 'hidden-warnings', enabled: false }],
    );
    client.setQueryData(
      ['notification-preferences', 'default'],
      defaultNotificationPreferences(),
    );
    client.setQueryData(['paired-devices', 'default'], []);
  }
  const requests: string[] = [];
  const reply = (data: unknown) =>
    new Response(JSON.stringify(data), {
      headers: { 'Content-Type': 'application/json' },
    });
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url) => {
      const u = new URL(String(url));
      requests.push(u.pathname + u.search);
      if (u.pathname === '/api/auth/authority')
        return reply({
          schemaVersion: 'station.authority-observation/v1',
          environmentId: 'test',
          principal: { kind: 'human', id: 'human:local:operator' },
          grant: { kind: 'operator' },
        });
      if (u.pathname.endsWith('/accounts'))
        return reply({
          success: true,
          data: {
            engine: 'codex',
            activeProfileRef: null,
            accounts: [
              {
                ref: null,
                label: 'Default account',
                authState: 'authenticated',
                login: 'device-code',
                providerAllowance: {
                  provider: 'OpenAI',
                  accountKey: 'b'.repeat(64),
                  notice: 'Station reads this from an undocumented endpoint.',
                  noticeRevision: '1',
                  enabled: warningScenario?.providerAllowanceEnabled ?? true,
                },
              },
              {
                ref: 'work',
                label: 'Work',
                authState: 'authenticated',
                login: 'device-code',
              },
            ],
          },
        });
      if (u.pathname.endsWith('/account-usage')) {
        const reading = warningScenario?.readUsage();
        if (reading instanceof Response) return reading;
        return reply({
          success: true,
          data: reading ?? {
            status: 'unknown',
            fetchedAt: '2026-10-01T12:00:00Z',
            reason: 'Station has no official reading for these limits.',
          },
        });
      }
      if (u.pathname.endsWith('/account-login'))
        return reply({ success: true, data: { login: null } });
      return new Response('{}', { status: 404 });
    },
  }));
  const account = (
    <AuthorityPersistenceContext.Provider
      value={{
        namespace: warningScenario ? 'warning-scenario-operator' : null,
        status: warningScenario ? 'verified' : 'unavailable',
        observation: null,
      }}
    >
      <EngineAccountOverview
        connectionId="codex"
        engine="codex"
        engineOn={engineOn}
      />
      {warningScenario && <NotificationDeliverySettings />}
    </AuthorityPersistenceContext.Provider>
  );
  const tree = (
    <QueryClientProvider client={client}>
      {warningScenario ? (
        <WarningPreviewFromQuery>{account}</WarningPreviewFromQuery>
      ) : (
        account
      )}
    </QueryClientProvider>
  );
  const mounted = render(tree);
  await screen.findByRole('heading', { name: 'Default account' });
  return {
    client,
    requests,
    remount: () => {
      mounted.unmount();
      render(tree);
    },
  };
}

const allowanceReads = (requests: string[]) =>
  requests.filter((path) => path.includes('account-usage'));

test('a hidden allowance warning survives the same fact and remount, then returns on change or Show again', async () => {
  const oldReading = {
    fetchedAt: '2026-12-01T08:00:00Z',
    status: 'ok' as const,
    windows: [{ id: 'weekly', label: 'Weekly limit', usedPercent: 73 }],
  };
  let reason = 'The provider is temporarily unavailable.';
  let checkedAt = Date.parse('2026-12-01T09:00:00Z');
  const page = await renderOptedInAccount(true, {
    readUsage: () => {
      checkedAt += 1000;
      return {
        status: 'unknown',
        fetchedAt: new Date(checkedAt).toISOString(),
        reason,
        history: {
          status: 'ok',
          retentionDays: 30,
          observations: [oldReading],
        },
      };
    },
  });
  const warning = /allowance couldn't be read\. Showing its last reading, from/;
  const hide = 'Hide until it changes';
  const showAgain =
    "Show again: Couldn't refresh the allowance for Codex · Default account";
  const refreshAllowance = () =>
    act(async () => {
      await page.client.refetchQueries({
        predicate: (query) => query.queryKey.includes('limits'),
      });
    });

  try {
    expect(await screen.findByText(warning)).toBeTruthy();
    expect(screen.queryByRole('button', { name: hide })).toBeNull();
    act(() => {
      page.client.setQueryData(
        ['feature-previews', 'default'],
        [{ id: 'hidden-warnings', enabled: true }],
      );
    });
    fireEvent.click(await screen.findByRole('button', { name: hide }));
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.getByText(/Last reading/)).toBeTruthy();
    expect(screen.getByText('27% left')).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Hidden warnings' }),
    ).toBeTruthy();

    page.remount();
    await screen.findByText('27% left');
    await refreshAllowance();
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.getByRole('button', { name: showAgain })).toBeTruthy();

    reason = 'The provider asked Station to slow down.';
    await refreshAllowance();
    expect(await screen.findByText(warning)).toBeTruthy();
    expect(screen.queryByRole('button', { name: showAgain })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: hide }));
    fireEvent.click(screen.getByRole('button', { name: showAgain }));
    expect(screen.getByText(warning)).toBeTruthy();
    expect(screen.getByText('All warnings are visible')).toBeTruthy();
    expect(
      screen
        .getByRole('heading', { name: 'Hidden warnings' })
        .contains(document.activeElement),
    ).toBe(true);
  } finally {
    cleanup();
    page.client.clear();
    window.localStorage.clear();
  }
});

test('a failed or empty refresh preserves a hidden exhausted allowance until a changed reading', async () => {
  let reading: 'exhausted' | 'failed' | 'empty' | 'changed' = 'exhausted';
  const page = await renderOptedInAccount(true, {
    readUsage: () => {
      if (reading === 'failed') return new Response('{}', { status: 503 });
      return {
        status: 'ok',
        fetchedAt: '2026-12-01T09:00:00Z',
        exhausted: reading !== 'empty',
        windows:
          reading === 'empty'
            ? []
            : [
                {
                  id: 'weekly',
                  label: 'Weekly limit',
                  usedPercent: 100,
                  limitReached: true,
                  resetsAt:
                    reading === 'changed'
                      ? '2026-12-09T09:00:00Z'
                      : '2026-12-08T09:00:00Z',
                },
              ],
      };
    },
  });
  const warning = /Allowance reached\. Wait/;
  const showAgain = {
    name: 'Show again: Allowance reached for Codex · Default account',
  };
  const refresh = (next: typeof reading) => {
    reading = next;
    return act(async () => {
      await page.client.refetchQueries({
        predicate: (query) => query.queryKey.includes('limits'),
      });
    });
  };

  try {
    await screen.findByText(warning);
    act(() => {
      page.client.setQueryData(
        ['feature-previews', 'default'],
        [{ id: 'hidden-warnings', enabled: true }],
      );
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Hide until it changes' }),
    );

    await refresh('failed');
    await screen.findByText(
      /allowance couldn't be read\. Showing its last reading, from/,
    );
    expect(screen.getByRole('button', showAgain)).toBeTruthy();
    await refresh('empty');
    await screen.findByText('Not visible to Station.');
    expect(screen.getByRole('button', showAgain)).toBeTruthy();
    await refresh('exhausted');
    await screen.findByRole('meter', { name: 'Weekly limit: 0% left' });
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.getByRole('button', showAgain)).toBeTruthy();
    await refresh('changed');
    await screen.findByText(warning);
    expect(screen.queryByRole('button', showAgain)).toBeNull();
  } finally {
    cleanup();
    page.client.clear();
    window.localStorage.clear();
  }
});

test('an account with private allowance off does not substitute unclassified history', async () => {
  const page = await renderOptedInAccount(true, {
    providerAllowanceEnabled: false,
    readUsage: () => ({
      status: 'unknown',
      fetchedAt: '2026-12-01T09:00:00Z',
      reason: 'The engine did not report its allowance.',
      history: {
        status: 'ok',
        retentionDays: 30,
        observations: [
          {
            fetchedAt: '2026-12-01T08:00:00Z',
            status: 'ok',
            windows: [{ id: 'weekly', label: 'Weekly limit', usedPercent: 73 }],
          },
        ],
      },
    }),
  });
  try {
    expect(await screen.findByText('Not visible to Station.')).toBeTruthy();
    expect(screen.queryByText('27% left')).toBeNull();
    expect(screen.queryByText(/Last reading/)).toBeNull();
  } finally {
    cleanup();
    page.client.clear();
  }
});

test('an off engine that opted into its provider allowance is not asked for it on mount, on a re-read or coming back', async () => {
  const page = await renderOptedInAccount(false);
  await screen.findByText('Station reads this once the engine is turned on.');
  await page.client.invalidateQueries();
  page.remount();
  await screen.findByRole('heading', { name: 'Default account' });
  await page.client.invalidateQueries();
  // The passive account list is still read; the allowance never is.
  await waitFor(() =>
    expect(page.requests.some((path) => path.includes('/accounts'))).toBe(true),
  );
  expect(allowanceReads(page.requests)).toEqual([]);
  expect(screen.queryByText(/^Not visible to Station/)).toBeNull();
  // An off engine shows no meters and no empty history.
  expect(document.querySelector('.account-windows')).toBeNull();
  expect(screen.queryByText('Allowance history')).toBeNull();
});

test('the same account on a turned-on engine is asked for its allowance on mount and on a re-read', async () => {
  const page = await renderOptedInAccount(true);
  await waitFor(() => expect(allowanceReads(page.requests)).toHaveLength(1));
  await page.client.invalidateQueries();
  await waitFor(() =>
    expect(allowanceReads(page.requests).length).toBeGreaterThan(1),
  );
});

/** A signed-out default account, and whether this device may sign engines in. */
async function renderSignedOutDefault(options: {
  engineLogin: boolean;
  terminalSignIn?: boolean;
  signInUnavailable?: 'own-folder' | 'connect-through' | 'connection-key';
  login?: 'device-code' | 'browser-code' | 'unavailable';
  /** What the accounts read says this caller may do; absent = an older server. */
  allowed?: boolean;
  /** What the status check read; absent = signed out. */
  authState?: 'unauthenticated' | 'unknown';
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const reply = (data: unknown) =>
    new Response(JSON.stringify(data), {
      headers: { 'Content-Type': 'application/json' },
    });
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/auth/authority')
        return reply({
          schemaVersion: 'station.authority-observation/v1',
          environmentId: 'test',
          principal: { kind: 'human', id: 'human:local:device' },
          grant: {
            kind: 'device',
            deviceId: 'device-1',
            // Reading accounts needs one of the two grants: without sign-in,
            // credential management is what lets the page show the account.
            grantedScopes: [
              'orchestration:read',
              options.engineLogin ? 'engine:login' : 'access:manage',
            ],
          },
        });
      if (path.endsWith('/accounts'))
        return reply({
          success: true,
          data: {
            engine: 'codex',
            activeProfileRef: null,
            ...(options.allowed === undefined
              ? {}
              : { allowed: { signIn: options.allowed } }),
            accounts: [
              {
                ref: null,
                label: 'Default account',
                authState: options.authState ?? 'unauthenticated',
                login: options.login ?? 'device-code',
                ...(options.terminalSignIn === undefined
                  ? {}
                  : { terminalSignIn: options.terminalSignIn }),
                ...(options.signInUnavailable
                  ? { signInUnavailable: options.signInUnavailable }
                  : {}),
              },
            ],
          },
        });
      if (path.endsWith('/account-login'))
        return reply({ success: true, data: { login: null } });
      // Allowance and activity are not what this test is about: they fail to load.
      return new Response('{}', { status: 404 });
    },
  }));
  render(
    <QueryClientProvider client={client}>
      <EngineAccountOverview connectionId="codex" engine="codex" />
    </QueryClientProvider>,
  );
  await screen.findByText(
    options.authState === 'unknown' ? 'Status unavailable' : 'Signed out',
  );
}

test('a signed-out default account offers Sign in to a device that may sign engines in', async () => {
  await renderSignedOutDefault({ engineLogin: true });

  const button = await screen.findByRole('button', { name: 'Sign in' });
  await waitFor(() =>
    expect((button as HTMLButtonElement).disabled).toBe(false),
  );
  expect(screen.queryByText('Add an account to sign in here.')).toBeNull();
});

test('without the sign-in grant every account, the default included, reads that sign-in is disabled for this device', async () => {
  await renderSignedOutDefault({ engineLogin: false });

  expect(
    await screen.findByText('Sign-in access is disabled for this device.'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  expect(screen.queryByText('Add an account to sign in here.')).toBeNull();
});

test('a connection that keeps its sign-in in a folder of its own says so rather than offering a login that cannot run', async () => {
  await renderSignedOutDefault({
    engineLogin: true,
    login: 'unavailable',
    terminalSignIn: false,
    signInUnavailable: 'own-folder',
  });

  // Named by the engine, with the way forward; the host is named only when known.
  expect(
    await screen.findByText(
      'Codex keeps this connection’s sign-in in a folder of its own, so Station can’t sign it in from here.',
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(
      'Sign in to Codex the way this connection was set up, then choose Refresh.',
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/keeps its sign-in/)).toBeNull();
  // The way forward is the sentence above, not a second line asking for a status check.
  expect(
    screen.queryByText(
      'Choose Refresh to check the account status before signing in.',
    ),
  ).toBeNull();
});

test.each([
  [
    'own-folder',
    [
      'Codex keeps this connection’s sign-in in a folder of its own, so Station can’t sign it in from here.',
      'Sign in to Codex the way this connection was set up, then choose Refresh.',
    ],
  ],
  [
    'connect-through',
    [
      'This connection takes Codex through a saved proxy, so its chats use the proxy’s key, not a Codex sign-in.',
      'Choose ChatGPT subscription under Runs through to sign in here instead.',
    ],
  ],
  [
    'connection-key',
    [
      'This connection’s custom settings give Codex a key of its own, so its chats don’t use a Codex sign-in.',
      'To sign in here instead, choose ChatGPT subscription under Runs through. That replaces the custom settings.',
    ],
  ],
] as const)(
  'a signed-out default account whose sign-in is unavailable because of %s says exactly why, and shows no Sign in that can never work',
  async (reason, lines) => {
    await renderSignedOutDefault({
      engineLogin: true,
      login: 'unavailable',
      terminalSignIn: false,
      signInUnavailable: reason,
    });

    for (const line of lines)
      expect(await screen.findByText(line)).toBeTruthy();
    // Neither promise is true for these chats: no dead button, no Refresh.
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    if (reason !== 'own-folder')
      expect(screen.queryByText(/choose Refresh/)).toBeNull();
    if (reason === 'own-folder')
      expect(screen.queryByText(/folder of its own/)).not.toBeNull();
    else expect(screen.queryByText(/folder of its own/)).toBeNull();
  },
);

test('Station’s app home reads terminalSignIn: false and is signed in from here: a signed-out default account shows an enabled Sign in and no "folder of its own" line', async () => {
  // The accounts read for a connection on Station's app home: the engine's bare
  // command misses the account, but Station signs it in, so there is no reason.
  await renderSignedOutDefault({
    engineLogin: true,
    login: 'browser-code',
    terminalSignIn: false,
  });

  const button = await screen.findByRole('button', { name: 'Sign in' });
  await waitFor(() =>
    expect((button as HTMLButtonElement).disabled).toBe(false),
  );
  expect(screen.queryByText(/folder of its own/)).toBeNull();
  expect(screen.queryByText(/choose Refresh/)).toBeNull();
});

test('Station’s app home whose status could not be read asks for a status check before signing in, with the Refresh that performs it', async () => {
  // The same accounts read as above, but the login state was unreadable: the
  // hint is for any connection that can sign in from here, app home included.
  // Its button is Refresh; Sign in waits for a status that says signed out.
  await renderSignedOutDefault({
    engineLogin: true,
    login: 'browser-code',
    terminalSignIn: false,
    authState: 'unknown',
  });

  expect(
    await screen.findByText(
      'Choose Refresh to check the account status before signing in.',
    ),
  ).toBeTruthy();
  const refresh = screen.getByRole('button', { name: 'Refresh' });
  await waitFor(() =>
    expect((refresh as HTMLButtonElement).disabled).toBe(false),
  );
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  expect(screen.queryByText(/folder of its own/)).toBeNull();
});

test('Station’s app home on an engine too old to sign in keeps its disabled Sign in and says to update the engine', async () => {
  await renderSignedOutDefault({
    engineLogin: true,
    login: 'unavailable',
    terminalSignIn: false,
  });

  expect(
    await screen.findByText('Update the engine to enable sign-in.'),
  ).toBeTruthy();
  expect(
    (screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(screen.queryByText(/folder of its own/)).toBeNull();
});

test('the accounts read decides who may sign in: the person at the host with no grant sees Sign in, an older server falls back to the grant', async () => {
  // The read says this caller may (the person at the host holds no engine:login).
  await renderSignedOutDefault({
    engineLogin: false,
    allowed: true,
  });
  const button = await screen.findByRole('button', { name: 'Sign in' });
  await waitFor(() =>
    expect((button as HTMLButtonElement).disabled).toBe(false),
  );
  expect(
    screen.queryByText('Sign-in access is disabled for this device.'),
  ).toBeNull();
});

test('a caller who may read accounts but whom the read says may not sign in is told so', async () => {
  await renderSignedOutDefault({ engineLogin: false, allowed: false });
  expect(
    await screen.findByText('Sign-in access is disabled for this device.'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});

test('a signed-in account on a device without sign-in access says nothing about sign-in access', async () => {
  await renderDefaultAccount({
    defaultAllowed: true,
    activeProfileRef: 'work',
    profiles: [
      { ref: 'work', signInAllowed: false, authState: 'authenticated' },
    ],
  });
  expect(await screen.findByRole('heading', { name: 'work' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  expect(
    screen.queryByText('Sign-in access is disabled for this device.'),
  ).toBeNull();
});

test('a signed-out account on a device without sign-in access still says so', async () => {
  await renderDefaultAccount({
    defaultAllowed: true,
    activeProfileRef: 'spare',
    profiles: [{ ref: 'spare', signInAllowed: false }],
  });
  expect(
    await screen.findByText('Sign-in access is disabled for this device.'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});

test('an engine too old to sign in with an unreadable status says only to update it, not also to choose Refresh', async () => {
  await renderSignedOutDefault({
    engineLogin: true,
    login: 'unavailable',
    terminalSignIn: false,
    authState: 'unknown',
  });
  expect(
    await screen.findByText('Update the engine to enable sign-in.'),
  ).toBeTruthy();
  expect(screen.queryByText(/Choose Refresh to check/)).toBeNull();
});

/** A default account signing in through the routes, recording what is asked of them. */
async function renderDefaultAccount(options: {
  /** A login already running on the account that this view did not start. */
  foreignLogin?: boolean;
  profiles?: Array<{
    ref: string;
    signInAllowed: boolean;
    authState?: 'authenticated' | 'unauthenticated';
  }>;
  defaultAllowed?: boolean;
  /** The account Station's chats use; the card shows it. Absent = the default. */
  activeProfileRef?: string;
  /** False for an engine that is turned off. */
  engineOn?: boolean;
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const calls: Array<{ method: string; path: string; body?: string }> = [];
  let login: Record<string, unknown> | null = options.foreignLogin
    ? {
        engine: 'claude',
        mechanism: 'browser-code',
        phase: 'awaiting-code',
        startedAt: '2026-11-30T00:00:00.000Z',
        expiresAt: '2026-11-30T00:15:00.000Z',
        verificationUri:
          'https://claude.com/cai/oauth/authorize?state=S&code_challenge=C',
      }
    : null;
  let owner: string | null = options.foreignLogin ? 'someone-else' : null;
  const reply = (data: unknown) =>
    new Response(JSON.stringify(data), {
      headers: { 'Content-Type': 'application/json' },
    });
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url, init) => {
      const u = new URL(String(url));
      const method = init?.method ?? 'GET';
      if (u.pathname === '/api/auth/authority')
        return reply({
          schemaVersion: 'station.authority-observation/v1',
          environmentId: 'test',
          principal: { kind: 'human', id: 'human:local:operator' },
          grant: { kind: 'operator' },
        });
      if (u.pathname.endsWith('/accounts'))
        return reply({
          success: true,
          data: {
            engine: 'claude',
            activeProfileRef: options.activeProfileRef ?? null,
            allowed: { signIn: options.defaultAllowed ?? true },
            accounts: [
              {
                ref: null,
                label: 'Default account',
                authState: 'unauthenticated',
                login: 'browser-code',
                terminalSignIn: true,
                signInAllowed: options.defaultAllowed ?? true,
              },
              ...(options.profiles ?? []).map((p) => ({
                ref: p.ref,
                label: p.ref,
                authState: p.authState ?? 'unauthenticated',
                login: 'browser-code',
                signInAllowed: p.signInAllowed,
              })),
            ],
          },
        });
      if (u.pathname.endsWith('/account-login')) {
        const body = typeof init?.body === 'string' ? init.body : undefined;
        calls.push({ method, path: u.pathname + u.search, body });
        const asked =
          u.searchParams.get('attemptId') ??
          body?.match(/"attemptId":"([^"]+)"/)?.[1] ??
          null;
        if (method === 'POST' && body?.includes('"code"')) {
          login = { ...login, phase: 'verifying' };
          return reply({ success: true, data: { login } });
        }
        if (method === 'POST') {
          login = {
            engine: 'claude',
            mechanism: 'browser-code',
            phase: 'awaiting-code',
            startedAt: '2026-11-30T00:00:00.000Z',
            expiresAt: '2026-11-30T00:15:00.000Z',
            verificationUri:
              'https://claude.com/cai/oauth/authorize?state=S&code_challenge=C',
          };
          owner = asked;
          return reply({
            success: true,
            data: { login, ...(asked ? { attempt: 'yours' } : {}) },
          });
        }
        if (method === 'DELETE') {
          if (asked && asked === owner)
            login = { ...login, phase: 'cancelled' };
          return reply({ success: true, data: { login } });
        }
        return reply({
          success: true,
          data: {
            login,
            ...(asked
              ? {
                  attempt: login
                    ? asked === owner
                      ? 'yours'
                      : 'other'
                    : 'none',
                }
              : {}),
          },
        });
      }
      return new Response('{}', { status: 404 });
    },
  }));
  render(
    <QueryClientProvider client={client}>
      <EngineAccountOverview
        connectionId="claude"
        engine="claude"
        engineOn={options.engineOn ?? true}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', {
    name: options.activeProfileRef ?? 'Default account',
  });
  return { calls };
}

/** The Sign in button, once the view has read the account's login. */
async function signInEnabled() {
  const button = await screen.findByRole('button', { name: 'Sign in' });
  await waitFor(() =>
    expect((button as HTMLButtonElement).disabled).toBe(false),
  );
}

const attemptOf = (call: { path: string; body?: string } | undefined) =>
  call?.path.match(/attemptId=([^&]+)/)?.[1] ??
  call?.body?.match(/"attemptId":"([^"]+)"/)?.[1];

test('the default account is signed in as one named attempt: start, code and cancel carry its id', async () => {
  const { calls } = await renderDefaultAccount({});
  await signInEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByLabelText('Code from Claude');
  const id = attemptOf(calls.find((c) => c.method === 'POST'));
  expect(id).toBeTruthy();

  fireEvent.change(screen.getByLabelText('Code from Claude'), {
    target: { value: 'AUTH#STATE' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
  await waitFor(() =>
    expect(calls.some((c) => c.body?.includes('AUTH#STATE'))).toBe(true),
  );
  expect(attemptOf(calls.find((c) => c.body?.includes('AUTH#STATE')))).toBe(id);
  // After the start every read is by that id, never by the namespace alone.
  const afterStart = calls.slice(
    calls.findIndex((c) => c.method === 'POST') + 1,
  );
  for (const read of afterStart.filter((c) => c.method === 'GET'))
    expect(attemptOf(read)).toBe(id);
});

test('Cancel stops the attempt this view started, by its id', async () => {
  const { calls } = await renderDefaultAccount({});
  await signInEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('button', { name: 'Cancel' });
  const id = attemptOf(calls.find((c) => c.method === 'POST'));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() =>
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true),
  );
  expect(attemptOf(calls.find((c) => c.method === 'DELETE'))).toBe(id);
});

test('a sign-in already running that this view did not start is shown as running, with no code field, link or cancel', async () => {
  const { calls } = await renderDefaultAccount({ foreignLogin: true });
  expect(
    await screen.findByText(/A sign-in is already running for Claude Code/),
  ).toBeTruthy();
  expect(screen.queryByLabelText('Code from Claude')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(
    screen.queryByRole('button', { name: /Open Claude sign-in/ }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  // And nothing was sent that could have stopped it.
  expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
});

test('an off engine whose account has a sign-in running reads and polls no sign-in status, and an engine that is on polls it', async () => {
  const off = await renderDefaultAccount({
    foreignLogin: true,
    engineOn: false,
  });
  // Longer than a poll: an off engine asks for none.
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  expect(off.calls.filter((call) => call.method === 'GET')).toEqual([]);
  cleanup();
  setClientCredentialResolver(undefined);

  const on = await renderDefaultAccount({ foreignLogin: true });
  await waitFor(() =>
    expect(
      on.calls.filter((call) => call.method === 'GET').length,
    ).toBeGreaterThan(1),
  );
}, 15_000);

test('Add account is not offered on an off engine: an off engine refuses sign-in', async () => {
  await renderDefaultAccount({ engineOn: false });
  expect(screen.queryByRole('button', { name: 'Add account' })).toBeNull();
  expect(screen.getByRole('link', { name: 'All accounts' })).toBeTruthy();
  cleanup();
  await renderDefaultAccount({ engineOn: true });
  expect(screen.getByRole('button', { name: 'Add account' })).toBeTruthy();
});

test('each account says its own permission: the default may be signed in while a saved profile is told it may not', async () => {
  await renderDefaultAccount({
    defaultAllowed: true,
    profiles: [{ ref: 'work', signInAllowed: false }],
  });
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
});
