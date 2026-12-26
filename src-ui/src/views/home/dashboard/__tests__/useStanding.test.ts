/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { fitIn, roomsBeside, useStanding } from '../useStanding';

afterEach(cleanup);

const rooms = (needs: number, finished = 0) => ({
  needs,
  elsewhere: 0,
  working: 0,
  finished,
});

test('parts keep the room they had when something below them could be read', () => {
  const { result, rerender } = renderHook(useStanding, {
    initialProps: { scope: 'a', below: false, rooms: rooms(0) },
  });
  expect(result.current.rooms).toBeUndefined();
  rerender({ scope: 'a', below: false, rooms: rooms(2) });
  expect(result.current.rooms).toBeUndefined();

  rerender({ scope: 'a', below: true, rooms: rooms(2) });
  rerender({ scope: 'a', below: true, rooms: rooms(6, 3) });
  expect(result.current.rooms).toEqual(rooms(2));

  // Coming back to the window is a new look, and so is another Station.
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  expect(result.current.rooms).toEqual(rooms(6, 3));
  rerender({ scope: 'b', below: true, rooms: rooms(1) });
  expect(result.current.rooms).toEqual(rooms(1));
});

test('the Projects keep the order they were first shown in', () => {
  const at = (...order: string[]) => ({
    scope: 'a',
    below: true,
    rooms: rooms(0),
    projects: { order, rows: order.length },
  });
  const { result, rerender } = renderHook(useStanding, {
    initialProps: at('web', 'docs'),
  });
  rerender(at('docs', 'web', ''));
  expect(result.current.projects).toEqual({ order: ['web', 'docs'], rows: 2 });
});

test('a list shows what fits, and its heading leads to the rest', () => {
  expect(fitIn(6, undefined, false)).toEqual({ tight: false });
  expect(fitIn(2, 3, false)).toEqual({ tight: false });
  // With room for its own "Show all" it needs no other.
  expect(fitIn(9, 6, false)).toEqual({ tight: false });
  expect(fitIn(6, 2, false)).toEqual({ limit: 2, tight: false, rest: 6 });
  expect(fitIn(6, 2, true)).toEqual({ limit: 6, tight: false, rest: 6 });
  // Where one line stood, one row fits.
  expect(fitIn(1, 0, false)).toEqual({ limit: 1, tight: true });
  expect(fitIn(3, 0, false)).toEqual({ limit: 1, tight: true, rest: 3 });
});

test('lists that stand side by side share the room of the longest', () => {
  const kept = { needs: 5, elsewhere: 1, working: 0, finished: 1 };
  expect(roomsBeside(kept, 'one')).toEqual(kept);
  expect(roomsBeside(kept, 'two')).toEqual({
    ...kept,
    working: 5,
    finished: 3,
  });
  expect(roomsBeside(kept, 'three')).toEqual({
    ...kept,
    working: 5,
    finished: 3,
  });
  // Without a place it gets none, however wide the page is.
  expect(roomsBeside(rooms(0), 'three')).toEqual({ ...rooms(1), working: 1 });
});
