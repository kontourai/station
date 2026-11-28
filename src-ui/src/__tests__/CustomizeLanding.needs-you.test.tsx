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
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const state = vi.hoisted(() => ({
  agents: [] as unknown[],
  agentsLoaded: true,
  engines: [] as unknown[] | undefined,
  enginesFailed: false,
  models: [] as unknown[],
  modelsFailed: false,
  acp: [] as Array<{ id: string }>,
  catalog: [] as unknown[],
  checking: { engine: false, provider: false, tool: false },
  tools: [] as unknown[] | undefined,
  knowledge: undefined as unknown,
  config: undefined as Record<string, unknown> | undefined,
  quiet: false,
  record: vi.fn(),
  refetchEngines: vi.fn(),
  refetchModels: vi.fn(),
  reconnectEngine: vi.fn(),
  testProvider: vi.fn(),
  reconnectTool: vi.fn(),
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
  useReconnectACPConnectionMutation: () => ({
    mutate: state.reconnectEngine,
    isPending: state.checking.engine,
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
  useRecordNewChatDefaultMutation: () => ({
    mutate: state.record,
    isPending: false,
    isError: false,
  }),
  useSshEnvironmentsQuery: () => ({ data: [] }),
  sshEnvironmentsToKnownEnvironments: () => [],
  useACPConnectionsQuery: () => ({ data: state.acp }),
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
  useManagedPolicySummary: () => undefined,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => state.agents,
  useAgentsLoaded: () => state.agentsLoaded,
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => state.config }));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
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
vi.mock('../components/project-sidebar/quietSidebarPreview', () => ({
  useQuietSidebarPreview: () => state.quiet,
}));
vi.mock('../lib/newChatIntent', () => ({
  dispatchNewChatIntent: newChatIntent,
}));
vi.mock('../app-shell/chat-placement', () => ({ showChatPageOrDock: vi.fn() }));

import { CustomizeLanding } from '../views/customize/CustomizeLanding';
import { CustomizeNav } from '../views/customize/CustomizeNav';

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

/** The Customize items whose card carries the "needs you" mark. */
function markedCards(): string[] {
  return screen
    .getAllByRole('heading', { level: 3 })
    .filter((heading) => heading.textContent?.includes('needs you'))
    .map((heading) => heading.querySelector('a')!.textContent!);
}

beforeEach(() => {
  state.agents = [];
  state.agentsLoaded = true;
  state.engines = [];
  state.enginesFailed = false;
  state.models = [];
  state.modelsFailed = false;
  state.acp = [];
  state.catalog = [];
  state.checking = { engine: false, provider: false, tool: false };
  state.tools = [];
  state.knowledge = undefined;
  state.config = undefined;
  state.quiet = false;
  state.record.mockReset();
  state.refetchEngines.mockReset();
  state.refetchModels.mockReset();
  state.reconnectEngine.mockReset();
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
    expect(container.querySelector('.customize-item__dot')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start a chat' }));
    expect(newChatIntent).toHaveBeenCalled();
  });

  test('gives each card what is there and its one next step', () => {
    render(<CustomizeLanding />);
    const step = (label: string) =>
      screen.getByRole('link', { name: label }).getAttribute('href');
    expect(step('New agent')).toBe('/agents/new');
    expect(step('Browse skills')).toBe('/registry/skills');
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
    render(<CustomizeLanding />);
    expect(screen.getByText('Ready to go. Nothing needs you.')).toBeTruthy();
    expect(markedCards()).toEqual([]);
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
      fix(/^Retry check, Cursor couldn't start/).getAttribute('href'),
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

  test('says the sidebar dot clears only where that dot exists', () => {
    const { unmount } = render(<CustomizeLanding />);
    expect(screen.queryByText(/dot on Customize in the sidebar/)).toBeNull();
    unmount();
    state.quiet = true;
    render(<CustomizeLanding />);
    expect(
      screen.getByText(
        /The dot on Customize in the sidebar clears when these are fixed\./,
      ),
    ).toBeTruthy();
  });

  test('one problem reads as one thing', () => {
    state.models = [];
    state.tools = [];
    render(<CustomizeLanding />);
    expect(
      screen.getByRole('region', { name: '1 thing needs you' }),
    ).toBeTruthy();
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

  test('a bare machine says nothing can start a chat, as a neutral notice with no mark', () => {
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
    expect(banner.className).toContain('customize-banner--neutral');
    expect(markedCards()).toEqual([]);
    expect(container.querySelector('.customize-item__dot')).toBeNull();
    fireEvent.click(
      within(banner).getByRole('button', { name: 'Open Engines' }),
    );
    expect(navigate).toHaveBeenCalledWith('/customize/engines');
    expect(
      within(banner)
        .getByRole('link', { name: 'Add a provider' })
        .getAttribute('href'),
    ).toBe('/customize/providers/new');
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
});

describe('every recorded failure, through the banner, the card and the roll-up', () => {
  /** The nav's marked items: the roll-up the sidebar dot also reads. */
  function navMarks(): string[] {
    const nav = screen.getByRole('navigation', { name: 'Customize' });
    return within(nav)
      .getAllByRole('link')
      .filter((link) => link.textContent?.includes('needs attention'))
      .map(
        (link) => link.querySelector('.customize-item__label')!.textContent!,
      );
  }

  const failedSmoke = {
    evidenceVersion: 1,
    level: 'prerequisite-ready',
    observedAt: CHECKED,
    freshness: 'fresh',
    summary: '',
    smoke: { status: 'failed', freshness: 'fresh', turnLimit: 1 },
  };

  test.each([
    [
      'a fresh failed engine check',
      () => {
        state.engines = [
          engine('claude', 'Claude Code', { readinessEvidence: failedSmoke }),
        ];
      },
      'Claude Code failed its last check',
      'Engines',
      /^Retry check, Claude Code failed its last check/,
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
  ])('%s', (_name, arrange, words, item, fixName) => {
    freshStation();
    arrange();
    render(
      <>
        <CustomizeNav activeId="customize" />
        <CustomizeLanding />
      </>,
    );
    const banner = screen.getByRole('region', { name: '1 thing needs you' });
    expect(within(banner).getByText(new RegExp(words))).toBeTruthy();
    expect(markedCards()).toEqual([item]);
    expect(screen.getByRole('link', { name: fixName })).toBeTruthy();
    expect(navMarks()).toEqual([item]);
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
  const cursor = () =>
    engine('cursor', 'Cursor', {
      status: 'error',
      setup: { state: 'configured', detected: true, configured: true },
    });

  test('Retry check on an added ACP engine runs its check, and says Checking… meanwhile', () => {
    freshStation();
    state.engines = [engine('claude', 'Claude Code'), cursor()];
    state.acp = [{ id: 'cursor' }];
    const { unmount } = render(<CustomizeLanding />);
    fireEvent.click(
      screen.getByRole('button', {
        name: "Retry check, Cursor couldn't start",
      }),
    );
    expect(state.reconnectEngine).toHaveBeenCalledWith('cursor');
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
      screen.getByRole('link', { name: "Retry check, Cursor couldn't start" }),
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
      'New chats start on Claude Code · Opus 5 because it was signed in first.',
    );
  });
});

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

// jsdom evaluates no media query and computes no layout: put the rendered
// landing into Chromium with the cascade-resolved stylesheets and measure.
describe.skipIf(!chromiumAvailable)(
  'the card actions on a phone, in a real engine',
  () => {
    test('every link and button is at least 44px tall and wide, and Change is hit at 44px', async () => {
      freshStation();
      state.tools = [
        {
          id: 'example-tools',
          displayName: 'Example tools',
          probe: { ok: false, toolCount: 0, checkedAt: CHECKED },
        },
      ];
      state.models = [refusedProvider()];
      const css = ['../index.css', '../views/customize/customize.css']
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
        await page.setContent(`<style>${css}</style>${markup}`);
        const measured = await page.evaluate(() => {
          const targets = [
            ...document.querySelectorAll(
              '.customize-landing a, .customize-landing button:not(.customize-default__change)',
            ),
          ].map((element) => {
            const box = element.getBoundingClientRect();
            return {
              name: (element.textContent ?? '').trim(),
              height: box.height,
              width: box.width,
            };
          });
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
          return { targets, changeHeight: reach + below + 1 };
        });
        expect(measured.targets.length).toBeGreaterThan(8);
        for (const target of measured.targets) {
          expect(target.height, `${target.name} height`).toBeGreaterThanOrEqual(
            44,
          );
          expect(target.width, `${target.name} width`).toBeGreaterThanOrEqual(
            44,
          );
        }
        expect(measured.changeHeight).toBeGreaterThanOrEqual(44);
      } finally {
        await browser.close();
      }
    }, 120_000);
  },
);
