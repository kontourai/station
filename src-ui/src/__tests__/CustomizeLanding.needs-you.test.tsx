/**
 * @vitest-environment jsdom
 *
 * What the Customize landing says needs you. The real item derivation
 * (`useConnectionSectionSignals` over `deriveConnectionHealth`) runs over
 * mocked reads in the shapes the server returns, so each recorded readiness
 * failure is driven end to end into the banner, its card and the roll-up the
 * sidebar dot reads, and a fresh Station is driven into "Nothing needs you".
 */

import {
  agentId,
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  agents: [] as unknown[],
  agentsLoaded: true,
  engines: [] as unknown[] | undefined,
  enginesFailed: false,
  models: [] as unknown[],
  tools: [] as unknown[] | undefined,
  knowledge: undefined as unknown,
  config: undefined as Record<string, unknown> | undefined,
  quiet: false,
  record: vi.fn(),
  refetchEngines: vi.fn(),
}));
const navigate = vi.hoisted(() => vi.fn());
const setDockState = vi.hoisted(() => vi.fn());
const launchChat = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const newChatIntent = vi.hoisted(() => vi.fn(() => true));

vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: () => ({ data: state.agents }),
  useSkillsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => ({ data: state.models, isSuccess: true }),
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
  }),
  useGlobalKnowledgeStatusQuery: () => ({ data: state.knowledge }),
  useRecordNewChatDefaultMutation: () => ({
    mutate: state.record,
    isPending: false,
    isError: false,
  }),
  useSshEnvironmentsQuery: () => ({ data: [] }),
  sshEnvironmentsToKnownEnvironments: () => [],
  useACPConnectionsQuery: () => ({ data: [] }),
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
  state.tools = [];
  state.knowledge = undefined;
  state.config = undefined;
  state.quiet = false;
  state.record.mockReset();
  state.refetchEngines.mockReset();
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
        /Claude Code, Codex signed in\. You can start a chat now\./,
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
    expect(step('Set up search')).toBe('/settings?view=knowledge');
    expect(
      screen.getByText('2 engines · Claude Code and Codex signed in'),
    ).toBeTruthy();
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
    expect(fix(/^Reconnect, Cursor couldn't start/).getAttribute('href')).toBe(
      '/customize/engines/cursor',
    );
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

  test('makes no readiness claim when nothing can start a chat', () => {
    state.engines = [];
    state.agents = [];
    render(<CustomizeLanding />);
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

describe('Ask Station to set something up', () => {
  test('starts a chat on the Agent that answers Ask Station prompts, with a prompt that does not promise what it cannot do', () => {
    freshStation();
    render(<CustomizeLanding />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Ask Station to set something up' }),
    );
    expect(launchChat).toHaveBeenCalledTimes(1);
    const [slug, , prompt] = launchChat.mock.calls[0] as unknown as [
      string,
      string,
      string,
    ];
    expect(slug).toBe('claude');
    expect(prompt).toContain('list_providers');
    expect(prompt).toContain("You can't save keys or add providers");
  });

  test('with no Agent able to start a chat, opens Engines instead of doing nothing', () => {
    render(<CustomizeLanding />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Ask Station to set something up' }),
    );
    expect(launchChat).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/customize/engines');
  });
});
