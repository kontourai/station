import { abortError } from './bounded-async.js';

/**
 * Raised instead of starting a read when too many earlier reads were given up
 * on and have still not settled. Starting another would let a stalled disk
 * gather one pending read per attempt.
 */
export class SharedReadBackedUpError extends Error {
  constructor() {
    super('Earlier reads are still pending; no new read was started.');
    this.name = 'SharedReadBackedUpError';
  }
}

interface Waiter<T> {
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

interface Run<T> {
  startedAt: number;
  controller: AbortController;
  waiters: Set<Waiter<T>>;
}

/**
 * One read that concurrent callers share, with a life of its own.
 *
 * A caller that arrives while the read is pending joins it, so a stalled disk
 * gathers no more than one pending read however often it is asked. The read is
 * not tied to any caller's deadline: a caller that stops waiting leaves the set
 * of waiters and holds nothing on the read.
 *
 * A read older than `ceilingMs` is retired the next time someone asks: its
 * abort signal fires (so the I/O it was given the signal for stops) and a fresh
 * read begins. A retired read that still has not settled counts against
 * `maxRetired`; with that many outstanding no new read begins and the caller is
 * told so, so repeated stalls cannot pile up physical reads.
 */
export function createExpiringSharedRead<T>(options: {
  start: (signal: AbortSignal) => Promise<T>;
  ceilingMs: number;
  maxRetired: number;
  /** Milliseconds on a monotonic clock; defaults to `performance.now()`. */
  now?: () => number;
}) {
  // A read's age is measured on a monotonic clock: a wall clock moved back
  // would otherwise stretch the ceiling by the size of the adjustment.
  const now = options.now ?? (() => performance.now());
  let current: Run<T> | undefined;
  const retired = new Set<Run<T>>();

  function settle(run: Run<T>, deliver: (waiter: Waiter<T>) => void) {
    if (current === run) current = undefined;
    retired.delete(run);
    const waiters = [...run.waiters];
    run.waiters.clear();
    for (const waiter of waiters) deliver(waiter);
  }

  function begin(): Run<T> {
    const run: Run<T> = {
      startedAt: now(),
      controller: new AbortController(),
      waiters: new Set(),
    };
    let read: Promise<T>;
    try {
      read = options.start(run.controller.signal);
    } catch (error) {
      read = Promise.reject(error);
    }
    // The only reaction the read ever holds, whoever waits on it.
    read.then(
      (value) => settle(run, (waiter) => waiter.resolve(value)),
      (error) => settle(run, (waiter) => waiter.reject(error)),
    );
    return run;
  }

  return {
    /** Resolves with the shared read, or rejects when `signal` aborts first. */
    join(signal: AbortSignal): Promise<T> {
      if (signal.aborted) return Promise.reject(abortError(signal));
      if (current && now() - current.startedAt >= options.ceilingMs) {
        retired.add(current);
        current.controller.abort(new Error('The read was given up on.'));
        current = undefined;
      }
      if (!current) {
        if (retired.size >= options.maxRetired) {
          return Promise.reject(new SharedReadBackedUpError());
        }
        current = begin();
      }
      const run = current;
      return new Promise<T>((resolve, reject) => {
        const finish = () => signal.removeEventListener('abort', onAbort);
        const waiter: Waiter<T> = {
          resolve: (value) => {
            finish();
            resolve(value);
          },
          reject: (error) => {
            finish();
            reject(error);
          },
        };
        const onAbort = () => {
          run.waiters.delete(waiter);
          reject(abortError(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        run.waiters.add(waiter);
      });
    },
  };
}
