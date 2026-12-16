// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { activeChatsStore } from '../contexts/active-chats-store';
import { openChatsStore } from '../contexts/open-chats-store';
import type { AgentSummary } from '../types';
import { focusChatEventDetailForAction } from '../views/home/work-item-open-policy';

const agents = [
  { slug: 'station', name: 'Station' },
] as unknown as AgentSummary[];
const created: string[] = [];

function addChat(
  id: string,
  timestamp: number,
  status: 'error' | 'queued' | 'idle' | 'sending' = 'idle',
) {
  created.push(id);
  activeChatsStore.initChat(id, {
    agentSlug: 'station',
    agentName: 'Station',
    title: id,
  });
  activeChatsStore.updateChat(id, {
    status,
    messages: [{ role: 'user', content: id, timestamp }],
  });
}

afterEach(() => {
  for (const id of created.splice(0)) activeChatsStore.removeChat(id);
});

describe('openChatsStore', () => {
  test('partial remote identities cannot overwrite pending local navigation or fall through to local focus', () => {
    const focus = vi.fn();
    const focusRemote = vi.fn();
    addChat('local', 1);
    addChat('collision', 2);
    openChatsStore.focus({ conversationId: 'local' });
    openChatsStore.focus({
      conversationId: 'collision',
      sourceInstanceName: 'Remote',
    });
    const unregister = openChatsStore.registerNavigation({
      focus,
      focusRemote,
    });
    try {
      openChatsStore.focus({
        conversationId: 'collision',
        sourceInstanceId: ' ',
        sourceInstanceName: 'Remote',
      });
      openChatsStore.focus({
        conversationId: 'collision',
        sourceInstanceId: 'peer',
      });
      expect(focus.mock.calls).toEqual([[{ conversationId: 'local' }]]);
      expect(focusRemote.mock.calls).toEqual([
        [
          {
            conversationId: 'collision',
            sourceInstanceId: 'peer',
            sourceInstanceName: 'peer',
          },
        ],
      ]);
    } finally {
      unregister();
    }
  });

  test.each(['current', 'aborted', 'stale'])(
    'a scoped Conversation open waiting for the phone Chat owner is %s',
    async (state) => {
      const controller = new AbortController();
      let current = true;
      const pending = openChatsStore.openConversation(
        'phone-conversation',
        () => current,
        { signal: controller.signal, revealDock: false },
      );
      if (state === 'aborted') controller.abort();
      if (state === 'stale') current = false;
      const openConversation = vi.fn(async () => true);
      const unregister = openChatsStore.registerNavigation({
        openConversation,
        focus: vi.fn(),
      });
      try {
        expect(await pending).toBe(state === 'current');
        expect(openConversation).toHaveBeenCalledTimes(
          state === 'current' ? 1 : 0,
        );
        if (state === 'current') {
          expect(openConversation.mock.calls[0]).toEqual([
            'phone-conversation',
            expect.any(Function),
            { revealDock: false },
          ]);
        }
      } finally {
        unregister();
        controller.abort();
      }
    },
  );

  test('delegates canonical Conversation open without manufacturing a focus target', async () => {
    const openConversation = vi.fn(async () => true);
    const focus = vi.fn();
    const isCurrent = () => true;
    const unregister = openChatsStore.registerNavigation({
      openConversation,
      focus,
    });
    try {
      expect(
        await openChatsStore.openConversation('conversation-target', isCurrent),
      ).toBe(true);
      expect(openConversation).toHaveBeenCalledExactlyOnceWith(
        'conversation-target',
        isCurrent,
        undefined,
      );
      expect(focus).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
    expect(await openChatsStore.openConversation('conversation-target')).toBe(
      false,
    );
  });
  test('owns membership and orders newest activity first', () => {
    addChat('older', 100);
    addChat('newer', 200);

    expect(
      openChatsStore.select(agents).map((item) => item.chatSessionId),
    ).toEqual(['newer', 'older']);

    activeChatsStore.removeChat('newer');
    expect(
      openChatsStore.select(agents).map((item) => item.chatSessionId),
    ).toEqual(['older']);
  });

  test('routes a resolved focus transition to the intended session', () => {
    const focus = vi.fn();
    const unregister = openChatsStore.registerNavigation({
      focus,
    });
    const target = focusChatEventDetailForAction({
      kind: 'focus',
      chatSessionId: 'intended-session',
    });
    expect(target).not.toBeNull();

    openChatsStore.focus(target!);

    expect(focus).toHaveBeenCalledWith({ sessionId: 'intended-session' });
    unregister();
  });

  test('delivers a focus transition requested before navigation mounts', () => {
    addChat('queued', 400);
    openChatsStore.focus({ sessionId: 'queued' });
    const focus = vi.fn();
    const unregister = openChatsStore.registerNavigation({
      focus,
    });

    expect(focus).toHaveBeenCalledWith({ sessionId: 'queued' });
    unregister();
  });

  test('drops a queued focus when its chat closes before navigation mounts', () => {
    addChat('closed-before-mount', 500);
    openChatsStore.focus({ sessionId: 'closed-before-mount' });
    activeChatsStore.removeChat('closed-before-mount');
    const focus = vi.fn();
    const unregister = openChatsStore.registerNavigation({
      focus,
    });

    expect(focus).not.toHaveBeenCalled();
    unregister();

    const nextFocus = vi.fn();
    const unregisterNext = openChatsStore.registerNavigation({
      focus: nextFocus,
    });
    expect(nextFocus).not.toHaveBeenCalled();
    unregisterNext();
  });

  test('notifies every subscriber when membership changes without DOM events', () => {
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = openChatsStore.subscribe(first);
    const unsubscribeSecond = openChatsStore.subscribe(second);

    addChat('propagated', 300);

    expect(first).toHaveBeenCalled();
    expect(second).toHaveBeenCalled();
    unsubscribeFirst();
    unsubscribeSecond();
  });
});
