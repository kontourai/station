// @vitest-environment jsdom
/**
 * Station shows its Agents before their engines have answered. Until then an
 * Agent says so and can be started; it is never shown as unavailable.
 */
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  AgentReadinessCell,
  agentReadinessState,
} from '../components/AgentReadinessCell';
import { agentRunnability } from '../components/agent-runnability';
import { selectChatReadyAgents } from '../components/agent-selection-policy';
import { resolveNewChatDefaultSelection } from '../components/modals/new-chat-modal-utils';
import type { AgentData } from '../contexts/AgentsContext';
import {
  readyEngineOptions,
  unreadyEngineConnections,
} from '../utils/engineBinding';
import {
  canAgentStartChat,
  isAgentConnectionSelectable,
} from '../utils/execution';
import { buildAgentList } from '../views/agent-editor/agentListModel';

afterEach(cleanup);

const on = (
  engine: string,
  state: Partial<AgentData>,
  slug = `${engine}-reviewer`,
): AgentData => ({
  slug: agentId(slug),
  name: slug,
  source: 'local',
  execution: { agentConnectionId: engineConnectionId(engine) },
  ...state,
});
const engineOwn = (engine: string, state: Partial<AgentData>): AgentData => ({
  ...on(engine, state, engine),
  engineDefault: true,
});
const CHECKING = { readiness: 'checking' } as const;
const NO_ANSWER = { readiness: 'no-answer' } as const;
const REFUSED = {
  available: false,
  unavailableReason: 'Codex is not installed.',
  unavailableFix: { kind: 'cli-missing' },
} as const;

describe('an Agent whose engine has not answered yet', () => {
  test.each([
    ['Checking…', CHECKING],
    ['No answer yet', NO_ANSWER],
  ])('says "%s", offers no repair and can be started', (words, state) => {
    const agent = on('claude', state);
    expect(agentReadinessState(agent)).toMatchObject({
      label: words,
      tone: 'neutral',
    });
    expect(agentReadinessState(agent, 'list').label).toBe(words);
    expect(agentRunnability(agent).runnable).toBe(true);
    // Its connection is not back either, or reads as degraded meanwhile.
    expect(canAgentStartChat(agent, [])).toBe(true);
    expect(
      selectChatReadyAgents({ agents: [agent], agentConnections: [] }),
    ).toEqual([agent]);
    const cell = render(
      <AgentReadinessCell agent={agent} onFix={vi.fn()} compact />,
    );
    expect(cell.getByText(words)).toBeTruthy();
    expect(cell.queryByRole('button')).toBeNull();
  });

  test('the answer ends it, in both directions', () => {
    expect(agentReadinessState(on('claude', { available: true })).label).toBe(
      'Ready',
    );
    const refused = on('codex', REFUSED);
    expect(agentReadinessState(refused, 'list').label).toBe("Can't start");
    expect(canAgentStartChat(refused, [])).toBe(false);
  });

  test('a login that has expired is still said first', () => {
    expect(
      agentReadinessState(
        on('claude', {
          ...CHECKING,
          signInExpired: {
            engineConnectionId: 'claude',
            reason: 'Your sign-in has expired.',
          },
        }),
      ).label,
    ).toBe('Sign-in expired');
  });

  test('the Station Assistant waits in the Agents list instead of needing attention', () => {
    const list = (state: Partial<AgentData>) =>
      buildAgentList({
        agents: [
          { slug: agentId('station'), name: 'Station Assistant', ...state },
        ],
        engines: [],
        providers: [],
        unconnected: [],
        readinessKnown: true,
        managedStateFor: () => undefined,
      }).station?.status?.label;
    expect(list(CHECKING)).toBe('Checking…');
    expect(list(NO_ANSWER)).toBe('No answer yet');
    expect(list({ available: false })).toBe('Needs attention');
  });
});

describe('what a new chat starts with meanwhile', () => {
  const choose = (agents: AgentData[], saved?: string) =>
    resolveNewChatDefaultSelection({
      flatList: agents,
      agentConnections: [],
      modelConnections: [],
      acpConnections: [],
      ...(saved ? { preferredAgentSlug: saved, keepPreferred: true } : {}),
    });

  test('a saved default stays and can start at once', () => {
    const agents = [
      engineOwn('claude', CHECKING),
      engineOwn('codex', { available: true }),
    ];
    const selection = choose(agents, 'claude');
    expect(selection.agent?.slug).toBe('claude');
    expect(selection.stillChecking).toBe(false);
  });

  test('the only engine there is taken at once', () => {
    expect(choose([engineOwn('claude', CHECKING)]).agent?.slug).toBe('claude');
  });

  test('with several, nothing is taken or asked before they have answered', () => {
    const waiting = choose([
      engineOwn('claude', { available: true }),
      engineOwn('codex', CHECKING),
    ]);
    expect(waiting.agent).toBeUndefined();
    expect(waiting.stillChecking).toBe(true);
    expect(waiting.needsChoice).toBe(false);

    const one = choose([
      engineOwn('claude', { available: true }),
      engineOwn('codex', REFUSED),
    ]);
    expect(one.agent?.slug).toBe('claude');
    expect(one.stillChecking).toBe(false);

    const both = choose([
      engineOwn('claude', { available: true }),
      engineOwn('codex', { available: true }),
    ]);
    expect(both.needsChoice).toBe(true);
  });

  test('an engine that stays silent does not hold the choice up for good', () => {
    const selection = choose([
      engineOwn('claude', { available: true }),
      engineOwn('codex', NO_ANSWER),
    ]);
    expect(selection.stillChecking).toBe(false);
    expect(selection.needsChoice).toBe(true);
  });
});

describe('a connection that has not answered yet', () => {
  const claude = {
    id: engineConnectionId('claude'),
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    enabled: true,
    status: 'degraded',
    capabilities: ['agent-runtime'],
    prerequisites: [],
    config: { engineId: 'claude' },
  } as const;
  test.each([CHECKING, NO_ANSWER])('may be started on: %o', (state) => {
    const connection = { ...claude, ...state } as never;
    expect(isAgentConnectionSelectable(connection)).toBe(true);
    expect(
      readyEngineOptions({
        stationChatReady: false,
        connections: [connection],
      }).map(({ name }) => name),
    ).toEqual(['Claude Code']);
    expect(unreadyEngineConnections([connection])).toEqual([]);
  });

  test('one that answered "limited", or is off, is not', () => {
    expect(isAgentConnectionSelectable(claude as never)).toBe(false);
    expect(
      isAgentConnectionSelectable({
        ...claude,
        ...CHECKING,
        enabled: false,
      } as never),
    ).toBe(false);
  });
});
