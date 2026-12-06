/** @vitest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import type { BoundStartVerdict } from '../boundFirstSend';
import { useBoundSendOwnership } from '../useBoundSendOwnership';

type Pending = {
  sessionId: string;
  onBoundSend?: (v: BoundStartVerdict) => void;
};

function mount(initial: Pending | null) {
  return renderHook(({ pending }) => useBoundSendOwnership(pending), {
    initialProps: { pending: initial },
  });
}

describe('the verdict belongs to the pending send that carries it', () => {
  test('a pending send replaced by an ordinary one before it was dispatched answers refused, and the ordinary send takes no callback', () => {
    const held = vi.fn();
    const hook = mount({ sessionId: 'chat-a', onBoundSend: held });
    // An ordinary start replaces the slot directly (no empty state between).
    const ordinary: Pending = { sessionId: 'chat-b' };
    hook.rerender({ pending: ordinary });

    expect(held).toHaveBeenCalledExactlyOnceWith('refused');
    // The dispatch of the ordinary send takes nothing: it carries no callback,
    // so it can never settle the held start.
    expect(hook.result.current.take(ordinary)).toBeUndefined();
    hook.rerender({ pending: null });
    expect(held).toHaveBeenCalledTimes(1);
  });

  test('the dispatch takes its own pending send’s callback, and a taken callback is not refused when the slot empties', () => {
    const held = vi.fn();
    const send: Pending = { sessionId: 'chat-a', onBoundSend: held };
    const hook = mount(send);
    expect(hook.result.current.take(send)).toBe(held);
    hook.rerender({ pending: null });
    expect(held).not.toHaveBeenCalled();
  });

  test('a pending send dropped before it was dispatched answers refused, once', () => {
    const held = vi.fn();
    const hook = mount({ sessionId: 'chat-a', onBoundSend: held });
    hook.rerender({ pending: null });
    hook.rerender({ pending: null });
    expect(held).toHaveBeenCalledExactlyOnceWith('refused');
  });

  test('the same send updated in place (its files staged) is still one send, not a replacement', () => {
    const held = vi.fn();
    const hook = mount({ sessionId: 'chat-a', onBoundSend: held });
    hook.rerender({ pending: { sessionId: 'chat-a', onBoundSend: held } });
    expect(held).not.toHaveBeenCalled();
  });

  test('a held send replaced by another held send answers refused, and the new one keeps its own', () => {
    const first = vi.fn();
    const second = vi.fn();
    const hook = mount({ sessionId: 'chat-a', onBoundSend: first });
    const next: Pending = { sessionId: 'chat-b', onBoundSend: second };
    hook.rerender({ pending: next });

    expect(first).toHaveBeenCalledExactlyOnceWith('refused');
    expect(hook.result.current.take(next)).toBe(second);
    expect(second).not.toHaveBeenCalled();
  });
});
