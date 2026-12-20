/** @vitest-environment jsdom */

import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  rememberSettledHeight,
  resetSettledHeightsForTest,
  settledHeight,
  useSettledHeightRef,
} from '../settled-height';

const KEY = 'station.settled-heights.v1';

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetSettledHeightsForTest();
});

afterEach(() => {
  resetSettledHeightsForTest();
  vi.useRealTimers();
});

/** A new page: the in-memory copy is gone and storage is all there is. */
function reload() {
  vi.runOnlyPendingTimers();
  resetSettledHeightsForTest();
}

test('a settled height survives to the next launch, in whole pixels', () => {
  expect(settledHeight('room:a')).toBeUndefined();
  rememberSettledHeight('room:a', 81.6);
  reload();
  expect(settledHeight('room:a')).toBe(82);
});

test('writes are batched, and a change under 2px is not a change', () => {
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  rememberSettledHeight('room:a', 80);
  rememberSettledHeight('room:a', 81);
  rememberSettledHeight('room:b', 300);
  expect(setItem).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000);
  expect(setItem).toHaveBeenCalledOnce();
  reload();
  expect(settledHeight('room:a')).toBe(80);
  expect(settledHeight('room:b')).toBe(300);
  setItem.mockRestore();
});

test('only the 48 most recently settled sections are kept', () => {
  for (let index = 0; index < 50; index += 1)
    rememberSettledHeight(`section:${index}`, 100 + index);
  // Settling again makes a section recent.
  rememberSettledHeight('section:0', 120);
  reload();
  expect(settledHeight('section:0')).toBe(120);
  expect(settledHeight('section:1')).toBeUndefined();
  expect(settledHeight('section:2')).toBeUndefined();
  expect(settledHeight('section:49')).toBe(149);
});

test('stored values that are not plausible heights are ignored', () => {
  localStorage.setItem(
    KEY,
    JSON.stringify([
      ['ok', 90],
      ['zero', 0],
      ['huge', 999_999],
      ['fraction', 1.5],
      [7, 40],
      'junk',
    ]),
  );
  expect(settledHeight('ok')).toBe(90);
  for (const id of ['zero', 'huge', 'fraction', '7'])
    expect(settledHeight(id)).toBeUndefined();
  localStorage.setItem(KEY, '{not json');
  resetSettledHeightsForTest();
  expect(settledHeight('ok')).toBeUndefined();
});

test('a page that hides before the write delay still keeps what it settled at', () => {
  rememberSettledHeight('room:a', 80);
  window.dispatchEvent(new Event('pagehide'));
  resetSettledHeightsForTest();
  expect(settledHeight('room:a')).toBe(80);
});

test('an inline ref records the width, a block ref the height', () => {
  const element = {
    getBoundingClientRect: () => ({ width: 120.4, height: 20 }) as DOMRect,
  } as HTMLElement;
  const observer = globalThis.ResizeObserver;
  // Without ResizeObserver the ref measures once, as it attaches.
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined;
  try {
    renderHook(() =>
      useSettledHeightRef('branch-width:a', 'inline'),
    ).result.current(element);
    renderHook(() => useSettledHeightRef('section:a')).result.current(element);
  } finally {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = observer;
  }
  reload();
  expect(settledHeight('branch-width:a')).toBe(120);
  expect(settledHeight('section:a')).toBe(20);
});
