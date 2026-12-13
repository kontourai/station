/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  resetHomeCardDismissals,
  useHomeCardDismissals,
} from '../home-card-dismissals';

const KEY_A = JSON.stringify(['station.home-cards.dismissed.v1', 'station-a']);

beforeEach(() => resetHomeCardDismissals());
afterEach(() => vi.restoreAllMocks());

test('a closed card stays closed across a reload, for its own Station only', () => {
  const first = renderHook(() => useHomeCardDismissals('station-a'));
  expect(first.result.current.isDismissed('apps-tip')).toBe(false);
  act(() => first.result.current.dismiss('apps-tip'));
  expect(first.result.current.isDismissed('apps-tip')).toBe(true);
  first.unmount();

  // A new page load: no in-memory record, only what storage kept.
  const stored = Object.entries(localStorage);
  resetHomeCardDismissals();
  localStorage.clear();
  for (const [key, value] of stored) localStorage.setItem(key, value);

  const again = renderHook(() => useHomeCardDismissals('station-a'));
  expect(again.result.current.isDismissed('apps-tip')).toBe(true);
  expect(again.result.current.isDismissed('codex-import')).toBe(false);
  const other = renderHook(() => useHomeCardDismissals('station-b'));
  expect(other.result.current.isDismissed('apps-tip')).toBe(false);
});

test('the usage-sharing card comes back when the wording it showed has changed', () => {
  const { result } = renderHook(() => useHomeCardDismissals('station-a'));
  act(() => result.current.dismiss('usage-sharing', 'rev-1'));
  expect(result.current.isDismissed('usage-sharing', 'rev-1')).toBe(true);
  expect(result.current.isDismissed('usage-sharing', 'rev-2')).toBe(false);
});

test('a closed card stays closed for the page when storage refuses the write', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  const { result } = renderHook(() => useHomeCardDismissals('station-a'));
  act(() => result.current.dismiss('codex-import'));
  expect(result.current.isDismissed('codex-import')).toBe(true);
  expect(localStorage.length).toBe(0);
});

test('a record that is not what this store writes is ignored', () => {
  localStorage.setItem(
    KEY_A,
    JSON.stringify({ 'apps-tip': 5, 'codex-import': ['x'] }),
  );
  const { result } = renderHook(() => useHomeCardDismissals('station-a'));
  expect(result.current.isDismissed('apps-tip')).toBe(false);
  expect(result.current.isDismissed('codex-import')).toBe(false);
});

test('without a verified authority nothing is read from or written to the browser', () => {
  // A record under the old, unscoped key is never answered for a Station.
  localStorage.setItem(
    'station.home-cards.dismissed.v1',
    JSON.stringify({ 'apps-tip': '' }),
  );
  const before = JSON.stringify(Object.entries(localStorage));
  const { result } = renderHook(() => useHomeCardDismissals(null));
  expect(result.current.isDismissed('apps-tip')).toBe(false);
  act(() => result.current.dismiss('codex-import'));
  // Closed for this page, but nothing was stored for any Station.
  expect(result.current.isDismissed('codex-import')).toBe(true);
  expect(JSON.stringify(Object.entries(localStorage))).toBe(before);
});

test('a newer record from another tab replaces what this page holds', () => {
  const { result } = renderHook(() => useHomeCardDismissals('station-a'));
  act(() => result.current.dismiss('usage-sharing', 'rev-1'));
  expect(result.current.isDismissed('usage-sharing', 'rev-1')).toBe(true);
  // Another tab sees the wording change and closes the card for it.
  localStorage.setItem(KEY_A, JSON.stringify({ 'usage-sharing': 'rev-2' }));
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: KEY_A }));
  });
  expect(result.current.isDismissed('usage-sharing', 'rev-2')).toBe(true);
  expect(result.current.isDismissed('usage-sharing', 'rev-1')).toBe(false);
});

test('a newer record from another tab also replaces one this page could not store', () => {
  const refuse = vi
    .spyOn(Storage.prototype, 'setItem')
    .mockImplementation(() => {
      throw new Error('quota');
    });
  const { result } = renderHook(() => useHomeCardDismissals('station-a'));
  act(() => result.current.dismiss('usage-sharing', 'rev-1'));
  expect(result.current.isDismissed('usage-sharing', 'rev-1')).toBe(true);
  refuse.mockRestore();
  localStorage.setItem(KEY_A, JSON.stringify({ 'usage-sharing': 'rev-2' }));
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: KEY_A }));
  });
  expect(result.current.isDismissed('usage-sharing', 'rev-2')).toBe(true);
  expect(result.current.isDismissed('usage-sharing', 'rev-1')).toBe(false);
});
