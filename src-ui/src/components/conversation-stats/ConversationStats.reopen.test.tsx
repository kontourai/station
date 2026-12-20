// @vitest-environment jsdom

/**
 * A reopened conversation has no live `engine-mcp.status` state, so the
 * engine MCP panel reads the server's folded report from the conversation
 * stats. The stats here are what the real fold and wire parser produce from
 * persisted events; the SDK query is the seam mocked.
 */

import {
  type ConversationStatsResponse,
  parseConversationStatsResponse,
} from '@kontourai/station-contracts/runtime';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { foldUsageEvents } from '@kontourai/station-shared/usage-fold';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ChatEngineMcpServer } from '../../contexts/active-chats-state';
import { ChatDetailsToolServers } from '../chat-dock/ChatDetailsSetup';
import { SharedChatUsage } from './ContextPercentage';

const query = vi.hoisted(() => ({
  data: undefined as ConversationStatsResponse | undefined,
}));

const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'operator',
  isCurrent: () => true,
};

vi.mock('../../contexts/StatsContext', () => ({
  useStats: () => ({
    stats: query.data ?? null,
    error: null,
    refetch: vi.fn(),
    loading: false,
  }),
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));

function mcpEvent(
  index: number,
  servers: unknown[],
  complete: boolean,
  reconnect?: true,
): CanonicalRuntimeEvent {
  return {
    eventId: `e${index}`,
    provider: 'acp',
    threadId: 'thread-1',
    createdAt: '2026-11-13T00:00:00.000Z',
    method: 'engine-mcp.status',
    servers: servers as never,
    complete,
    ...(reconnect ? { reconnect } : {}),
  };
}

/** The stats the server would answer after these events, through the wire parser. */
function storedStats(events: CanonicalRuntimeEvent[]) {
  const aggregate = foldUsageEvents(events);
  return parseConversationStatsResponse(
    JSON.parse(
      JSON.stringify({
        modelId: 'auto',
        turns: aggregate.turns,
        toolCalls: aggregate.toolCalls,
        measurement: { source: 'engine-events', provider: 'acp' },
        ...(aggregate.engineMcp ? { engineMcp: aggregate.engineMcp } : {}),
      }),
    ),
  );
}

const REPORTED = [
  mcpEvent(
    0,
    [
      {
        name: 'docs',
        state: 'needs-auth',
        scope: 'engine-config',
        authUrl: 'https://tools.example.test/private',
      },
      { name: 'tracker', state: 'failed', scope: 'session' },
    ],
    true,
    true,
  ),
];

function reopened(props: {
  executionThreadId?: string;
  engineMcpServers?: ChatEngineMcpServer[];
  engineMcpComplete?: boolean;
}) {
  return (
    <SharedChatUsage
      readTarget={null}
      source={{
        agentSlug: 'kiro',
        conversationId: 'conversation-1',
        apiBase: scope.apiBase,
      }}
    >
      <ChatDetailsToolServers
        sessionId={props.executionThreadId}
        servers={props.engineMcpServers}
        complete={props.engineMcpComplete ? true : undefined}
        canMutate
      />
    </SharedChatUsage>
  );
}

afterEach(() => {
  cleanup();
  query.data = undefined;
});

describe('Chat Details tool servers after reopen', () => {
  test('shows the stored servers with their actions when the stored report could reconnect', async () => {
    query.data = storedStats(REPORTED);
    render(reopened({ executionThreadId: 'thread-1' }));
    const region = await screen.findByRole('region', {
      name: 'Tool servers',
    });
    expect(within(region).getByText('docs')).toBeTruthy();
    expect(region.innerHTML).not.toContain(
      'https://tools.example.test/private',
    );
    expect(
      within(region).getByText('Sign in', { selector: '.status-pill' }),
    ).toBeTruthy();
    expect(within(region).getByText('tracker')).toBeTruthy();
    expect(
      within(region).getByRole('button', { name: 'Sign in: docs' }),
    ).toBeTruthy();
    expect(
      within(region).getByRole('button', { name: 'Reconnect: tracker' }),
    ).toBeTruthy();
  });

  test('a stored report without reconnect offers no action', async () => {
    query.data = storedStats([
      mcpEvent(
        0,
        [{ name: 'docs', state: 'needs-auth', scope: 'engine-config' }],
        true,
      ),
    ]);
    render(reopened({ executionThreadId: 'thread-1' }));
    expect(
      await screen.findByRole('region', { name: 'Tool servers' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /Sign in:|Reconnect:/ }),
    ).toBeNull();
  });

  test('a partial live report after reopen updates the stored list instead of replacing it', async () => {
    query.data = storedStats(REPORTED);
    render(
      reopened({
        executionThreadId: 'thread-1',
        engineMcpServers: [
          { name: 'docs', state: 'ready', scope: 'engine-config' },
        ],
      }),
    );
    const region = await screen.findByRole('region', {
      name: 'Tool servers',
    });
    expect(within(region).getByText('Connected')).toBeTruthy();
    expect(within(region).queryByText('Sign in')).toBeNull();
    expect(within(region).getByText('tracker')).toBeTruthy();
  });

  test('a complete live report replaces the stored list: a server it drops is gone', async () => {
    query.data = storedStats(REPORTED);
    render(
      reopened({
        executionThreadId: 'thread-1',
        engineMcpServers: [
          { name: 'docs', state: 'ready', scope: 'engine-config' },
        ],
        engineMcpComplete: true,
      }),
    );
    const region = await screen.findByRole('region', {
      name: 'Tool servers',
    });
    expect(within(region).getByText('docs')).toBeTruthy();
    expect(within(region).queryByText('tracker')).toBeNull();
  });

  test('no stored or live report, no panel', async () => {
    query.data = storedStats([]);
    render(reopened({ executionThreadId: 'thread-1' }));
    expect(screen.queryByRole('region', { name: 'Tool servers' })).toBeNull();
  });
});
