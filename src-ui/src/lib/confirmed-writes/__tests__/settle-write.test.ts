import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ReadBack,
  type SettleOptions,
  type SettleProgress,
  settleWrite,
} from '../settle-write';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A Station whose answers a test changes while the write is being settled. */
function station(first: ReadBack) {
  const at = { answer: first, restarted: false, reads: 0 };
  let look = () => {};
  const progress: SettleProgress[] = [];
  const stop = new AbortController();
  const settle = (more: Partial<SettleOptions<string>> = {}) =>
    settleWrite<string>({
      write: () => Promise.reject(new Error('The answer got lost')),
      read: async () => {
        at.reads += 1;
        return at.answer;
      },
      isRefusal: () => false,
      restarted: async () => at.restarted,
      onProgress: (next) => progress.push(next),
      onReturn: (callback) => {
        look = callback;
        return () => {
          look = () => {};
        };
      },
      signal: stop.signal,
      ...more,
    });
  return { at, progress, settle, stop, comeBack: () => look() };
}

/** The outcome so far, without waiting for it. */
async function peek<T>(promise: Promise<T>): Promise<T | 'open'> {
  await vi.advanceTimersByTimeAsync(0);
  return Promise.race([promise, Promise.resolve('open' as const)]);
}

describe('settleWrite', () => {
  it('ends saved by itself when the effect shows up later', async () => {
    const { at, settle, progress } = station('absent');
    const outcome = settle();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await peek(outcome)).toBe('open');
    expect(progress).toEqual([
      { kind: 'slow', stationAway: false, lost: true },
    ]);
    at.answer = 'applied';
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await peek(outcome)).toEqual({ kind: 'saved', result: undefined });
  });

  it('reads a sign-in once for a lost answer and once for a return, never after a pause', async () => {
    const { at, settle, progress, comeBack } = station('absent');
    const outcome = settle({ readsSignIn: true });
    // The Station may still be saving when the answer gets lost.
    await vi.advanceTimersByTimeAsync(1_900);
    expect(at.reads).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(at.reads).toBe(1);
    // The person can decide by then; it has not gone on looking.
    expect(progress).toEqual([
      { kind: 'slow', stationAway: false, lost: true },
      { kind: 'waited', tellable: false },
    ]);
    comeBack();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(at.reads).toBe(2);
    at.answer = 'applied';
    comeBack();
    expect(await peek(outcome)).toEqual({ kind: 'saved', result: undefined });
    expect(at.reads).toBe(3);
  });

  it('does not read a sign-in while the write itself only takes long', async () => {
    const { at, settle, progress } = station('applied');
    let answer = (_: string) => {};
    const outcome = settle({
      readsSignIn: true,
      write: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(at.reads).toBe(0);
    expect(progress).toEqual([
      { kind: 'slow', stationAway: false, lost: false },
    ]);
    answer('done');
    expect(await peek(outcome)).toEqual({ kind: 'saved', result: 'done' });
  });

  it('lets the person decide when the one look at a sign-in got no answer', async () => {
    const { at, settle, progress } = station('unknown');
    void settle({ readsSignIn: true });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(at.reads).toBe(1);
    expect(progress.at(-1)).toEqual({ kind: 'waited', tellable: false });
  });

  it('says that it takes longer after four seconds, not at the next look', async () => {
    const { settle, progress } = station('unknown');
    void settle();
    await vi.advanceTimersByTimeAsync(3_900);
    expect(progress).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(progress).toEqual([{ kind: 'slow', stationAway: true, lost: true }]);
  });

  it('never takes a missing effect on the same Station for "not saved", however long it lasts', async () => {
    const { settle, progress, at } = station('absent');
    const outcome = settle();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await peek(outcome)).toBe('open');
    expect(progress.at(-1)).toEqual({ kind: 'waited', tellable: true });
    // It goes on looking after it has asked.
    at.answer = 'applied';
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await peek(outcome)).toEqual({ kind: 'saved', result: undefined });
  });

  it('knows it was not saved once the Station was started again and does not have it', async () => {
    const { at, settle } = station('unknown');
    const outcome = settle();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await peek(outcome)).toBe('open');
    at.restarted = true;
    at.answer = 'absent';
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await peek(outcome)).toEqual({ kind: 'not-saved' });
  });

  it('knows it too when the caller has a way to send again that it may not use', async () => {
    const { at, settle } = station('absent');
    const resend = vi.fn(() => undefined);
    at.restarted = true;
    const outcome = settle({ resend, resends: () => false });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await peek(outcome)).toEqual({ kind: 'not-saved' });
  });

  it('does not say "not saved" once it was sent again to the new Station', async () => {
    const { at, settle } = station('absent');
    let may = true;
    at.restarted = true;
    const resend = vi.fn(() =>
      may ? Promise.reject(new Error('The answer got lost')) : undefined,
    );
    const outcome = settle({ resend, resends: () => may });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(resend).toHaveBeenCalled();
    may = false;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await peek(outcome)).toBe('open');
  });

  it('a restart with the effect there is saved', async () => {
    const { at, settle } = station('unknown');
    const outcome = settle();
    at.restarted = true;
    at.answer = 'applied';
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await peek(outcome)).toEqual({ kind: 'saved', result: undefined });
  });

  it('says the Station is away, and does not ask for a decision while it is', async () => {
    const { settle, progress } = station('unknown');
    void settle();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(progress).toEqual([{ kind: 'slow', stationAway: true, lost: true }]);
  });

  it('looks at once when the connection returns', async () => {
    const { at, settle, comeBack } = station('unknown');
    const outcome = settle();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    at.answer = 'applied';
    const reads = at.reads;
    comeBack();
    expect(await peek(outcome)).toEqual({ kind: 'saved', result: undefined });
    expect(at.reads).toBe(reads + 1);
  });

  it('sends again only what may be sent again, and only once the Station answers', async () => {
    const { at, settle } = station('unknown');
    const resend = vi.fn(async () => 'first result');
    const outcome = settle({ resend });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(resend).not.toHaveBeenCalled();
    at.answer = 'absent';
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await peek(outcome)).toEqual({
      kind: 'saved',
      result: 'first result',
    });
    expect(resend).toHaveBeenCalledTimes(1);
  });

  it('a resend the Station refuses ends it', async () => {
    const { settle } = station('absent');
    const refusal = new Error('Name taken');
    const outcome = settle({
      resend: async () => {
        throw refusal;
      },
      isRefusal: (error) => error === refusal,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(await peek(outcome)).toEqual({ kind: 'refused', error: refusal });
  });

  it('asks for a decision at once when no read can show the effect', async () => {
    const { settle, progress } = station('untellable');
    void settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(progress).toEqual([{ kind: 'waited', tellable: false }]);
  });

  it('a read that hangs counts as no answer', async () => {
    const { settle, progress } = station('absent');
    void settle({ read: () => new Promise<ReadBack>(() => {}) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(progress).toEqual([{ kind: 'slow', stationAway: true, lost: true }]);
  });

  it('stops looking when it is no longer wanted', async () => {
    const { at, settle, stop } = station('absent');
    const outcome = settle();
    await vi.advanceTimersByTimeAsync(5_000);
    stop.abort();
    expect(await peek(outcome)).toBeUndefined();
    const reads = at.reads;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(at.reads).toBe(reads);
  });

  it('an answer at once needs no look', async () => {
    const { at, settle, progress } = station('absent');
    const outcome = settle({ write: async () => 'stored' });
    expect(await peek(outcome)).toEqual({ kind: 'saved', result: 'stored' });
    expect(at.reads).toBe(0);
    expect(progress).toEqual([]);
  });

  it('a write that takes long says so, asks for nothing and is not sent again', async () => {
    const { settle, progress } = station('absent');
    const resend = vi.fn(async () => 'again');
    let answer = (_: string) => {};
    const outcome = settle({
      resend,
      write: () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    });
    await vi.advanceTimersByTimeAsync(150_000);
    expect(progress).toEqual([
      { kind: 'slow', stationAway: false, lost: false },
    ]);
    expect(resend).not.toHaveBeenCalled();
    answer('installed');
    expect(await peek(outcome)).toEqual({ kind: 'saved', result: 'installed' });
  });

  it('a request that never answers ends by a read once the connection came back', async () => {
    const { settle, comeBack } = station('applied');
    const outcome = settle({ write: () => new Promise<string>(() => {}) });
    await vi.advanceTimersByTimeAsync(10_000);
    // The effect may show before the write is done: its own answer comes first.
    expect(await peek(outcome)).toBe('open');
    comeBack();
    expect(await peek(outcome)).toEqual({ kind: 'saved', result: undefined });
  });

  it('does not carry out a press from yesterday when the computer wakes up', async () => {
    const { at, settle, progress, comeBack } = station('unknown');
    const resend = vi.fn(async () => 'done');
    const outcome = settle({ resend });
    await vi.advanceTimersByTimeAsync(20_000);
    vi.setSystemTime(Date.now() + 10 * 60 * 60_000);
    at.answer = 'absent';
    comeBack();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(resend).not.toHaveBeenCalled();
    expect(progress.at(-1)).toEqual({ kind: 'waited', tellable: true });
    // It goes on looking, so one that was done after all still ends well.
    at.answer = 'applied';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await peek(outcome)).toEqual({ kind: 'saved', result: undefined });
  });

  it('counts from when the person asked, not from the reload', async () => {
    const reads: boolean[] = [];
    const at = async (minutesAgo: number) => {
      const { settle, stop } = station('absent');
      const resend = vi.fn(async () => 'done');
      void settle({
        resend,
        askedAt: Date.now() - minutesAgo * 60_000,
        read: async (late) => {
          reads.push(late);
          return 'absent';
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      stop.abort();
      return resend.mock.calls.length;
    };
    expect(await at(2)).toBe(1);
    expect(await at(6)).toBe(0);
    expect(reads).toEqual([false, true]);
  });

  it('a resend that keeps failing waits its turn and ends in a decision', async () => {
    const { settle, progress } = station('absent');
    const resend = vi.fn(() => Promise.reject(new Error('503')));
    void settle({ resend });
    await vi.advanceTimersByTimeAsync(150_000);
    expect(resend.mock.calls.length).toBeLessThan(15);
    expect(progress.at(-1)).toEqual({ kind: 'waited', tellable: true });
  });
});
