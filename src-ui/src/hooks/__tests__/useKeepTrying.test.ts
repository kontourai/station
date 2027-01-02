/** @vitest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useKeepTrying } from '../useKeepTrying';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const mount = (failed: boolean, awaited: boolean) => {
  const again = vi.fn();
  const view = renderHook(
    (now: { failed: boolean; awaited: boolean }) =>
      useKeepTrying(now.failed, again, now.awaited),
    { initialProps: { failed, awaited } },
  );
  return { again, ...view };
};

test('reads again after pauses that grow, and stops once it worked', () => {
  const { again, rerender } = mount(true, false);
  vi.advanceTimersByTime(4_999);
  expect(again).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(again).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(10_000);
  expect(again).toHaveBeenCalledTimes(2);
  rerender({ failed: false, awaited: false });
  vi.advanceTimersByTime(600_000);
  expect(again).toHaveBeenCalledTimes(2);
});

test('asks sooner, and never waits longer than ten seconds, while a person waits', () => {
  const { again, rerender } = mount(true, false);
  rerender({ failed: true, awaited: true });
  vi.advanceTimersByTime(2_500);
  expect(again).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_000);
  const before = again.mock.calls.length;
  vi.advanceTimersByTime(10_000);
  expect(again).toHaveBeenCalledTimes(before + 1);
});
