/**
 * @vitest-environment jsdom
 *
 * The Customize page's left list: its groups, items, counts and attention
 * dots, rendered from the real registry and the one attention derivation
 * (`useConnectionSectionSignals`) over mocked reads in the shapes the
 * server returns.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state: {
  connections: unknown[];
  engines: unknown[];
  tools: unknown[] | undefined;
  knowledge: unknown;
  savedStations: unknown[];
  ssh: unknown[];
  /** The Engines read's first fetch is still in flight. */
  enginesLoading: boolean;
  /** Live ACP bridge connections and registry entries (managed policy). */
  acpConnections: unknown[];
  acpRegistry: unknown[];
  policy: unknown;
  agents: unknown[] | undefined;
  skills: unknown[] | undefined;
  /** The Engines read failed and has nothing to show. */
  enginesFailed: boolean;
  /** A refresh of an answered read failed: the data stays, the read is in error. */
  enginesRefreshFailed: boolean;
  modelsRefreshFailed: boolean;
  /** Each engine's accounts, and the engines whose account read is refused. */
  accounts: Record<string, Array<{ authState: string }>>;
  accountsRefused: string[];
  /** Engines whose account read fails with a server error, and how many did. */
  accountsFailed: string[];
  accountReadsFailed: number;
} = {
  accountsFailed: [],
  accountReadsFailed: 0,
  enginesRefreshFailed: false,
  modelsRefreshFailed: false,
  accounts: {},
  accountsRefused: [],
  enginesFailed: false,
  agents: undefined,
  skills: undefined,
  enginesLoading: false,
  acpConnections: [],
  acpRegistry: [],
  policy: undefined,
  connections: [],
  engines: [],
  tools: [],
  knowledge: undefined,
  savedStations: [],
  ssh: [],
};
const navigate = vi.fn();

/** An engine row in the shape `/api/connections/agents` returns. */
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
    prerequisites: [],
    setup: { state: 'ready', detected: true, configured: true },
    ...overrides,
  };
}

vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: () => ({ data: state.agents }),
  useSkillsQuery: () => ({ data: state.skills }),
  useConnectionsQuery: () => ({ data: state.connections }),
  useModelConnectionsQuery: () => ({
    data: state.connections,
    isError: state.modelsRefreshFailed,
  }),
  useEngineConnectionsQuery: () =>
    state.enginesLoading
      ? { data: undefined, isLoading: true, isPending: true }
      : state.enginesFailed
        ? { data: undefined, isError: true, error: new Error('refused') }
        : {
            data: state.engines,
            isLoading: false,
            isPending: false,
            isError: state.enginesRefreshFailed,
          },
  // `undefined` stands for a read that has not answered.
  useIntegrationsQuery: () => ({ data: state.tools }),
  useGlobalKnowledgeStatusQuery: () => ({ data: state.knowledge }),
  useSshEnvironmentsQuery: () => ({ data: state.ssh }),
  sshEnvironmentsToKnownEnvironments: () => [],
  useACPConnectionsQuery: () => ({ data: state.acpConnections }),
  useACPConnectionRegistryQuery: () => ({ data: state.acpRegistry }),
  useACPConnectionProbeStatusesQuery: () => ({ data: [] }),
  useACPPublicRegistrySourceQuery: () => ({ data: undefined }),
  useUnregisteredACPConnectionsQuery: () => ({ data: [] }),
  recheckACPConnectionRegistry: vi.fn(),
  refreshACPPublicRegistrySource: vi.fn(),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'test',
  }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  engineAccountsQueryOptions: (
    id: string,
    _scope: unknown,
    enabled: boolean,
  ) => ({
    queryKey: ['accounts', id],
    queryFn: async () => {
      if (state.accountsRefused.includes(id))
        throw Object.assign(new Error('refused'), { status: 403 });
      if (state.accountsFailed.includes(id)) {
        state.accountReadsFailed += 1;
        throw Object.assign(new Error('unavailable'), { status: 500 });
      }
      return { engine: id, accounts: state.accounts[id] ?? [] };
    },
    enabled,
    retry: false,
  }),
}));
vi.mock('../contexts/ManagedPolicyContext', () => ({
  useManagedPolicySummary: () => state.policy,
}));
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({ connections: state.savedStations }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set<string>(),
}));

import { CustomizeNav } from '../views/customize/CustomizeNav';

/** The items whose link carries the "needs attention" mark. */
function attentionItems(): string[] {
  return screen
    .getAllByRole('link')
    .filter((link) => link.textContent?.includes('needs attention'))
    .map((link) => link.querySelector('.customize-item__label')!.textContent!);
}

let client: QueryClient;

function renderNav(activeId: string | null = null) {
  return render(
    <QueryClientProvider client={client}>
      <CustomizeNav activeId={activeId} />
    </QueryClientProvider>,
  );
}

const providersCount = () =>
  screen
    .getByRole('link', { name: /^Providers/ })
    .querySelector('.customize-item__count')?.textContent ?? null;

describe('the Customize list', () => {
  beforeEach(() => {
    client = new QueryClient();
    state.enginesRefreshFailed = false;
    state.modelsRefreshFailed = false;
    state.accounts = {};
    state.accountsRefused = [];
    state.accountsFailed = [];
    state.accountReadsFailed = 0;
    state.connections = [];
    state.engines = [];
    state.tools = [];
    state.knowledge = undefined;
    state.savedStations = [];
    state.ssh = [];
    state.enginesLoading = false;
    state.acpConnections = [];
    state.acpRegistry = [];
    state.policy = undefined;
    state.agents = undefined;
    state.skills = undefined;
    state.enginesFailed = false;
    navigate.mockReset();
  });

  test('lists Overview, then the three groups with their six items in order', () => {
    renderNav();
    const nav = screen.getByRole('navigation', { name: 'Customize' });
    expect(
      within(nav)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toEqual(['Your agents', 'What they run on', 'What they can reach']);
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => [
          link.querySelector('.customize-item__label')?.textContent,
          link.getAttribute('href'),
        ]),
    ).toEqual([
      ['Overview', '/customize'],
      ['Agents', '/agents'],
      ['Skills', '/guidance?tab=skills'],
      ['Engines', '/customize/engines'],
      ['Providers', '/customize/providers'],
      ['Tools', '/customize/tools'],
      ['Knowledge', '/customize/knowledge'],
    ]);
    // Plugins, Appearance, Developer and Settings left the list.
    for (const gone of ['Plugins', 'Appearance', 'Developer', 'Settings']) {
      expect(within(nav).queryByText(gone)).toBeNull();
    }
  });

  test('marks the current item and navigates in place on a plain click', () => {
    renderNav('engines');
    const engines = screen.getByRole('link', { name: /^Engines/ });
    expect(engines.getAttribute('aria-current')).toBe('page');
    expect(
      screen
        .getByRole('link', { name: /^Overview/ })
        .getAttribute('aria-current'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: /^Tools/ }));
    expect(navigate).toHaveBeenCalledWith('/customize/tools');
    navigate.mockReset();
    // A modified click is the browser's: open in a new tab, not in place.
    fireEvent.click(screen.getByRole('link', { name: /^Tools/ }), {
      metaKey: true,
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  test('counts what each item holds, and shows no number before it loads', () => {
    renderNav();
    const count = (name: string) =>
      screen
        .getByRole('link', { name: new RegExp(`^${name}`) })
        .querySelector('.customize-item__count')?.textContent ?? null;
    expect(count('Agents')).toBeNull();
    expect(count('Skills')).toBeNull();
  });

  test('a read that is pending or failed shows no number, never 0', () => {
    const count = (name: string) =>
      screen
        .getByRole('link', { name: new RegExp(`^${name}`) })
        .querySelector('.customize-item__count')?.textContent ?? null;
    state.enginesLoading = true;
    state.tools = undefined;
    const { unmount } = renderNav();
    expect(count('Engines')).toBeNull();
    expect(count('Tools')).toBeNull();
    unmount();
    state.enginesLoading = false;
    state.enginesFailed = true;
    renderNav();
    expect(count('Engines')).toBeNull();
  });

  test('counts agents, skills, engines, providers and tools; never knowledge', () => {
    state.agents = [{ slug: 'a' }, { slug: 'b' }];
    state.skills = [{ name: 's' }];
    state.engines = [
      engine('codex', 'Codex', {
        prerequisites: [
          { id: 'codex-auth', name: 'Codex login', status: 'installed' },
        ],
      }),
      engine('claude', 'Claude'),
    ];
    state.connections = [
      {
        id: 'ollama-1',
        kind: 'model',
        type: 'ollama',
        name: 'Ollama',
        enabled: true,
        status: 'ready',
        capabilities: ['llm'],
        config: {},
        prerequisites: [],
      },
    ];
    state.tools = [{ id: 'station-docs', connected: false }];
    state.knowledge = {
      vectorDb: { id: 'lancedb-builtin', name: 'Station built-in' },
      embedding: { id: 'embed', name: 'Embed' },
      stats: { totalDocuments: 0, totalChunks: 0, projectCount: 0 },
    };
    renderNav();
    const count = (name: string) =>
      screen
        .getByRole('link', { name: new RegExp(`^${name}`) })
        .querySelector('.customize-item__count')?.textContent ?? null;
    expect(count('Agents')).toBe('2');
    expect(count('Skills')).toBe('1');
    expect(count('Engines')).toBe('2');
    // One subscription (Codex, signed in through its own check) and one key or
    // local model: the two groups the Providers page lists. The engine with no
    // verified sign-in is not a subscription.
    expect(count('Providers')).toBe('2');
    expect(count('Tools')).toBe('1');
    expect(count('Knowledge')).toBeNull();
    // A list row's own count is a plain faint numeral, not a pill.
    expect(
      screen
        .getByRole('link', { name: /^Agents/ })
        .querySelector('.customize-item__count')?.className,
    ).toBe('count-pill count-pill--quiet customize-item__count');
  });

  describe('the Providers count (review findings 1 and 4)', () => {
    const verified = (id: string, name: string, overrides = {}) =>
      engine(id, name, {
        prerequisites: [
          { id: `${id}-auth`, name: 'Login', status: 'installed' },
        ],
        ...overrides,
      });
    const keyModel = {
      id: 'cliproxy',
      kind: 'model',
      type: 'openai-compat',
      name: 'CLIProxy',
      enabled: true,
      status: 'ready',
      capabilities: ['llm'],
      config: {},
      prerequisites: [],
    };

    test('an engine that only routes through a proxy key is not counted as a subscription', async () => {
      state.engines = [
        verified('codex', 'Codex', {
          config: { proxyConnectionId: 'cliproxy' },
          prerequisites: [
            { id: 'codex-auth', name: 'Proxy key', status: 'installed' },
          ],
        }),
      ];
      state.accounts.codex = [{ authState: 'unauthenticated' }];
      state.connections = [keyModel];
      renderNav();
      await waitFor(() => expect(providersCount()).toBe('1'));
    });

    test('a proxied engine with a signed-in account is counted, once', async () => {
      state.engines = [
        verified('codex', 'Codex', {
          config: { proxyConnectionId: 'cliproxy' },
        }),
      ];
      state.accounts.codex = [{ authState: 'authenticated' }];
      state.connections = [keyModel];
      renderNav();
      await waitFor(() => expect(providersCount()).toBe('2'));
    });

    test("the count is hidden while a proxied engine's accounts are unavailable (round 3, item 1)", async () => {
      state.engines = [
        verified('codex', 'Codex', {
          config: { proxyConnectionId: 'cliproxy' },
        }),
      ];
      state.accountsFailed = ['codex'];
      state.connections = [keyModel];
      renderNav();
      // Wait for the read to fail, then check the number never appears.
      await waitFor(() => expect(state.accountReadsFailed).toBeGreaterThan(0));
      expect(providersCount()).toBeNull();
    });

    test('a proxied engine whose accounts this person cannot read is not counted', async () => {
      state.engines = [
        verified('codex', 'Codex', {
          config: { proxyConnectionId: 'cliproxy' },
        }),
      ];
      state.accountsRefused = ['codex'];
      state.connections = [keyModel];
      renderNav();
      await waitFor(() => expect(providersCount()).toBe('1'));
    });

    test('a failed refresh of either read hides the count instead of keeping the old number', () => {
      state.engines = [verified('claude', 'Claude Code')];
      state.connections = [keyModel];
      const first = renderNav();
      expect(providersCount()).toBe('2');
      first.unmount();

      state.enginesRefreshFailed = true;
      const second = renderNav();
      expect(providersCount()).toBeNull();
      second.unmount();

      state.enginesRefreshFailed = false;
      state.modelsRefreshFailed = true;
      renderNav();
      expect(providersCount()).toBeNull();
    });
  });

  test('nothing is marked on a quiet Station', () => {
    renderNav();
    expect(attentionItems()).toEqual([]);
  });

  test('knowledge records no readiness, so it never marks, even with no store', () => {
    state.knowledge = {
      vectorDb: null,
      embedding: null,
      stats: { totalDocuments: 0, totalChunks: 0, projectCount: 0 },
    };
    renderNav();
    expect(attentionItems()).toEqual([]);
  });

  test('an engine turned off on purpose marks nothing', () => {
    state.engines = [engine('codex', 'Codex', { enabled: false })];
    renderNav();
    expect(attentionItems()).toEqual([]);
  });

  test('a provider turned off on purpose marks nothing', () => {
    state.connections = [
      {
        id: 'anthropic-1',
        kind: 'model',
        type: 'anthropic',
        name: 'Anthropic',
        enabled: false,
        status: 'disabled',
        capabilities: ['llm'],
        config: {},
        prerequisites: [],
      },
    ];
    renderNav();
    expect(attentionItems()).toEqual([]);
  });

  test('a tool server turned off on purpose marks nothing, whatever its last probe said', () => {
    state.tools = [
      {
        id: 'audit-echo',
        enabled: false,
        connected: false,
        probe: { ok: false, toolCount: 0 },
      },
    ];
    renderNav();
    expect(attentionItems()).toEqual([]);
  });

  test('an added engine whose sign-in is unmet marks Engines', () => {
    state.engines = [
      engine('muse', 'Muse Code', {
        status: 'missing_prerequisites',
        setup: { state: 'configured', detected: true, configured: true },
        prerequisites: [
          {
            id: 'muse-auth',
            name: 'Muse Code login',
            description: 'Sign in to Muse Code.',
            status: 'missing',
            category: 'required',
          },
        ],
      }),
    ];
    renderNav();
    expect(attentionItems()).toEqual(['Engines']);
  });

  test('an added engine nothing has checked yet is resting, not a failure', () => {
    state.engines = [
      engine('muse', 'Muse Code', {
        status: 'missing_prerequisites',
        setup: { state: 'configured', detected: true, configured: true },
        prerequisites: [
          {
            id: 'muse-auth',
            name: 'Muse Code login',
            description: 'Muse Code sign-in could not be checked.',
            status: 'error',
            category: 'optional',
          },
        ],
      }),
    ];
    renderNav();
    expect(attentionItems()).toEqual([]);
  });

  test('a never-probed tool server marks nothing', () => {
    state.tools = [{ id: 'station-docs', connected: false }];
    renderNav();
    expect(attentionItems()).toEqual([]);
  });

  test('a failed tool probe marks Tools', () => {
    state.tools = [
      {
        id: 'audit-echo',
        connected: false,
        probe: { ok: false, toolCount: 0 },
      },
    ];
    renderNav();
    expect(attentionItems()).toEqual(['Tools']);
  });

  test('an engine the server reports failing needs attention', () => {
    state.engines = [
      engine('muse', 'Muse Code', {
        status: 'error',
        setup: { state: 'configured', detected: true, configured: true },
      }),
    ];
    renderNav();
    expect(attentionItems()).toEqual(['Engines']);
  });

  test('a supported, never-added engine marks nothing; a degraded one does', () => {
    state.engines = [
      engine('muse', 'Muse Code', {
        status: 'missing_prerequisites',
        setup: { state: 'available', detected: true, configured: false },
      }),
    ];
    const { unmount } = renderNav();
    expect(attentionItems()).toEqual([]);
    unmount();
    state.engines = [engine('muse', 'Muse Code', { status: 'degraded' })];
    renderNav();
    expect(attentionItems()).toEqual(['Engines']);
  });

  test('knowledge with a store and no embedding model is resting, not attention', () => {
    state.knowledge = {
      vectorDb: { id: 'lancedb-builtin', name: 'Station built-in' },
      embedding: null,
      stats: { totalDocuments: 0, totalChunks: 0, projectCount: 0 },
    };
    renderNav();
    expect(attentionItems()).toEqual([]);
  });

  test('a model whose check failed marks Providers', () => {
    state.connections = [
      {
        id: 'anthropic-1',
        kind: 'model',
        type: 'anthropic',
        name: 'Anthropic',
        enabled: true,
        status: 'ready',
        capabilities: ['llm'],
        config: {},
        prerequisites: [],
        readinessEvidence: {
          evidenceVersion: 1,
          level: 'catalog-ready',
          observedAt: '2026-08-20T10:00:00.000Z',
          freshness: 'fresh',
          summary: '',
          smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
          check: { status: 'failed', checkedAt: '2026-08-20T10:00:00.000Z' },
        },
      },
    ];
    state.engines = [engine('muse', 'Muse Code', { status: 'degraded' })];
    renderNav();
    expect(attentionItems()).toEqual(['Engines', 'Providers']);
  });

  test('resting model states mark nothing: saved-untested, no catalog, retrying', () => {
    const evidence = (
      check: Record<string, unknown>,
      level = 'catalog-ready',
    ) => ({
      evidenceVersion: 1,
      level,
      observedAt: '2026-08-20T10:00:00.000Z',
      freshness: 'fresh',
      summary: '',
      smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
      check,
    });
    const at = '2026-08-20T10:00:00.000Z';
    state.connections = [
      evidence({ status: 'not-checked' }, 'prerequisite-ready'),
      evidence({ status: 'catalog-unavailable', checkedAt: at }),
      evidence({ status: 'unreachable', retrying: true, checkedAt: at }),
    ].map((readinessEvidence, index) => ({
      id: `model-${index}`,
      kind: 'model',
      type: 'openai-compat',
      name: `Model ${index}`,
      enabled: true,
      status: 'ready',
      capabilities: ['llm'],
      config: {},
      prerequisites: [],
      readinessEvidence,
    }));
    renderNav();
    expect(attentionItems()).toEqual([]);
  });

  test('engines the policy refuses carry no mark, even when their status is an error', () => {
    state.engines = [
      engine('opencode', 'OpenCode', { type: 'acp', config: {} }),
      // Not allowed by the policy below; its error status alone would mark.
      engine('claude', 'Claude Code', {
        status: 'error',
        config: { engineId: 'claude' },
      }),
    ];
    state.acpConnections = [{ id: 'opencode', name: 'OpenCode' }];
    state.acpRegistry = [
      { id: 'opencode', installed: true, source: 'registry' },
    ];
    state.policy = {
      organization: 'Acme',
      supportUrl: null,
      lockedSettings: [],
      limits: {},
      engines: { allowed: ['acp'], acpRegistryAgents: false, pinned: [] },
    };
    renderNav();
    expect(attentionItems()).toEqual([]);
  });
});
