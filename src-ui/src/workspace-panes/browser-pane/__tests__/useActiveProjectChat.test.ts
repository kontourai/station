/** @vitest-environment jsdom */

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOrchestrationSessionsQuery: () => ({ data: undefined }),
}));

import { activeChatsStore } from '../../../contexts/active-chats-store';
import { conversationOnScreenStore } from '../../../contexts/conversation-on-screen-store';
import { navigationStore } from '../../../contexts/navigation-store';
import { useActiveProjectChat } from '../useActiveProjectChat';

const owner = Symbol('dock');
afterEach(() => {
  conversationOnScreenStore.release(owner);
  vi.restoreAllMocks();
});

describe('useActiveProjectChat', () => {
  test('a chat is in view under its tab’s key, whatever id the address names', () => {
    activeChatsStore.initChat('tab-1', {
      agentSlug: 'station',
      agentName: 'Station',
      title: 'Fix the tide',
      conversationId: 'conv-1',
      projectSlug: 'harbor',
    });
    vi.spyOn(navigationStore, 'getSnapshot').mockReturnValue({
      ...navigationStore.getSnapshot(),
      activeChat: 'conv-1',
    });
    const { result, rerender } = renderHook(
      ({ project }) => useActiveProjectChat(project),
      { initialProps: { project: 'harbor' } },
    );
    expect(result.current).toMatchObject({
      conversationId: 'conv-1',
      open: false,
    });
    act(() => conversationOnScreenStore.publish(owner, 'tab-1'));
    expect(result.current).toMatchObject({ open: true });
    act(() => conversationOnScreenStore.publish(owner, 'tab-2'));
    expect(result.current).toMatchObject({ open: false });
    rerender({ project: 'another' });
    expect(result.current).toBeUndefined();
  });
});
