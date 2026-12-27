/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { finishedLimit } from '../../home-card-sizes';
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
  const fit = (count: number, room: number | undefined, opened = false) =>
    fitIn(count, room, opened, 5);
  expect(fit(6, undefined)).toEqual({ usual: 5, tight: false });
  expect(fit(2, 3)).toEqual({ usual: 5, tight: false });
  // With room for its own "Show all" it needs no other.
  expect(fit(9, 7)).toEqual({ usual: 5, tight: false });
  // One went: the last alone would take more room than that button did.
  expect(fit(6, 7)).toEqual({ usual: 5, limit: 5, tight: false, rest: 6 });
  expect(fit(6, 2)).toEqual({ usual: 5, limit: 2, tight: false, rest: 6 });
  expect(fit(6, 2, true)).toMatchObject({ limit: 6, rest: 6 });
  // Where one line stood, one row fits.
  expect(fit(1, 0)).toEqual({ usual: 5, limit: 1, tight: true });
  expect(fit(3, 0)).toEqual({ usual: 5, limit: 1, tight: true, rest: 3 });
});

test('finished work gets the rows that fit beside what needs the person', () => {
  const wide = (needs: number, working: number, elsewhere = 0) =>
    finishedLimit({ needs, working, elsewhere }).wide;
  expect(wide(6, 3, 1)).toBe(1);
  expect(wide(6, 1)).toBe(2);
  expect(wide(5, 0)).toBe(2);
  // Never none, however little there is beside it.
  expect(wide(0, 3)).toBe(1);
  expect(finishedLimit({ needs: 0, working: 3, elsewhere: 0 })).toMatchObject({
    narrow: 3,
    full: 3,
  });
});
