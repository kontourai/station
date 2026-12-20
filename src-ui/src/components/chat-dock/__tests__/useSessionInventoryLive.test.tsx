/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { activeChatsStore } from '../../../contexts/active-chats-store';

const projection = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../sessionInventoryLiveProjection', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../sessionInventoryLiveProjection')>();
  return {
    ...actual,
    selectSessionInventoryLiveNow: (
      ...args: Parameters<typeof actual.selectSessionInventoryLiveNow>
    ) => {
      projection.calls++;
      return actual.selectSessionInventoryLiveNow(...args);
    },
  };
});

import { useSessionInventoryLive } from '../useSessionInventoryLive';

const CHAT = 'inventory-live-chat';
const scope = { authorityKey: 'inventory-live', isCurrent: () => true };

afterEach(() => activeChatsStore.removeChat(CHAT));

test('streamed tokens reuse the live overlay; a new approval still reaches it', () => {
  activeChatsStore.initChat(CHAT);
  const view = renderHook(() =>
    useSessionInventoryLive(scope, 'session-1', CHAT),
  );
  const first = view.result.current;
  const computed = projection.calls;
  for (let token = 0; token < 5; token++)
    act(() =>
      activeChatsStore.updateChat(CHAT, {
        streamingMessage: {
          content: `token ${token}`,
          contentParts: [],
        },
      } as never),
    );
  // Each notify read the snapshot; none recomputed the projection.
  expect(projection.calls).toBe(computed);
  expect(view.result.current).toBe(first);

  act(() =>
    activeChatsStore.updateChat(CHAT, {
      messages: [
        {
          id: 'message-1',
          role: 'assistant',
          content: '',
          sessionId: 'session-1',
          contentParts: [
            { type: 'tool', needsApproval: true, approvalId: 'approval-1' },
          ],
        },
      ],
    } as never),
  );
  expect(projection.calls).toBeGreaterThan(computed);
  expect(view.result.current.pendingApprovalIds).toEqual(['approval-1']);
  view.unmount();
});
