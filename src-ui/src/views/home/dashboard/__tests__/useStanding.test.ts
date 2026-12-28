/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { finishedLimit, needsBeside } from '../../home-card-sizes';
import { useHomeRooms } from '../../useHomeRooms';
import { fitIn, useStanding } from '../useStanding';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const rooms = (needs: number, projects?: number) => ({
  needs,
  elsewhere: 0,
  working: 0,
  finished: 0,
  projects,
});

test('Home waits a moment for its answers and then keeps the rooms it has', () => {
  const { result, rerender } = renderHook(
    ({ scope, known }) => useHomeRooms(scope, known),
    { initialProps: { scope: 'a', known: rooms(1) } },
  );
  rerender({ scope: 'a', known: rooms(2) });
  expect(result.current.rooms).toBeUndefined();
  // A slow line: drawn with what is known by then, and it stays.
  act(() => void vi.advanceTimersByTime(1_000));
  expect(result.current.rooms).toEqual(rooms(2));
  act(() => result.current.settle(rooms(6, 3)));
  rerender({ scope: 'a', known: rooms(6) });
  expect(result.current.rooms).toEqual(rooms(2));
  // Only what nobody knew yet gets its room when it is known.
  rerender({ scope: 'a', known: rooms(6, 3) });
  expect(result.current.rooms).toEqual(rooms(2, 3));

  // The next look, and another Station, start again.
  act(() => result.current.settle(rooms(6, 3), true));
  expect(result.current).toMatchObject({ look: 1, rooms: rooms(6, 3) });
  rerender({ scope: 'b', known: rooms(1) });
  expect(result.current.rooms).toBeUndefined();
});

test('answers that are quick are not waited for any longer', () => {
  const { result } = renderHook(() => useHomeRooms('a', rooms(1)));
  act(() => result.current.settle(rooms(4, 2)));
  expect(result.current.rooms).toEqual(rooms(4, 2));
  act(() => void vi.advanceTimersByTime(1_000));
  expect(result.current.rooms).toEqual(rooms(4, 2));
});

test('the Projects keep their order, and lists stay open, for one look', () => {
  const { result, rerender } = renderHook(
    ({ look, order }) => useStanding(look, order),
    { initialProps: { look: 0, order: ['web', 'docs'] } },
  );
  act(() => result.current.toggle('needs'));
  rerender({ look: 0, order: ['docs', 'web', ''] });
  expect(result.current.order).toEqual(['web', 'docs']);
  expect(result.current.opened('needs')).toBe(true);
  rerender({ look: 1, order: ['docs', 'web', ''] });
  expect(result.current.order).toEqual(['docs', 'web', '']);
  expect(result.current.opened('needs')).toBe(false);
});

test('a list shows what fits, and its heading leads to the rest', () => {
  const shows = (count: number, room: number | undefined, opened = false) =>
    fitIn(count, room, opened, 5);
  expect(shows(6, undefined)).toEqual({ limit: 6, tight: false, more: false });
  expect(shows(7, undefined)).toEqual({ limit: 5, tight: false, more: true });
  expect(shows(2, 3)).toEqual({ limit: 2, tight: false, more: false });
  expect(shows(9, 7)).toEqual({ limit: 5, tight: false, more: true });
  // One went: its place was for five rows, and it is the last of six.
  expect(shows(6, 7)).toEqual({ limit: 5, tight: false, more: true });
  expect(shows(6, 2)).toEqual({ limit: 2, tight: false, more: true });
  expect(shows(6, 2, true)).toEqual({ limit: 6, tight: false, more: true });
  // Where one line stood, one row fits.
  expect(shows(0, 0)).toEqual({ limit: 0, tight: false, more: false });
  expect(shows(1, 0)).toEqual({ limit: 1, tight: true, more: false });
  expect(shows(3, 0)).toEqual({ limit: 1, tight: true, more: true });
});

test('finished work gets the rows that fit beside what needs the person', () => {
  const wide = (needs: number, working: number, elsewhere = 0) =>
    finishedLimit({ needs, working, elsewhere }).wide;
  expect(wide(6, 3, 1)).toBe(1);
  expect(wide(6, 1)).toBe(1);
  expect(wide(5, 0)).toBe(2);
  // Never none, however little there is beside it.
  expect(wide(0, 3)).toBe(1);
  expect(finishedLimit({ needs: 0, working: 3, elsewhere: 0 })).toMatchObject({
    narrow: 3,
    full: 3,
  });
});

test('what needs the person gets the rows that fit beside the other lists', () => {
  const beside = (working: number, finished: number, elsewhere = 0) =>
    needsBeside({ needs: 1, working, finished, elsewhere });
  // A first visit on a slow line, when nobody knew how many there would be.
  expect(beside(1, 1)).toBe(3);
  expect(beside(1, 1, 1)).toBe(2);
  // Never more than its usual number.
  expect(beside(3, 1)).toBe(4);
});
