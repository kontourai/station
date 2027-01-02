/**
 * @vitest-environment jsdom
 *
 * The Engines page: its groups, the rows in them, and the actions on a row
 * (Add a found engine, Connect again). The grouping rule has its own test
 * (`engine-rows.test.ts`); this one proves the page draws it.
 */

import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render as mount,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const navigate = vi.fn();
const state = vi.hoisted(() => ({
  engines: [] as unknown[],
  enginesLoading: false,
  enginesError: false,
  providers: [] as unknown[],
  detected: [] as unknown[],
  unregistered: [] as unknown[],
  acp: [] as unknown[],
  failedRead: '' as string,
  accounts: {} as Record<string, unknown>,
  usage: {} as Record<string, unknown>,
  defaultId: undefined as string | undefined,
  addFails: false,
  managed: {} as Record<string, unknown>,
}));
const refetchEngines = vi.fn();
const reconnect = vi.fn();
const recheck = vi.fn();
const check = vi.fn();
const CHECKED = '2026-12-01T10:00:00.000Z';
const addEngine = vi.fn();

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
  useNavigationActions: () => ({ navigate }),
}));
const operatorScope = vi.hoisted(() => ({
  apiBase: 'https://station.example.test',
  authorityKey: 'k',
  isCurrent: () => true,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => operatorScope,
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({
    deviceClass: 'host',
    hostName: 'Studio Mac',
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
  useManagedEngineStateFor: () => (connection: { id: string }) =>
    state.managed[connection.id] ?? null,
}));
vi.mock('../../../hooks/useACPConnections', () => ({
  useACPConnections: () => ({ data: state.acp }),
  useACPConnectionRegistry: () => ({ data: [] }),
  useUnregisteredACPConnections: () => ({ data: state.unregistered }),
}));
vi.mock('../../customize/NewChatDefaultLine', () => ({
  NewChatDefaultLine: () => <p>New chats start on the default.</p>,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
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
  useSmokeAgentConnectionMutation: () => ({
    mutate: check,
    isPending: false,
    isError: false,
  }),
  useMaterializeEngineAgentMutation: () => ({ mutate: vi.fn() }),
  useConnectAndMaterializeEngineMutation: () => ({
    mutate: (id: string, options?: { onError?: (error: Error) => void }) => {
      addEngine(id);
      if (state.addFails) options?.onError?.(new Error('boom'));
    },
  }),
}));
vi.mock('../../../components/engine-sign-in/ChatSignIn', () => ({
  ChatSignIn: ({ engineId }: { engineId: string }) => (
    <div role="dialog" aria-label={`Signing in to ${engineId}`} />
  ),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  EngineAccountRequestError: class extends Error {},
  useEngineAccountsQuery: (id: string) => ({
    data: state.accounts[id],
    isError: state.failedRead === 'accounts',
    isLoading: false,
    isSuccess: id in state.accounts && state.failedRead !== 'accounts',
  }),
  useEngineAccountUsageQuery: (id: string) => ({
    data: state.usage[id],
    isError: state.failedRead === 'usage',
    isLoading: false,
  }),
}));

import { EnginesPage } from '../EnginesPage';

const API = operatorScope.apiBase;

function render(element: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return mount(
    <QueryClientProvider client={queryClient}>{element}</QueryClientProvider>,
  );
}

afterEach(() => {
  setClientCredentialResolver(undefined);
  _setApiBase('');
  vi.unstubAllGlobals();
});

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
    _setApiBase(API);
    setClientCredentialResolver(() => ({
      origin: API,
      requestAuthority: operatorScope,
    }));
    navigate.mockReset();
    refetchEngines.mockReset();
    reconnect.mockReset();
    recheck.mockReset();
    check.mockReset();
    addEngine.mockReset();
    Object.assign(state, {
      engines: [CLAUDE, OPENCODE],
      enginesLoading: false,
      enginesError: false,
      providers: [],
      detected: [FOUND],
      unregistered: [],
      acp: [],
      failedRead: '',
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
          windows: [
            {
              id: 'weekly',
              scope: 'account',
              label: 'Weekly limit',
              usedPercent: 38,
            },
          ],
        },
      },
      defaultId: 'claude',
      addFails: false,
      managed: {},
    });
  });

  test.each([
    {
      id: 'claude',
      name: 'Claude Code',
      route: '/api/connections/claude',
      acp: false,
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      route: '/acp/connections/opencode',
      acp: true,
    },
  ])(
    'the $name switch saves exactly once through its owner',
    async ({ id, name, route, acp }) => {
      if (acp) state.acp = [{ id }];
      const loaded = acp ? OPENCODE : CLAUDE;
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json({ success: true, data: { ...loaded, enabled: false } }),
      );
      vi.stubGlobal('fetch', fetch);
      const { rerender } = render(<EnginesPage />);
      fireEvent.click(screen.getByRole('switch', { name: `${name} on` }));
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      const [[url, options]] = fetch.mock.calls;
      expect(url).toBe(API + route);
      expect(options?.method).toBe('PUT');
      expect(JSON.parse(String(options?.body))).toMatchObject({
        enabled: false,
      });
      if (acp)
        expect(JSON.parse(String(options?.body))).toEqual({ enabled: false });
      state.engines = [{ ...loaded, enabled: false, status: 'disabled' }];
      rerender(
        <QueryClientProvider client={new QueryClient()}>
          <EnginesPage />
        </QueryClientProvider>,
      );
      const switchInOff = within(group('Off')).getByRole('switch', {
        name: `${name} on`,
      });
      expect(switchInOff.getAttribute('aria-checked')).toBe('false');
    },
  );

  test('a refused switch reports the error and preserves the saved setting', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json(
        { success: false, error: 'The engine could not be saved.' },
        { status: 400 },
      ),
    );
    vi.stubGlobal('fetch', fetch);
    render(<EnginesPage />);
    const toggle = screen.getByRole('switch', { name: 'Claude Code on' });
    fireEvent.click(toggle);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  test.each(['Missing library', undefined])(
    'keeps the check status alongside the last chat start and shows only the supplied details (%s)',
    (detail) => {
      state.acp = [
        {
          id: 'opencode',
          lastChatStartFailure: { at: '2026-12-27T09:15:00Z', detail },
        },
      ];
      render(<EnginesPage />);
      expect(screen.getByText(/Last chat start failed/)).toBeTruthy();
      expect(screen.getByText('Not checked')).toBeTruthy();
      if (detail) {
        fireEvent.click(screen.getByText('Details'));
        expect(screen.getByText(detail).closest('details')?.open).toBe(true);
      } else expect(screen.queryByText('Details')).toBeNull();
    },
  );
  test('lists engines in their groups, so only a checked sign-in reads as able to run', () => {
    render(<EnginesPage />);
    const running = group('What can run now');
    expect(
      within(running).getByText('Checked and ready for chats'),
    ).toBeTruthy();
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

  test('a provider warning names the affected route without asking for engine sign-in', () => {
    state.engines = [
      {
        ...OPENCODE,
        routeFailures: [{ model: 'codex/example', reason: 'limit' }],
      },
    ];
    render(<EnginesPage />);
    const unchecked = group('Installed, sign-in not checked');
    expect(
      within(unchecked).getByText(/Provider limit reached · codex\/example/),
    ).toBeTruthy();
    expect(
      within(unchecked).queryByRole('button', { name: /Sign in/ }),
    ).toBeNull();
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

  test.each(['accounts', 'usage'])(
    'a failed %s refresh cannot present a cached allowance',
    (read) => {
      state.failedRead = read;
      render(<EnginesPage />);
      expect(screen.queryByText(/% left/)).toBeNull();
      if (read === 'accounts')
        expect(screen.queryByText(/Personal Max/)).toBeNull();
    },
  );

  test('a missing active profile never borrows the first account or its allowance', () => {
    state.accounts.claude = {
      activeProfileRef: 'missing',
      accounts: [{ ref: 'personal', label: 'Personal Max' }],
    };
    render(<EnginesPage />);
    expect(screen.queryByText(/Personal Max/)).toBeNull();
    expect(screen.queryByText(/% left/)).toBeNull();
  });

  test('an exhausted reported window shows zero left', () => {
    state.usage.claude = {
      status: 'ok',
      windows: [
        {
          id: 'weekly',
          scope: 'account',
          label: 'Weekly limit',
          usedPercent: 100,
        },
      ],
    };
    render(<EnginesPage />);
    expect(screen.getByText('0% left')).toBeTruthy();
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

  const CODEX_LOGIN = {
    id: 'codex-auth',
    name: 'codex-auth',
    description: 'Codex login',
    category: 'required' as const,
  };

  test.each([
    ['never signed in', 'missing' as const, {}],
    ['a refused sign-in', 'installed' as const, { signInRefused: true }],
  ])('%s: the row signs in, and offers no check', async (_, status, config) => {
    state.engines = [
      CLAUDE,
      engine('codex', 'Codex', {
        status: 'error',
        prerequisites: [{ ...CODEX_LOGIN, status }],
        config,
      }),
    ];
    render(<EnginesPage />);
    expect(screen.queryByRole('button', { name: /Connect again/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Codex' }));
    await screen.findByRole('dialog', { name: 'Signing in to codex' });
    expect(navigate).not.toHaveBeenCalled();
  });

  test('a person who may not sign the engine in gets no Sign in', () => {
    state.accounts = { codex: { allowed: { signIn: false } } };
    state.engines = [
      engine('codex', 'Codex', {
        status: 'error',
        prerequisites: [{ ...CODEX_LOGIN, status: 'missing' }],
      }),
    ];
    render(<EnginesPage />);
    expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'See why, Codex' })).toBeTruthy();
  });

  test('an engine that needs attention gives its reason, Connect again and See why', () => {
    state.engines = [
      CLAUDE,
      engine('codex', 'Codex', {
        status: 'error',
        prerequisites: [{ ...CODEX_LOGIN, status: 'error' }],
      }),
    ];
    render(<EnginesPage />);
    const attention = group('Needs attention');
    expect(within(attention).getByText('Codex')).toBeTruthy();
    fireEvent.click(
      within(attention).getByRole('button', { name: 'Connect again, Codex' }),
    );
    expect(recheck).toHaveBeenCalledWith('codex', expect.anything());
    expect(check).not.toHaveBeenCalled();
    expect(
      within(attention)
        .getByRole('link', { name: 'See why, Codex' })
        .getAttribute('href'),
    ).toBe('/customize/engines/codex');
  });

  test('an engine that stayed silent offers Connect again, which only asks it anew', () => {
    state.engines = [
      { ...CLAUDE, status: 'degraded', readiness: 'checking' },
      engine('codex', 'Codex', { status: 'degraded', readiness: 'no-answer' }),
    ];
    render(<EnginesPage />);
    expect(
      within(group('What can run now')).getByText('Checking…'),
    ).toBeTruthy();
    const attention = group('Needs attention');
    expect(
      within(attention).getByText(
        "Codex hasn't answered. Station asks again by itself.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Checked and ready for chats')).toBeNull();
    expect(screen.queryByRole('button', { name: /Check again/ })).toBeNull();
    fireEvent.click(
      within(attention).getByRole('button', { name: 'Connect again, Codex' }),
    );
    expect(recheck).toHaveBeenCalledExactlyOnceWith('codex', expect.anything());
    expect(check).not.toHaveBeenCalled();
  });

  test.each([
    ['Needs attention', 'start-failed', "Codex couldn't start."],
    [
      'What can run now',
      'unexpected-response',
      'Codex answered, but not as asked.',
    ],
  ] as const)(
    '%s: Check again after %s sends one message',
    (label, reasonCode, reason) => {
      state.engines = [
        CLAUDE,
        engine(
          'codex',
          'Codex',
          {
            readinessEvidence: {
              evidenceVersion: 1,
              level: 'catalog-ready',
              observedAt: CHECKED,
              freshness: 'fresh',
              summary: '',
              smoke: {
                status: 'failed',
                freshness: 'fresh',
                testedAt: CHECKED,
                turnLimit: 1,
                reasonCode,
                reason,
              },
            },
          },
          true,
        ),
      ];
      render(<EnginesPage />);
      const again = within(group(label)).getByRole('button', {
        name: 'Check again, Codex',
      });
      // The mark the engine's own page puts on it, beside the words.
      expect(again.querySelector('svg')).toBeTruthy();
      // In plain sight before it is pressed, not only on hover.
      expect(
        screen.getByText(
          'Check again sends one short message, which can cost a little.',
        ).id,
      ).toBe(again.getAttribute('aria-describedby'));
      fireEvent.click(again);
      fireEvent.click(again);
      expect(check).toHaveBeenCalledExactlyOnceWith(
        { id: 'codex', confirmed: true },
        expect.anything(),
      );
      expect(recheck).not.toHaveBeenCalled();
    },
  );

  test('Connect again on a saved engine that never connected reconnects it', () => {
    state.unregistered = [{ id: 'lab', name: 'Lab Engine', status: 'error' }];
    render(<EnginesPage />);
    fireEvent.click(
      within(group('Needs attention')).getByRole('button', {
        name: 'Connect again, Lab Engine',
      }),
    );
    expect(reconnect).toHaveBeenCalledWith('lab', expect.anything());
  });

  test('a turned-off engine is in Off, not in what can run', () => {
    state.engines = [{ ...CLAUDE, enabled: false, status: 'disabled' }];
    render(<EnginesPage />);
    expect(within(group('Off')).getByText('Claude Code')).toBeTruthy();
    expect(
      within(group('Off')).getByText('Off', { selector: '.status-pill' }),
    ).toBeTruthy();
    // Nothing can run, so the empty state sits under its own heading, and the
    // new-chat default line (which names an engine that can run) is not shown.
    const running = group('What can run now');
    expect(within(running).getByText('Every engine is off')).toBeTruthy();
    expect(
      within(running).getByText(
        "Turn an engine on, or add a provider so Station's own engine can run.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText('New chats start on the default.')).toBeNull();
  });

  test('when policy alone keeps every engine off, the empty state does not offer to turn one on', () => {
    // The machine's policy refuses the engine: its switch reads off, and no
    // switch brings it back.
    state.engines = [{ ...CLAUDE, enabled: false, status: 'disabled' }];
    state.managed = { claude: { disallowed: true } };
    render(<EnginesPage />);
    const running = group('What can run now');
    expect(within(running).queryByText('Every engine is off')).toBeNull();
    expect(within(running).queryByText(/Turn an engine on/)).toBeNull();
    expect(within(running).getByText('Nothing can run yet')).toBeTruthy();
  });

  test('an engine turned off still offers turning one on while another is refused by policy', () => {
    state.engines = [
      { ...CLAUDE, enabled: false, status: 'disabled' },
      { ...engine('codex', 'Codex'), enabled: false, status: 'disabled' },
    ];
    state.managed = { claude: { disallowed: true } };
    render(<EnginesPage />);
    expect(
      within(group('What can run now')).getByText('Every engine is off'),
    ).toBeTruthy();
  });

  test('nothing can run for a reason other than every engine being off: the sign-in suggestion, under the same heading', () => {
    state.engines = [OPENCODE];
    render(<EnginesPage />);
    const running = group('What can run now');
    expect(within(running).getByText('Nothing can run yet')).toBeTruthy();
    expect(
      within(running).queryByText('Checked and ready for chats'),
    ).toBeNull();
    expect(
      within(running)
        .getByRole('link', { name: 'Add a provider' })
        .getAttribute('href'),
    ).toBe('/customize/providers/new');
    expect(
      within(running).getByText(
        "Sign in to an engine, or add a provider so Station's own engine can run.",
      ),
    ).toBeTruthy();
  });

  test('the Off group says only what is true of every row in it', () => {
    state.engines = [{ ...CLAUDE, enabled: false, status: 'disabled' }];
    const off = render(<EnginesPage />);
    expect(
      within(group('Off')).getByText(
        "Station won't start these until you turn them on",
      ),
    ).toBeTruthy();
    off.unmount();

    state.managed = { claude: { disallowed: true } };
    render(<EnginesPage />);
    const refused = group('Off');
    expect(
      within(refused).getByText(
        "Station won't start these. Some aren't allowed on this computer.",
      ),
    ).toBeTruthy();
    expect(within(refused).getByText('Not allowed')).toBeTruthy();
    // The row says why, in place of its model and feature counts.
    expect(
      within(refused).getByText(
        'Your organization does not allow this engine.',
      ),
    ).toBeTruthy();
    expect(within(refused).queryByText(/of 6 features/)).toBeNull();
  });

  test("Needs attention shows the reason the engine's check recorded", () => {
    state.engines = [
      engine('cursor', 'Cursor', {
        type: 'acp',
        status: 'ready',
        readinessEvidence: {
          evidenceVersion: 1,
          level: 'catalog-ready',
          observedAt: '2026-12-02T09:00:00.000Z',
          freshness: 'fresh',
          summary: 'The latest bounded chat smoke failed.',
          smoke: {
            status: 'failed',
            freshness: 'fresh',
            turnLimit: 1,
            reason: 'The engine exited when Station started it.',
          },
        },
      } as Partial<AgentConnectionView>),
    ];
    render(<EnginesPage />);
    const attention = group('Needs attention');
    expect(
      within(attention).getByText(
        /The engine exited when Station started it\./,
      ),
    ).toBeTruthy();
    expect(
      within(attention).queryByText(/Check your connection settings/),
    ).toBeNull();
  });

  describe("Station's own engine", () => {
    const STATION = engine('station', 'Station', { type: 'station-agent' });
    const provider = (
      id: string,
      name: string,
      checked: 'passed' | 'failed' | 'not-checked',
    ) => ({
      id,
      name,
      kind: 'model',
      type: 'openai-compat',
      enabled: true,
      status: 'ready',
      capabilities: ['llm'],
      prerequisites: [],
      config: {},
      readinessEvidence: {
        evidenceVersion: 1,
        level: 'prerequisite-ready',
        observedAt: '2026-12-02T09:00:00.000Z',
        freshness: 'fresh',
        summary: 'x',
        smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
        check:
          checked === 'not-checked'
            ? { status: checked }
            : { status: checked, checkedAt: '2026-12-02T09:00:00.000Z' },
      },
    });

    test('with a provider added that has not passed a check, Station waits on that check and the empty state asks for no other', () => {
      state.engines = [
        STATION,
        { ...CLAUDE, enabled: false, status: 'disabled' },
      ];
      state.providers = [provider('zai', 'Z.AI', 'not-checked')];
      render(<EnginesPage />);
      const attention = group('Needs attention');
      expect(
        within(attention).getByText("Z.AI hasn't passed a check yet."),
      ).toBeTruthy();
      expect(
        within(attention)
          .getByRole('link', { name: 'Open Providers, Station' })
          .getAttribute('href'),
      ).toBe('/customize/providers');
      const running = group('What can run now');
      expect(within(running).getByText('Every engine is off')).toBeTruthy();
      expect(
        within(running).getByText(
          "Turn an engine on. Station's own engine runs once a provider passes its check.",
        ),
      ).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/add a provider/i);
      expect(
        within(running)
          .getByRole('link', { name: 'Open Providers' })
          .getAttribute('href'),
      ).toBe('/customize/providers');
    });

    test('with failing providers it names them and opens Providers, with no Connect again', () => {
      state.engines = [STATION];
      state.providers = [
        provider('zai', 'Z.AI', 'failed'),
        provider('groq', 'Groq', 'failed'),
      ];
      render(<EnginesPage />);
      const attention = group('Needs attention');
      expect(
        within(attention).getByText('Z.AI and Groq failed their last checks.'),
      ).toBeTruthy();
      expect(
        within(attention)
          .getByRole('link', { name: 'Open Providers, Station' })
          .getAttribute('href'),
      ).toBe('/customize/providers');
      expect(
        within(attention).queryByRole('button', { name: /Connect again/ }),
      ).toBeNull();
      expect(
        within(attention).getByRole('link', { name: 'See why, Station' }),
      ).toBeTruthy();
    });

    test('with no provider it offers to add one', () => {
      state.engines = [STATION];
      render(<EnginesPage />);
      expect(
        within(group('Needs attention'))
          .getByRole('link', { name: 'Add provider, Station' })
          .getAttribute('href'),
      ).toBe('/customize/providers/new');
    });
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
      screen.queryByRole('button', { name: /Connect again, Kiro/ }),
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
