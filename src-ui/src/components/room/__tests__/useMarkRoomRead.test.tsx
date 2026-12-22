/** @vitest-environment jsdom */

import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useMarkRoomRead } from '../useMarkRoomRead';

const mutate = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk', () => ({
  useMarkReadMutation: () => ({ mutate }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  mutate.mockClear();
});

const room = {
  kind: 'project-room',
  projectSlug: 'demo',
  roomId: 'general',
} as const;

test('a live burst marks the newest visible version on a fixed deadline', () => {
  vi.useFakeTimers();
  const view = renderHook((version) => useMarkRoomRead(room, version), {
    initialProps: 1,
  });
  expect(mutate.mock.calls[0]?.[0]).toEqual({ target: room, version: 1 });
  for (let version = 2; version <= 10; version++) {
    act(() => {
      vi.advanceTimersByTime(100);
    });
    view.rerender(version);
  }
  expect(mutate).toHaveBeenCalledTimes(1);
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(mutate.mock.calls.map(([input]) => input.version)).toEqual([1, 10]);
  view.rerender(11);
  view.unmount();
  act(() => {
    vi.advanceTimersByTime(1_000);
  });
  expect(mutate).toHaveBeenCalledTimes(2);
});

test('hidden history and a replaced room cannot advance a pending mark', () => {
  vi.useFakeTimers();
  const visibility = vi
    .spyOn(document, 'visibilityState', 'get')
    .mockReturnValue('visible');
  const view = renderHook(
    ({ taskId, version }) =>
      useMarkRoomRead({ kind: 'task-room', taskId }, version),
    { initialProps: { taskId: 'first', version: 1 } },
  );
  view.rerender({ taskId: 'first', version: 2 });
  act(() => {
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  act(() => {
    vi.advanceTimersByTime(1_000);
  });
  expect(mutate).toHaveBeenCalledTimes(1);
  act(() => {
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  view.rerender({ taskId: 'first', version: 3 });
  view.rerender({ taskId: 'second', version: 1 });
  act(() => {
    vi.advanceTimersByTime(1_000);
  });
  expect(
    mutate.mock.calls.map(([input]) => [input.target.taskId, input.version]),
  ).toEqual([
    ['first', 1],
    ['first', 2],
    ['second', 1],
  ]);
  view.unmount();
});
