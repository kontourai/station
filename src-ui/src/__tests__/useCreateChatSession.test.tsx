/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { useCreateChatSession } from '../hooks/useActiveChatSessionLifecycle';

test('creates distinct chats for one agent in the same millisecond', () => {
  vi.useFakeTimers();
  const created: string[] = [];
  try {
    const { result } = renderHook(useCreateChatSession, {
      wrapper: ActiveChatsProvider,
    });
    act(() => {
      created.push(result.current('sample-agent', 'Sample Agent', 'First'));
      created.push(result.current('sample-agent', 'Sample Agent', 'Second'));
    });
    expect(created[0]).not.toBe(created[1]);
    expect(activeChatsStore.getSnapshot()[created[0]].title).toBe('First');
    expect(activeChatsStore.getSnapshot()[created[1]].title).toBe('Second');
  } finally {
    for (const id of created) activeChatsStore.removeChat(id);
    vi.useRealTimers();
  }
});
