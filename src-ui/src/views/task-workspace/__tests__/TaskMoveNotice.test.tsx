/** @vitest-environment jsdom */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WriteState } from '../../../hooks/useConfirmedWrite';
import { TaskMoveNotice } from '../useTaskStatusMove';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const write = (state: WriteState, check = vi.fn(async () => undefined)) => ({
  state,
  pending: false,
  run: vi.fn(async () => undefined),
  retry: vi.fn(async () => undefined),
  reset: vi.fn(),
  check,
});

test('a move without an answer is looked up by Station, with growing pauses', () => {
  const check = vi.fn(async () => undefined);
  const show = (state: WriteState) => (
    <TaskMoveNotice write={write(state, check)} />
  );
  const { rerender } = render(show({ kind: 'unconfirmed' }));
  expect(screen.getByRole('status').textContent).toBe('Still moving…');
  // Nothing for the person to press.
  expect(screen.queryByRole('button')).toBeNull();
  act(() => void vi.advanceTimersByTime(2_000));
  expect(check).toHaveBeenCalledTimes(1);
  rerender(show({ kind: 'checking' }));
  rerender(show({ kind: 'unconfirmed' }));
  act(() => void vi.advanceTimersByTime(3_999));
  expect(check).toHaveBeenCalledTimes(1);
  act(() => void vi.advanceTimersByTime(1));
  expect(check).toHaveBeenCalledTimes(2);
  rerender(show({ kind: 'saved' }));
  expect(screen.getByRole('status').textContent).toBe('');
});
