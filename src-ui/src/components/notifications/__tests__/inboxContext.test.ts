// @vitest-environment jsdom

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { describe, expect, test } from 'vitest';
import { inboxContextParts, requestHeading } from '../inboxContext';

function session(
  extra: Partial<OrchestrationSessionSummary>,
): OrchestrationSessionSummary {
  return {
    threadId: 'thread-1',
    provider: 'claude',
    status: 'running',
    createdAt: '2026-10-28T00:00:00.000Z',
    updatedAt: '2026-10-28T00:00:00.000Z',
    controlMode: 'station-owned',
    answerability: { answerable: true },
    isLoaded: true,
    isPersisted: true,
    eventCount: 0,
    ...extra,
  };
}

const parts = (facts: Parameters<typeof inboxContextParts>[0]) =>
  Object.fromEntries(
    inboxContextParts(facts).map((part) => [part.kind, part.value]),
  );

describe('inboxContextParts', () => {
  test('names the Station, Project, chat, agent and engine a session carries', () => {
    expect(
      parts({
        title: 'Run a shell command',
        session: session({
          displayTitle: 'Notification inbox redesign',
          projectSlug: 'station',
          assignedAgentSlug: agentId('reviewer'),
          model: 'opus-5.5',
        }),
        localStationName: 'workstation',
      }),
    ).toEqual({
      station: 'workstation',
      project: 'station',
      chat: 'Notification inbox redesign',
      agent: 'reviewer',
      engine: 'Claude Code · Opus 5.5',
    });
  });

  test('a connected engine goes by its own name, once', () => {
    const asked = (agent?: string, engineName?: string, name?: string) => {
      const { agent: by, engine } = parts({
        title: 'Which meeting point should I include?',
        session: session({
          provider: 'acp',
          ...(agent ? { assignedAgentSlug: agentId(agent) } : {}),
        }),
        ...(engineName ? { engineName } : {}),
        ...(agent && name ? { agentIdentity: { slug: agent, name } } : {}),
      });
      return [by, engine];
    };
    // Its agent often has the same name.
    expect(asked('opencode', 'OpenCode', 'OpenCode')).toEqual([
      'OpenCode',
      undefined,
    ]);
    // An agent this page does not know goes by its id; that says it, too.
    expect(asked('opencode', 'OpenCode')).toEqual(['opencode', undefined]);
    expect(asked('briefings', 'OpenCode')).toEqual(['briefings', 'OpenCode']);
    // Without a name, "Custom engine" beside an agent tells nobody anything.
    expect(asked('briefings')).toEqual(['briefings', undefined]);
    expect(asked()).toEqual([undefined, 'Custom engine']);
  });

  test('work delegated to another Station names that Station, not this one', () => {
    const result = parts({
      title: 'Which database?',
      session: session({
        delegation: {
          taskId: 'task-1',
          environmentKind: 'peer',
          environmentName: 'build-server',
        },
      }),
      localStationName: 'workstation',
    });
    expect(result.station).toBe('build-server');
    expect(result.engine).toBeUndefined();
  });

  test("an item's own fields win over the session's", () => {
    const result = parts({
      title: 'Session failed',
      session: session({ projectSlug: 'from-session', provider: 'codex' }),
      projectSlug: 'from-item',
      engine: 'claude',
      agent: 'from-item-agent',
    });
    expect(result.project).toBe('from-item');
    expect(result.agent).toBe('from-item-agent');
    expect(result.engine).toBe('Claude Code');
  });

  test('a chat title that repeats the row headline is not said twice', () => {
    const result = parts({
      title: 'Fix the login redirect',
      session: session({ displayTitle: 'Fix the login redirect' }),
    });
    expect(result.chat).toBeUndefined();
  });

  test('a row naming no work claims no Station, and nothing is guessed', () => {
    expect(
      inboxContextParts({
        title: 'Nightly backup finished',
        localStationName: 'workstation',
      }),
    ).toEqual([]);
  });
});

test('an agent named for its engine is not repeated beside it', () => {
  const result = parts({
    title: 'Session failed',
    engine: 'codex',
    agent: 'codex',
  });
  expect(result.agent).toBeUndefined();
  expect(result.engine).toBe('Codex');
});

test.each([
  ['peer', 'Paired Station'],
  ['ssh', 'Another Station'],
] as const)(
  'unnamed %s work keeps its own remote label',
  (environmentKind, expected) => {
    const result = parts({
      title: 'Which database?',
      session: session({
        delegation: {
          taskId: 'task-1',
          environmentKind,
          environmentId: 'env-1',
        },
      }),
      localStationName: 'workstation',
    });
    expect(result.station).toBe(expected);
  },
);

describe('requestHeading', () => {
  const ask = (kind: string) =>
    ({
      id: 'r',
      kind,
      title: 'Tool call awaiting approval: Bash',
      source: { threadId: 't' },
    }) as AttentionItem;
  const chat = { kind: 'chat', label: 'Chat', value: 'Fix the login' } as const;
  const project = { kind: 'project', label: 'Project', value: 'Docs' } as const;

  test.each(['approval', 'review_pending'])(
    '%s is headed with the chat’s name, then what it asks',
    (kind) => {
      expect(requestHeading(ask(kind), [project, chat])).toEqual({
        title: 'Fix the login',
        ask: 'Tool call awaiting approval: Bash',
        context: [project],
      });
    },
  );

  test('a chat this page does not know leaves the request’s own words', () => {
    expect(requestHeading(ask('approval'), [project])).toEqual({
      title: 'Tool call awaiting approval: Bash',
      context: [project],
    });
  });

  test('a question stays its own heading', () => {
    expect(requestHeading(ask('needs_input'), [chat]).title).toBe(
      'Tool call awaiting approval: Bash',
    );
  });
});
