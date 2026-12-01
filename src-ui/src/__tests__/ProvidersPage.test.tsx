/**
 * @vitest-environment jsdom
 *
 * The Providers list: two groups over mocked reads in the shapes the server
 * returns. Subscriptions are signed in through an engine, one bar per account
 * and never a total; keys and local models are kept by Station, with the fix
 * as the row's action.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

type Account = { ref: string | null; label: string; authState: string };
type Window = { id: string; label: string; usedPercent: number };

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
} = {
  models: [],
  modelsError: null,
  engines: [],
  enginesError: false,
  searchModelId: undefined,
  accounts: {},
  usage: {},
  recovery: {},
};
const refetchModels = vi.fn();
const refetchEngines = vi.fn();
const navigate = vi.fn();

vi.mock('@kontourai/station-sdk', () => ({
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
  useCredentialRecoveryQuery: (id: string | undefined) => ({
    data: id ? state.recovery[id] : undefined,
  }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: (id: string) => ({
    data: state.accounts[id]
      ? { engine: 'claude', accounts: state.accounts[id] }
      : undefined,
    isLoading: false,
    isError: !state.accounts[id],
  }),
  useEngineAccountUsageQuery: (
    id: string,
    ref: string | null,
    _scope: unknown,
    enabled: boolean,
  ) => {
    const data = enabled ? state.usage[`${id}:${ref}`] : undefined;
    return { data, isLoading: false, isError: enabled && data === undefined };
  },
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

function renderPage(
  props: Partial<React.ComponentProps<typeof ProvidersPage>> = {},
) {
  return render(
    <ProvidersPage
      detected={[]}
      addDisabled={false}
      onAddDetected={addDetected}
      onOpenProvider={openProvider}
      {...props}
    />,
  );
}

const group = (name: string) =>
  within(
    screen
      .getByRole('heading', { name: new RegExp(`^${name}`) })
      .closest('section') as HTMLElement,
  );

beforeEach(() => {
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

  test('says the engine owns the sign-in and lists the subscription with its engine', () => {
    signedInClaude();
    renderPage();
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

  test('draws one bar per account and never adds the accounts together', () => {
    signedInClaude();
    state.usage['claude:personal'] = ok([week(38)]);
    state.usage['claude:work'] = ok([week(9)]);
    renderPage();

    const bars = screen.getAllByRole('meter');
    // Two accounts, two bars, each holding its own account's share.
    expect(bars).toHaveLength(2);
    expect(bars.map((bar) => bar.getAttribute('value'))).toEqual(['62', '91']);
    expect(screen.getByText('62% left')).toBeTruthy();
    expect(screen.getByText('91% left')).toBeTruthy();
    // No total, in any form: not 153, not an average, not a combined bar.
    expect(screen.queryByText(/153|76|combined|total/i)).toBeNull();
  });

  test("an account's bar is its tightest window, whichever the provider lists first", () => {
    signedInClaude();
    state.usage['claude:personal'] = ok([
      week(20),
      { id: 'five-hour', label: '5-hour limit', usedPercent: 90 },
    ]);
    state.usage['claude:work'] = ok([week(9)]);
    renderPage();

    const [first] = screen.getAllByRole('meter');
    expect(first?.getAttribute('value')).toBe('10');
    expect(first?.getAttribute('aria-label')).toBe('5-hour limit: 10% left');
  });

  test('a signed-out account and an unreadable allowance show words, never a bar', () => {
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
    renderPage();

    expect(screen.queryAllByRole('meter')).toHaveLength(0);
    expect(screen.getByText('Signed out')).toBeTruthy();
    expect(
      screen.getByText(
        /Not visible to Station\. The provider did not answer\./,
      ),
    ).toBeTruthy();
  });

  test('an engine whose sign-in Station could not verify is not listed as a subscription', () => {
    state.engines = [engine('claude', 'Claude Code', { prerequisites: [] })];
    state.accounts.claude = [
      { ref: 'personal', label: 'Personal Max', authState: 'authenticated' },
    ];
    renderPage();

    expect(screen.queryByText('Claude subscription')).toBeNull();
    expect(screen.getByText('Nothing signed in yet')).toBeTruthy();
  });

  test('says which engine uses it, or that nothing does', () => {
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
    renderPage();

    const subscriptions = group('Subscriptions');
    expect(subscriptions.getByText('Claude Code')).toBeTruthy();
    expect(subscriptions.getByText('None while Codex is off')).toBeTruthy();
  });

  test('a subscription opens its engine page', () => {
    signedInClaude();
    renderPage();
    const link = screen.getByRole('link', { name: 'Claude subscription' });
    expect(link.getAttribute('href')).toBe('/customize/engines/claude');
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith('/customize/engines/claude');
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

  test('stays off when no record says it is on', () => {
    renderPage();
    expect(footer().textContent).toContain('if you turn that on');
    expect(
      screen.queryByText(/Station switches accounts when one runs out/),
    ).toBeNull();
  });

  test('stays off when the record says off', () => {
    state.recovery.claude = { policy: { automatic: false } };
    renderPage();
    expect(
      screen.queryByText(/Station switches accounts when one runs out/),
    ).toBeNull();
  });

  test('stays off for an engine whose record is silent, whatever another engine says', () => {
    state.engines = [engine('claude', 'Claude Code'), engine('codex', 'Codex')];
    state.accounts.codex = [
      { ref: null, label: 'Default', authState: 'authenticated' },
    ];
    state.recovery.codex = { policy: { automatic: true } };
    renderPage();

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
  test('says what each one is: one key, an address, or no key needed', () => {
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
    renderPage();

    const keys = group('Keys and local models');
    expect(keys.getByText('1 key')).toBeTruthy();
    expect(keys.getByText('localhost · 1 key')).toBeTruthy();
    expect(keys.getByText('This computer · no key needed')).toBeTruthy();
    expect(keys.getByText('3 models')).toBeTruthy();
    expect(keys.getByText('1 model')).toBeTruthy();
    // No account is invented under a key.
    expect(screen.queryAllByRole('meter')).toHaveLength(0);
  });

  test('tags Ollama as Local and a provider an engine connects through as Proxy', () => {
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
    renderPage();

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

  test('names the search model as using Knowledge', () => {
    state.models = [keyProvider({ id: 'embed', name: 'Embedder' })];
    state.searchModelId = 'embed';
    renderPage();
    expect(screen.getByText('Station · Knowledge')).toBeTruthy();
  });

  test('a provider that needs attention offers the fix as its action, not a way to go and look', () => {
    state.models = [
      keyProvider({ status: 'error', readinessEvidence: refused }),
      keyProvider({ id: 'ok', name: 'Fine' }),
    ];
    renderPage();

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

  test('the whole row opens the provider', () => {
    state.models = [keyProvider()];
    renderPage();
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

  test('a refused key reads Update key on the row; a keyless provider keeps Fix and test again', () => {
    state.models = [
      keyProvider({ status: 'error', readinessEvidence: refused }),
      keyProvider({ id: 'bare', name: 'Bare', ...keyless }),
    ];
    renderPage();
    expect(
      screen.getByRole('button', { name: 'Update key, Z.AI Coding Plan' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Fix and test again, Bare' }),
    ).toBeTruthy();
  });

  test('a failed check is red, a retry in progress is amber, ready is green', () => {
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
    renderPage();
    const pill = (name: string) =>
      (
        screen.getByRole('link', { name }).closest('.page-row') as HTMLElement
      ).querySelector('.status-pill')?.className;
    expect(pill('Z.AI Coding Plan')).toContain('status-pill--negative');
    expect(pill('Retrying')).toContain('status-pill--caution');
    expect(pill('Fine')).toContain('status-pill--positive');
  });

  test('a chevron shows on a row without a fix, and never beside a fix button', () => {
    state.models = [
      keyProvider({ status: 'error', readinessEvidence: refused }),
      keyProvider({ id: 'ok', name: 'Fine' }),
    ];
    renderPage();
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

  test('says which proxy an engine connects through, or that it is a proxy when Station cannot name it', () => {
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
    renderPage();
    expect(
      screen.getByText('None. Claude Code connects through CLIProxy.'),
    ).toBeTruthy();
    expect(
      screen.getByText('None. Codex connects through a proxy.'),
    ).toBeTruthy();
  });

  test('a viewer without permission is told so, not that Station cannot see the accounts', () => {
    state.engines = [engine('claude', 'Claude Code')];
    renderPage();
    expect(
      screen.getByText(
        "You can't see these accounts. That needs permission to manage sign-ins.",
      ),
    ).toBeTruthy();
  });

  test('group headings sit outside the panel that holds the rows', () => {
    state.models = [keyProvider()];
    renderPage();
    const heading = screen.getByRole('heading', {
      name: /^Keys and local models/,
    });
    const list = heading.parentElement?.querySelector('.page-group__list');
    expect(list).not.toBeNull();
    expect(list?.contains(heading)).toBe(false);
  });
});

describe('Providers: states', () => {
  test('nothing yet: each group says so and offers the way in', () => {
    renderPage();
    expect(screen.getByText('Nothing signed in yet')).toBeTruthy();
    expect(screen.getByText('Nothing added yet')).toBeTruthy();
    // The way in is the page header's Add provider; the empty group does not
    // draw it a second time.
    expect(screen.queryByRole('link', { name: 'Add a provider' })).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Open Engines' }).getAttribute('href'),
    ).toBe('/customize/engines');
  });

  test('loading shows rows in place, not an empty message', () => {
    state.models = undefined;
    state.engines = undefined;
    renderPage();
    expect(
      screen.getByRole('status', { name: 'Loading subscriptions' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('status', { name: 'Loading keys and local models' }),
    ).toBeTruthy();
    expect(screen.queryByText('Nothing added yet')).toBeNull();
  });

  test('a failed read says so with a retry, and is not read as empty', () => {
    state.models = undefined;
    state.modelsError = new Error('unavailable');
    state.engines = undefined;
    state.enginesError = true;
    renderPage();

    expect(screen.queryByText('Nothing added yet')).toBeNull();
    const retries = screen.getAllByRole('button', { name: 'Retry' });
    expect(retries).toHaveLength(2);
    for (const retry of retries) fireEvent.click(retry);
    expect(refetchModels).toHaveBeenCalledTimes(1);
    expect(refetchEngines).toHaveBeenCalledTimes(1);
  });

  test('a detected local server can be added in one step, but not while a save is running', () => {
    const detected = [
      {
        type: 'ollama',
        name: 'Local Ollama',
        label: 'Add Ollama',
        detail: 'A local Ollama server is reachable right now.',
      },
    ];
    const { unmount } = renderPage({ detected });
    fireEvent.click(screen.getByRole('button', { name: 'Add Ollama' }));
    expect(addDetected).toHaveBeenCalledWith(detected[0]);
    unmount();

    addDetected.mockReset();
    renderPage({ detected, addDisabled: true });
    const button = screen.getByRole('button', { name: 'Add Ollama' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(addDetected).not.toHaveBeenCalled();
  });
});
