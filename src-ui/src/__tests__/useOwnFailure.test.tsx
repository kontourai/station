// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  publishStationReachability,
  useOwnFailure,
} from '../hooks/useOwnFailure';

const recheck = vi.fn();
const station = (reachable: boolean) =>
  act(() => publishStationReachability(reachable, recheck));
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe('useOwnFailure', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    recheck.mockClear();
    station(true);
  });
  afterEach(() => {
    act(() => publishStationReachability(true));
    vi.useRealTimers();
  });

  test('speaks when only this part failed, after asking whether the Station is there', () => {
    const { result } = renderHook(() => useOwnFailure(true));
    expect(result.current).toBe(false);
    expect(recheck).toHaveBeenCalledTimes(1);
    wait(3_000);
    expect(result.current).toBe(true);
  });

  test('stays quiet when the check finds an outage, however long it lasts', () => {
    const { result } = renderHook(() => useOwnFailure(true));
    wait(500);
    station(false);
    wait(60_000);
    expect(result.current).toBe(false);
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  test('gives the part time to recover when the Station returns', () => {
    station(false);
    const { result, rerender } = renderHook(
      ({ failed }) => useOwnFailure(failed),
      { initialProps: { failed: true } },
    );
    station(true);
    wait(1_000);
    expect(result.current).toBe(false);
    rerender({ failed: false });
    wait(10_000);
    expect(result.current).toBe(false);
  });

  test('speaks if the part stays failed after the Station returned', () => {
    station(false);
    const { result } = renderHook(() => useOwnFailure(true));
    station(true);
    wait(3_000);
    expect(result.current).toBe(true);
    station(false);
    expect(result.current).toBe(false);
  });
});
