/**
 * @vitest-environment jsdom
 *
 * The Providers list: two groups over mocked reads in the shapes the server
 * returns. Subscriptions are signed in through an engine, one bar per account
 * and never a total; keys and local models are kept by Station, with the fix
 * as the row's action.
 */

import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

type Account = { ref: string | null; label: string; authState: string };
type Window = {
  scope?: 'account';
  id: string;
  label: string;
  usedPercent: number;
};

const state: {
  models: unknown[] | undefined;
  modelsError: Error | null;
  engines: unknown[] | undefined;
  enginesError: boolean;
  searchModelId: string | undefined;
  accounts: Record<string, Account[]>;
  /** Usage by `<engine id>:<account ref>`; absent means the read failed. */
  usage: Record<string, unknown>;
  recovery: Record<string, unknown>;
  /** Reads that now fail: the HTTP status an account read answers, by engine. */
  accountsFail: Record<string, number>;
  usageFail: boolean;
  recoveryFail: boolean;
} = {
  models: [],
  modelsError: null,
  engines: [],
  enginesError: false,
  searchModelId: undefined,
  accounts: {},
  usage: {},
  recovery: {},
  accountsFail: {},
  usageFail: false,
  recoveryFail: false,
};

function refusal(status: number) {
  return Object.assign(new Error('refused'), { status });
}
const refetchModels = vi.fn();
const refetchEngines = vi.fn();
const navigate = vi.fn();

// The speech services section (graduated) imports SDK classes such as
// ListenerManager, so keep the real exports under these query stubs.
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => ({
    data: state.models,
    isLoading: state.models === undefined && !state.modelsError,
    error: state.modelsError,
    refetch: refetchModels,
  }),
  useEngineConnectionsQuery: () => ({
    data: state.engines,
    isLoading: state.engines === undefined && !state.enginesError,
    isError: state.enginesError,
    refetch: refetchEngines,
  }),
  useGlobalKnowledgeStatusQuery: () => ({
    data: state.searchModelId
      ? { embedding: { id: state.searchModelId } }
      : undefined,
  }),
  useCredentialRecoveryQuery: (id: string | undefined) =>
    useQuery({
      queryKey: ['recovery', id],
      queryFn: async () => {
        if (state.recoveryFail) throw refusal(403);
        return id ? (state.recovery[id] ?? null) : null;
      },
      enabled: Boolean(id),
      retry: false,
    }),
}));
const accountsOptions = (id: string) => ({
  queryKey: ['accounts', id],
  queryFn: async () => {
    const failure = state.accountsFail[id];
    if (failure) throw refusal(failure);
    const accounts = state.accounts[id];
    if (!accounts) throw refusal(403);
    return { engine: 'claude', accounts };
  },
  retry: false,
});
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  engineAccountsQueryOptions: (
    id: string,
    _scope: unknown,
    enabled: boolean,
  ) => ({
    ...accountsOptions(id),
    enabled,
  }),
  useEngineAccountsQuery: (id: string) => useQuery(accountsOptions(id)),
  useEngineAccountUsageQuery: (
    id: string,
    ref: string | null,
    _scope: unknown,
    enabled: boolean,
  ) =>
    useQuery({
      queryKey: ['usage', id, ref],
      queryFn: async () => {
        if (state.usageFail) throw refusal(403);
        return (
          state.usage[`${id}:${ref}`] ?? {
            status: 'unknown',
            fetchedAt: '',
            reason: 'No limit reported.',
          }
        );
      },
      enabled,
      retry: false,
    }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'test',
  }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
}));

import { ProvidersPage } from '../views/providers/ProvidersPage';

function engine(
  id: string,
  name: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    kind: 'agent',
    type: id,
    name,
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    config: {},
    prerequisites: [{ id: `${id}-auth`, name: 'Login', status: 'installed' }],
    setup: { state: 'ready', detected: true, configured: true },
    ...overrides,
  };
}

const ok = (windows: Window[]) => ({
  status: 'ok',
  fetchedAt: '2026-11-30T10:00:00.000Z',
  windows,
  exhausted: false,
});

const week = (usedPercent: number): Window => ({
  id: 'weekly',
  scope: 'account',
  label: 'Weekly limit',
  usedPercent,
});

function keyProvider(overrides: Record<string, unknown> = {}) {
  return {
    id: 'zai',
    kind: 'model',
    type: 'openai-compat',
    name: 'Z.AI Coding Plan',
    enabled: true,
    status: 'ready',
    capabilities: ['llm'],
    config: { baseUrl: 'https://api.z.ai/v1', apiKeyConfigured: true },
    prerequisites: [],
    readinessEvidence: {
      evidenceVersion: 1,
      level: 'catalog-ready',
      observedAt: '2026-11-30T10:00:00.000Z',
      freshness: 'fresh',
      summary: 'The provider listed its models.',
      smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
      check: { status: 'passed', checkedAt: '2026-11-30T10:00:00.000Z' },
    },
    ...overrides,
  };
}

const refused = {
  evidenceVersion: 1,
  level: 'prerequisite-ready',
  observedAt: '2026-11-30T10:00:00.000Z',
  freshness: 'fresh',
  summary: 'The provider refused the key.',
  smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
  check: { status: 'failed', checkedAt: '2026-11-30T10:00:00.000Z' },
};

const openProvider = vi.fn();
const addDetected = vi.fn();

let client: QueryClient;

async function renderPage(
  props: Partial<React.ComponentProps<typeof ProvidersPage>> = {},
) {
  const view = render(
    <QueryClientProvider client={client}>
      <ProvidersPage
        detected={[]}
        addDisabled={false}
        onAddDetected={addDetected}
        onOpenProvider={openProvider}
        {...props}
      />
    </QueryClientProvider>,
  );
  // The reads are queries now: let the first round of them answer.
  // Account allowances start only after the accounts answer, so settle in
  // rounds until nothing is fetching and nothing new started.
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
  }
  return view;
}

/** Every read runs again, as the SDK's own poll and a mutation's invalidation do. */
async function refreshReads() {
  await act(async () => {
    await client.refetchQueries();
  });
}

const group = (name: string) =>
  within(
    screen
      .getByRole('heading', { name: new RegExp(`^${name}`) })
      .closest('section') as HTMLElement,
  );

beforeEach(() => {
  client = new QueryClient();
  state.accountsFail = {};
  state.usageFail = false;
  state.recoveryFail = false;
  state.models = [];
  state.modelsError = null;
  state.engines = [];
  state.enginesError = false;
  state.searchModelId = undefined;
  state.accounts = {};
  state.usage = {};
  state.recovery = {};
  refetchModels.mockReset();
  refetchEngines.mockReset();
  navigate.mockReset();
  openProvider.mockReset();
  addDetected.mockReset();
});

describe('Providers: subscriptions', () => {
  function signedInClaude() {
    state.engines = [engine('claude', 'Claude Code')];
    state.accounts.claude = [
      { ref: 'personal', label: 'Personal Max', authState: 'authenticated' },
      { ref: 'work', label: 'Work', authState: 'authenticated' },
    ];
  }

  test('says the engine owns the sign-in and lists the subscription with its engine', async () => {
    signedInClaude();
    await renderPage();
    const subscriptions = group('Subscriptions');
    expect(
      subscriptions.getByText(/The engine owns the sign-in; Station reads/),
    ).toBeTruthy();
    expect(subscriptions.getByText('Claude subscription')).toBeTruthy();
    expect(
      subscriptions.getByText(/Signed in through Claude Code/),
    ).toBeTruthy();
    expect(subscriptions.getByText('Signed in')).toBeTruthy();
  });

  test('draws one bar per account and never adds the accounts together', async () => {
    signedInClaude();
    state.usage['claude:personal'] = ok([week(38)]);
    state.usage['claude:work'] = ok([week(9)]);
    await renderPage();

    const bars = screen.getAllByRole('meter');
    // Two accounts, two bars, each holding its own account's share.
    expect(bars).toHaveLength(2);
    expect(bars.map((bar) => bar.getAttribute('value'))).toEqual(['62', '91']);
    expect(screen.getByText('62% left')).toBeTruthy();
    expect(screen.getByText('91% left')).toBeTruthy();
    // No total, in any form: not 153, not an average, not a combined bar.
    expect(screen.queryByText(/153|76|combined|total/i)).toBeNull();
  });

  test("an account's bar is its tightest window, whichever the provider lists first", async () => {
    signedInClaude();
    state.usage['claude:personal'] = ok([
      week(20),
      {
        id: 'five-hour',
        scope: 'account',
        label: '5-hour limit',
        usedPercent: 90,
      },
      { id: 'seven_day_sonnet', label: 'Sonnet only', usedPercent: 100 },
    ]);
    state.usage['claude:work'] = ok([week(9)]);
    await renderPage();

    const [first] = screen.getAllByRole('meter');
    expect(first?.getAttribute('value')).toBe('10');
    expect(first?.getAttribute('aria-label')).toBe('5-hour limit: 10% left');
  });

  test('a signed-out account and an unreadable allowance show words, never a bar', async () => {
    signedInClaude();
    state.accounts.claude = [
      { ref: 'personal', label: 'Personal Max', authState: 'authenticated' },
      { ref: 'work', label: 'Work', authState: 'unauthenticated' },
    ];
    state.usage['claude:personal'] = {
      status: 'unknown',
      fetchedAt: '2026-11-30T10:00:00.000Z',
      reason: 'The provider did not answer.',
    };
    await renderPage();

    expect(screen.queryAllByRole('meter')).toHaveLength(0);
    expect(screen.getByText('Signed out')).toBeTruthy();
    expect(
      screen.getByText(
        /Not visible to Station\. The provider did not answer\./,
      ),
    ).toBeTruthy();
  });

  test('an engine whose sign-in Station could not verify is not listed as a subscription', async () => {
    state.engines = [engine('claude', 'Claude Code', { prerequisites: [] })];
    state.accounts.claude = [
      { ref: 'personal', label: 'Personal Max', authState: 'authenticated' },
    ];
    await renderPage();

    expect(screen.queryByText('Claude subscription')).toBeNull();
    expect(screen.getByText('Nothing signed in yet')).toBeTruthy();
  });

  test('says which engine uses it, or that nothing does', async () => {
    state.engines = [
      engine('claude', 'Claude Code'),
      engine('codex', 'Codex', { enabled: false }),
    ];
    state.accounts.claude = [
      { ref: null, label: 'Default', authState: 'authenticated' },
    ];
    state.accounts.codex = [
      { ref: null, label: 'Default', authState: 'authenticated' },
    ];
    await renderPage();

    const subscriptions = group('Subscriptions');
    expect(subscriptions.getByText('Claude Code')).toBeTruthy();
    expect(subscriptions.getByText('None while Codex is off')).toBeTruthy();
  });

  test('a subscription opens its own page', async () => {
    signedInClaude();
    await renderPage();
    const link = screen.getByRole('link', { name: 'Claude subscription' });
    expect(link.getAttribute('href')).toBe(
      '/customize/providers/signed-in/claude',
    );
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith(
      '/customize/providers/signed-in/claude',
    );
  });
});

describe('Providers: switching between accounts', () => {
  const footer = () => screen.getByText(/Station only switches accounts/);

  beforeEach(() => {
    state.engines = [engine('claude', 'Claude Code')];
    state.accounts.claude = [
      { ref: 'personal', label: 'Personal Max', authState: 'authenticated' },
    ];
  });

  test('stays off when no record says it is on', async () => {
    await renderPage();
    expect(footer().textContent).toContain('if you turn that on');
    expect(
      screen.queryByText(/Station switches accounts when one runs out/),
    ).toBeNull();
  });

  test('stays off when the record says off', async () => {
    state.recovery.claude = { policy: { automatic: false } };
    await renderPage();
    expect(
      screen.queryByText(/Station switches accounts when one runs out/),
    ).toBeNull();
  });

  test('stays off for an engine whose record is silent, whatever another engine says', async () => {
    state.engines = [engine('claude', 'Claude Code'), engine('codex', 'Codex')];
    state.accounts.codex = [
      { ref: null, label: 'Default', authState: 'authenticated' },
    ];
    state.recovery.codex = { policy: { automatic: true } };
    await renderPage();

    const claude = screen
      .getByRole('link', { name: 'Claude subscription' })
      .closest('.page-row') as HTMLElement;
    const codex = screen
      .getByRole('link', { name: 'ChatGPT subscription' })
      .closest('.page-row') as HTMLElement;
    expect(within(claude).queryByText(/switches accounts/)).toBeNull();
    expect(
      within(codex).getByText(/Station switches accounts when one runs out/),
    ).toBeTruthy();
  });
});

describe('Providers: keys and local models', () => {
  test('says what each one is: one key, an address, or no key needed', async () => {
    state.models = [
      keyProvider(),
      keyProvider({
        id: 'cliproxy',
        name: 'CLIProxy',
        config: {
          baseUrl: 'http://localhost:8317/v1',
          apiKeyConfigured: true,
          modelOptions: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
        },
      }),
      keyProvider({
        id: 'ollama',
        type: 'ollama',
        name: 'Ollama',
        config: {
          baseUrl: 'http://localhost:11434',
          modelOptions: [{ id: 'q' }],
        },
      }),
    ];
    await renderPage();

    const keys = group('Keys and local models');
    expect(keys.getByText('1 key')).toBeTruthy();
    expect(keys.getByText('localhost · 1 key')).toBeTruthy();
    expect(keys.getByText('This computer · no key needed')).toBeTruthy();
    expect(keys.getByText('3 models')).toBeTruthy();
    expect(keys.getByText('1 model')).toBeTruthy();
    // No account is invented under a key.
    expect(screen.queryAllByRole('meter')).toHaveLength(0);
  });

  test('two hubs on one computer are told apart by name and port', async () => {
    const hub = (id: string, name: string, port: number) =>
      keyProvider({
        id,
        name,
        config: {
          baseUrl: `http://localhost:${port}`,
          apiKeyConfigured: true,
          isProxy: true,
        },
      });
    state.models = [hub('a', 'Hub', 8317), hub('b', 'Hub 2', 4000)];
    await renderPage();

    const rowOf = (name: string) =>
      screen.getByRole('link', { name }).closest('.page-row') as HTMLElement;
    expect(rowOf('Hub').textContent).toContain('localhost:8317 · 1 key');
    expect(rowOf('Hub 2').textContent).toContain('localhost:4000 · 1 key');
    expect(rowOf('Hub 2').querySelector('.hub-icon svg')).toBeTruthy();
  });

  test('a provider added as a proxy is tagged Proxy before anything uses it', async () => {
    state.models = [
      keyProvider({
        id: 'new-proxy',
        name: 'LiteLLM',
        config: { baseUrl: 'http://localhost:4000/v1', isProxy: true },
      }),
      keyProvider({ id: 'plain', name: 'Plain key' }),
    ];
    await renderPage();

    const rowOf = (name: string) =>
      screen.getByRole('link', { name }).closest('.page-row') as HTMLElement;
    expect(within(rowOf('LiteLLM')).getByText('Proxy')).toBeTruthy();
    expect(within(rowOf('Plain key')).queryByText('Proxy')).toBeNull();
  });

  test('tags Ollama as Local and a provider an engine connects through as Proxy', async () => {
    state.engines = [
      engine('claude', 'Claude Code', {
        config: { proxyConnectionId: 'cliproxy' },
      }),
    ];
    state.accounts.claude = [];
    state.models = [
      keyProvider({ id: 'cliproxy', name: 'CLIProxy' }),
      keyProvider({ id: 'ollama', type: 'ollama', name: 'Ollama', config: {} }),
      keyProvider({ id: 'plain', name: 'Plain key' }),
    ];
    await renderPage();

    const rowOf = (name: string) =>
      screen.getByRole('link', { name }).closest('.page-row') as HTMLElement;
    expect(within(rowOf('CLIProxy')).getByText('Proxy')).toBeTruthy();
    expect(
      within(rowOf('CLIProxy')).getByText('Station · Claude Code'),
    ).toBeTruthy();
    expect(within(rowOf('Ollama')).getByText('Local')).toBeTruthy();
    expect(within(rowOf('Plain key')).queryByText('Proxy')).toBeNull();
    expect(within(rowOf('Plain key')).queryByText('Local')).toBeNull();
  });

  test('names the search model as using Knowledge', async () => {
    state.models = [keyProvider({ id: 'embed', name: 'Embedder' })];
    state.searchModelId = 'embed';
    await renderPage();
    expect(screen.getByText('Station · Knowledge')).toBeTruthy();
  });

  test('a provider that needs attention offers the fix as its action, not a way to go and look', async () => {
    state.models = [
      keyProvider({ status: 'error', readinessEvidence: refused }),
      keyProvider({ id: 'ok', name: 'Fine' }),
    ];
    await renderPage();

    const row = screen
      .getByRole('link', { name: 'Z.AI Coding Plan' })
      .closest('.page-row') as HTMLElement;
    expect(within(row).getByText('Check failed')).toBeTruthy();
    expect(within(row).getByText('Unknown until the key works')).toBeTruthy();
    fireEvent.click(
      within(row).getByRole('button', { name: 'Update key, Z.AI Coding Plan' }),
    );
    expect(openProvider).toHaveBeenCalledWith('zai');
    // A provider that works has no action on its row.
    const fine = screen
      .getByRole('link', { name: 'Fine' })
      .closest('.page-row') as HTMLElement;
    expect(within(fine).queryByRole('button')).toBeNull();
    expect(within(fine).getByText('Ready')).toBeTruthy();
  });

  test('the whole row opens the provider', async () => {
    state.models = [keyProvider()];
    await renderPage();
    const link = screen.getByRole('link', { name: 'Z.AI Coding Plan' });
    expect(link.getAttribute('href')).toBe('/customize/providers/zai');
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith('/customize/providers/zai');
  });
});

describe('Providers: the words a row uses', () => {
  const keyless = {
    config: { baseUrl: 'https://api.z.ai/v1' },
    status: 'error',
    readinessEvidence: refused,
  };

  test('a refused key reads Update key on the row; a keyless provider keeps Fix and test again', async () => {
    state.models = [
      keyProvider({ status: 'error', readinessEvidence: refused }),
      keyProvider({ id: 'bare', name: 'Bare', ...keyless }),
    ];
    await renderPage();
    expect(
      screen.getByRole('button', { name: 'Update key, Z.AI Coding Plan' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Fix and test again, Bare' }),
    ).toBeTruthy();
  });

  test('a failed check is red, a retry in progress is amber, ready is green', async () => {
    const retrying = {
      ...refused,
      check: {
        status: 'unreachable',
        retrying: true,
        checkedAt: refused.observedAt,
      },
    };
    state.models = [
      keyProvider({ status: 'error', readinessEvidence: refused }),
      keyProvider({
        id: 'retry',
        name: 'Retrying',
        readinessEvidence: retrying,
      }),
      keyProvider({ id: 'ok', name: 'Fine' }),
    ];
    await renderPage();
    const pill = (name: string) =>
      (
        screen.getByRole('link', { name }).closest('.page-row') as HTMLElement
      ).querySelector('.status-pill')?.className;
    expect(pill('Z.AI Coding Plan')).toContain('status-pill--negative');
    expect(pill('Retrying')).toContain('status-pill--caution');
    expect(pill('Fine')).toContain('status-pill--positive');
  });

  test('a chevron shows on a row without a fix, and never beside a fix button', async () => {
    state.models = [
      keyProvider({ status: 'error', readinessEvidence: refused }),
      keyProvider({ id: 'ok', name: 'Fine' }),
    ];
    await renderPage();
    const row = (name: string) =>
      screen.getByRole('link', { name }).closest('.page-row') as HTMLElement;
    expect(row('Fine').querySelector('.page-row__chevron')).not.toBeNull();
    expect(
      row('Fine')
        .querySelector('.page-row__chevron')
        ?.getAttribute('aria-hidden'),
    ).toBe('true');
    expect(
      row('Z.AI Coding Plan').querySelector('.page-row__chevron'),
    ).toBeNull();
  });

  test('says which proxy an engine connects through, or that it is a proxy when Station cannot name it', async () => {
    state.engines = [
      engine('claude', 'Claude Code', {
        config: { proxyConnectionId: 'cliproxy' },
      }),
      engine('codex', 'Codex', { config: { proxyConnectionId: 'gone' } }),
    ];
    state.accounts.claude = [
      { ref: null, label: 'Default', authState: 'authenticated' },
    ];
    state.accounts.codex = [
      { ref: null, label: 'Default', authState: 'authenticated' },
    ];
    state.models = [keyProvider({ id: 'cliproxy', name: 'CLIProxy' })];
    await renderPage();
    expect(
      screen.getByText('None. Claude Code connects through CLIProxy.'),
    ).toBeTruthy();
    expect(
      screen.getByText('None. Codex connects through a proxy.'),
    ).toBeTruthy();
  });

  test('a viewer without permission is told so, not that Station cannot see the accounts', async () => {
    state.engines = [engine('claude', 'Claude Code')];
    await renderPage();
    expect(
      screen.getByText(
        "You can't see these accounts. That needs permission to manage sign-ins.",
      ),
    ).toBeTruthy();
  });

  test('group headings sit outside the panel that holds the rows', async () => {
    state.models = [keyProvider()];
    await renderPage();
    const heading = screen.getByRole('heading', {
      name: /^Keys and local models/,
    });
    const list = heading.parentElement?.querySelector('.page-group__list');
    expect(list).not.toBeNull();
    expect(list?.contains(heading)).toBe(false);
  });
});

describe('Providers: a proxy key is not a sign-in (review finding 1)', () => {
  /** A Codex whose single auth cell reads "Proxy key", routed through CLIProxy. */
  const proxied = () =>
    engine('codex', 'Codex', {
      config: { proxyConnectionId: 'cliproxy' },
      prerequisites: [
        { id: 'codex-auth', name: 'Proxy key', status: 'installed' },
      ],
    });

  test('an engine that only routes through a saved proxy key is not listed as a subscription', async () => {
    state.engines = [proxied()];
    state.accounts.codex = [
      { ref: null, label: 'Default account', authState: 'unauthenticated' },
    ];
    state.models = [keyProvider({ id: 'cliproxy', name: 'CLIProxy' })];
    await renderPage();

    expect(screen.queryByText('ChatGPT subscription')).toBeNull();
    expect(screen.getByText('Nothing signed in yet')).toBeTruthy();
    // The proxy itself is still a provider, tagged and named as the route.
    const row = screen
      .getByRole('link', { name: 'CLIProxy' })
      .closest('.page-row') as HTMLElement;
    expect(within(row).getByText('Proxy')).toBeTruthy();
    expect(within(row).getByText('Station · Codex')).toBeTruthy();
  });

  test('a proxied engine with a verified native account is a subscription, and names its proxy', async () => {
    state.engines = [proxied()];
    state.accounts.codex = [
      { ref: null, label: 'Default account', authState: 'authenticated' },
    ];
    state.models = [keyProvider({ id: 'cliproxy', name: 'CLIProxy' })];
    await renderPage();

    expect(screen.getByText('ChatGPT subscription')).toBeTruthy();
    expect(
      screen.getByText('None. Codex connects through CLIProxy.'),
    ).toBeTruthy();
  });

  test('an account outage behind a proxy reads Accounts could not be loaded with a Retry, not Nothing signed in yet (round 3, item 1)', async () => {
    state.engines = [proxied()];
    state.accountsFail.codex = 500;
    state.models = [keyProvider({ id: 'cliproxy', name: 'CLIProxy' })];
    await renderPage();

    expect(screen.getByText('Accounts could not be loaded.')).toBeTruthy();
    expect(
      screen.getByText('Station could not ask Codex who is signed in.'),
    ).toBeTruthy();
    // The outage notice is the shared error state, an alert a person cannot
    // miss, with its Retry; it is not a quiet paragraph.
    const notice = screen
      .getByText('Accounts could not be loaded.')
      .closest('[role="alert"]');
    expect(notice).toBeTruthy();
    expect(
      within(notice as HTMLElement).getByRole('button', { name: 'Retry' }),
    ).toBeTruthy();
    expect(screen.queryByText('Nothing signed in yet')).toBeNull();
    // The engine stays out until its accounts are known.
    expect(screen.queryByText('ChatGPT subscription')).toBeNull();

    // Retry asks again; once the accounts answer, the subscription is listed.
    delete state.accountsFail.codex;
    state.accounts.codex = [
      { ref: null, label: 'Default account', authState: 'authenticated' },
    ];
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.getByText('ChatGPT subscription')).toBeTruthy(),
    );
    expect(screen.queryByText('Accounts could not be loaded.')).toBeNull();
  });

  describe('the outage notice names the engines whose read failed', () => {
    const proxiedEngine = (id: string, name: string) =>
      engine(id, name, { config: { proxyConnectionId: 'cliproxy' } });

    test('two engines read "A and B"', async () => {
      state.engines = [
        proxiedEngine('claude', 'Claude Code'),
        proxiedEngine('codex', 'Codex'),
      ];
      state.accountsFail.claude = 500;
      state.accountsFail.codex = 503;
      await renderPage();
      expect(
        screen.getByText(
          'Station could not ask Claude Code and Codex who is signed in.',
        ),
      ).toBeTruthy();
    });

    test('three engines read "A, B and C"', async () => {
      state.engines = [
        proxiedEngine('claude', 'Claude Code'),
        proxiedEngine('codex', 'Codex'),
        proxiedEngine('muse', 'Muse Code'),
      ];
      state.accountsFail = { claude: 500, codex: 500, muse: 500 };
      await renderPage();
      expect(
        screen.getByText(
          'Station could not ask Claude Code, Codex and Muse Code who is signed in.',
        ),
      ).toBeTruthy();
    });

    test('an engine whose read answered is not named', async () => {
      state.engines = [
        proxiedEngine('claude', 'Claude Code'),
        proxiedEngine('codex', 'Codex'),
      ];
      state.accounts.claude = [
        { ref: null, label: 'Default account', authState: 'unauthenticated' },
      ];
      state.accountsFail.codex = 500;
      await renderPage();
      expect(
        screen.getByText('Station could not ask Codex who is signed in.'),
      ).toBeTruthy();
      expect(screen.queryByText(/Claude Code/)).toBeNull();
    });
  });

  test('an outage beside a verified subscription keeps that row and adds the notice', async () => {
    state.engines = [engine('claude', 'Claude Code'), proxied()];
    state.accounts.claude = [
      { ref: null, label: 'Default account', authState: 'authenticated' },
    ];
    state.usage['claude:null'] = ok([week(38)]);
    state.accountsFail.codex = 500;
    await renderPage();

    expect(screen.getByText('Claude subscription')).toBeTruthy();
    expect(screen.getByText('Accounts could not be loaded.')).toBeTruthy();
    expect(screen.queryByText('ChatGPT subscription')).toBeNull();
  });

  test('a refusal still reads Nothing signed in yet, with no notice (the 401 and 403 behaviour is unchanged)', async () => {
    state.engines = [proxied()];
    state.accountsFail.codex = 403;
    await renderPage();
    expect(screen.getByText('Nothing signed in yet')).toBeTruthy();
    expect(screen.queryByText('Accounts could not be loaded.')).toBeNull();
  });

  test('a proxied engine whose accounts this person may not read is not listed', async () => {
    state.engines = [proxied()];
    state.accountsFail.codex = 403;
    await renderPage();
    expect(screen.queryByText('ChatGPT subscription')).toBeNull();
  });
});

describe('Providers: a failed refresh shows the words, not the old data (review finding 2)', () => {
  test('a refused allowance refresh removes the earlier bars', async () => {
    state.engines = [engine('claude', 'Claude Code')];
    state.accounts.claude = [
      { ref: 'personal', label: 'Personal Max', authState: 'authenticated' },
      { ref: 'work', label: 'Work', authState: 'authenticated' },
    ];
    state.usage['claude:personal'] = ok([week(38)]);
    state.usage['claude:work'] = ok([week(9)]);
    await renderPage();
    expect(screen.getAllByRole('meter')).toHaveLength(2);

    state.usageFail = true;
    await refreshReads();
    await waitFor(() => expect(screen.queryAllByRole('meter')).toHaveLength(0));
    expect(screen.getAllByText('Limits could not be loaded.')).toHaveLength(2);
    expect(screen.queryByText('62% left')).toBeNull();
  });

  test('a refused recovery refresh turns the earlier "switches accounts" state off', async () => {
    state.engines = [engine('claude', 'Claude Code')];
    state.accounts.claude = [
      { ref: 'personal', label: 'Personal Max', authState: 'authenticated' },
    ];
    state.recovery.claude = { policy: { automatic: true } };
    await renderPage();
    expect(
      screen.getByText(/Station switches accounts when one runs out/),
    ).toBeTruthy();

    state.recoveryFail = true;
    await refreshReads();
    await waitFor(() =>
      expect(
        screen.queryByText(/Station switches accounts when one runs out/),
      ).toBeNull(),
    );
  });

  test('a failed accounts refresh replaces the earlier account lines with words', async () => {
    state.engines = [engine('claude', 'Claude Code')];
    state.accounts.claude = [
      { ref: 'personal', label: 'Personal Max', authState: 'authenticated' },
    ];
    state.usage['claude:personal'] = ok([week(38)]);
    await renderPage();
    expect(screen.getAllByRole('meter')).toHaveLength(1);

    state.accountsFail.claude = 500;
    await refreshReads();
    await waitFor(() => expect(screen.queryAllByRole('meter')).toHaveLength(0));
    expect(screen.getByText('Accounts could not be loaded.')).toBeTruthy();
    // The line inside a row is muted: it is not the full-ink facts line.
    expect(
      screen
        .getByText('Accounts could not be loaded.')
        .closest('.page-row__facts'),
    ).toBeNull();
  });
});

describe('Providers: account states (review finding 8)', () => {
  test('an account whose sign-in could not be checked reads Status unavailable, never Signed out', async () => {
    state.engines = [engine('claude', 'Claude Code')];
    state.accounts.claude = [
      { ref: 'personal', label: 'Personal Max', authState: 'unknown' },
    ];
    await renderPage();
    expect(screen.getByText('Status unavailable')).toBeTruthy();
    expect(screen.queryByText('Signed out')).toBeNull();
    expect(screen.queryAllByRole('meter')).toHaveLength(0);
  });

  test('a refused account read says permission; a service failure says the accounts could not be loaded', async () => {
    state.engines = [engine('claude', 'Claude Code')];
    state.accountsFail.claude = 403;
    const { unmount } = await renderPage();
    expect(
      screen.getByText(
        "You can't see these accounts. That needs permission to manage sign-ins.",
      ),
    ).toBeTruthy();
    unmount();

    client.clear();
    state.accountsFail.claude = 500;
    await renderPage();
    expect(screen.getByText('Accounts could not be loaded.')).toBeTruthy();
    expect(screen.queryByText(/permission/)).toBeNull();
  });
});

describe('Providers: the fix names the key only when the check uses it (review finding 5)', () => {
  const failedBedrock = (config: Record<string, unknown>) =>
    keyProvider({
      id: 'bedrock',
      type: 'bedrock',
      name: 'Bedrock',
      status: 'error',
      config,
      readinessEvidence: refused,
    });

  test('Bedrock on AWS credentials with a key left in its record says Fix and test again', async () => {
    state.models = [
      failedBedrock({ apiKeyConfigured: true }),
      failedBedrock({ apiKeyConfigured: true, authMode: 'profile' }),
    ].map((provider, index) => ({
      ...provider,
      id: `bedrock-${index}`,
      name: `Bedrock ${index}`,
    }));
    await renderPage();
    expect(
      screen.getAllByRole('button', { name: /^Fix and test again, Bedrock/ }),
    ).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Update key/ })).toBeNull();
    expect(screen.getAllByText('AWS credentials')).toHaveLength(2);
    expect(screen.queryByText('Unknown until the key works')).toBeNull();
  });

  test('Bedrock in API-key mode with a saved key still says Update key', async () => {
    state.models = [
      failedBedrock({ apiKeyConfigured: true, authMode: 'api-key' }),
    ];
    await renderPage();
    expect(
      screen.getByRole('button', { name: 'Update key, Bedrock' }),
    ).toBeTruthy();
    expect(screen.getByText('1 key')).toBeTruthy();
  });
});

describe('Providers: states', () => {
  test('nothing yet: each group says so and offers the way in', async () => {
    await renderPage();
    expect(screen.getByText('Nothing signed in yet')).toBeTruthy();
    expect(screen.getByText('Nothing added yet')).toBeTruthy();
    // The way in is the page header's Add provider; the empty group does not
    // draw it a second time.
    expect(screen.queryByRole('link', { name: 'Add a provider' })).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Open Engines' }).getAttribute('href'),
    ).toBe('/customize/engines');
  });

  test('loading shows rows in place, not an empty message', async () => {
    state.models = undefined;
    state.engines = undefined;
    await renderPage();
    expect(
      screen.getByRole('status', { name: 'Loading subscriptions' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('status', { name: 'Loading keys and local models' }),
    ).toBeTruthy();
    expect(screen.queryByText('Nothing added yet')).toBeNull();
  });

  test('a failed read says so with a retry, and is not read as empty', async () => {
    state.models = undefined;
    state.modelsError = new Error('unavailable');
    state.engines = undefined;
    state.enginesError = true;
    await renderPage();

    expect(screen.queryByText('Nothing added yet')).toBeNull();
    const retries = screen.getAllByRole('button', { name: 'Retry' });
    expect(retries).toHaveLength(2);
    for (const retry of retries) fireEvent.click(retry);
    expect(refetchModels).toHaveBeenCalledTimes(1);
    expect(refetchEngines).toHaveBeenCalledTimes(1);
  });

  test('a detected local server can be added in one step, but not while a save is running', async () => {
    const detected = [
      {
        type: 'ollama',
        name: 'Local Ollama',
        label: 'Add Ollama',
        detail: 'A local Ollama server is reachable right now.',
      },
    ];
    const { unmount } = await renderPage({ detected });
    fireEvent.click(screen.getByRole('button', { name: 'Add Ollama' }));
    expect(addDetected).toHaveBeenCalledWith(detected[0]);
    unmount();

    addDetected.mockReset();
    await renderPage({ detected, addDisabled: true });
    const button = screen.getByRole('button', { name: 'Add Ollama' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(addDetected).not.toHaveBeenCalled();
  });
});
