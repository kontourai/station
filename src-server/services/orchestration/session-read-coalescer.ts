/**
 * Same-key reads share one computation that started after each of them
 * arrived (#4992).
 *
 * Each key has at most one running computation and one waiting batch of
 * callers. A caller never joins a computation that is already running: it
 * might have taken its snapshot before the caller's own write, a peer's write
 * or a permission change. The caller joins the waiting batch instead. That
 * batch starts in a microtask, or when the running computation settles, so
 * callers started in the same synchronous turn (one `Promise.all`) share one
 * computation. However many callers arrive, a key runs at most one
 * computation at a time, and every result started after each caller arrived.
 *
 * Nothing is kept after a computation settles. A later caller starts or
 * joins a new one, so permissions, receipts, archive state and wake-ups that
 * change without a revision are read again.
 *
 * The earliest remaining caller of a batch receives the computed value.
 * Every other caller receives `share(value)`, taken before any caller
 * resumes, so no caller can see another caller's changes to its result.
 * Callers that should observe a failure must receive it inside the value:
 * a rejection reaches every remaining caller and carries nothing else.
 *
 * Cancellation is per caller. An aborted caller is rejected at once with its
 * own signal's reason and leaves the batch. A waiting batch whose callers have
 * all left never starts. A running computation whose callers have all left
 * receives an abort through its signal and still occupies its key until it
 * settles, so cancellation cannot exceed the bound.
 */

import {
  INTERNAL_SESSION_READ_SCOPE,
  type InternalSessionReadScope,
  isSessionReadAuthority,
  type SessionReadAuthority,
} from '@kontourai/station-contracts/tenancy';
import type { SessionReadModelReadOptions } from './session-read-model-purpose.js';

export interface CoalescedRead<T> {
  value: T;
  /**
   * The caller received `share(value)`. Exactly one remaining caller of a
   * batch receives the value itself (`joined: false`), so it alone can
   * report what the computation cost, even when the caller whose `compute`
   * ran has left.
   */
  joined: boolean;
}

interface Consumer<T> {
  resolve: (value: CoalescedRead<T>) => void;
  reject: (error: unknown) => void;
}

interface Batch<T> {
  readonly compute: (signal: AbortSignal) => Promise<T>;
  readonly consumers: Consumer<T>[];
  readonly controller: AbortController;
}

interface Lane<T> {
  running?: Batch<T>;
  waiting?: Batch<T>;
}

export class ArrivalCoalescer<T> {
  private readonly lanes = new Map<string, Lane<T>>();

  constructor(private readonly share: (value: T) => T) {}

  /**
   * Callers with the same `key` must be satisfied by the same result. The
   * `compute` of a batch's first caller is the one that runs, with a signal
   * that aborts only once every caller of the batch has left.
   */
  run(
    key: string,
    compute: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<CoalescedRead<T>> {
    signal?.throwIfAborted();
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = {};
      this.lanes.set(key, lane);
    }
    let batch = lane.waiting;
    if (!batch) {
      batch = { compute, consumers: [], controller: new AbortController() };
      lane.waiting = batch;
      if (!lane.running) {
        const scheduled = lane;
        queueMicrotask(() => this.promote(key, scheduled));
      }
    }
    const current = lane;
    const waiting = batch;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        const index = waiting.consumers.indexOf(consumer);
        if (index < 0) return;
        waiting.consumers.splice(index, 1);
        reject(signal?.reason);
        if (waiting.consumers.length) return;
        if (current.waiting === waiting) {
          current.waiting = undefined;
          if (!current.running && this.lanes.get(key) === current)
            this.lanes.delete(key);
        } else waiting.controller.abort(signal?.reason);
      };
      const consumer: Consumer<T> = {
        resolve: (value) => {
          signal?.removeEventListener('abort', cancel);
          resolve(value);
        },
        reject: (error) => {
          signal?.removeEventListener('abort', cancel);
          reject(error);
        },
      };
      waiting.consumers.push(consumer);
      signal?.addEventListener('abort', cancel, { once: true });
    });
  }

  /** Keys with a running computation or waiting callers. */
  activeKeys(): number {
    return this.lanes.size;
  }

  private promote(key: string, lane: Lane<T>) {
    const batch = lane.waiting;
    if (lane.running || !batch) return;
    lane.waiting = undefined;
    lane.running = batch;
    const settle = (deliver: () => void) => {
      lane.running = undefined;
      if (lane.waiting) this.promote(key, lane);
      else if (this.lanes.get(key) === lane) this.lanes.delete(key);
      deliver();
    };
    let pending: Promise<T>;
    try {
      pending = batch.compute(batch.controller.signal);
    } catch (error) {
      pending = Promise.reject(error);
    }
    pending.then(
      (value) =>
        settle(() => {
          const consumers = batch.consumers.splice(0);
          let shared: T[];
          try {
            shared = consumers.slice(1).map(() => this.share(value));
          } catch (error) {
            for (const consumer of consumers) consumer.reject(error);
            return;
          }
          consumers.forEach((consumer, index) =>
            consumer.resolve({
              value: index ? shared[index - 1]! : value,
              joined: index > 0,
            }),
          );
        }),
      (error: unknown) =>
        settle(() => {
          for (const consumer of batch.consumers.splice(0))
            consumer.reject(error);
        }),
    );
  }
}

/**
 * The coalescing key of a read model call, or `undefined` when it must run
 * alone. Two calls share a key only when the same live checks admit the same
 * Sessions: the same deployment mode, principal, tenant authority and home
 * possession (or the internal aggregate scope), the same `threadIds` as a set
 * and the same `newestLimit`. `purpose` is telemetry only. A `selectThreadIds`
 * callback cannot be compared, and an unbranded authority is never shared.
 */
export function sessionReadModelCoalescingKey(
  authority: SessionReadAuthority | InternalSessionReadScope,
  options: Pick<
    SessionReadModelReadOptions,
    'threadIds' | 'newestLimit' | 'selectThreadIds'
  >,
): string | undefined {
  if (options.selectThreadIds) return undefined;
  // JSON would write NaN and the infinities as null, the "no limit" key.
  if (
    options.newestLimit !== undefined &&
    !Number.isFinite(options.newestLimit)
  )
    return undefined;
  let reader: unknown[];
  if (authority === INTERNAL_SESSION_READ_SCOPE) reader = ['internal'];
  else if (isSessionReadAuthority(authority))
    reader = [
      authority.mode,
      authority.userId,
      authority.tenantExecutionContext?.tenantId ?? null,
      authority.tenantExecutionContext?.source ?? null,
      authority.localHomePossession === true,
    ];
  else return undefined;
  return JSON.stringify([
    reader,
    options.threadIds ? [...new Set(options.threadIds)].sort() : null,
    options.newestLimit ?? null,
  ]);
}
