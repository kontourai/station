/** @vitest-environment jsdom */
import type { Notification } from '@kontourai/station-contracts/notification';
import { renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { useMarkChatOpened, useUnreadChats } from '../useUnreadChats';

const state = vi.hoisted(() => ({
  chats: [] as unknown[],
  sessions: [] as unknown[],
  acknowledge: vi.fn(async (_input: unknown) => {}),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useConversationInventoryQuery: () => ({ data: state.chats }),
  useOrchestrationSessionsQuery: () => ({ data: state.sessions }),
  useAcknowledgeConversationMutation: () => ({
    mutateAsync: state.acknowledge,
  }),
}));

const chat = (id: string, unread: boolean, extra: object = {}) => ({
  id,
  updatedAt: '2026-12-23T10:00:00.000Z',
  readState: { version: 7, seenVersion: unread ? 3 : 7, unread },
  ...extra,
});
const finished = (threadId: string) => ({
  kind: 'notification' as const,
  id: 'n1',
  item: {
    id: 'n1',
    source: 'turn-completion',
    category: 'turn-completed',
    metadata: { threadId },
  } as unknown as Notification,
});

beforeEach(() => {
  state.chats = [];
  state.sessions = [];
  state.acknowledge.mockClear();
});

test('a chat is new under its own id and under the session that finished in it', () => {
  state.chats = [
    chat('c1', true),
    chat('c2', false),
    chat('nightly', true, { automation: { jobName: 'nightly' } }),
    { ...chat('c3', true), readState: { unavailable: true } },
  ];
  state.sessions = [
    { threadId: 's1', conversationId: 'c1' },
    { threadId: 's9', conversationId: 'gone' },
  ];
  const { result } = renderHook(() => useUnreadChats());
  expect([...result.current]).toEqual([
    ['c1', true],
    ['c2', false],
    // Nobody waits for each run of an automation.
    ['nightly', false],
    ['s1', true],
  ]);
});

test('marking done opens exactly what the chat held when it was pressed', async () => {
  state.chats = [chat('c1', true)];
  state.sessions = [{ threadId: 's1', conversationId: 'c1' }];
  const { result, rerender } = renderHook(() => useMarkChatOpened());
  const write = result.current(finished('s1'));
  // Nothing is written while Undo can still take it back.
  expect(state.acknowledge).not.toHaveBeenCalled();

  state.chats = [
    chat('c1', true, {
      updatedAt: '2026-12-23T11:00:00.000Z',
      readState: { version: 12, seenVersion: 3, unread: true },
    }),
  ];
  rerender();
  await write?.();
  expect(state.acknowledge).toHaveBeenCalledExactlyOnceWith({
    conversationId: 'c1',
    updatedAt: '2026-12-23T10:00:00.000Z',
    readVersion: 7,
    keepalive: true,
  });
});

test.each([
  ['already opened', [chat('c1', false)]],
  ['not in the list', []],
])('a chat that is %s needs no write', (_, chats) => {
  state.chats = chats;
  const { result } = renderHook(() => useMarkChatOpened());
  expect(result.current(finished('c1'))).toBeUndefined();
});
