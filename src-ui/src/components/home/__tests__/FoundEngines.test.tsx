/**
 * @vitest-environment jsdom
 */
import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import type {
  AgentConnectionView,
  Prerequisite,
} from '@kontourai/station-contracts/tool';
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
import { messageFormatter, UiMessages } from '../../../i18n/UiMessages';

const sdk = vi.hoisted(() => ({
  hostName: 'Studio Mac',
  authorityKey: 'a',
  connections: [] as unknown[],
  connectionsLoading: false,
  connectionsError: false,
  // A failed refresh with the earlier rows still cached.
  connectionsErrorKeepsRows: false,
  refetch: vi.fn(),
  detected: [] as unknown[],
  /** Whether the status read has answered, and its refetch. */
  statusAnswered: true,
  statusRefetch: vi.fn(async () => ({})),
  /** Station's look for the programs again, and what that look saw. */
  recheckEngines: vi.fn(
    async (): Promise<
      { observed: true; engines: unknown[] } | { observed: false }
    > => ({ observed: false }),
  ),
  add: vi.fn(),
  addNative: vi.fn(),
  current: true,
  usageWindows: undefined as
    | Array<{
        id: string;
        label: string;
        usedPercent: number;
        scope?: 'account';
        durationSeconds?: number;
      }>
    | undefined,
  usageEngines: [] as string[],
  usageError: false,
  accountSignedIn: true,
  config: undefined as unknown,
  configListeners: new Set<() => void>(),
  agents: [] as unknown[],
  agentsLoaded: true,
  catalog: [] as unknown[],
  // The shared chooser's write: what was recorded, and whether Station refuses it.
  record: vi.fn(),
  recordFails: false,
  // Hold the write's success until a test releases it.
  holdRecord: false,
  releaseRecord: null as (() => void) | null,
}));

vi.mock('@kontourai/station-sdk', async () => {
  const { useState } = await import('react');
  return {
    useRecordNewChatDefaultMutation: (options?: {
      onSuccess?: () => void;
      onError?: (error: unknown) => void;
    }) => {
      const [failed, setFailed] = useState(false);
      return {
        isPending: false,
        isError: failed,
        mutate: (value: { agent: string; reason: string }) => {
          sdk.record(value);
          if (sdk.recordFails) {
            setFailed(true);
            options?.onError?.(new Error('refused'));
            return;
          }
          // What the route does: the stored default is now the chosen one.
          sdk.config = { ...(sdk.config as object), newChatDefault: value };
          for (const notify of sdk.configListeners) notify();
          setFailed(false);
          if (sdk.holdRecord) sdk.releaseRecord = () => options?.onSuccess?.();
          else options?.onSuccess?.();
        },
      };
    },
    useEngineConnectionsQuery: () => ({
      data:
        sdk.connectionsLoading ||
        (sdk.connectionsError && !sdk.connectionsErrorKeepsRows)
          ? undefined
          : sdk.connections,
      isLoading: sdk.connectionsLoading,
      isError: sdk.connectionsError,
      isSuccess: !sdk.connectionsLoading && !sdk.connectionsError,
      refetch: sdk.refetch,
    }),
    useConnectAndMaterializeEngineMutation: () => ({ mutate: sdk.add }),
    useMaterializeEngineAgentMutation: () => ({ mutate: sdk.addNative }),
    useModelPickerCatalogQuery: () => ({
      data: { agentConnections: sdk.catalog, modelConnections: [] },
      isLoading: false,
    }),
  };
});
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: (id: string) => {
    sdk.usageEngines.push(id);
    return {
      data: {
        activeProfileRef: null,
        accounts: [
          {
            ref: null,
            authState: sdk.accountSignedIn
              ? 'authenticated'
              : 'unauthenticated',
          },
        ],
      },
      isSuccess: true,
    };
  },
  useEngineAccountUsageQuery: () => ({
    isError: sdk.usageError,
    data: sdk.usageWindows
      ? {
          status: 'ok',
          fetchedAt: 'now',
          windows: sdk.usageWindows,
          exhausted: false,
        }
      : undefined,
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    isCurrent: () => sdk.current,
    apiBase: 'http://station.test',
    authorityKey: sdk.authorityKey,
  }),
}));
vi.mock('../../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({
    data: sdk.statusAnswered ? { externalEngines: sdk.detected } : undefined,
    isSuccess: sdk.statusAnswered,
    refetch: sdk.statusRefetch,
  }),
  useEngineRecheck: () => sdk.recheckEngines,
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({
    deviceClass: 'paired',
    hostName: sdk.hostName,
  }),
}));
vi.mock('../../../contexts/AgentsContext', () => ({
  useAgents: () => sdk.agents,
  useAgentsLoaded: () => sdk.agentsLoaded,
}));
vi.mock('../../../contexts/ConfigContext', async () => {
  const { useSyncExternalStore } = await import('react');
  // Saving invalidates the shared config query for the rows and the chooser.
  const subscribe = (notify: () => void) => {
    sdk.configListeners.add(notify);
    return () => sdk.configListeners.delete(notify);
  };
  return { useConfig: () => useSyncExternalStore(subscribe, () => sdk.config) };
});
vi.mock('../../engine-sign-in/EngineSignInPanel', () => ({
  EngineSignInPanel: ({ connectionId }: { connectionId: string }) => (
    <div data-testid="sign-in-sheet">Sign-in sheet for {connectionId}</div>
  ),
}));

vi.mock('../../engine-sign-in/EngineAccountSignInSheet', () => ({
  EngineAccountSignInSheet: ({
    engineId,
    command,
    onSignedIn,
    messageKept,
  }: {
    engineId: string;
    command: string;
    onSignedIn: () => void;
    messageKept: boolean;
  }) => (
    <div data-testid="account-sign-in-sheet">
      Account sheet for {engineId} ({command}){messageKept ? ' · kept' : ''}
      <button type="button" onClick={onSignedIn}>
        Finish
      </button>
    </div>
  ),
}));

import { FoundEngines, useFoundEngines } from '../FoundEngines';
import { FirstRunStartProvider } from '../first-run-start';

function prerequisite(
  id: string,
  status: Prerequisite['status'],
): Prerequisite {
  return { id, name: id, description: id, status, category: 'required' };
}
function engine(
  overrides: Partial<Omit<AgentConnectionView, 'id'>> & {
    id: string;
    name: string;
  },
): AgentConnectionView {
  return {
    kind: 'agent',
    type: overrides.id,
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    config: { engineId: overrides.id },
    prerequisites: [],
    setup: { state: 'ready', detected: true, configured: true },
    ...overrides,
  } as AgentConnectionView;
}
const CLAUDE_SIGNED_IN = engine({
  id: 'claude',
  name: 'Claude Code',
  prerequisites: [
    prerequisite('claude-cli', 'installed'),
    prerequisite('claude-auth', 'installed'),
  ],
});
const CODEX_SIGNED_OUT = engine({
  id: 'codex',
  name: 'Codex',
  status: 'error',
  prerequisites: [
    prerequisite('codex-cli', 'installed'),
    prerequisite('codex-auth', 'missing'),
  ],
});
const GOOSE_SIGNED_OUT = engine({
  id: 'goose',
  name: 'Goose',
  type: 'acp',
  status: 'error',
  prerequisites: [
    prerequisite('goose-cli', 'installed'),
    prerequisite('goose-auth', 'missing'),
  ],
});
const OPENCODE_UNCHECKED = engine({
  id: 'opencode',
  name: 'OpenCode',
  type: 'acp',
  prerequisites: [prerequisite('opencode-cli', 'installed')],
});

async function renderChoices(element: React.ReactElement) {
  const view = render(element);
  await waitFor(() => {
    expect(
      screen.queryAllByRole('status', {
        name: /^Loading (engine actions|chat default)$/,
      }),
    ).toHaveLength(0);
  });
  expect(screen.queryByText(/^Couldn't load /)).toBeNull();
  return view;
}

function Computer() {
  return <output>{useFoundEngines().hostName}</output>;
}

function Harness({
  onAddProject = vi.fn(),
  onConnectElse = vi.fn(),
  installedHere,
}: {
  onAddProject?: () => void;
  onConnectElse?: () => void;
  installedHere?: string;
}) {
  const found = useFoundEngines();
  return (
    <FirstRunStartProvider found={found} enabled>
      <p data-testid="lede">{found.lede}</p>
      <FoundEngines
        found={found}
        onAddProject={onAddProject}
        onConnectElse={onConnectElse}
        installedHere={installedHere}
      />
    </FirstRunStartProvider>
  );
}

/** Presses a button that hands back what a look saw. */
function RecheckProbe({ onResult }: { onResult: (result: unknown) => void }) {
  const found = useFoundEngines();
  return (
    <button type="button" onClick={() => void found.recheck().then(onResult)}>
      probe
    </button>
  );
}

function Nothing({
  onConnectElse = vi.fn(),
  onCheckAgain = vi.fn(),
  checking = false,
  failed = false,
}: {
  onConnectElse?: () => void;
  onCheckAgain?: () => void;
  checking?: boolean;
  failed?: boolean;
}) {
  const found = useFoundEngines();
  return (
    <FirstRunStartProvider found={found} enabled>
      <p data-testid="nothing">{String(found.nothingInstalled)}</p>
      <button type="button" onClick={() => void found.recheck()}>
        recheck
      </button>
      <FoundEngines
        found={found}
        onAddProject={vi.fn()}
        onConnectElse={onConnectElse}
        nothingInstalled={{ onCheckAgain, checking, failed }}
      />
    </FirstRunStartProvider>
  );
}

beforeEach(() => {
  sdk.authorityKey = 'a';
  sdk.connections = [];
  sdk.connectionsLoading = false;
  sdk.connectionsError = false;
  sdk.connectionsErrorKeepsRows = false;
  sdk.hostName = 'Studio Mac';
  sdk.detected = [];
  sdk.statusAnswered = true;
  sdk.statusRefetch.mockClear();
  sdk.recheckEngines.mockReset();
  sdk.recheckEngines.mockImplementation(async () => ({ observed: false }));
  sdk.usageWindows = undefined;
  sdk.usageEngines = [];
  sdk.usageError = false;
  sdk.accountSignedIn = true;
  sdk.config = undefined;
  sdk.agents = [];
  sdk.agentsLoaded = true;
  sdk.record.mockReset();
  sdk.recordFails = false;
  sdk.holdRecord = false;
  sdk.releaseRecord = null;
  sdk.current = true;
  sdk.add.mockReset();
  sdk.addNative.mockReset();
  sdk.refetch.mockReset();
});
afterEach(cleanup);

describe('Home — what Station found', () => {
  test('only the fallback computer label goes through the translation lookup', () => {
    const words = messageFormatter((source) => `[${source}]`, false);
    const show = () => (
      <UiMessages.Provider value={words}>
        <Computer />
      </UiMessages.Provider>
    );
    sdk.hostName = '';
    const view = render(show());
    expect(view.container.textContent).toBe('[the computer Station runs on]');
    sdk.hostName = 'the computer Station runs on';
    view.rerender(show());
    expect(view.container.textContent).toBe('the computer Station runs on');
  });

  test('empty Home preserves keyboard focus on Next steps as engine actions arrive', async () => {
    const view = render(<Harness />);
    expect(screen.queryByRole('status')).toBeNull();
    const next = screen.getByRole('button', { name: 'Connect something else' });
    next.focus();
    sdk.connections = [CODEX_SIGNED_OUT];
    view.rerender(<Harness />);
    expect(
      await screen.findByRole('button', { name: 'Sign in to Codex' }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(next);
  });

  test('each signed-in engine shows its weekly allowance and the default row is tagged', async () => {
    sdk.connections = [
      CLAUDE_SIGNED_IN,
      engine({
        id: 'codex',
        name: 'Codex',
        prerequisites: [
          prerequisite('codex-cli', 'installed'),
          prerequisite('codex-auth', 'installed'),
        ],
      }),
    ];
    sdk.usageWindows = [
      {
        id: 'seven-day',
        scope: 'account',
        label: 'Weekly',
        usedPercent: 38,
      },
    ];
    sdk.config = {
      newChatDefault: { agent: 'claude-agent', reason: 'first-signed-in' },
    };
    sdk.agents = [
      { slug: 'claude-agent', execution: { agentConnectionId: 'claude' } },
    ];
    await renderChoices(<Harness />);

    expect(screen.getByTestId('lede').textContent).toBe(
      'Station found two coding engines on Studio Mac, both signed in. You can start right away.',
    );
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Claude Code');
    expect(rows[0].textContent).toContain('Default for new chats');
    expect(rows[0].textContent).toContain('Signed in');
    expect(rows[0].textContent).toContain(
      'Signed in with your Claude subscription · 62% of this week left',
    );
    expect(rows[1].textContent).toContain('Codex');
    expect(rows[1].textContent).toContain(
      'Signed in with your ChatGPT subscription',
    );
    expect(rows[1].textContent).not.toContain('Default for new chats');
    // No Sign in button on a signed-in row.
    expect(screen.queryByRole('button', { name: /^Sign in to/ })).toBeNull();
  });

  test('can cancel while sign-in loads and reopen the selected engine’s panel', async () => {
    sdk.connections = [CLAUDE_SIGNED_IN, GOOSE_SIGNED_OUT, OPENCODE_UNCHECKED];
    await renderChoices(<Harness />);

    expect(screen.getByTestId('lede').textContent).toBe(
      'Station found three coding engines on Studio Mac. One needs you to sign in.',
    );
    expect(screen.queryByTestId('sign-in-sheet')).toBeNull();
    const open = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in to Goose' }));
      return screen.getByRole('dialog', { name: 'Sign in to Goose' });
    };
    const loading = open();
    expect(
      within(loading).getByRole('status', { name: 'Loading sign-in' }),
    ).toBeTruthy();
    fireEvent.click(within(loading).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(screen.queryByTestId('sign-in-sheet')).toBeNull();

    const dialog = open();
    expect(
      (await within(dialog).findByTestId('sign-in-sheet')).textContent,
    ).toBe('Sign-in sheet for goose');
    expect(
      within(dialog).queryByRole('status', { name: 'Loading sign-in' }),
    ).toBeNull();
  });

  test('leaving the Station while account sign-in loads discards the request', async () => {
    sdk.connections = [CODEX_SIGNED_OUT];
    const { rerender } = await renderChoices(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Codex' }));
    expect(
      screen.getByRole('status', { name: 'Loading sign-in' }),
    ).toBeTruthy();
    sdk.authorityKey = 'other';
    rerender(<Harness />);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('account-sign-in-sheet')).toBeNull();
    sdk.authorityKey = 'a';
    rerender(<Harness />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('account-sign-in-sheet')).toBeNull();
  });

  test('the signed-out Codex row opens its account sheet and keeps the command there', async () => {
    sdk.connections = [CODEX_SIGNED_OUT];
    await renderChoices(<Harness />);

    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('Codex');
    expect(row.textContent).toContain(
      'This engine needs a sign-in to start chats.',
    );
    expect(row.textContent).not.toContain('To sign in, run');
    expect(screen.queryByTestId('account-sign-in-sheet')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Codex' }));
    // The sheet gets the engine's own command as the by-hand way.
    expect(
      (await screen.findByTestId('account-sign-in-sheet')).textContent,
    ).toContain('Account sheet for codex (codex login)');
    // Opened from a row with no message in the composer: nothing is said to be kept.
    expect(
      screen.getByTestId('account-sign-in-sheet').textContent,
    ).not.toContain('kept');

    // Signed in: the sheet closes and the list is read again.
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(screen.queryByTestId('account-sign-in-sheet')).toBeNull();
    expect(sdk.refetch).toHaveBeenCalled();
  });

  test('with nothing verified signed in, an engine Station cannot check is offered as "Use OpenCode"; with one signed in it is the pill', async () => {
    sdk.connections = [CODEX_SIGNED_OUT, OPENCODE_UNCHECKED];
    const { unmount } = await renderChoices(<Harness />);
    const rows = screen.getAllByRole('listitem');
    const opencode = rows.find((row) => row.textContent?.includes('OpenCode'))!;
    expect(
      within(opencode).getByRole('button', { name: 'Use OpenCode' }),
    ).toBeTruthy();
    // The honest line is still on the row.
    expect(opencode.textContent).toContain('Station can’t check');
    expect(opencode.textContent).not.toContain('Sign-in not checked');
    unmount();

    sdk.connections = [CLAUDE_SIGNED_IN, OPENCODE_UNCHECKED];
    await renderChoices(<Harness />);
    const after = screen
      .getAllByRole('listitem')
      .find((row) => row.textContent?.includes('OpenCode'))!;
    expect(within(after).queryByRole('button', { name: /^Use / })).toBeNull();
    expect(after.textContent).toContain('Sign-in not checked');
  });

  test('an allowance that cannot be read leaves only the Signed in pill, with no subscription claim', async () => {
    sdk.connections = [CLAUDE_SIGNED_IN];
    sdk.usageWindows = undefined;
    await renderChoices(<Harness />);
    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('Signed in');
    expect(row.textContent).not.toContain('subscription');
  });

  test.each(['failed refresh', 'signed out'])(
    'hides a cached account allowance after %s',
    async (reason) => {
      sdk.connections = [CLAUDE_SIGNED_IN];
      sdk.usageWindows = [
        {
          id: 'feature',
          label: 'Weekly',
          durationSeconds: 604800,
          usedPercent: 100,
        },
        { id: 'weekly', scope: 'account', label: 'Weekly', usedPercent: 38 },
      ];
      const view = await renderChoices(<Harness />);
      expect(screen.getByText(/62% of this week left/)).toBeTruthy();
      sdk.usageError = reason === 'failed refresh';
      sdk.accountSignedIn = reason !== 'signed out';
      view.rerender(<Harness />);
      expect(screen.queryByText(/subscription/)).toBeNull();
    },
  );

  test('only Claude Code and Codex read Signed in', async () => {
    sdk.connections = [
      engine({
        id: 'goose',
        name: 'Goose',
        type: 'acp',
        prerequisites: [
          prerequisite('goose-cli', 'installed'),
          prerequisite('goose-auth', 'installed'),
        ],
      }),
    ];
    await renderChoices(<Harness />);
    expect(screen.getByRole('listitem').textContent).not.toContain('Signed in');
  });

  test('not checked: an engine Station cannot check says so, with the reason, and offers no sign-in', async () => {
    sdk.connections = [OPENCODE_UNCHECKED];
    await renderChoices(<Harness />);

    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('Sign-in not checked');
    expect(row.textContent).toContain(
      'Station can’t check OpenCode’s sign-in; if a chat fails, it will say why.',
    );
    expect(row.textContent).not.toContain('Signed in');
    expect(screen.queryByRole('button', { name: /^Sign in/ })).toBeNull();
    // No allowance is requested for an engine that has no meter.
    expect(sdk.usageEngines).toEqual([]);
  });

  test('a detected engine is only a suggestion: nothing is added until the person chooses Add', async () => {
    sdk.connections = [CLAUDE_SIGNED_IN];
    sdk.detected = [
      {
        engineId: 'kiro',
        name: 'Kiro CLI',
        detected: true,
        ready: false,
        source: null,
        reason: 'not_connected',
        registryEntryId: 'kiro',
      } satisfies ExternalEngineReadinessProjection,
    ];
    await renderChoices(<Harness />);

    expect(sdk.add).not.toHaveBeenCalled();
    expect(screen.getByText('Found on this computer')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add Kiro CLI' }));
    expect(sdk.add).toHaveBeenCalledTimes(1);
    expect(sdk.add.mock.calls[0][0]).toBe('kiro');
  });

  test.each(['success', 'stale success', 'stale failure'])(
    'Home Add only refreshes or reports errors for the initiating account (%s)',
    async (outcome) => {
      sdk.detected = [
        {
          engineId: 'kiro',
          name: 'Kiro CLI',
          detected: true,
          ready: false,
          source: null,
          reason: 'not_connected',
          registryEntryId: 'kiro',
        } satisfies ExternalEngineReadinessProjection,
      ];
      await renderChoices(<Harness />);
      fireEvent.click(screen.getByRole('button', { name: 'Add Kiro CLI' }));
      expect(sdk.add).toHaveBeenCalledOnce();
      const callbacks = sdk.add.mock.calls[0][1];
      sdk.current = outcome === 'success';
      act(() => {
        if (outcome === 'stale failure')
          callbacks.onError(new Error('old account'));
        else callbacks.onSuccess();
      });
      expect(sdk.refetch).toHaveBeenCalledTimes(outcome === 'success' ? 1 : 0);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  // What the status route sends for a built-in engine whose program is on the
  // computer and signed out while Station has no connection for it (the
  // startup adoption window is over): detected, no registry entry, no
  // connection id. It is the real adapter's answer, not a registry suggestion.
  const CODEX_DETECTED_UNREGISTERED = {
    engineId: 'codex',
    name: 'Codex',
    detected: true,
    ready: false,
    source: null,
    reason: 'sign_in_required',
  } satisfies ExternalEngineReadinessProjection;

  test('a built-in engine on the computer that Station has not added is added with one press', async () => {
    sdk.connections = [];
    sdk.detected = [CODEX_DETECTED_UNREGISTERED];
    await renderChoices(<Harness />);

    expect(screen.getByTestId('lede').textContent).toBe(
      'Station found one coding engine on Studio Mac. Add it to start.',
    );
    expect(screen.getByText('Found on this computer')).toBeTruthy();
    expect(sdk.addNative).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Add Codex' }));
    expect(sdk.addNative).toHaveBeenCalledExactlyOnceWith(
      { engineId: 'codex', explicitAdd: true },
      expect.anything(),
    );
    expect(sdk.add).not.toHaveBeenCalled();
  });

  test('install adds once and opens sign-in when the first check answers', async () => {
    sdk.connections = [];
    sdk.detected = [CODEX_DETECTED_UNREGISTERED];
    const view = await renderChoices(<Harness installedHere="codex" />);
    expect(sdk.addNative).toHaveBeenCalledExactlyOnceWith(
      { engineId: 'codex', explicitAdd: true },
      expect.anything(),
    );
    view.rerender(<Harness installedHere="codex" />);
    expect(sdk.addNative).toHaveBeenCalledOnce();

    act(() => {
      sdk.addNative.mock.calls[0][1].onSuccess();
    });
    sdk.connections = [
      engine({
        id: 'codex',
        name: 'Codex',
        status: 'degraded',
        readiness: 'checking',
        setup: { state: 'configured', detected: false, configured: true },
      }),
    ];
    view.rerender(<Harness installedHere="codex" />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('account-sign-in-sheet')).toBeNull();

    sdk.connections = [CODEX_SIGNED_OUT];
    view.rerender(<Harness installedHere="codex" />);
    expect(
      (await screen.findByTestId('account-sign-in-sheet')).textContent,
    ).toContain('Account sheet for codex (codex login)');
    expect(sdk.addNative).toHaveBeenCalledOnce();
  });

  test('that engine ends the nothing-installed state: Home stops asking for an install and lists it', async () => {
    sdk.detected = [CODEX_DETECTED_UNREGISTERED];
    await renderChoices(<Nothing />);
    expect(screen.getByTestId('nothing').textContent).toBe('false');
    expect(screen.getByRole('button', { name: 'Add Codex' })).toBeTruthy();
  });

  test('the connection Station lists as available for that engine does not keep it from being added', async () => {
    sdk.connections = [
      engine({
        id: 'codex-native',
        name: 'Codex',
        config: { engineId: 'codex' },
        setup: { state: 'available', detected: true, configured: false },
        status: 'error',
      }),
    ];
    sdk.detected = [CODEX_DETECTED_UNREGISTERED];
    await renderChoices(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Codex' }));
    expect(sdk.addNative).toHaveBeenCalledExactlyOnceWith(
      { engineId: 'codex', explicitAdd: true },
      expect.anything(),
    );
  });

  test('an engine Station has already added is listed once, whatever the status also says', async () => {
    sdk.connections = [CODEX_SIGNED_OUT];
    sdk.detected = [CODEX_DETECTED_UNREGISTERED];
    await renderChoices(<Harness />);
    expect(screen.getAllByText('Codex')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Add Codex' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Sign in to Codex' }),
    ).toBeTruthy();
  });

  test('a program that is not on the computer, or is turned off, is not offered as an add', async () => {
    sdk.detected = [
      { ...CODEX_DETECTED_UNREGISTERED, detected: false },
      { ...CODEX_DETECTED_UNREGISTERED, reason: 'disabled' },
    ];
    await renderChoices(<Harness />);
    expect(screen.queryByRole('button', { name: 'Add Codex' })).toBeNull();
  });

  test('loading and failed reads say so and keep the two links', () => {
    sdk.connectionsLoading = true;
    const first = render(<Harness />);
    expect(
      screen.getByRole('status', { name: 'Looking for coding engines' }),
    ).toBeTruthy();
    first.unmount();

    sdk.connectionsLoading = false;
    sdk.connectionsError = true;
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(sdk.refetch).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Add a project' })).toBeTruthy();
  });

  test('the Signed in, Off and Sign-in not checked rows each end in a shared status pill, with no hand-built pill left', async () => {
    sdk.connections = [
      CLAUDE_SIGNED_IN,
      OPENCODE_UNCHECKED,
      engine({
        id: 'codex',
        name: 'Codex',
        enabled: false,
        status: 'disabled' as never,
        prerequisites: [prerequisite('codex-cli', 'installed')],
      }),
    ];
    const { container } = await renderChoices(<Harness />);
    const pills = Array.from(container.querySelectorAll('.status-pill')).map(
      (pill) => [pill.className, pill.textContent],
    );
    expect(pills).toEqual([
      ['status-pill status-pill--positive', 'Signed in'],
      ['status-pill status-pill--neutral', 'Off'],
      ['status-pill status-pill--neutral', 'Sign-in not checked'],
    ]);
    // The hand-built pill classes are gone.
    expect(container.querySelector('.home-found__pill')).toBeNull();
  });

  test('a refused Add says so in the shared error state under the list', async () => {
    sdk.connections = [CLAUDE_SIGNED_IN];
    sdk.detected = [
      {
        engineId: 'kiro',
        name: 'Kiro CLI',
        detected: true,
        ready: false,
        source: null,
        reason: 'not_connected',
        registryEntryId: 'kiro',
      } satisfies ExternalEngineReadinessProjection,
    ];
    sdk.add.mockImplementation(
      (_id: string, options: { onError: (error: unknown) => void }) =>
        options.onError(new Error('refused')),
    );
    const { container } = await renderChoices(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Kiro CLI' }));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(
      "Kiro CLI couldn't be added. Open it in Customize › Engines to see what it needs.",
    );
    expect(alert.textContent).not.toContain('Try again in a moment');
    expect(alert.querySelector('.empty')).toBeTruthy();
    expect(container.querySelector('p[role="alert"]')).toBeNull();
  });

  test('an Add that saved the engine but could not start it says why, not "try again"', async () => {
    sdk.connections = [CLAUDE_SIGNED_IN];
    sdk.detected = [
      {
        engineId: 'kiro',
        name: 'Kiro CLI',
        detected: true,
        ready: false,
        source: null,
        reason: 'not_connected',
        registryEntryId: 'kiro',
      } satisfies ExternalEngineReadinessProjection,
    ];
    sdk.add.mockImplementation(
      (_id: string, options: { onError: (error: unknown) => void }) =>
        options.onError(
          Object.assign(new Error('Kiro CLI did not connect. spawn: ENOENT'), {
            name: 'EngineDidNotConnectError',
            engineName: 'Kiro CLI',
            lastError: { phase: 'spawn', message: 'spawn kiro ENOENT' },
          }),
        ),
    );
    await renderChoices(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Kiro CLI' }));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(
      "Station couldn't start Kiro CLI. Check that it's installed",
    );
    expect(alert.textContent).not.toContain('Try again in a moment');
    expect(alert.textContent).not.toContain('ENOENT');
  });

  test('an Add that only wants a sign-in opens it, instead of saying it could not be added', async () => {
    sdk.connections = [CLAUDE_SIGNED_IN];
    sdk.detected = [
      {
        engineId: 'cursor',
        name: 'Cursor',
        detected: true,
        ready: false,
        source: null,
        reason: 'not_connected',
        registryEntryId: 'cursor',
      } satisfies ExternalEngineReadinessProjection,
    ];
    sdk.add.mockImplementation(
      (_id: string, options: { onError: (error: unknown) => void }) =>
        options.onError(
          Object.assign(new Error('Cursor did not connect.'), {
            name: 'EngineDidNotConnectError',
            engineName: 'Cursor',
            connectionId: 'cursor',
            lastError: {
              phase: 'session creation',
              message: 'Authentication required',
              code: 'engine-sign-in-required',
            },
          }),
        ),
    );
    await renderChoices(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Cursor' }));
    await screen.findByRole('dialog', { name: 'Sign in to Cursor' });
    expect(screen.queryByText(/couldn't be added/)).toBeNull();
  });

  test('two plain links go on: Add a project and Connect something else', () => {
    const onAddProject = vi.fn();
    const onConnectElse = vi.fn();
    sdk.connections = [CLAUDE_SIGNED_IN];
    render(
      <Harness onAddProject={onAddProject} onConnectElse={onConnectElse} />,
    );

    // A middot sits between the links (hidden from assistive technology).
    expect(
      screen.getByRole('navigation', { name: 'Next steps' }).textContent,
    ).toBe('Add a project·Connect something else');
    fireEvent.click(screen.getByRole('button', { name: 'Add a project' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Connect something else' }),
    );
    expect(onAddProject).toHaveBeenCalledOnce();
    expect(onConnectElse).toHaveBeenCalledOnce();
  });
});

describe('Home — Change default', () => {
  const READY_CODEX = engine({
    id: 'codex',
    name: 'Codex',
    prerequisites: [
      prerequisite('codex-cli', 'installed'),
      prerequisite('codex-auth', 'installed'),
    ],
  });
  const agentFor = (id: string, name: string) => ({
    slug: `${id}-agent`,
    name,
    available: true,
    engineId: id,
    engineDisplayName: name,
    engineConnectionType: id,
    provenance: { origin: 'engine-detection', engineId: id },
    execution: { agentConnectionId: id },
  });
  function twoReadyEngines() {
    sdk.connections = [CLAUDE_SIGNED_IN, READY_CODEX];
    sdk.agents = [
      agentFor('claude', 'Claude Code'),
      agentFor('codex', 'Codex'),
    ];
    sdk.config = {
      newChatDefault: { agent: 'claude-agent', reason: 'first-signed-in' },
    };
  }
  const tagRow = () =>
    screen
      .getAllByRole('listitem')
      .find((row) => row.textContent?.includes('Default for new chats'));

  test('keeps setup actions together and opens the default chooser beneath its trigger', async () => {
    twoReadyEngines();
    await renderChoices(<Harness />);
    const links = screen.getByRole('navigation', { name: 'Next steps' });
    expect(
      Array.from(links.querySelectorAll('button')).map((b) => b.textContent),
    ).toEqual(['Add a project', 'Connect something else']);
    expect(screen.queryByLabelText('New chats start on')).toBeNull();

    const change = screen.getByRole('button', { name: 'Change default' });
    expect(
      links.compareDocumentPosition(change) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(change.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(change);
    expect(change.getAttribute('aria-expanded')).toBe('true');
    const select = screen.getByLabelText('New chats start on');
    expect(
      change.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(links.closest('section')?.contains(select)).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  test('picking an Agent records it as chosen, closes the chooser and moves the tag', async () => {
    twoReadyEngines();
    await renderChoices(<Harness />);
    expect(tagRow()?.textContent).toContain('Claude Code');

    fireEvent.click(screen.getByRole('button', { name: 'Change default' }));
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex-agent' },
    });

    expect(sdk.record).toHaveBeenCalledWith({
      agent: 'codex-agent',
      reason: 'chosen',
    });
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    expect(tagRow()?.textContent).toContain('Codex');
    expect(tagRow()?.textContent).not.toContain('Claude Code');
    // The tag carries it, so Home does not also say it under the links.
    expect(screen.queryByTestId('home-found-default')).toBeNull();
  });

  const STATION_AGENT = {
    slug: 'station',
    name: 'Station Assistant',
    available: true,
  };

  test('a default with no found-engine row is named under the links, and the old tag goes', async () => {
    twoReadyEngines();
    sdk.agents = [...sdk.agents, STATION_AGENT];
    await renderChoices(<Harness />);
    expect(tagRow()?.textContent).toContain('Claude Code');
    expect(screen.queryByTestId('home-found-default')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Change default' }));
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'station' },
    });

    expect(sdk.record).toHaveBeenCalledWith({
      agent: 'station',
      reason: 'chosen',
    });
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    // No row can carry the tag now, and the line under the links names the pick.
    expect(tagRow()).toBeUndefined();
    const line = screen.getByTestId('home-found-default');
    expect(line.textContent).toBe('New chats start on Station Assistant.');
    const links = screen.getByRole('navigation', { name: 'Next steps' });
    expect(
      links.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test('a stored default with no row is named on arrival, and moving it back to a row hides the line', async () => {
    twoReadyEngines();
    sdk.agents = [...sdk.agents, STATION_AGENT];
    sdk.config = { newChatDefault: { agent: 'station', reason: 'chosen' } };
    await renderChoices(<Harness />);
    expect(screen.getByTestId('home-found-default').textContent).toBe(
      'New chats start on Station Assistant.',
    );
    expect(tagRow()).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Change default' }));
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex-agent' },
    });
    expect(screen.queryByTestId('home-found-default')).toBeNull();
    expect(tagRow()?.textContent).toContain('Codex');
  });

  test("the line names the model when the default Agent records one, as Customize's line does", async () => {
    twoReadyEngines();
    sdk.agents = [
      ...sdk.agents,
      { ...STATION_AGENT, execution: { modelId: 'example-model-1' } },
    ];
    sdk.config = { newChatDefault: { agent: 'station', reason: 'chosen' } };
    await renderChoices(<Harness />);
    expect(screen.getByTestId('home-found-default').textContent).toBe(
      'New chats start on Station Assistant · Example Model 1.',
    );
  });

  test("a default Station picked first says why, in Customize's words", async () => {
    twoReadyEngines();
    sdk.agents = [...sdk.agents, STATION_AGENT];
    sdk.config = {
      newChatDefault: { agent: 'station', reason: 'first-signed-in' },
    };
    await renderChoices(<Harness />);
    expect(screen.getByTestId('home-found-default').textContent).toBe(
      'New chats start on Station Assistant because it was signed in first.',
    );
  });

  test('opening the chooser puts focus in its Select, and Cancel returns it to Change default', async () => {
    twoReadyEngines();
    await renderChoices(<Harness />);
    const change = screen.getByRole('button', { name: 'Change default' });
    fireEvent.click(change);
    expect(document.activeElement).toBe(
      screen.getByLabelText('New chats start on'),
    );
    expect(change.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    expect(document.activeElement).toBe(change);
    expect(change.getAttribute('aria-expanded')).toBe('false');
  });

  test('a successful pick returns focus to Change default', async () => {
    twoReadyEngines();
    await renderChoices(<Harness />);
    const change = screen.getByRole('button', { name: 'Change default' });
    fireEvent.click(change);
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex-agent' },
    });
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    expect(document.activeElement).toBe(change);
  });

  test('a save that finishes after focus moved elsewhere closes the chooser and leaves focus alone', async () => {
    twoReadyEngines();
    sdk.holdRecord = true;
    await renderChoices(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Change default' }));
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex-agent' },
    });
    expect(sdk.releaseRecord).toBeTruthy();
    const other = screen.getByRole('button', { name: 'Add a project' });
    other.focus();
    act(() => sdk.releaseRecord?.());
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  test('a save from a chooser that was dismissed never closes the one reopened since', async () => {
    twoReadyEngines();
    sdk.holdRecord = true;
    await renderChoices(<Harness />);
    const change = screen.getByRole('button', { name: 'Change default' });
    fireEvent.click(change);
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex-agent' },
    });
    const first = sdk.releaseRecord;
    // The trigger closes the chooser while its write is out, and opens a new one.
    fireEvent.click(change);
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    fireEvent.click(change);
    expect(screen.getByLabelText('New chats start on')).toBeTruthy();
    act(() => first?.());
    expect(screen.getByLabelText('New chats start on')).toBeTruthy();
  });

  test('Cancel is the same height class as the Select, not a small button', async () => {
    twoReadyEngines();
    await renderChoices(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Change default' }));
    expect(
      screen.getByRole('button', { name: 'Cancel' }).className,
    ).not.toContain('button--sm');
  });

  test('a failed engines read says no default sentence, with or without cached rows', () => {
    // Station does not know whether the default can start, so it claims
    // nothing: not "which can't start right now", and not a plain default.
    twoReadyEngines();
    sdk.connectionsError = true;
    sdk.connectionsErrorKeepsRows = true;
    const { unmount } = render(<Harness />);
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Change default' })).toBeNull();
    expect(screen.queryByTestId('home-found-default')).toBeNull();
    unmount();

    // With no rows cached at all the connection list is empty, so the
    // default cannot start: the sentence must still not say so.
    sdk.connectionsErrorKeepsRows = false;
    render(<Harness />);
    expect(screen.getByText("Station couldn't look for engines")).toBeTruthy();
    expect(screen.queryByTestId('home-found-default')).toBeNull();
    expect(document.body.textContent).not.toContain("can't start right now");
  });

  test('while the rows load, no default sentence shows, so it never appears and then moves to the tag', () => {
    twoReadyEngines();
    sdk.connectionsLoading = true;
    render(<Harness />);
    expect(screen.queryByTestId('home-found-default')).toBeNull();
  });

  test('while the rows load, the skeleton has the shape of the list rows', () => {
    twoReadyEngines();
    sdk.connectionsLoading = true;
    const { container } = render(<Harness />);
    const list = container.querySelector('.home-found__list');
    expect(list?.querySelectorAll('.skeleton-list__item')).toHaveLength(2);
    expect(container.querySelector('.skeleton-block')).toBeNull();
  });

  test("a default that cannot start says so in Customize's words", async () => {
    twoReadyEngines();
    sdk.agents = [...sdk.agents, { ...STATION_AGENT, available: false }];
    sdk.config = { newChatDefault: { agent: 'station', reason: 'chosen' } };
    await renderChoices(<Harness />);
    expect(screen.getByTestId('home-found-default').textContent).toBe(
      "New chats start on Station Assistant, which can't start right now.",
    );
  });

  test('nothing is said under the links while no default is stored', async () => {
    twoReadyEngines();
    sdk.config = {};
    await renderChoices(<Harness />);
    expect(screen.queryByTestId('home-found-default')).toBeNull();
  });

  test('a refused write says so, keeps the chooser open and leaves the tag where it was', async () => {
    twoReadyEngines();
    sdk.recordFails = true;
    await renderChoices(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Change default' }));
    fireEvent.change(screen.getByLabelText('New chats start on'), {
      target: { value: 'codex-agent' },
    });
    expect(screen.getByText("Couldn't change it. Try again.")).toBeTruthy();
    expect(screen.getByLabelText('New chats start on')).toBeTruthy();
    expect(tagRow()?.textContent).toContain('Claude Code');
  });

  test('Cancel closes it without writing', async () => {
    twoReadyEngines();
    await renderChoices(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Change default' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('New chats start on')).toBeNull();
    expect(sdk.record).not.toHaveBeenCalled();
  });

  test('is not offered while no default is stored', async () => {
    twoReadyEngines();
    sdk.config = {};
    await renderChoices(<Harness />);
    expect(screen.queryByRole('button', { name: 'Change default' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add a project' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Connect something else' }),
    ).toBeTruthy();
  });

  test('is not offered while the catalog is unread, or when nothing can be chosen', async () => {
    twoReadyEngines();
    sdk.agentsLoaded = false;
    const { unmount } = await renderChoices(<Harness />);
    expect(screen.queryByRole('button', { name: 'Change default' })).toBeNull();
    unmount();

    sdk.agentsLoaded = true;
    sdk.agents = [];
    await renderChoices(<Harness />);
    expect(screen.queryByRole('button', { name: 'Change default' })).toBeNull();
  });
});

describe('Home — nothing installed', () => {
  const verdict = () => screen.getByTestId('nothing').textContent;

  test('is nothing only once both reads have answered and found no engine', () => {
    render(<Nothing />);
    expect(verdict()).toBe('true');
    cleanup();

    // The status has not answered: an engine that is installed but not added
    // would show up only there.
    sdk.statusAnswered = false;
    render(<Nothing />);
    expect(verdict()).toBe('false');
    cleanup();

    sdk.statusAnswered = true;
    sdk.connectionsLoading = true;
    render(<Nothing />);
    expect(verdict()).toBe('false');
    cleanup();

    sdk.connectionsLoading = false;
    sdk.connectionsError = true;
    render(<Nothing />);
    expect(verdict()).toBe('false');
  });

  test('is not nothing when Station has an engine, or finds one it can add', () => {
    sdk.connections = [OPENCODE_UNCHECKED];
    render(<Nothing />);
    expect(verdict()).toBe('false');
    cleanup();

    sdk.connections = [];
    sdk.detected = [
      {
        engineId: 'goose',
        name: 'Goose',
        registryEntryId: 'goose',
        detected: true,
        ready: false,
        source: null,
        reason: 'not_connected',
      },
    ];
    render(<Nothing />);
    expect(verdict()).toBe('false');
  });

  test('the links are the two ways out of the choice, and nothing else is offered', () => {
    const onConnectElse = vi.fn();
    const onCheckAgain = vi.fn();
    render(
      <Nothing onConnectElse={onConnectElse} onCheckAgain={onCheckAgain} />,
    );
    const links = within(
      screen.getByRole('navigation', { name: 'Next steps' }),
    ).getAllByRole('button');
    expect(links.map((link) => link.textContent)).toEqual([
      'Already installed one? Check again',
      'See every engine Station supports',
    ]);
    fireEvent.click(links[0]);
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
    fireEvent.click(links[1]);
    expect(onConnectElse).toHaveBeenCalledTimes(1);
  });

  test('while Station looks again the first link says so and cannot be pressed twice', () => {
    const onCheckAgain = vi.fn();
    render(<Nothing onCheckAgain={onCheckAgain} checking />);
    const checking = screen.getByRole('button', {
      name: 'Checking…',
    }) as HTMLButtonElement;
    expect(checking.disabled).toBe(true);
    fireEvent.click(checking);
    expect(onCheckAgain).not.toHaveBeenCalled();
  });

  test('looking again asks Station to look once and reads the connections after it; the status is not read again', async () => {
    render(<Nothing />);
    fireEvent.click(screen.getByRole('button', { name: 'recheck' }));
    await waitFor(() => expect(sdk.refetch).toHaveBeenCalledTimes(1));
    expect(sdk.recheckEngines).toHaveBeenCalledTimes(1);
    // What the look saw is the answer; reading the kept status after it could
    // report what Station knew before the change.
    expect(sdk.statusRefetch).not.toHaveBeenCalled();
    // The look comes first: reading before it would read what Station had.
    expect(sdk.recheckEngines.mock.invocationCallOrder[0]).toBeLessThan(
      sdk.refetch.mock.invocationCallOrder[0],
    );
  });

  test('what the look saw is handed back, and a look that saw nothing says so instead of reporting a missing engine', async () => {
    const seen: unknown[] = [];
    render(<RecheckProbe onResult={(result) => seen.push(result)} />);
    fireEvent.click(screen.getByRole('button', { name: 'probe' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual({ observed: false });
    sdk.recheckEngines.mockResolvedValueOnce({
      observed: true,
      engines: [{ engineId: 'codex', detected: false }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'probe' }));
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[1]).toEqual({
      observed: true,
      engines: [{ engineId: 'codex', detected: false }],
    });
  });

  test('a look that could not be made says so beside the links, and not that nothing is installed', () => {
    render(<Nothing failed />);
    expect(screen.getByRole('status').textContent).toBe(
      'Station couldn’t check for engines on Studio Mac.',
    );
    // It explains the centred links below it, so it takes their axis.
    expect(screen.getByRole('status').className).toContain('home-found__note');
  });
});
