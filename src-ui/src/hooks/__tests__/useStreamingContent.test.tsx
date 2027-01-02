/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ChatUIState } from '../../contexts/active-chats-state';

const store = vi.hoisted(() => {
  let listener: (() => void) | undefined;
  let snapshot: Record<string, Partial<ChatUIState>> = {};
  return {
    activeChatsStore: {
      getSnapshot: () => snapshot,
      subscribe: (next: () => void) => {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    },
    publish(next: Record<string, Partial<ChatUIState>>) {
      snapshot = next;
      listener?.();
    },
    reset() {
      listener = undefined;
      snapshot = {};
    },
  };
});

vi.mock('../../contexts/ActiveChatsContext', () => ({
  activeChatsStore: store.activeChatsStore,
}));

import { useStreamingContent } from '../useStreamingContent';

describe('useStreamingContent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    store.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('a remounted row immediately reads buffered text from the store', () => {
    store.publish({
      session: {
        streamingMessage: {
          role: 'assistant',
          content: 'already here',
          contentParts: [{ type: 'text', content: 'already here' }],
        },
      },
    });
    const hook = renderHook(() => useStreamingContent('session'));
    expect(hook.result.current.streamingText).toBe('already here');
    expect(hook.result.current.hasContent).toBe(true);
  });

  function publishTail(content: string) {
    store.publish({
      session: {
        streamingMessage: {
          role: 'assistant',
          content,
          contentParts: [{ type: 'text', content }],
        },
      },
    });
  }

  test('only multiple unpainted deltas trigger the slower streaming cadence', () => {
    const hook = renderHook(() => useStreamingContent('session'));
    act(() => publishTail('a'));
    expect(hook.result.current.streamingText).toBe('a');
    act(() => {
      vi.advanceTimersByTime(40);
      publishTail('ab');
      vi.advanceTimersByTime(9);
    });
    expect(hook.result.current).toEqual({
      hasContent: true,
      contentParts: [],
      streamingText: 'a',
      contentRevision: 1,
    });
    act(() => vi.advanceTimersByTime(1));
    expect(hook.result.current.streamingText).toBe('ab');

    act(() => {
      publishTail('abc');
      vi.advanceTimersByTime(49);
    });
    expect(hook.result.current.streamingText).toBe('ab');
    act(() => vi.advanceTimersByTime(1));
    expect(hook.result.current.streamingText).toBe('abc');

    act(() => {
      publishTail('abcd');
      publishTail('abcde');
      vi.advanceTimersByTime(50);
    });
    expect(hook.result.current.streamingText).toBe('abcde');
    act(() => {
      publishTail('abcdef');
      vi.advanceTimersByTime(79);
    });
    expect(hook.result.current.streamingText).toBe('abcde');
    act(() => vi.advanceTimersByTime(1));
    expect(hook.result.current.streamingText).toBe('abcdef');

    // The last window held one delta, so the next update is fast again.
    act(() => {
      publishTail('abcdefg');
      vi.advanceTimersByTime(50);
    });
    expect(hook.result.current.streamingText).toBe('abcdefg');
    expect(hook.result.current.contentRevision).toBe(6);
  });

  test('an unchanged tail cannot start a batch or slow the next isolated delta', () => {
    const hook = renderHook(() => useStreamingContent('session'));
    act(() => {
      publishTail('a');
      vi.advanceTimersByTime(50);
      publishTail('a');
      vi.advanceTimersByTime(40);
      publishTail('ab');
      vi.advanceTimersByTime(10);
    });
    expect(hook.result.current.streamingText).toBe('a');
    act(() => vi.advanceTimersByTime(40));
    expect(hook.result.current.streamingText).toBe('ab');
    act(() => {
      publishTail('abc');
      vi.advanceTimersByTime(50);
    });
    expect(hook.result.current.streamingText).toBe('abc');
  });

  test('an idle gap after a busy window restores the short delay', () => {
    const hook = renderHook(() => useStreamingContent('session'));
    act(() => {
      publishTail('a');
      publishTail('ab');
      publishTail('ab!');
      vi.advanceTimersByTime(500);
    });
    expect(hook.result.current.streamingText).toBe('ab!');
    act(() => {
      publishTail('abc');
      vi.advanceTimersByTime(50);
    });
    expect(hook.result.current.streamingText).toBe('abc');
  });

  test.each(['', 'visible'])(
    'a hidden page keeps %j until it is shown',
    (initial) => {
      let hidden = false;
      const hiddenProperty = vi
        .spyOn(document, 'hidden', 'get')
        .mockImplementation(() => hidden);
      try {
        const hook = renderHook(() => useStreamingContent('session'));
        act(() => {
          if (initial) {
            publishTail(initial);
            publishTail('pending');
          }
          hidden = true;
          document.dispatchEvent(new Event('visibilitychange'));
          publishTail('while away');
          vi.advanceTimersByTime(500);
        });
        expect(hook.result.current.streamingText).toBe(initial);

        hidden = false;
        act(() => {
          document.dispatchEvent(new Event('visibilitychange'));
        });
        expect(hook.result.current.streamingText).toBe('while away');
      } finally {
        hiddenProperty.mockRestore();
      }
    },
  );

  test('a row handed another streaming chat shows that chat and keeps flushing', () => {
    const streaming = (content: string): Partial<ChatUIState> => ({
      streamingMessage: {
        role: 'assistant',
        content,
        contentParts: [{ type: 'text', content }],
      },
    });
    store.publish({ first: streaming('from first'), second: streaming('s') });
    const hook = renderHook(({ sessionId }) => useStreamingContent(sessionId), {
      initialProps: { sessionId: 'first' },
    });
    expect(hook.result.current.streamingText).toBe('from first');

    act(() => {
      store.publish({
        first: streaming('stale pending text'),
        second: streaming('s'),
      });
      vi.advanceTimersByTime(30);
    });
    hook.rerender({ sessionId: 'second' });
    expect(hook.result.current.streamingText).toBe('s');

    act(() => {
      store.publish({
        first: streaming('from first'),
        second: streaming('second grows'),
      });
      vi.advanceTimersByTime(20);
    });
    expect(hook.result.current.streamingText).toBe('s');
    act(() => vi.advanceTimersByTime(30));
    expect(hook.result.current.streamingText).toBe('second grows');
  });

  test('publishes a completed text part immediately at a tool boundary', () => {
    const hook = renderHook(() => useStreamingContent('session'));
    act(() => {
      store.publish({
        session: {
          streamingMessage: {
            role: 'assistant',
            content: 'done',
            contentParts: [{ type: 'text', content: 'done' }],
          },
        },
      });
      vi.runOnlyPendingTimers();
    });
    expect(hook.result.current.streamingText).toBe('done');

    act(() => {
      store.publish({
        session: {
          streamingMessage: {
            role: 'assistant',
            content: 'done',
            contentParts: [
              { type: 'text', content: 'done' },
              {
                type: 'tool-invocation',
                toolCallId: 'tool-1',
                toolName: 'verify',
                state: 'running',
              },
            ],
          },
        },
      });
    });

    expect(hook.result.current.streamingText).toBe('');
    expect(hook.result.current.contentParts).toHaveLength(2);
  });

  test('retains completed text parts when content has a separate suffix', () => {
    const hook = renderHook(() => useStreamingContent('session'));
    act(() => {
      store.publish({
        session: {
          streamingMessage: {
            role: 'assistant',
            content: 'completed tail',
            contentParts: [{ type: 'text', content: 'completed' }],
          },
        },
      });
      vi.runOnlyPendingTimers();
    });

    expect(hook.result.current.contentParts).toEqual([
      { type: 'text', content: 'completed' },
    ]);
    expect(hook.result.current.streamingText).toBe(' tail');
  });

  test('publishes a monotonic cheap revision for part and throttled text growth', () => {
    const hook = renderHook(() => useStreamingContent('session'));
    expect(hook.result.current.contentRevision).toBe(0);

    act(() => publishTail('a'));
    expect(hook.result.current.contentRevision).toBe(1);

    act(() => vi.runOnlyPendingTimers());
    expect(hook.result.current.contentRevision).toBe(1);
    act(() => {
      publishTail('ab');
      vi.runOnlyPendingTimers();
    });
    expect(hook.result.current.contentRevision).toBe(2);

    act(() => {
      store.publish({
        session: {
          streamingMessage: {
            role: 'assistant',
            content: 'ab',
            contentParts: [
              { type: 'text', content: 'ab' },
              { type: 'tool-invocation', toolCallId: 'tool-1' },
            ],
          },
        },
      });
    });
    expect(hook.result.current.contentRevision).toBe(3);
  });
});
