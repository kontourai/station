/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WriteState } from '../../../hooks/useConfirmedWrite';
import { TaskMoveNotice } from '../useTaskStatusMove';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test('a move without an answer is looked up by Station, with growing pauses', () => {
  const check = vi.fn(async () => undefined);
  const show = (state: WriteState) => (
    <TaskMoveNotice write={{ state, check, reset: vi.fn() }}>
      <p>2 hours ago</p>
    </TaskMoveNotice>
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

test('a refusal takes the card’s own line until a press or Escape', () => {
  const write = {
    state: {
      kind: 'refused',
      said: 'This Task is still starting.',
      brief: 'still starting.',
      retryable: true,
    } as const,
    check: vi.fn(),
    reset: vi.fn(),
  };
  render(
    <>
      <article className="task-card">
        <a href="#task">Write the notes</a>
        <TaskMoveNotice write={write}>
          <p>2 hours ago</p>
        </TaskMoveNotice>
      </article>
      <textarea aria-label="Message" />
    </>,
  );
  const notice = screen.getByRole('status');
  expect(notice.textContent).toBe('Not moved: still starting.');
  expect(screen.getByText('2 hours ago').closest('[inert]')).not.toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  // Escape in a message being written is not about this card.
  const message = screen.getByLabelText('Message');
  message.focus();
  fireEvent.keyDown(message, { key: 'Escape' });
  expect(write.reset).not.toHaveBeenCalled();
  const title = screen.getByRole('link');
  title.focus();
  fireEvent.keyDown(title, { key: 'Escape' });
  expect(write.reset).toHaveBeenCalledTimes(1);
  fireEvent.click(notice);
  expect(write.reset).toHaveBeenCalledTimes(2);
});
