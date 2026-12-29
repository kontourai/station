/**
 * @vitest-environment jsdom
 *
 * What the Customize landing says needs you. The real item derivation
 * (`useConnectionSectionSignals` over `deriveConnectionHealth`) runs over
 * mocked reads in the shapes the server returns, so each recorded readiness
 * failure is driven end to end into the banner, its card and the roll-up the
 * sidebar dot reads, and a fresh Station is driven into "Nothing needs you".
 */

import { resolve } from 'node:path';
import {
  agentId,
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import { chromium } from '@playwright/test';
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
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import {
  measureTapAreas,
  tapAreaProblems,
} from '../../../tests/helpers/tap-areas';

const state = vi.hoisted(() => ({
  agents: [] as unknown[],
  agentsLoaded: true,
  engines: [] as unknown[] | undefined,
  enginesFailed: false,
  models: [] as unknown[],
  modelsFailed: false,
  acp: [] as Array<{ id: string }>,
  acpRead: 'data' as 'data' | 'error' | 'pending',
  acpEnabled: [] as Array<boolean | undefined>,
  catalog: [] as unknown[],
  checking: { engine: false, provider: false, tool: false },
  tools: [] as unknown[] | undefined,
  knowledge: undefined as unknown,
  config: undefined as Record<string, unknown> | undefined,
  /** The machine's managed policy summary; none unless a test sets one. */
  managedPolicy: undefined as unknown,
  record: vi.fn(),
  /** Hold the write's success until a test releases it. */
  holdRecord: false,
  releaseRecord: null as (() => void) | null,
  refetchEngines: vi.fn(),
  refetchModels: vi.fn(),
  refetchAcp: vi.fn(),
  reconnectEngine: vi.fn(),
  checkEngine: vi.fn(),
  testProvider: vi.fn(),
  reconnectTool: vi.fn(),
  saveEngine: vi.fn(),
}));
const navigate = vi.hoisted(() => vi.fn());
const setDockState = vi.hoisted(() => vi.fn());
const launchChat = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const newChatIntent = vi.hoisted(() => vi.fn(() => true));

vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: () => ({ data: state.agents }),
  useSkillsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () =>
    state.modelsFailed
      ? {
          data: undefined,
          isError: true,
          isSuccess: false,
          refetch: state.refetchModels,
        }
      : {
          data: state.models,
          isSuccess: true,
          isError: false,
          refetch: state.refetchModels,
        },
  useModelPickerCatalogQuery: () => ({
    data: { agentConnections: state.catalog, modelConnections: [] },
    isLoading: false,
  }),
  useSaveAgentConnectionMutation: () => ({ mutateAsync: state.saveEngine }),
  useUpdateACPConnectionMutation: () => ({ mutateAsync: vi.fn() }),
  useReconnectACPConnectionMutation: () => ({
    mutate: state.reconnectEngine,
    isPending: state.checking.engine,
    isError: false,
  }),
  useTestAgentConnectionMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
  }),
  useSmokeAgentConnectionMutation: () => ({
    mutate: state.checkEngine,
    isPending: false,
    isError: false,
  }),
  useTestModelConnectionMutation: () => ({
    mutate: state.testProvider,
    isPending: state.checking.provider,
    isError: false,
  }),
  useReconnectIntegrationMutation: () => ({
    mutate: state.reconnectTool,
    isPending: state.checking.tool,
    isError: false,
  }),
  useEngineConnectionsQuery: () =>
    state.enginesFailed
      ? {
          data: undefined,
          isError: true,
          isSuccess: false,
          refetch: state.refetchEngines,
        }
      : {
          data: state.engines,
          isSuccess: state.engines !== undefined,
          isError: false,
          refetch: state.refetchEngines,
        },
  useIntegrationsQuery: () => ({
    data: state.tools,
    isSuccess: state.tools !== undefined,
    isError: false,
  }),
  useGlobalKnowledgeStatusQuery: () => ({ data: state.knowledge }),
  useRecordNewChatDefaultMutation: (options?: { onSuccess?: () => void }) => ({
    mutate: (value: unknown) => {
      state.record(value);
      // What the route does: the write is accepted and the chooser closes.
      if (state.holdRecord) state.releaseRecord = () => options?.onSuccess?.();
      else options?.onSuccess?.();
    },
    isPending: false,
    isError: false,
  }),
  useSshEnvironmentsQuery: () => ({ data: [] }),
  sshEnvironmentsToKnownEnvironments: () => [],
  useACPConnectionsQuery: (config?: { enabled?: boolean }) => {
    // The landing passes its own condition; a card's own read passes none.
    if (config) state.acpEnabled.push(config.enabled);
    return {
      data: state.acpRead === 'data' ? state.acp : undefined,
      isError: state.acpRead === 'error',
      refetch: state.refetchAcp,
    };
  },
  useACPConnectionRegistryQuery: () => ({ data: [] }),
  useACPConnectionProbeStatusesQuery: () => ({ data: [] }),
  useACPPublicRegistrySourceQuery: () => ({ data: undefined }),
  useUnregisteredACPConnectionsQuery: () => ({ data: [] }),
  recheckACPConnectionRegistry: vi.fn(),
  refreshACPPublicRegistrySource: vi.fn(),
  telemetry: { track: vi.fn() },
}));
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({ connections: [] }),
}));
vi.mock('../contexts/ManagedPolicyContext', () => ({
  useManagedPolicySummary: () => state.managedPolicy,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => state.agents,
  useAgentsLoaded: () => state.agentsLoaded,
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => state.config }));
// The landing does not read accounts: the subscriptions that need none (an
// engine whose own sign-in check Station verified) are all these tests use.
vi.mock('../views/providers/useSubscriptionProviders', async () => {
  const rows = await import('../views/providers/provider-rows');
  return {
    useSubscriptionProviders: (
      engines: Parameters<typeof rows.subscriptionProviders>[0],
      models: Parameters<typeof rows.subscriptionProviders>[1],
    ) => ({
      providers: rows.subscriptionProviders(engines, models),
      pending: false,
    }),
  };
});
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  }),
}));
vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({ namespace: 'ns-landing' }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
  useNavigationActions: () => ({ setDockState }),
}));
vi.mock('../hooks/useActiveChatSessions', () => ({
  useLaunchChat: () => launchChat,
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set<string>(),
}));
vi.mock('../lib/newChatIntent', () => ({
  dispatchNewChatIntent: newChatIntent,
}));
vi.mock('../app-shell/chat-placement', () => ({ showChatPageOrDock: vi.fn() }));
// The quiet sidebar's footer is the real component; only the two controls
// that have nothing to do with the dot are stood in.
vi.mock('../components/updates/UpdatesControl', () => ({
  UpdatesControl: () => null,
}));
vi.mock('../components/project-sidebar/SidebarAccountControl', () => ({
  SidebarAccountControl: () => null,
}));

import { markHomeStartPainted } from '../app-shell/after-home-paint';
import QuietSidebarPart from '../components/project-sidebar/QuietSidebar';
import { CustomizeLanding } from '../views/customize/CustomizeLanding';
import { CustomizeNav } from '../views/customize/CustomizeNav';
import { describeEngine } from '../views/engines/engine-rows';

/** The quiet sidebar's Customize row, real, beside the page. */
function QuietFooter() {
  return (
    <QuietSidebarPart
      part="footer"
      collapsed={false}
      isMobile={false}
      navigate={navigate}
      activePath="/customize"
    />
  );
}

const CHECKED = '2026-11-20T10:00:00.000Z';

/** An engine's own Agent, as the enriched catalog serves a detected engine. */
function engineAgent(id: string, name: string) {
  return {
    slug: agentId(id),
    name,
    available: true,
    engineId: engineId(id),
    engineDisplayName: name,
    engineConnectionType: id,
    provenance: {
      origin: 'engine-detection',
      engineId: id,
      detectedAt: CHECKED,
    },
    execution: { agentConnectionId: engineConnectionId(id) },
  };
}

/** An engine as `/api/connections/agents` serves it, sign-in verified. */
function engine(
  id: string,
  name: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    name,
    type: id,
    kind: 'agent',
    config: {},
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    setup: { state: 'ready', detected: true, configured: true },
    prerequisites: [
      {
        id: `${id}-cli`,
        name: `${name} CLI`,
        description: 'Required.',
        status: 'installed',
        category: 'required',
      },
      {
        id: `${id}-auth`,
        name: `${name} login`,
        description: 'Signed in.',
        status: 'installed',
        category: 'required',
      },
    ],
    ...overrides,
  };
}

/** A model connection whose last check the provider refused. */
/** A provider whose last check passed: Station's own engine can run through it. */
function passedProvider() {
  const refused = refusedProvider();
  return {
    ...refused,
    id: 'ollama-1',
    type: 'ollama',
    name: 'Ollama',
    readinessEvidence: {
      ...refused.readinessEvidence,
      check: { status: 'passed', checkedAt: CHECKED },
    },
  };
}

function refusedProvider() {
  return {
    id: 'zai-1',
    kind: 'model',
    type: 'zai',
    name: 'Z.AI',
    enabled: true,
    status: 'ready',
    capabilities: ['llm'],
    config: {},
    prerequisites: [],
    readinessEvidence: {
      evidenceVersion: 1,
      level: 'catalog-ready',
      observedAt: CHECKED,
      freshness: 'fresh',
      summary: '',
      smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
      check: { status: 'failed', checkedAt: CHECKED },
    },
  };
}

function freshStation() {
  state.engines = [engine('claude', 'Claude Code'), engine('codex', 'Codex')];
  state.agents = [
    engineAgent('claude', 'Claude Code'),
    engineAgent('codex', 'Codex'),
  ];
  state.config = {
    newChatDefault: { agent: agentId('claude'), reason: 'first-signed-in' },
  };
}

describe('the fix on a refused provider', () => {
  test('reads Update key when Station holds the key, and Fix and test again when it holds none', () => {
    const withKey = {
      ...refusedProvider(),
      id: 'zai-key',
      name: 'Z.AI key',
      config: { apiKeyConfigured: true },
    };
    state.models = [withKey, refusedProvider()];
    render(
      <>
        <QuietFooter />
        <CustomizeLanding />
      </>,
    );
    expect(
      screen.getByRole('link', { name: /^Update key, Z.AI key/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: /^Fix and test again, Z.AI failed/ }),
    ).toBeTruthy();
  });
});

/** The Customize items whose card carries the "needs you" mark. */
function markedCards(): string[] {
  return screen
    .getAllByRole('heading', { level: 3 })
    .filter((heading) => heading.textContent?.includes('needs you'))
    .map((heading) => heading.querySelector('a')!.textContent!);
}

// The quiet sidebar's Customize dot loads after the person's first view
// (`AfterFirstView`); these tests start after it.
markHomeStartPainted();

beforeEach(() => {
  state.agents = [];
  state.agentsLoaded = true;
  state.engines = [];
  state.enginesFailed = false;
  state.models = [];
  state.modelsFailed = false;
  state.acp = [];
  state.acpRead = 'data';
  state.acpEnabled = [];
  state.catalog = [];
  state.checking = { engine: false, provider: false, tool: false };
  state.tools = [];
  state.knowledge = undefined;
  state.config = undefined;
  state.managedPolicy = undefined;
  state.record.mockReset();
  state.holdRecord = false;
  state.releaseRecord = null;
  state.refetchEngines.mockReset();
  state.refetchModels.mockReset();
  state.refetchAcp.mockReset();
  state.reconnectEngine.mockReset();
  state.checkEngine.mockReset();
  state.testProvider.mockReset();
  state.reconnectTool.mockReset();
  navigate.mockReset();
  launchChat.mockClear();
  newChatIntent.mockClear();
});
afterEach(() => cleanup());

describe('a fresh Station', () => {
  beforeEach(freshStation);

  test('says nothing needs you, offers a chat, and marks no item', () => {
    const { container } = render(<CustomizeLanding />);
    expect(screen.getByText('Ready to go. Nothing needs you.')).toBeTruthy();
    expect(
      screen.getByText(
        /Station found Claude Code and Codex, both signed in\. You can start a chat now\./,
      ),
    ).toBeTruthy();
    expect(markedCards()).toEqual([]);
    expect(container.querySelector('.nav-row__dot')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start a chat' }));
    expect(newChatIntent).toHaveBeenCalled();
  });

  test('the ready banner is the shared filled positive callout, its check beside the text and its title still an h2', () => {
    const { container } = render(<CustomizeLanding />);
    const banner = screen.getByRole('region', {
      name: 'Ready to go. Nothing needs you.',
    });
    expect(banner.className).toContain('page-callout--positive');
    expect(banner.className).toContain('page-callout--filled');
    expect(
      within(banner).getByRole('heading', {
        level: 2,
        name: 'Ready to go. Nothing needs you.',
      }),
    ).toBeTruthy();
    // The glyph shares a row with the text, so a phone never wraps it alone.
    const main = banner.querySelector('.page-callout__main');
    expect(main?.querySelector('.page-callout__icon svg')).toBeTruthy();
    expect(main?.querySelector('.page-callout__text')).toBeTruthy();
    // The button is the callout's action, outside that row.
    expect(
      banner
        .querySelector('.page-callout__action')
        ?.contains(screen.getByRole('button', { name: 'Start a chat' })),
    ).toBe(true);
    expect(container.querySelector('[class*="customize-banner"]')).toBeNull();
  });

  test('gives each card what is there and its one next step', () => {
    render(<CustomizeLanding />);
    const step = (label: string) =>
      screen.getByRole('link', { name: label }).getAttribute('href');
    expect(step('New agent')).toBe('/agents/new');
    expect(step('Browse skills')).toBe('/skills?tab=browse');
    expect(step('Add a provider')).toBe('/customize/providers/new');
    expect(step('Add tool server')).toBe('/customize/tools/new');
    expect(step('Set up search')).toBe('/customize/knowledge');
    expect(screen.getByText('Claude Code and Codex signed in')).toBeTruthy();
    expect(screen.getByText('No providers added yet')).toBeTruthy();
  });

  test('an engine, provider or tool server turned off on purpose still reads as nothing needing you', () => {
    state.engines = [
      engine('claude', 'Claude Code'),
      engine('muse', 'Muse Code', { enabled: false, status: 'disabled' }),
    ];
    state.models = [
      { ...refusedProvider(), enabled: false, status: 'disabled' },
    ];
    state.tools = [
      {
        id: 'echo',
        enabled: false,
        probe: { ok: false, toolCount: 0, checkedAt: CHECKED },
      },
    ];
    render(
      <>
        <QuietFooter />
        <CustomizeLanding />
      </>,
    );
    expect(screen.getByText('Ready to go. Nothing needs you.')).toBeTruthy();
    expect(markedCards()).toEqual([]);
    // Nor does the quiet sidebar's Customize row carry a dot.
    expect(screen.getByRole('button', { name: 'Customize' })).toBeTruthy();
    expect(document.querySelector('.sidebar__quiet-dot')).toBeNull();
  });
});

describe('resting engine setup and turning off an engine', () => {
  test.each([
    { blocker: 'cli', addedBy: undefined, label: 'Not installed' },
    { blocker: 'auth', addedBy: 'station', label: 'Sign in required' },
  ])(
    'no attention for the resting engine state $label',
    ({ blocker, addedBy }) => {
      const muse = engine('muse', 'Muse Code');
      state.engines = [
        {
          ...muse,
          status: 'missing_prerequisites',
          setup: {
            state: 'configured',
            detected: blocker !== 'cli',
            configured: true,
          },
          addedBy,
          prerequisites: muse.prerequisites.map((item) =>
            item.id === `muse-${blocker}`
              ? { ...item, status: 'missing' }
              : item,
          ),
        },
      ];
      render(
        <>
          <CustomizeLanding />
          <QuietFooter />
        </>,
      );
      expect(screen.queryByRole('heading', { name: /needs you$/ })).toBeNull();
      expect(screen.queryByText(/^\d+ needs you$/)).toBeNull();
      expect(document.querySelector('.sidebar__quiet-dot')).toBeNull();
    },
  );

  test('Turn off saves the engine and clears the banner, card chip and sidebar dot after the read updates', async () => {
    const codex = engine('codex', 'Codex');
    state.engines = [
      {
        ...codex,
        status: 'missing_prerequisites',
        setup: { state: 'configured', detected: true, configured: true },
        prerequisites: codex.prerequisites.map((item) =>
          item.id === 'codex-auth' ? { ...item, status: 'missing' } : item,
        ),
      },
    ];
    state.saveEngine
      .mockReset()
      .mockResolvedValue({ ...codex, enabled: false });
    const page = (
      <>
        <CustomizeLanding />
        <QuietFooter />
      </>
    );
    const { rerender } = render(page);
    expect(
      screen.getByRole('heading', { name: '1 thing needs you' }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector('.sidebar__quiet-dot')).not.toBeNull(),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Turn off, Codex needs sign-in' }),
    );
    await waitFor(() =>
      expect(state.saveEngine).toHaveBeenCalledExactlyOnceWith({
        connection: expect.objectContaining({ id: 'codex', enabled: false }),
        isNew: false,
      }),
    );
    state.engines = [{ ...codex, enabled: false, status: 'disabled' }];
    rerender(
      <>
        <CustomizeLanding />
        <QuietFooter />
      </>,
    );
    expect(
      screen.queryByRole('heading', { name: '1 thing needs you' }),
    ).toBeNull();
    expect(screen.queryByText('1 needs you')).toBeNull();
    expect(document.querySelector('.sidebar__quiet-dot')).toBeNull();
  });
});

describe('recorded readiness failures', () => {
  beforeEach(() => {
    freshStation();
    state.engines = [
      engine('claude', 'Claude Code'),
      engine('cursor', 'Cursor', {
        status: 'error',
        setup: { state: 'configured', detected: true, configured: true },
      }),
    ];
    state.models = [refusedProvider()];
    state.tools = [
      {
        id: 'linear',
        displayName: 'Linear',
        probe: {
          ok: false,
          toolCount: 0,
          checkedAt: CHECKED,
          authorization: { state: 'never-authorized' },
        },
      },
    ];
  });

  test('the problems banner is the shared filled warning callout with its icon beside the text, and each card carries the shared pill', () => {
    const { container } = render(<CustomizeLanding />);
    const banner = screen.getByRole('region', { name: '3 things need you' });
    expect(banner.className).toContain('page-callout--warning');
    expect(banner.className).toContain('page-callout--filled');
    expect(
      within(banner).getByRole('heading', {
        level: 2,
        name: '3 things need you',
      }),
    ).toBeTruthy();
    expect(
      banner.querySelector('.page-callout__main > .page-callout__icon svg'),
    ).toBeTruthy();
    const pills = Array.from(
      container.querySelectorAll('.customize-card__title .status-pill'),
    );
    expect(pills.length).toBeGreaterThan(0);
    for (const pill of pills) {
      expect(pill.className).toContain('status-pill--caution');
      expect(pill.textContent).toMatch(/^\d+ needs you$/);
    }
    expect(container.querySelector('.customize-card__badge')).toBeNull();
  });

  test('the banner names every problem, and each card its own with a fix', () => {
    render(<CustomizeLanding />);
    const banner = screen.getByRole('region', { name: '3 things need you' });
    expect(
      within(banner).getByText(
        /Cursor couldn't start · Z\.AI failed its last check · Linear needs sign-in\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Ready to go. Nothing needs you.')).toBeNull();

    expect(markedCards()).toEqual(['Engines', 'Providers', 'Tools']);
    const fix = (name: RegExp) => screen.getByRole('link', { name });
    expect(
      fix(/^Connect again, Cursor couldn't start/).getAttribute('href'),
    ).toBe('/customize/engines/cursor');
    expect(
      fix(/^Check connection, Z\.AI|^Fix and test again, Z\.AI/).getAttribute(
        'href',
      ),
    ).toBe('/customize/providers/zai-1');
    expect(fix(/^Sign in, Linear/).getAttribute('href')).toBe(
      '/customize/tools/linear',
    );
    fireEvent.click(fix(/^Sign in, Linear/));
    expect(navigate).toHaveBeenCalledWith('/customize/tools/linear');
  });

  test('Agents, Skills and Knowledge never carry the mark', () => {
    state.knowledge = {
      vectorDb: null,
      embedding: null,
      stats: { totalDocuments: 0, totalChunks: 0, projectCount: 0 },
    };
    render(<CustomizeLanding />);
    for (const quiet of ['Agents', 'Skills', 'Knowledge'])
      expect(markedCards()).not.toContain(quiet);
  });

  test('says the sidebar dot clears when the problems are fixed', () => {
    render(<CustomizeLanding />);
    expect(
      screen.getByText(
        /The dot on Customize in the sidebar clears when these are fixed\./,
      ),
    ).toBeTruthy();
  });

  test('one problem reads as one thing, and the dot clears when it is fixed', () => {
    state.models = [];
    state.tools = [];
    render(<CustomizeLanding />);
    const banner = screen.getByRole('region', { name: '1 thing needs you' });
    expect(
      within(banner).getByText(
        /The dot on Customize in the sidebar clears when it is fixed\./,
      ),
    ).toBeTruthy();
    expect(within(banner).queryByText(/when these are fixed/)).toBeNull();
  });
});

describe('before every read has answered', () => {
  test('never claims readiness while the engines read is pending', () => {
    freshStation();
    state.engines = undefined;
    render(<CustomizeLanding />);
    expect(screen.queryByText('Ready to go. Nothing needs you.')).toBeNull();
  });

  test('never claims readiness while the tool servers read is pending', () => {
    freshStation();
    state.tools = undefined;
    render(<CustomizeLanding />);
    expect(screen.queryByText('Ready to go. Nothing needs you.')).toBeNull();
  });

  test('a failed read says so, with Retry, instead of claiming readiness', () => {
    freshStation();
    state.enginesFailed = true;
    render(<CustomizeLanding />);
    expect(screen.queryByText('Ready to go. Nothing needs you.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.refetchEngines).toHaveBeenCalled();
  });

  test('a bare machine says nothing can start a chat, as an unfilled info callout with no mark', () => {
    state.engines = [];
    state.agents = [];
    const { container } = render(<CustomizeLanding />);
    expect(screen.queryByText('Ready to go. Nothing needs you.')).toBeNull();
    const banner = screen.getByRole('region', {
      name: 'Nothing can start a chat yet.',
    });
    expect(
      within(banner).getByText(
        "Sign in to an engine, or add a provider so Station's own engine can run.",
      ),
    ).toBeTruthy();
    expect(banner.className).toContain('page-callout--info');
    expect(banner.className).not.toContain('page-callout--filled');
    expect(
      within(banner).getByRole('heading', {
        level: 2,
        name: 'Nothing can start a chat yet.',
      }),
    ).toBeTruthy();
    expect(markedCards()).toEqual([]);
    expect(container.querySelector('.nav-row__dot')).toBeNull();
    fireEvent.click(
      within(banner).getByRole('button', { name: 'Open Engines' }),
    );
    expect(navigate).toHaveBeenCalledWith('/customize/engines');
    // One control in the callout: the other way in (a provider) stays on its
    // own card, so the banner does not carry a second link.
    expect(within(banner).queryAllByRole('link')).toEqual([]);
    expect(within(banner).getAllByRole('button')).toHaveLength(1);
  });

  test('judges no engine before it has answered, and says so once on its card', () => {
    const asked = (readiness: string) =>
      engine('claude', 'Claude Code', { status: 'degraded', readiness });
    const banners = () =>
      ['Ready to go. Nothing needs you.', 'Nothing can start a chat yet.'].map(
        (words) => screen.queryByText(words) !== null,
      );
    state.agents = [
      { ...engineAgent('claude', 'Claude Code'), readiness: 'checking' },
    ];
    state.engines = [asked('checking'), engine('codex', 'Codex')];
    const { rerender } = render(<CustomizeLanding />);
    expect(banners()).toEqual([false, false]);
    expect(screen.getByText('Checking…')).toBeTruthy();
    expect(markedCards()).toEqual([]);

    // It stayed silent: that is nothing to repair, and no "Ready" either.
    state.agents = [
      { ...engineAgent('claude', 'Claude Code'), readiness: 'no-answer' },
    ];
    state.engines = [asked('no-answer')];
    rerender(<CustomizeLanding />);
    expect(banners()).toEqual([false, false]);
    expect(screen.getByText('No answer yet from Claude Code')).toBeTruthy();
    expect(markedCards()).toEqual([]);
  });

  test('says nothing about starting a chat while the reads are still settling', () => {
    state.engines = undefined;
    render(<CustomizeLanding />);
    expect(screen.queryByText('Nothing can start a chat yet.')).toBeNull();
  });

  test('a recorded problem and a failed read show together, with Retry', () => {
    freshStation();
    state.engines = [
      engine('claude', 'Claude Code'),
      engine('cursor', 'Cursor', {
        status: 'error',
        setup: { state: 'configured', detected: true, configured: true },
      }),
    ];
    state.modelsFailed = true;
    render(<CustomizeLanding />);
    expect(
      screen.getByRole('region', { name: '1 thing needs you' }),
    ).toBeTruthy();
    expect(screen.getByText("Couldn't check everything")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.refetchModels).toHaveBeenCalled();
    expect(screen.queryByText('Ready to go. Nothing needs you.')).toBeNull();
  });
});

describe('New chats start on …', () => {
  beforeEach(freshStation);

  test('names what is stored and why', () => {
    render(<CustomizeLanding />);
    const line = screen.getByText(/New chats start on/);
    expect(line.textContent).toContain(
      'New chats start on Claude Code because it was signed in first.',
    );
  });

  test('a default someone chose is not said to be the first signed in', () => {
    state.config = {
      newChatDefault: { agent: agentId('codex'), reason: 'chosen' },
    };
    render(<CustomizeLanding />);
    expect(screen.getByText(/New chats start on/).textContent).toContain(
      'New chats start on Codex.',
    );
  });

  test('says so when the stored Agent cannot start now', () => {
    state.engines = [
      engine('claude', 'Claude Code', { status: 'error' }),
      engine('codex', 'Codex'),
    ];
    render(<CustomizeLanding />);
    expect(screen.getByText(/New chats start on/).textContent).toContain(
      "New chats start on Claude Code, which can't start right now.",
    );
  });

  test('shows nothing until Station has recorded a default', () => {
    state.config = {};
    render(<CustomizeLanding />);
    expect(screen.queryByText(/New chats start on/)).toBeNull();
  });

  test('Change records the Agent someone picked as chosen', () => {
    render(<CustomizeLanding />);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex' },
    });
    expect(state.record).toHaveBeenCalledWith({
      agent: 'codex',
      reason: 'chosen',
    });
  });

  test('a save that finishes after focus moved elsewhere closes the chooser and leaves focus alone', () => {
    state.holdRecord = true;
    render(<CustomizeLanding />);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex' },
    });
    expect(state.releaseRecord).toBeTruthy();
    // The person moves on while the write is out.
    const start = screen.getByRole('button', { name: 'Start a chat' });
    start.focus();
    expect(document.activeElement).toBe(start);
    act(() => state.releaseRecord?.());
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    expect(document.activeElement).toBe(start);
  });

  test('a save that finishes while the chooser still has focus gives it back to Change', () => {
    state.holdRecord = true;
    render(<CustomizeLanding />);
    const change = screen.getByRole('button', { name: 'Change' });
    fireEvent.click(change);
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex' },
    });
    act(() => state.releaseRecord?.());
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    expect(document.activeElement).toBe(change);
  });

  test('a save from a chooser that was dismissed never closes the one reopened since', () => {
    state.holdRecord = true;
    render(<CustomizeLanding />);
    const change = screen.getByRole('button', { name: 'Change' });
    fireEvent.click(change);
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex' },
    });
    const first = state.releaseRecord;
    // The trigger closes the chooser while its write is out, and opens a new one.
    fireEvent.click(change);
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    fireEvent.click(change);
    expect(screen.getByLabelText('New chats start on')).toBeTruthy();
    act(() => first?.());
    expect(screen.getByLabelText('New chats start on')).toBeTruthy();
  });

  test('a save that finishes after the chooser was already dismissed does nothing', () => {
    state.holdRecord = true;
    const { unmount } = render(<CustomizeLanding />);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex' },
    });
    const late = state.releaseRecord;
    unmount();
    expect(() => act(() => late?.())).not.toThrow();
  });

  test('Change stays in place while choosing, moves focus into the Select, and gives it back on Cancel and after a pick', () => {
    render(<CustomizeLanding />);
    const change = screen.getByRole('button', { name: 'Change' });
    expect(change.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(change);
    // Still the same button, now expanded; focus is inside the chooser.
    expect(screen.getByRole('button', { name: 'Change' })).toBe(change);
    expect(change.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(
      screen.getByLabelText('New chats start on'),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    expect(document.activeElement).toBe(change);

    fireEvent.click(change);
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex' },
    });
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    expect(document.activeElement).toBe(change);
  });
});

describe('every recorded failure, through the banner, the card and the roll-up', () => {
  /** The nav's marked items: the roll-up the sidebar dot also reads. */
  function navMarks(): string[] {
    const nav = screen.getByRole('navigation', { name: 'Customize' });
    return within(nav)
      .getAllByRole('link')
      .filter((link) => link.textContent?.includes('needs attention'))
      .map((link) => link.querySelector('.nav-row__label')!.textContent!);
  }

  test.each([
    [
      'a runtime authentication rejection on an adopted engine',
      () => {
        state.engines = [
          engine('claude', 'Claude Code', {
            addedBy: 'station',
            status: 'missing_prerequisites',
            prerequisites: [
              ...engine('claude', 'Claude Code').prerequisites,
              {
                id: 'runtime-authentication',
                name: 'Claude Code authentication',
                description: 'Claude Code rejected the credentials for a chat.',
                status: 'missing',
                category: 'required',
              },
            ],
          }),
        ];
      },
      'Claude Code needs sign-in',
      'Engines',
      /^Sign in, Claude Code needs sign-in/,
    ],
    [
      'a slow check on an adopted engine',
      () => {
        state.engines = [
          engine('claude', 'Claude Code', {
            addedBy: 'station',
            config: { acpProbeStatus: 'slow' },
          }),
        ];
      },
      'Claude Code is slow to answer',
      'Engines',
      /^Connect again, Claude Code is slow to answer/,
    ],
    [
      'a limited adopted engine',
      () => {
        state.engines = [
          engine('claude', 'Claude Code', {
            addedBy: 'station',
            setup: { state: 'configured', detected: true, configured: true },
            status: 'degraded',
          }),
        ];
      },
      'Claude Code is limited',
      'Engines',
      /^Review, Claude Code is limited/,
    ],
    [
      'an adopted engine that could not start',
      () => {
        state.engines = [
          engine('claude', 'Claude Code', {
            addedBy: 'station',
            setup: { state: 'configured', detected: true, configured: true },
            status: 'error',
          }),
        ];
      },
      "Claude Code couldn't start",
      'Engines',
      /^Connect again, Claude Code couldn't start/,
    ],
    [
      'a provider unreachable past its retry window',
      () => {
        state.models = [
          {
            ...refusedProvider(),
            readinessEvidence: {
              ...refusedProvider().readinessEvidence,
              check: { status: 'unreachable', checkedAt: CHECKED },
            },
          },
        ];
      },
      "Z.AI can't be reached",
      'Providers',
      /^Fix and test again, Z\.AI can't be reached/,
    ],
    [
      'a tool server that needs a client ID',
      () => {
        state.tools = [
          {
            id: 'linear',
            displayName: 'Linear',
            probe: {
              ok: false,
              toolCount: 0,
              checkedAt: CHECKED,
              authorization: {
                state: 'client-id-required',
                reason: 'No client is registered.',
              },
            },
          },
        ];
      },
      'Linear needs setup',
      'Tools',
      /^Set up, Linear needs setup/,
    ],
  ])('%s', async (_name, arrange, words, item, fixName) => {
    freshStation();
    arrange();
    render(
      <>
        <CustomizeNav activeId="customize" />
        <QuietFooter />
        <CustomizeLanding />
      </>,
    );
    const banner = screen.getByRole('region', { name: '1 thing needs you' });
    expect(within(banner).getByText(new RegExp(words))).toBeTruthy();
    expect(markedCards()).toEqual([item]);
    expect(screen.getByRole('link', { name: fixName })).toBeTruthy();
    expect(navMarks()).toEqual([item]);
    // The quiet sidebar's own Customize row carries the dot.
    const customize = await screen.findByRole('button', {
      name: 'Customize, needs attention',
    });
    expect(customize.querySelector('.sidebar__quiet-dot')).not.toBeNull();
  });

  test('a provider still inside its retry window is not a problem', () => {
    freshStation();
    state.models = [
      {
        ...refusedProvider(),
        readinessEvidence: {
          ...refusedProvider().readinessEvidence,
          check: { status: 'unreachable', checkedAt: CHECKED, retrying: true },
        },
      },
    ];
    render(<CustomizeLanding />);
    expect(screen.getByText('Ready to go. Nothing needs you.')).toBeTruthy();
    expect(markedCards()).toEqual([]);
  });
});

describe('fixes that need no input run on the card', () => {
  test('Check again on an engine whose last check failed sends one message, however often it is pressed', () => {
    freshStation();
    state.engines = [
      engine('claude', 'Claude Code', {
        readinessEvidence: {
          level: 'catalog-ready',
          observedAt: CHECKED,
          freshness: 'fresh',
          summary: '',
          smoke: { status: 'failed', freshness: 'fresh', turnLimit: 1 },
        },
      }),
    ];
    render(<CustomizeLanding />);
    expect(markedCards()).toEqual(['Engines']);
    const again = screen.getByRole('button', {
      name: 'Check again, Claude Code failed its last check',
    });
    // In plain sight before it is pressed, not only on hover.
    expect(
      screen.getByText(
        'Check again sends one short message, which can cost a little.',
      ).id,
    ).toBe(again.getAttribute('aria-describedby'));
    fireEvent.click(again);
    fireEvent.click(again);
    expect(state.checkEngine).toHaveBeenCalledExactlyOnceWith(
      { id: 'claude', confirmed: true },
      expect.anything(),
    );
    expect(state.reconnectEngine).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  const cursor = () =>
    engine('cursor', 'Cursor', {
      status: 'error',
      setup: { state: 'configured', detected: true, configured: true },
    });

  test('Connect again on an added ACP engine runs its check, and says Checking… meanwhile', () => {
    freshStation();
    state.engines = [engine('claude', 'Claude Code'), cursor()];
    state.acp = [{ id: 'cursor' }];
    const { unmount } = render(<CustomizeLanding />);
    fireEvent.click(
      screen.getByRole('button', {
        name: "Connect again, Cursor couldn't start",
      }),
    );
    expect(state.reconnectEngine).toHaveBeenCalledWith(
      'cursor',
      expect.anything(),
    );
    expect(state.checkEngine).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    unmount();
    state.checking.engine = true;
    render(<CustomizeLanding />);
    const checking = screen.getByRole('button', { name: 'Checking…' });
    expect(checking.textContent).toBe('Checking…');
    expect((checking as HTMLButtonElement).disabled).toBe(true);
  });

  test('an engine that is not an ACP connection opens its own page for the check', () => {
    freshStation();
    state.engines = [engine('claude', 'Claude Code'), cursor()];
    render(<CustomizeLanding />);
    fireEvent.click(
      screen.getByRole('link', {
        name: "Connect again, Cursor couldn't start",
      }),
    );
    expect(navigate).toHaveBeenCalledWith('/customize/engines/cursor');
    expect(state.reconnectEngine).not.toHaveBeenCalled();
  });

  test('Check connection on a tool server runs its probe', () => {
    freshStation();
    state.tools = [
      {
        id: 'example-tools',
        displayName: 'Example tools',
        probe: { ok: false, toolCount: 0, checkedAt: CHECKED },
      },
    ];
    render(<CustomizeLanding />);
    fireEvent.click(
      screen.getByRole('button', {
        name: "Check connection, Example tools couldn't connect",
      }),
    );
    expect(state.reconnectTool).toHaveBeenCalledWith('example-tools');
  });

  test('Reconnect on a provider runs its connection test', () => {
    freshStation();
    state.models = [
      {
        id: 'example-api',
        kind: 'model',
        type: 'anthropic',
        name: 'Example API',
        enabled: true,
        status: 'error',
        capabilities: ['llm'],
        config: {},
        prerequisites: [],
      },
    ];
    render(<CustomizeLanding />);
    fireEvent.click(
      screen.getByRole('button', {
        name: "Reconnect, Example API can't be reached",
      }),
    );
    expect(state.testProvider).toHaveBeenCalledWith('example-api');
  });

  test('a fix that needs a key or a sign-in opens that connection page', () => {
    freshStation();
    state.models = [
      {
        id: 'example-api',
        kind: 'model',
        type: 'anthropic',
        name: 'Example API',
        enabled: true,
        status: 'missing_prerequisites',
        capabilities: ['llm'],
        config: {},
        prerequisites: [
          {
            id: 'anthropic-api-key',
            name: 'Anthropic API Key',
            description: 'API key',
            status: 'missing',
            category: 'required',
          },
        ],
      },
    ];
    render(<CustomizeLanding />);
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Add key, Example API needs an API key',
      }),
    );
    expect(navigate).toHaveBeenCalledWith('/customize/providers/example-api');
    expect(state.testProvider).not.toHaveBeenCalled();
  });
});

describe('what the cards and the default line say about engines and models', () => {
  test('the Engines card names what can run and what was not checked', () => {
    freshStation();
    state.engines = [
      engine('claude', 'Claude Code'),
      engine('codex', 'Codex'),
      engine('opencode', 'OpenCode', {
        prerequisites: [
          {
            id: 'opencode-auth',
            name: 'OpenCode login',
            description: 'OpenCode sign-in is not checked.',
            status: 'error',
            category: 'optional',
          },
        ],
      }),
    ];
    render(<CustomizeLanding />);
    expect(
      screen.getByText(
        'Claude Code and Codex signed in · OpenCode not checked',
      ),
    ).toBeTruthy();
  });

  test('the default line names the Agent with its model when it records one', () => {
    freshStation();
    state.agents = [
      {
        ...engineAgent('claude', 'Claude Code'),
        execution: {
          agentConnectionId: engineConnectionId('claude'),
          modelId: 'claude-opus-5',
        },
      },
      engineAgent('codex', 'Codex'),
    ];
    render(<CustomizeLanding />);
    expect(screen.getByText(/New chats start on/).textContent).toContain(
      'New chats start on Claude Code · Claude Opus 5 because it was signed in first.',
    );
  });
});

describe('every engine turned off', () => {
  const off = (id: string, name: string) =>
    engine(id, name, { enabled: false, status: 'disabled' });

  test('one engine that is off is named as off, not as unsigned, and the callout says to turn it on', () => {
    state.engines = [off('codex', 'Codex')];
    state.agents = [engineAgent('codex', 'Codex')];
    render(<CustomizeLanding />);
    expect(screen.getByText('Codex is off')).toBeTruthy();
    expect(screen.queryByText('No engine is signed in')).toBeNull();
    expect(
      screen.getByText(
        "Turn an engine on, or add a provider so Station's own engine can run.",
      ),
    ).toBeTruthy();
  });

  test('when policy alone keeps every engine off, the callout does not offer to turn one on', () => {
    // The machine's policy allows only an engine that is not added: the added
    // engine reads off, and no switch brings it back.
    state.managedPolicy = {
      organization: 'Example Org',
      supportUrl: null,
      engines: { allowed: ['opencode'], acpRegistryAgents: true, pinned: [] },
    };
    // The inspector always names the engine, which is how policy is matched.
    state.engines = [
      {
        ...off('claude', 'Claude Code'),
        config: { engineId: 'claude' },
      },
    ];
    state.agents = [engineAgent('claude', 'Claude Code')];
    render(<CustomizeLanding />);
    const banner = screen.getByRole('region', {
      name: 'Nothing can start a chat yet.',
    });
    expect(within(banner).queryByText(/Turn an engine on/)).toBeNull();
    expect(
      within(banner).getByText(
        "Sign in to an engine, or add a provider so Station's own engine can run.",
      ),
    ).toBeTruthy();
  });

  test('several engines that are all off read Every engine is off', () => {
    state.engines = [off('claude', 'Claude Code'), off('codex', 'Codex')];
    state.agents = [
      engineAgent('claude', 'Claude Code'),
      engineAgent('codex', 'Codex'),
    ];
    render(<CustomizeLanding />);
    expect(screen.getByText('Every engine is off')).toBeTruthy();
  });

  test("Station's own engine on with every added engine off reads Every engine is off · Station ready, with Station named once", () => {
    const station = engine('station', 'Station', {
      type: 'station-agent',
      config: { engineId: 'station' },
    });
    state.engines = [
      off('claude', 'Claude Code'),
      off('codex', 'Codex'),
      station,
    ];
    state.agents = [
      engineAgent('claude', 'Claude Code'),
      engineAgent('codex', 'Codex'),
      {
        slug: agentId('station'),
        name: 'Station Assistant',
        available: true,
        engineId: engineId('station'),
        execution: { agentConnectionId: engineConnectionId('station') },
      },
    ];
    // Station's own engine can run when a provider passed its check.
    state.models = [passedProvider()];
    render(<CustomizeLanding />);
    expect(
      screen.getByText('Every engine is off · Station ready'),
    ).toBeTruthy();
    expect(screen.queryByText(/Station ready · Station ready/)).toBeNull();
    expect(screen.queryByText(/Station ready ·.*Station ready/)).toBeNull();
  });

  // The Engines list puts Station's own engine under "What can run now" only
  // when a provider passed its check. The card reads the same rule, so a
  // provider that exists but failed does not read as Station ready here while
  // the list says it needs a provider.
  test('the Engines card does not say Station ready when every provider failed its check, as the list does not', () => {
    const station = engine('station', 'Station', {
      type: 'station-agent',
      config: { engineId: 'station' },
    });
    state.engines = [off('claude', 'Claude Code'), station];
    state.agents = [
      engineAgent('claude', 'Claude Code'),
      {
        slug: agentId('station'),
        name: 'Station Assistant',
        available: true,
        engineId: engineId('station'),
        execution: { agentConnectionId: engineConnectionId('station') },
      },
    ];
    state.models = [refusedProvider()];
    render(<CustomizeLanding />);
    expect(screen.queryByText(/Station ready/)).toBeNull();
    expect(
      describeEngine(station as never, state.models as never, false).group,
    ).toBe('attention');
  });

  // The ready banner reads the same rule as the card and the list: a provider
  // that was added but never checked leaves Station's own engine unable to run.
  test('a provider added but never checked: the card does not say Station ready, the banner is not Ready to go, and the list needs a provider', () => {
    const station = engine('station', 'Station', {
      type: 'station-agent',
      config: { engineId: 'station' },
    });
    state.engines = [off('claude', 'Claude Code'), station];
    state.agents = [
      engineAgent('claude', 'Claude Code'),
      {
        slug: agentId('station'),
        name: 'Station Assistant',
        available: true,
        engineId: engineId('station'),
        execution: { agentConnectionId: engineConnectionId('station') },
      },
    ];
    // Saved with its readiness read, but its check never ran.
    const saved = refusedProvider();
    state.models = [
      {
        ...saved,
        readinessEvidence: {
          ...saved.readinessEvidence,
          check: { status: 'not-checked' },
        },
      },
    ];
    render(<CustomizeLanding />);
    expect(screen.queryByText(/Station ready/)).toBeNull();
    expect(screen.queryByText('Ready to go. Nothing needs you.')).toBeNull();
    const row = describeEngine(station as never, state.models as never, false);
    expect(row.group).toBe('attention');
    expect(row.status.label).toBe('Needs a provider');
    // A provider is added, so nothing here asks for another: the engine waits
    // on its check, and the way forward is the Providers page.
    expect(row.reason).toBe("Z.AI hasn't passed a check yet.");
    const banner = screen.getByRole('region', {
      name: 'Nothing can start a chat yet.',
    });
    expect(
      within(banner).getByText(
        "Turn an engine on. Station's own engine runs once a provider passes its check.",
      ),
    ).toBeTruthy();
    // One link: Engines, where the engine is turned on.
    expect(within(banner).queryAllByRole('link')).toEqual([]);
    expect(
      within(banner).getByRole('button', { name: 'Open Engines' }),
    ).toBeTruthy();
    // Neither the banner nor the Station row asks for another provider. (The
    // Providers card keeps its own standing "Add a provider" link, as every
    // card keeps its add link; it is not part of this state's words.)
    expect(banner.textContent).not.toMatch(/add a provider/i);
    expect(row.reason).not.toMatch(/add a provider/i);
  });

  test('an engine that is on but not signed in keeps the sign-in words', () => {
    state.engines = [
      off('claude', 'Claude Code'),
      engine('codex', 'Codex', {
        status: 'error',
        prerequisites: [
          {
            id: 'codex-auth',
            name: 'Codex login',
            description: 'Sign in.',
            status: 'missing',
            category: 'required',
          },
        ],
      }),
    ];
    state.agents = [
      engineAgent('claude', 'Claude Code'),
      engineAgent('codex', 'Codex'),
    ];
    render(<CustomizeLanding />);
    expect(screen.queryByText('Every engine is off')).toBeNull();
    expect(screen.queryByText('Codex is off')).toBeNull();
  });
});

describe('round 2: Station ready, the ACP list and the default line', () => {
  /** Station's own Agent: no engine connection, runnable. */
  const stationAgent = () => ({
    slug: agentId('station'),
    name: 'Station Assistant',
    available: true,
  });

  test('the Engines card says Station ready when its own engine can run, among the engines named', () => {
    freshStation();
    state.agents = [...(state.agents as unknown[]), stationAgent()];
    render(<CustomizeLanding />);
    expect(
      screen.getByText('Claude Code and Codex signed in · Station ready'),
    ).toBeTruthy();
  });

  test('a Station whose only runnable engine is its own says Station ready, not that no engine is signed in', () => {
    state.engines = [];
    state.agents = [stationAgent()];
    render(<CustomizeLanding />);
    expect(screen.getByText('Station ready')).toBeTruthy();
    expect(screen.queryByText('No engine is signed in')).toBeNull();
    // The same decision as the banner.
    expect(screen.getByText('Ready to go. Nothing needs you.')).toBeTruthy();
  });

  test('Station is not ready when its Agent cannot start a chat', () => {
    state.engines = [];
    state.agents = [{ ...stationAgent(), available: false }];
    render(<CustomizeLanding />);
    expect(screen.queryByText('Station ready')).toBeNull();
    expect(screen.getByText('No engines added yet')).toBeTruthy();
  });

  const cursorProblem = () => {
    freshStation();
    state.engines = [
      engine('claude', 'Claude Code'),
      engine('cursor', 'Cursor', {
        status: 'error',
        setup: { state: 'configured', detected: true, configured: true },
      }),
    ];
  };

  test('an unreadable ACP list is told apart from an engine that is not ACP: Retry, not a different fix', () => {
    cursorProblem();
    state.acpRead = 'error';
    render(<CustomizeLanding />);
    // No navigation link in place of the inline check.
    expect(
      screen.queryByRole('link', { name: /Connect again, Cursor/ }),
    ).toBeNull();
    // The failed read shows its Retry on the page and beside the problem.
    expect(screen.getByText("Couldn't check everything")).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', {
        name: "Retry reading engines, Cursor couldn't start",
      }),
    );
    expect(state.refetchAcp).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.refetchAcp).toHaveBeenCalledTimes(2);
  });

  test('once the last engine problem clears, a stale ACP read error no longer hides the ready banner', () => {
    cursorProblem();
    state.acpRead = 'error';
    const { rerender } = render(<CustomizeLanding />);
    expect(screen.getByText("Couldn't check everything")).toBeTruthy();
    expect(state.acpEnabled.at(-1)).toBe(true);
    // The engine recovers; the cached ACP error is still there.
    freshStation();
    state.acpRead = 'error';
    rerender(<CustomizeLanding />);
    expect(state.acpEnabled.at(-1)).toBe(false);
    expect(screen.queryByText("Couldn't check everything")).toBeNull();
    expect(screen.getByText('Ready to go. Nothing needs you.')).toBeTruthy();
  });

  test('the landing does not enable the ACP read while no engine fix needs it', () => {
    freshStation();
    render(<CustomizeLanding />);
    // The landing's own call is the last in a render (the managed-policy hook
    // reads the list for its own purpose, with its own condition).
    expect(state.acpEnabled.at(-1)).toBe(false);
  });

  test('while the ACP list is still being read the fix waits, disabled, and is not a link', () => {
    cursorProblem();
    state.acpRead = 'pending';
    render(<CustomizeLanding />);
    expect(
      screen.queryByRole('link', { name: /Connect again, Cursor/ }),
    ).toBeNull();
    const waiting = screen.getByRole('button', { name: 'Connect again' });
    expect((waiting as HTMLButtonElement).disabled).toBe(true);
  });

  test('an engine the settled list does not hold is not ACP, and opens its own page', () => {
    cursorProblem();
    state.acpRead = 'data';
    state.acp = [{ id: 'another' }];
    render(<CustomizeLanding />);
    expect(
      screen.getByRole('link', {
        name: "Connect again, Cursor couldn't start",
      }),
    ).toBeTruthy();
  });

  test('the default line takes the model the Agent records on itself, as the composer chip does', () => {
    freshStation();
    state.agents = [
      { ...engineAgent('claude', 'Claude Code'), model: 'claude-opus-5' },
      engineAgent('codex', 'Codex'),
    ];
    render(<CustomizeLanding />);
    expect(screen.getByText(/New chats start on/).textContent).toContain(
      'New chats start on Claude Code · Claude Opus 5 because it was signed in first.',
    );
  });

  test('Change is one no-wrap unit with the last word of the sentence', () => {
    freshStation();
    render(<CustomizeLanding />);
    const change = screen.getByRole('button', { name: 'Change' });
    const tail = change.parentElement as HTMLElement;
    expect(tail.className).toBe('customize-default__tail');
    expect(tail.textContent).toBe('first. Change');
  });
});

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

/**
 * The landing's own actions: its cards, callouts, banner and foot notes. The Ask
 * Station button belongs to the page frame's header, whose stylesheet this
 * fixture does not load, and Change has its own check below.
 */
const LANDING_ACTIONS = [
  '.customize-card a',
  '.customize-card button',
  '.customize-landing__status a',
  '.customize-landing__status button:not(.customize-default__change)',
  '.customize-landing__notes a',
].join(', ');

// jsdom evaluates no media query and computes no layout: put the rendered
// landing into Chromium with the cascade-resolved stylesheets and measure.
describe.skipIf(!chromiumAvailable)(
  'the card actions on a phone, in a real engine',
  () => {
    test('the landing card, callout, banner and foot-note actions are each tappable at 44px with every tested point reaching them (rounded cut-outs not checked, an edge strip of up to 0.55px not seen), and Change is hit at 44px', async () => {
      freshStation();
      state.engines?.push(
        engine('station', 'Station', {
          type: 'station-agent',
          status: 'missing_prerequisites',
          setup: { state: 'configured', detected: true, configured: true },
          prerequisites: [
            {
              id: 'station-provider',
              name: 'Provider',
              category: 'required',
              status: 'missing',
              description: 'Choose a provider.',
            },
          ],
        }),
      );
      state.tools = [
        {
          id: 'example-tools',
          displayName: 'Example tools',
          probe: { ok: false, toolCount: 0, checkedAt: CHECKED },
        },
      ];
      state.models = [refusedProvider()];
      // The model makes the sentence long enough to wrap at 390px.
      state.agents = [
        {
          ...engineAgent('claude', 'Claude Code'),
          execution: {
            agentConnectionId: engineConnectionId('claude'),
            modelId: 'claude-opus-5',
          },
        },
        engineAgent('codex', 'Codex'),
      ];
      const css = [
        '../index.css',
        '../components/PageCallout.css',
        '../views/customize/customize.css',
      ]
        .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
        .join('\n');
      assertNoImportsSurvive(css);
      const { container } = render(<CustomizeLanding />);
      const markup = container.innerHTML;
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
        });
        const page = await context.newPage();
        // A phone has overlay scrollbars: without them the page is 390px wide, as it is there.
        await page.setContent(
          `<style>${css}html{scrollbar-width:none}html::-webkit-scrollbar{display:none}</style>${markup}`,
        );
        const taps = await measureTapAreas(page, LANDING_ACTIONS);
        const measured = await page.evaluate(() => {
          // Narrow the sentence to exactly the width of its words, so that
          // Change has to go to a new line unless it is tied to the last word.
          const line = document.querySelector<HTMLElement>(
            '.customize-default__line',
          );
          const changeButton = line?.querySelector<HTMLElement>(
            '.customize-default__change',
          );
          if (line && changeButton) {
            const wordsOnly = document.createRange();
            wordsOnly.setStartBefore(line.firstChild as Node);
            wordsOnly.setEndBefore(changeButton);
            line.style.display = 'block';
            line.style.width = 'max-content';
            const wide = wordsOnly.getBoundingClientRect().width;
            line.style.width = `${Math.ceil(wide) + 2}px`;
          }
          const change = document.querySelector<HTMLElement>(
            '.customize-default__change',
          );
          if (!change) throw new Error('Change did not render');
          const box = change.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const middle = box.top + box.height / 2;
          const hit = (y: number) => document.elementFromPoint(x, y) === change;
          let reach = 0;
          while (hit(middle - reach - 1) && reach < 60) reach += 1;
          let below = 0;
          while (hit(middle + below + 1) && below < 60) below += 1;
          // Change must share a line with the words before it: the text node
          // just before it (re-parsed, so it holds the nbsp) ends on the same line.
          const before = change.previousSibling;
          const words = document.createRange();
          if (before) words.selectNodeContents(before);
          const wordRects = [...words.getClientRects()];
          const lastWords = wordRects[wordRects.length - 1];
          return {
            changeHeight: reach + below + 1,
            sameLine: lastWords
              ? Math.abs(lastWords.top - box.top) < box.height
              : false,
          };
        });
        expect(taps.targets.length).toBeGreaterThan(8);
        // Every pixel centre, and a point just inside every edge and corner, of
        // each action's region reaches that action or its own descendants; no
        // two regions' bounding rectangles share area. Not checked: points in
        // a rounded corner's cut-out, and an edge strip of up to 0.55px (the
        // rounding band plus the probe inset; see tests/helpers/tap-areas.ts).
        expect(tapAreaProblems(taps)).toEqual([]);
        expect(measured.changeHeight).toBeGreaterThanOrEqual(44);
        expect(measured.sameLine).toBe(true);

        // At desktop width both actions fit on the same line. The gap
        // between them must not let Turn off intercept a setup click.
        await page.setViewportSize({ width: 1440, height: 900 });
        const fixes = await measureTapAreas(
          page,
          '.customize-card__problem [aria-label$=", Station needs setup"]',
        );
        expect(fixes.targets.map(({ name }) => name)).toEqual([
          'Set up',
          'Turn off',
        ]);
        expect(tapAreaProblems(fixes, 0)).toEqual([]);
      } finally {
        await browser.close();
      }
    }, 120_000);

    test('in the bare callout, the callout link Open Engines and the Providers card link Add a provider are each tappable at 44px with every tested point reaching them (rounded cut-outs not checked, an edge strip of up to 0.55px not seen)', async () => {
      freshStation();
      state.engines = [];
      state.agents = [];
      const css = [
        '../index.css',
        '../components/PageCallout.css',
        '../views/customize/customize.css',
      ]
        .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
        .join('\n');
      assertNoImportsSurvive(css);
      const { container } = render(<CustomizeLanding />);
      const markup = container.innerHTML;
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
        });
        const page = await context.newPage();
        // A phone has overlay scrollbars: without them the page is 390px wide, as it is there.
        await page.setContent(
          `<style>${css}html{scrollbar-width:none}html::-webkit-scrollbar{display:none}</style>${markup}`,
        );
        const taps = await measureTapAreas(page, LANDING_ACTIONS);
        const names = taps.targets.map((target) => target.name);
        expect(names).toContain('Add a provider');
        expect(names).toContain('Open Engines');
        expect(tapAreaProblems(taps)).toEqual([]);
      } finally {
        await browser.close();
      }
    }, 120_000);
  },
);
