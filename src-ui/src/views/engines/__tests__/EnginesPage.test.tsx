/**
 * @vitest-environment jsdom
 *
 * The Engines page: its groups, the rows in them, and the actions on a row
 * (Add a found engine, Retry check). The grouping rule has its own test
 * (`engine-rows.test.ts`); this one proves the page draws it.
 */

import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const navigate = vi.fn();
const state = vi.hoisted(() => ({
  engines: [] as unknown[],
  enginesLoading: false,
  enginesError: false,
  providers: [] as unknown[],
  detected: [] as unknown[],
  unregistered: [] as unknown[],
  acp: [] as unknown[],
  accounts: {} as Record<string, unknown>,
  usage: {} as Record<string, unknown>,
  defaultId: undefined as string | undefined,
  addFails: false,
}));
const refetchEngines = vi.fn();
const reconnect = vi.fn();
const recheck = vi.fn();
const addEngine = vi.fn();

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.example.test',
    authorityKey: 'k',
    isCurrent: () => true,
  }),
}));
vi.mock('../../../hooks/useNewChatDefaultEngineId', () => ({
  useNewChatDefaultEngineId: () => state.defaultId,
}));
vi.mock('../../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({
    data: { externalEngines: state.detected },
    refetch: vi.fn(),
  }),
}));
vi.mock('../../../hooks/useManagedEngines', () => ({
  useManagedEngineStateFor: () => () => null,
}));
vi.mock('../../../hooks/useACPConnections', () => ({
  useACPConnections: () => ({ data: state.acp }),
  useACPConnectionRegistry: () => ({ data: [] }),
  useUnregisteredACPConnections: () => ({ data: state.unregistered }),
}));
vi.mock('../../customize/NewChatDefaultLine', () => ({
  NewChatDefaultLine: () => <p>New chats start on the default.</p>,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useEngineConnectionsQuery: () => ({
    data: state.engines,
    isLoading: state.enginesLoading,
    isError: state.enginesError,
    refetch: refetchEngines,
  }),
  useModelConnectionsQuery: () => ({ data: state.providers }),
  useReconnectACPConnectionMutation: () => ({
    mutate: reconnect,
    isPending: false,
    isError: false,
  }),
  useTestAgentConnectionMutation: () => ({
    mutate: recheck,
    isPending: false,
    isError: false,
  }),
  useConnectAndMaterializeEngineMutation: () => ({
    mutate: (id: string, options?: { onError?: (error: Error) => void }) => {
      addEngine(id);
      if (state.addFails) options?.onError?.(new Error('boom'));
    },
  }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: (id: string) => ({
    data: state.accounts[id],
    isLoading: false,
    isSuccess: id in state.accounts,
  }),
  useEngineAccountUsageQuery: (id: string) => ({
    data: state.usage[id],
    isLoading: false,
  }),
}));

import { EnginesPage } from '../EnginesPage';

function engine(
  id: string,
  name: string,
  overrides: Partial<AgentConnectionView> = {},
  signedIn = false,
): AgentConnectionView {
  return {
    id,
    kind: 'agent',
    type: id,
    name,
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    config: { engineId: id },
    prerequisites: [
      {
        id: `${id}-cli`,
        name: `${id}-cli`,
        description: id,
        status: 'installed',
        category: 'required',
      },
      ...(signedIn
        ? [
            {
              id: `${id}-auth`,
              name: `${id}-auth`,
              description: id,
              status: 'installed' as const,
              category: 'required' as const,
            },
          ]
        : []),
    ],
    setup: { state: 'ready', detected: true, configured: true },
    ...overrides,
  } as AgentConnectionView;
}

const CLAUDE = engine('claude', 'Claude Code', {}, true);
const OPENCODE = engine('opencode', 'OpenCode', { type: 'acp' });
const FOUND = {
  engineId: 'kiro',
  name: 'Kiro CLI',
  registryEntryId: 'kiro-cli',
  detected: true,
  ready: false,
  source: 'path',
  reason: 'not_connected',
};

function group(name: string) {
  return screen.getByRole('region', { name: new RegExp(`^${name}`) });
}

describe('EnginesPage', () => {
  beforeEach(() => {
    navigate.mockReset();
    refetchEngines.mockReset();
    reconnect.mockReset();
    recheck.mockReset();
    addEngine.mockReset();
    Object.assign(state, {
      engines: [CLAUDE, OPENCODE],
      enginesLoading: false,
      enginesError: false,
      providers: [],
      detected: [FOUND],
      unregistered: [],
      acp: [],
      accounts: {
        claude: {
          activeProfileRef: 'personal',
          accounts: [
            {
              ref: 'personal',
              label: 'Personal Max',
              authState: 'authenticated',
              login: 'unavailable',
            },
          ],
        },
      },
      usage: {
        claude: {
          status: 'ok',
          windows: [{ id: 'weekly', label: 'Weekly limit', usedPercent: 38 }],
        },
      },
      defaultId: 'claude',
      addFails: false,
    });
  });

  test('lists engines in their groups, so only a checked sign-in reads as able to run', () => {
    render(<EnginesPage />);
    const running = group('What can run now');
    expect(within(running).getByText('Claude Code')).toBeTruthy();
    expect(within(running).queryByText('OpenCode')).toBeNull();
    const unchecked = group('Installed, sign-in not checked');
    expect(within(unchecked).getByText('OpenCode')).toBeTruthy();
    expect(within(unchecked).getByText('Not checked')).toBeTruthy();
    const found = group('Found on this computer');
    expect(within(found).getByText('Kiro CLI')).toBeTruthy();
    // Nothing is called Ready because its program was found, and no group is a Mac.
    expect(screen.queryByText(/on this Mac/)).toBeNull();
  });

  test('a running engine names its provider and account, what is left, and the default', () => {
    render(<EnginesPage />);
    const running = group('What can run now');
    expect(within(running).getByText('Default for new chats')).toBeTruthy();
    expect(
      within(running).getByText('Claude subscription · Personal Max'),
    ).toBeTruthy();
    expect(within(running).getByText('62% left')).toBeTruthy();
    expect(within(running).getByText('Signed in')).toBeTruthy();
    expect(screen.getByText('New chats start on the default.')).toBeTruthy();
    // The row is a link to the engine's page.
    expect(
      within(running).getByRole('link', { name: 'Claude Code' }),
    ).toHaveProperty(
      'href',
      expect.stringContaining('/customize/engines/claude'),
    );
  });

  test('an engine with no readable allowance shows no meter', () => {
    state.usage = {};
    render(<EnginesPage />);
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.queryByText(/% left/)).toBeNull();
  });

  test('Add on a found engine adds that engine, once', () => {
    render(<EnginesPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Kiro CLI' }));
    expect(addEngine).toHaveBeenCalledWith('kiro-cli');
  });

  test('a found engine that cannot be added says so in plain words', () => {
    state.addFails = true;
    render(<EnginesPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Kiro CLI' }));
    expect(screen.getByText(/Kiro CLI couldn't be added\./)).toBeTruthy();
  });

  test('an engine that needs attention gives its reason, Retry check and See why', () => {
    state.engines = [
      CLAUDE,
      engine('codex', 'Codex', {
        status: 'error',
        prerequisites: [
          {
            id: 'codex-auth',
            name: 'codex-auth',
            description: 'Codex login',
            status: 'missing',
            category: 'required',
          },
        ],
      }),
    ];
    render(<EnginesPage />);
    const attention = group('Needs attention');
    expect(within(attention).getByText('Codex')).toBeTruthy();
    fireEvent.click(
      within(attention).getByRole('button', { name: 'Retry check, Codex' }),
    );
    expect(recheck).toHaveBeenCalledWith('codex');
    expect(
      within(attention)
        .getByRole('link', { name: 'See why, Codex' })
        .getAttribute('href'),
    ).toBe('/customize/engines/codex');
  });

  test('Retry check on a saved engine that never connected reconnects it', () => {
    state.unregistered = [{ id: 'lab', name: 'Lab Engine', status: 'error' }];
    render(<EnginesPage />);
    fireEvent.click(
      within(group('Needs attention')).getByRole('button', {
        name: 'Retry check, Lab Engine',
      }),
    );
    expect(reconnect).toHaveBeenCalledWith('lab');
  });

  test('a turned-off engine is in Off, not in what can run', () => {
    state.engines = [{ ...CLAUDE, enabled: false, status: 'disabled' }];
    render(<EnginesPage />);
    expect(within(group('Off')).getByText('Claude Code')).toBeTruthy();
    expect(
      within(group('Off')).getByText('Off', { selector: '.status-pill' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: /^What can run now/ }),
    ).toBeNull();
    expect(screen.getByText('Nothing can run yet')).toBeTruthy();
  });

  test('an ACP engine row draws its saved icon, not initials', () => {
    state.engines = [
      engine('kiro-kas', 'Kiro (KAS)', {
        type: 'acp',
        config: { engineId: 'acp', icon: 'brand:kiro' },
      }),
    ];
    const { container } = render(<EnginesPage />);
    expect(screen.getByText('Kiro (KAS)')).toBeTruthy();
    expect(container.querySelector('.brand-icon--kiro')).toBeTruthy();
    expect(screen.queryByText('KK')).toBeNull();
  });

  test('an engine that just registered is one row while the unregistered read still lists it', () => {
    // The registered inventory has updated; the separate unregistered read
    // has not, so it still names the same engine as never connected.
    state.unregistered = [
      { id: 'opencode', name: 'OpenCode', status: 'error', enabled: true },
    ];
    state.detected = [
      {
        ...FOUND,
        engineId: 'opencode',
        registryEntryId: 'opencode',
        name: 'OpenCode',
      },
    ];
    const { container } = render(<EnginesPage />);
    expect(
      container.querySelectorAll('a[href="/customize/engines/opencode"]'),
    ).toHaveLength(1);
    expect(screen.getAllByText('OpenCode')).toHaveLength(1);
    expect(
      within(group('Installed, sign-in not checked')).getByText('OpenCode'),
    ).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: /^Needs attention/ }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /^Add OpenCode/ })).toBeNull();
  });

  test('a saved engine that never connected and is turned off is listed in Off', () => {
    state.engines = [CLAUDE];
    state.unregistered = [
      { id: 'kiro-cli', name: 'Kiro', status: 'error', enabled: false },
    ];
    render(<EnginesPage />);
    expect(within(group('Off')).getByText('Kiro')).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: /^Needs attention/ }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Retry check, Kiro/ }),
    ).toBeNull();
  });

  test('states: loading, a failed read with retry, and no engines', () => {
    state.enginesLoading = true;
    const loading = render(<EnginesPage />);
    expect(screen.getByLabelText('Loading engines')).toBeTruthy();
    loading.unmount();

    state.enginesLoading = false;
    state.enginesError = true;
    const failed = render(<EnginesPage />);
    expect(screen.getByText("Couldn't read your engines")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchEngines).toHaveBeenCalledTimes(1);
    failed.unmount();

    state.enginesError = false;
    state.engines = [];
    state.detected = [];
    render(<EnginesPage />);
    expect(screen.getByText('Add an engine to get started')).toBeTruthy();
  });
});
