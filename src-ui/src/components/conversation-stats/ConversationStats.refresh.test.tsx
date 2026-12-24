// @vitest-environment jsdom

/**
 * The stats panel had two refresh mechanisms over one endpoint: an effect that
 * refetched when the transcript's message count moved, and a two-second
 * `setInterval` that called `refetch()` beside it.
 *
 * Both triggers are still wanted — the server writes conversation stats from a
 * turn-end hook several awaits after the transcript row the client counts, so
 * the message-count refresh can land before the write and leave the previous
 * turn's tokens on screen — but the poll belongs to the query, where it is
 * inert without a chat and paused while the tab is hidden.
 *
 * The real `useStats` runs here (the mock is one layer lower, at the SDK
 * query) so the assertion covers what the component passes AND what the
 * context forwards, rather than a stand-in for both.
 */

import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { SharedChatUsage } from './ContextPercentage';

const refetch = vi.fn();
const statsQueryConfig = vi.hoisted(() => [] as unknown[]);

vi.mock('@kontourai/station-sdk', () => ({
  useStatsQuery: (
    _agentSlug: string | undefined,
    _conversationId: string | undefined,
    config?: unknown,
  ) => {
    statsQueryConfig.push(config);
    return { data: undefined, error: null, refetch, isLoading: false };
  },
  // The usage tree is its own read; these triggers are about the stats one.
  StationHttpError: class extends Error {},
  useConversationUsageTreeQuery: () => ({
    data: undefined,
    error: null,
    isPending: false,
    fetchStatus: 'idle',
  }),
  useReconnectEngineMcpServerMutation: () => ({ mutateAsync: vi.fn() }),
}));

function statsPanel(messageCount: number, hasChat = true) {
  return (
    <SharedChatUsage
      readTarget={null}
      source={
        hasChat
          ? {
              agentSlug: 'codex',
              conversationId: 'conversation-1',
              apiBase: 'http://station.test',
              messageCount,
              poll: true,
            }
          : undefined
      }
    >
      <span>Chat</span>
    </SharedChatUsage>
  );
}

describe('Chat usage refresh triggers', () => {
  beforeEach(() => {
    refetch.mockClear();
    statsQueryConfig.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('polls through the query, and registers no timer of its own', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    render(statsPanel(3));

    expect(statsQueryConfig.length).toBeGreaterThan(0);
    expect(statsQueryConfig[0]).toMatchObject({
      enabled: true,
      refetchInterval: 2000,
    });
    // The cadence is the query's, not a second scheduler beside it.
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  test('leaves the read disabled when there is no chat', () => {
    render(statsPanel(3, false));

    expect(statsQueryConfig[0]).toMatchObject({
      enabled: false,
    });
    expect(refetch).not.toHaveBeenCalled();
  });

  test('still refreshes when the transcript gains a message', () => {
    const view = render(statsPanel(3));
    expect(refetch).toHaveBeenCalledTimes(1);

    view.rerender(statsPanel(4));

    expect(refetch).toHaveBeenCalledTimes(2);
  });
});
