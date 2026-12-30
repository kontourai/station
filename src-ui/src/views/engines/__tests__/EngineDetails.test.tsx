/**
 * @vitest-environment jsdom
 */

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  defaultId: undefined as string | undefined,
  agents: [] as Array<Record<string, unknown>>,
  projects: [] as Array<Record<string, unknown>>,
}));
vi.mock('../../../hooks/useNewChatDefaultEngineId', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../hooks/useNewChatDefaultEngineId')
  >()),
  useNewChatDefaultEngineId: () => state.defaultId,
}));
vi.mock('../../../contexts/AgentsContext', () => ({
  useAgents: () => state.agents,
}));
vi.mock('../../../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: state.projects,
    isLoading: false,
    isConfirmedLoaded: true,
  }),
}));

import { createConnectionInspector } from '../../../../../src-server/services/connections/connection-inspector.js';
import { EngineDetails } from '../EngineDetails';

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));

function engine(overrides: Record<string, unknown> = {}) {
  return {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    config: { engineId: 'claude' },
    prerequisites: [],
    setup: { state: 'ready', detected: true, configured: true },
    runtimeCatalog: {
      source: 'live',
      models: [
        { id: 'a', name: 'A', originalId: 'a' },
        { id: 'b', name: 'B', originalId: 'b' },
      ],
    },
    ...overrides,
  } as unknown as AgentConnectionView;
}

const evidence = (status: 'passed' | 'failed', at: string) => ({
  evidenceVersion: 1,
  level: 'catalog-ready',
  observedAt: at,
  freshness: 'fresh',
  summary: 'x',
  smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
  check: { status, checkedAt: at },
});

describe('EngineDetails', () => {
  test('links the Agents using this engine', () => {
    render(
      <EngineDetails
        connection={engine()}
        engineOn
        signInOwner="On this computer"
        usedBy={[{ slug: agentId('writer'), name: 'Writer' }]}
      />,
    );
    expect(screen.getByText('Used by')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Writer' }).getAttribute('href'),
    ).toBe('/agents/writer');
  });

  beforeEach(() => {
    state.defaultId = undefined;
    state.agents = [];
    state.projects = [];
  });

  test('says who owns the sign-in, the models, and the last check', () => {
    render(
      <EngineDetails
        connection={engine({
          readinessEvidence: evidence('passed', new Date().toISOString()),
        })}
        engineOn
        signInOwner="Claude Code's own"
      />,
    );
    expect(screen.getByText("Claude Code's own")).toBeTruthy();
    expect(screen.getByText('No agents')).toBeTruthy();
    expect(screen.getByText('2 · live')).toBeTruthy();
    expect(screen.getByText(/^Passed /)).toBeTruthy();
    expect(screen.queryByText('Default for')).toBeNull();
  });

  test('only waits for models while an enabled engine can still report them', () => {
    const show = (fields: Record<string, unknown>) => (
      <EngineDetails
        connection={engine({ runtimeCatalog: undefined, ...fields })}
        engineOn
        signInOwner="Claude Code"
      />
    );
    const { rerender } = render(show({}));
    const models = () => screen.getByText('Models').nextElementSibling;
    expect(
      screen.getByRole('status', { name: 'Checking available models' })
        .parentElement,
    ).toBe(models());
    rerender(show({ readiness: 'no-answer' }));
    expect(models()?.textContent).toBe('No answer yet');
    rerender(show({ type: 'acp' }));
    expect(models()?.textContent).toBe('Not reported');
    rerender(show({ runtimeCatalog: engine().runtimeCatalog }));
    expect(models()?.textContent).toBe('2 · live');
  });

  test('a failed check reads Failed, and no check says so in words that do not read as a sign-in state', () => {
    const { unmount } = render(
      <EngineDetails
        connection={engine({
          readinessEvidence: evidence('failed', new Date().toISOString()),
        })}
        engineOn
        signInOwner="x"
      />,
    );
    expect(screen.getByText(/^Failed /)).toBeTruthy();
    unmount();
    render(<EngineDetails connection={engine()} engineOn signInOwner="x" />);
    expect(screen.getByText('No connection check yet')).toBeTruthy();
    expect(screen.queryByText('Not checked')).toBeNull();
  });

  describe('an ACP engine, as the server projects it', () => {
    /** The real projection of one ACP connection at this handshake. */
    async function projected(handshake: {
      status: 'available' | 'unavailable';
      handshakeObservedAt: string;
    }) {
      const result = await createConnectionInspector({
        adapters: () => [],
        appConfig: () =>
          ({ agentConnections: { acp: { enabled: true } } }) as never,
        acpConnections: () =>
          [{ id: 'kiro', name: 'Kiro', enabled: true }] as never,
        acpStatus: () => ({ connections: [{ id: 'kiro', ...handshake }] }),
        publicConnection: (runtimeId: string) => ({
          id: engineConnectionId('kiro'),
          engineId: runtimeId,
        }),
        now: () => Date.now(),
      } as never).inspect({ kind: 'runtime-capability-inventory' });
      return (result as { connections: AgentConnectionView[] }).connections[0];
    }

    test('a successful handshake reads Connected, not Passed: nobody checked it', async () => {
      const connection = await projected({
        status: 'available',
        handshakeObservedAt: new Date(Date.now() - 120_000).toISOString(),
      });
      // The projection records the handshake and no connection check of its own.
      expect(connection.lastCheckedAt).toBeTruthy();
      expect(connection.readinessEvidence?.smoke?.testedAt).toBeUndefined();
      render(
        <EngineDetails connection={connection} engineOn signInOwner="x" />,
      );
      expect(screen.getByText(/^Connected /)).toBeTruthy();
      expect(screen.queryByText(/^Passed /)).toBeNull();
    });

    test('a handshake that left the engine unready reads Failed', async () => {
      const connection = await projected({
        status: 'unavailable',
        handshakeObservedAt: new Date(Date.now() - 120_000).toISOString(),
      });
      render(
        <EngineDetails connection={connection} engineOn signInOwner="x" />,
      );
      expect(screen.getByText(/^Failed /)).toBeTruthy();
    });
  });

  test('names where new chats start only on the default engine, and says an off engine lists models when on', () => {
    state.defaultId = 'claude';
    render(
      <EngineDetails
        connection={engine({ runtimeCatalog: undefined, enabled: false })}
        engineOn={false}
        signInOwner="x"
      />,
    );
    expect(screen.getByText('Default for')).toBeTruthy();
    expect(screen.getByText('New chats')).toBeTruthy();
    expect(screen.getByText('Listed when on')).toBeTruthy();
  });

  // #5873: the row names every Project whose saved default Agent runs on this
  // engine, after New chats, in the Project list's shape.
  describe('Default for, with Project defaults', () => {
    beforeEach(() => {
      state.agents = [
        { slug: 'writer', execution: { agentConnectionId: 'claude' } },
        { slug: 'coder', execution: { agentConnectionId: 'codex' } },
        { slug: 'station', engineId: 'station' },
      ];
      state.projects = [
        {
          id: 'p1',
          slug: 'acme-web',
          name: 'Acme Web',
          defaultAgent: 'writer',
        },
        { id: 'p2', slug: 'docs', name: 'Docs', defaultAgent: 'writer' },
        { id: 'p3', slug: 'api', name: 'API', defaultAgent: 'coder' },
        { id: 'p4', slug: 'plain', name: 'Plain' },
        {
          id: 'p5',
          slug: 'old',
          name: 'Old',
          defaultAgent: 'writer',
          lifecycle: { state: 'archived', changedAt: '2026-12-01T00:00:00Z' },
        },
      ];
    });

    test('names New chats, then every Project that starts on the engine', () => {
      state.defaultId = 'claude';
      render(<EngineDetails connection={engine()} engineOn signInOwner="x" />);
      expect(screen.getByText('Default for')).toBeTruthy();
      expect(screen.getByText('New chats · Acme Web · Docs')).toBeTruthy();
    });

    test('names only the Projects when new chats start elsewhere', () => {
      state.defaultId = 'codex';
      render(<EngineDetails connection={engine()} engineOn signInOwner="x" />);
      expect(screen.getByText('Acme Web · Docs')).toBeTruthy();
      expect(screen.queryByText(/New chats/)).toBeNull();
    });

    test('omits the row when neither new chats nor any Project starts on the engine', () => {
      state.defaultId = 'claude';
      render(
        <EngineDetails
          connection={engine({ id: 'gemini' })}
          engineOn
          signInOwner="x"
        />,
      );
      expect(screen.queryByText('Default for')).toBeNull();
    });

    test('reads the Station engine through its own Agent', () => {
      state.projects = [
        { id: 'p6', slug: 'ops', name: 'Ops', defaultAgent: 'station' },
      ];
      render(
        <EngineDetails
          connection={engine({ id: 'station' })}
          engineOn
          signInOwner="x"
        />,
      );
      expect(screen.getByText('Ops')).toBeTruthy();
    });
  });
});
