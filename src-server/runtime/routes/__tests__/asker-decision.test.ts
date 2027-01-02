import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  ASKER_RECHECK_MS,
  ASKER_UNKNOWN_LIMIT_MS,
  whenAskerDecided,
} from '../asker-decision.js';

/**
 * A live stream whose asker cannot be told waits that out for ten seconds,
 * the same time an open response waits, and never reads "cannot tell" as an
 * answer before then.
 */
describe('a stream waits out "cannot tell" for ten seconds', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('the limit is ten seconds', () => {
    expect(ASKER_UNKNOWN_LIMIT_MS).toBe(10_000);
  });

  test('"cannot tell" the whole time ends the stream at ten seconds, not before', async () => {
    let settled: boolean | undefined;
    void whenAskerDecided(() => 'unknown', new AbortController().signal).then(
      (value) => {
        settled = value;
      },
    );
    await vi.advanceTimersByTimeAsync(
      ASKER_UNKNOWN_LIMIT_MS - ASKER_RECHECK_MS,
    );
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * ASKER_RECHECK_MS);
    expect(settled).toBe(false);
  });

  test('an answer inside the ten seconds decides it', async () => {
    let state: 'current' | 'changed' | 'unknown' = 'unknown';
    let settled: boolean | undefined;
    void whenAskerDecided(() => state, new AbortController().signal).then(
      (value) => {
        settled = value;
      },
    );
    await vi.advanceTimersByTimeAsync(9_000);
    expect(settled).toBeUndefined();
    state = 'current';
    await vi.advanceTimersByTimeAsync(ASKER_RECHECK_MS);
    expect(settled).toBe(true);
  });

  test('a known change ends it at once, and a client that leaves ends the wait', async () => {
    expect(
      await whenAskerDecided(() => 'changed', new AbortController().signal),
    ).toBe(false);
    const leaving = new AbortController();
    let settled: boolean | undefined;
    void whenAskerDecided(() => 'unknown', leaving.signal).then((value) => {
      settled = value;
    });
    leaving.abort();
    await vi.advanceTimersByTimeAsync(ASKER_RECHECK_MS);
    expect(settled).toBe(false);
  });
});
