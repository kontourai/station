/**
 * @vitest-environment jsdom
 */
import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import type {
  AgentConnectionView,
  Prerequisite,
} from '@kontourai/station-contracts/tool';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  connections: [] as unknown[],
  connectionsLoading: false,
  connectionsError: false,
  refetch: vi.fn(),
  detected: [] as unknown[],
  add: vi.fn(),
  usageWindows: undefined as
    | Array<{
        id: string;
        label: string;
        usedPercent: number;
        durationSeconds?: number;
      }>
    | undefined,
  usageEngines: [] as string[],
  config: undefined as unknown,
  agents: [] as unknown[],
}));

vi.mock('@kontourai/station-sdk', () => ({
  useEngineConnectionsQuery: () => ({
    data:
      sdk.connectionsLoading || sdk.connectionsError
        ? undefined
        : sdk.connections,
    isLoading: sdk.connectionsLoading,
    isError: sdk.connectionsError,
    refetch: sdk.refetch,
  }),
  useConnectAndMaterializeEngineMutation: () => ({ mutate: sdk.add }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: (id: string) => {
    sdk.usageEngines.push(id);
    return { data: { activeProfileRef: null }, isSuccess: true };
  },
  useEngineAccountUsageQuery: () => ({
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
    apiBase: 'http://station.test',
    authorityKey: 'a',
  }),
}));
vi.mock('../../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({ data: { externalEngines: sdk.detected } }),
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({
    deviceClass: 'paired',
    hostName: 'Studio Mac',
  }),
}));
vi.mock('../../../contexts/AgentsContext', () => ({
  useAgents: () => sdk.agents,
}));
vi.mock('../../../contexts/ConfigContext', () => ({
  useConfig: () => sdk.config,
}));
vi.mock('../../engine-sign-in/EngineSignInPanel', () => ({
  EngineSignInPanel: ({ connectionId }: { connectionId: string }) => (
    <div data-testid="sign-in-sheet">Sign-in sheet for {connectionId}</div>
  ),
}));

import { FoundEngines, useFoundEngines } from '../FoundEngines';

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

function Harness({
  onAddProject = vi.fn(),
  onConnectElse = vi.fn(),
}: {
  onAddProject?: () => void;
  onConnectElse?: () => void;
}) {
  const found = useFoundEngines();
  return (
    <>
      <p data-testid="lede">{found.lede}</p>
      <FoundEngines
        found={found}
        onAddProject={onAddProject}
        onConnectElse={onConnectElse}
      />
    </>
  );
}

beforeEach(() => {
  sdk.connections = [];
  sdk.connectionsLoading = false;
  sdk.connectionsError = false;
  sdk.detected = [];
  sdk.usageWindows = undefined;
  sdk.usageEngines = [];
  sdk.config = undefined;
  sdk.agents = [];
  sdk.add.mockReset();
  sdk.refetch.mockReset();
});
afterEach(cleanup);

describe('Home — what Station found', () => {
  test('ready: each signed-in engine shows Signed in, the weekly allowance left for Claude Code only, and the default tag', () => {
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
        id: 'weekly',
        label: 'Weekly',
        usedPercent: 38,
        durationSeconds: 604_800,
      },
    ];
    sdk.config = {
      newChatDefault: { agent: 'claude-agent', reason: 'first-signed-in' },
    };
    sdk.agents = [
      { slug: 'claude-agent', execution: { agentConnectionId: 'claude' } },
    ];
    render(<Harness />);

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

  test('needs sign-in: an engine with a sign-in sheet offers Sign in, opens that sheet, and the lede says one needs you', () => {
    sdk.connections = [CLAUDE_SIGNED_IN, GOOSE_SIGNED_OUT, OPENCODE_UNCHECKED];
    render(<Harness />);

    expect(screen.getByTestId('lede').textContent).toBe(
      'Station found three coding engines on Studio Mac. One needs you to sign in.',
    );
    expect(screen.queryByTestId('sign-in-sheet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Goose' }));
    expect(screen.getByTestId('sign-in-sheet').textContent).toBe(
      'Sign-in sheet for goose',
    );
    expect(screen.getByRole('dialog').textContent).toContain(
      'Sign in to Goose',
    );
  });

  test('needs sign-in, no sheet: a native engine says it is not signed in and offers no button that would open nothing', () => {
    sdk.connections = [CODEX_SIGNED_OUT];
    render(<Harness />);

    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('Codex');
    expect(row.textContent).toContain(
      'Installed. Not signed in yet, so it can’t run chats.',
    );
    expect(row.textContent).not.toContain('Signed in');
    expect(screen.queryByRole('button', { name: /^Sign in to/ })).toBeNull();
    // The row's one step is the engine's own command, on the named machine.
    expect(row.textContent).toContain(
      'To sign in, run codex login on Studio Mac.',
    );
    expect(row.querySelector('code')?.textContent).toBe('codex login');
    // No claim to re-check: the read may serve a cached sign-in answer.
    expect(screen.queryByRole('button', { name: /check again/i })).toBeNull();
  });

  test('an allowance that cannot be read leaves only the Signed in pill, with no subscription claim', () => {
    sdk.connections = [CLAUDE_SIGNED_IN];
    sdk.usageWindows = undefined;
    render(<Harness />);
    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('Signed in');
    expect(row.textContent).not.toContain('subscription');
  });

  test('only Claude Code and Codex read Signed in', () => {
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
    render(<Harness />);
    expect(screen.getByRole('listitem').textContent).not.toContain('Signed in');
  });

  test('not checked: an engine Station cannot check says so, with the reason, and offers no sign-in', () => {
    sdk.connections = [OPENCODE_UNCHECKED];
    render(<Harness />);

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

  test('a detected engine is only a suggestion: nothing is added until the person chooses Add', () => {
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
    render(<Harness />);

    expect(sdk.add).not.toHaveBeenCalled();
    expect(
      screen.getByText('Installed. Not added yet, so it can’t run chats.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add Kiro CLI' }));
    expect(sdk.add).toHaveBeenCalledTimes(1);
    expect(sdk.add.mock.calls[0][0]).toBe('kiro');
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
