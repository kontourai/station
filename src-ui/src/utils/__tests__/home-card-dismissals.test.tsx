/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  resetHomeCardDismissals,
  useHomeCardDismissals,
} from '../home-card-dismissals';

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
  const { result } = renderHook(() => useHomeCardDismissals(null));
  act(() => result.current.dismiss('codex-import'));
  expect(result.current.isDismissed('codex-import')).toBe(true);
  expect(localStorage.getItem('station.home-cards.dismissed.v1')).toBeNull();
});

test('a record that is not what this store writes is ignored', () => {
  localStorage.setItem(
    'station.home-cards.dismissed.v1',
    JSON.stringify({ 'apps-tip': 5, 'codex-import': ['x'] }),
  );
  const { result } = renderHook(() => useHomeCardDismissals(null));
  expect(result.current.isDismissed('apps-tip')).toBe(false);
  expect(result.current.isDismissed('codex-import')).toBe(false);
});
