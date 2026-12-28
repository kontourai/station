/** @vitest-environment jsdom */
import type {
  ConversationTurnActivity,
  OrchestrationSessionSummary,
} from '@kontourai/station-contracts/orchestration';
import {
  OrchestrationSessionsContext,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { type ReactNode, useSyncExternalStore } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { isTurnInFlight } from '../../../contexts/active-chats-state';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import { useConversationActivityFeed } from '../useConversationActivityFeed';
import { useOpenTurnCheck } from '../useOpenTurnCheck';

const scope = {
  apiBase: 'https://station.example.test',
  authorityKey: 'person',
  requiresEnrolledCredential: false,
  isCurrent: () => true,
};
const working: ConversationTurnActivity = {
  conversationId: 'conversation-1',
  asOfSequence: 5,
  openTurn: {
    turnId: 'turn-1',
    threadId: 'thread-1',
    startedAt: '2026-12-26T12:00:00.000Z',
  },
};
/** What Station says of the chat when its list is read. */
let onStation: ConversationTurnActivity;
let live: boolean;
const reads = vi.fn();

/** The dock's own pair: the list it reads, and what the list tells its chats. */
function useDock() {
  const chats = useSyncExternalStore(activeChatsStore.subscribe, () =>
    activeChatsStore.getSnapshot(),
  );
  const query = useOrchestrationSessionsQuery(
    useOpenTurnCheck(Object.values(chats)),
  );
  useConversationActivityFeed({
    sessions: query.data ?? [],
    sessionsFetchedAfterMount: query.isFetchedAfterMount,
    conversations: undefined,
    conversationsFetchedAfterMount: false,
  });
  return isTurnInFlight(chats['chat-1']);
}

async function mount() {
  const client = new QueryClient();
  const mounted = renderHook(useDock, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <OrchestrationSessionsContext.Provider
          value={{ scope, streamLive: live }}
        >
          {children}
        </OrchestrationSessionsContext.Provider>
      </QueryClientProvider>
    ),
  });
  await pass(200);
  return mounted;
}
/** Time goes on, and what it starts gets to finish: reading a reply is real work. */
const pass = (ms: number) =>
  act(async () => {
    for (let gone = 0; gone < ms; gone += 100) {
      await vi.advanceTimersByTimeAsync(100);
      await new Promise((resolve) => setImmediate(resolve));
    }
  });

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
    ],
  });
  onStation = working;
  live = false;
  reads.mockClear();
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
  }));
  vi.stubGlobal('fetch', async () => {
    reads();
    return Response.json({
      success: true,
      data: [
        { threadId: 'thread-1', conversationActivity: onStation },
      ] satisfies Partial<OrchestrationSessionSummary>[],
    });
  });
  activeChatsStore.initChat('chat-1');
  activeChatsStore.updateChat('chat-1', { conversationId: 'conversation-1' });
});
afterEach(() => {
  cleanup();
  activeChatsStore.removeChat('chat-1');
  activeChatsStore.clearAllConversationActivity();
  setClientCredentialResolver();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('a turn that ends while live events are cut off is noticed within seconds, and then nobody asks on', async () => {
  const { result } = await mount();
  expect(result.current).toBe(true);
  onStation = { conversationId: 'conversation-1', asOfSequence: 9 };
  await pass(5_000);
  expect(result.current).toBe(false);
  const until = reads.mock.calls.length;
  await pass(50_000);
  expect(reads).toHaveBeenCalledTimes(until);
});

test('with live events nothing is asked more often than before', async () => {
  live = true;
  const { result } = await mount();
  expect(result.current).toBe(true);
  await pass(50_000);
  expect(reads).toHaveBeenCalledTimes(1);
});
