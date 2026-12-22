/**
 * #4992: the arrival-safe single-flight behind `listSessionReadModel`.
 * Contract tests with caller-controlled computations; the service-level
 * integration (real EventStore, real SQLite worker) is in
 * `session-read-model-coalescing.test.ts`.
 */
import {
  INTERNAL_SESSION_READ_SCOPE,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { describe, expect, test } from 'vitest';
import {
  ArrivalCoalescer,
  sessionReadModelCoalescingKey,
} from '../session-read-coalescer.js';

type Row = { id: string; tags: string[] };

/** A computation the test settles by hand, recording each start. */
function controlled() {
  const starts: Array<{
    signal: AbortSignal;
    resolve: (rows: Row[]) => void;
    reject: (error: unknown) => void;
  }> = [];
  const compute = (signal: AbortSignal) =>
    new Promise<Row[]>((resolve, reject) =>
      starts.push({ signal, resolve, reject }),
    );
  return { starts, compute };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const rows = (label: string): Row[] => [{ id: label, tags: ['a'] }];

describe('ArrivalCoalescer', () => {
  test('callers from one synchronous turn share one computation and each gets an isolated copy', async () => {
    const coalescer = new ArrivalCoalescer<Row[]>((value) =>
      structuredClone(value),
    );
    const { starts, compute } = controlled();
    const reads = Array.from({ length: 8 }, () => coalescer.run('k', compute));
    await flush();
    expect(starts).toHaveLength(1);
    starts[0]!.resolve(rows('first'));
    const results = await Promise.all(reads);
    expect(results.map((read) => read.joined)).toEqual([
      false,
      ...Array(7).fill(true),
    ]);
    for (const read of results) expect(read.value).toEqual(rows('first'));
    // No two callers hold the same array or row object.
    const arrays = new Set(results.map((read) => read.value));
    const objects = new Set(results.map((read) => read.value[0]));
    expect(arrays.size).toBe(8);
    expect(objects.size).toBe(8);
    results[0]!.value[0]!.tags.push('mutated');
    results[1]!.value.pop();
    for (const read of results.slice(2))
      expect(read.value).toEqual(rows('first'));
    // Nothing was kept: the next caller starts a new computation.
    const next = coalescer.run('k', compute);
    await flush();
    expect(starts).toHaveLength(2);
    starts[1]!.resolve(rows('next'));
    expect(await next).toEqual({ value: rows('next'), joined: false });
  });

  test('a caller arriving during a computation waits for one that starts after it, and N callers over M waves stay bounded', async () => {
    const coalescer = new ArrivalCoalescer<Row[]>((value) =>
      structuredClone(value),
    );
    const { starts, compute } = controlled();
    const first = coalescer.run('k', compute);
    await flush();
    expect(starts).toHaveLength(1);
    // Six waves of five callers arrive while the first computation runs.
    const late: Promise<{ value: Row[]; joined: boolean }>[] = [];
    for (let wave = 0; wave < 6; wave += 1) {
      for (let index = 0; index < 5; index += 1)
        late.push(coalescer.run('k', compute));
      await flush();
    }
    // None of them joined the running computation.
    expect(starts).toHaveLength(1);
    starts[0]!.resolve(rows('before-arrivals'));
    expect((await first).value).toEqual(rows('before-arrivals'));
    await flush();
    expect(starts).toHaveLength(2);
    starts[1]!.resolve(rows('after-arrivals'));
    const results = await Promise.all(late);
    // 31 callers, two computations, and every late caller saw the second.
    expect(starts).toHaveLength(2);
    for (const read of results)
      expect(read.value).toEqual(rows('after-arrivals'));
    expect(results.filter((read) => !read.joined)).toHaveLength(1);
  });

  test('one caller can cancel without affecting the computation or the others', async () => {
    const coalescer = new ArrivalCoalescer<Row[]>((value) =>
      structuredClone(value),
    );
    const { starts, compute } = controlled();
    const leaving = new AbortController();
    const reason = new Error('client went away');
    const kept = coalescer.run('k', compute);
    const cancelled = coalescer.run('k', compute, leaving.signal);
    const alsoKept = coalescer.run('k', compute);
    await flush();
    leaving.abort(reason);
    await expect(cancelled).rejects.toBe(reason);
    expect(starts[0]!.signal.aborted).toBe(false);
    starts[0]!.resolve(rows('shared'));
    expect((await kept).value).toEqual(rows('shared'));
    expect((await alsoKept).value).toEqual(rows('shared'));
  });

  test('when the owner cancels, the earliest remaining caller receives the value itself and reports it', async () => {
    const coalescer = new ArrivalCoalescer<Row[]>((value) =>
      structuredClone(value),
    );
    const { starts, compute } = controlled();
    const owner = new AbortController();
    const leaving = coalescer.run('k', compute, owner.signal);
    const joined = coalescer.run('k', compute);
    await flush();
    owner.abort(new Error('owner left'));
    await expect(leaving).rejects.toThrow('owner left');
    expect(starts[0]!.signal.aborted).toBe(false);
    starts[0]!.resolve(rows('shared'));
    expect(await joined).toEqual({ value: rows('shared'), joined: false });
  });

  test('when every caller cancels, the running computation is aborted and a waiting batch never starts', async () => {
    const coalescer = new ArrivalCoalescer<Row[]>((value) =>
      structuredClone(value),
    );
    const { starts, compute } = controlled();
    const running = new AbortController();
    const waiting = new AbortController();
    const first = coalescer.run('k', compute, running.signal);
    await flush();
    const second = coalescer.run('k', compute, waiting.signal);
    waiting.abort(new Error('waiting left'));
    await expect(second).rejects.toThrow('waiting left');
    running.abort(new Error('running left'));
    await expect(first).rejects.toThrow('running left');
    expect(starts[0]!.signal.aborted).toBe(true);
    expect(starts[0]!.signal.reason).toEqual(new Error('running left'));
    // The aborted computation still holds the key until it settles.
    const third = coalescer.run('k', compute);
    await flush();
    expect(starts).toHaveLength(1);
    starts[0]!.reject(starts[0]!.signal.reason);
    await flush();
    // The cancelled waiting batch never ran; the third caller's did.
    expect(starts).toHaveLength(2);
    starts[1]!.resolve(rows('third'));
    expect((await third).value).toEqual(rows('third'));
  });

  test('a caller already aborted is refused without starting anything', async () => {
    const coalescer = new ArrivalCoalescer<Row[]>((value) =>
      structuredClone(value),
    );
    const { starts, compute } = controlled();
    const signal = AbortSignal.abort(new Error('already gone'));
    expect(() => coalescer.run('k', compute, signal)).toThrow('already gone');
    await flush();
    expect(starts).toHaveLength(0);
  });

  test('a failure reaches every caller of the batch and is not reused', async () => {
    const coalescer = new ArrivalCoalescer<Row[]>((value) =>
      structuredClone(value),
    );
    const { starts, compute } = controlled();
    const reads = [coalescer.run('k', compute), coalescer.run('k', compute)];
    await flush();
    starts[0]!.reject(new Error('worker failed'));
    for (const read of reads)
      await expect(read).rejects.toThrow('worker failed');
    const retry = coalescer.run('k', compute);
    await flush();
    expect(starts).toHaveLength(2);
    starts[1]!.resolve(rows('retry'));
    expect((await retry).value).toEqual(rows('retry'));
  });

  test('different keys never share a computation', async () => {
    const coalescer = new ArrivalCoalescer<Row[]>((value) =>
      structuredClone(value),
    );
    const { starts, compute } = controlled();
    const a = coalescer.run('a', compute);
    const b = coalescer.run('b', compute);
    await flush();
    expect(starts).toHaveLength(2);
    starts[0]!.resolve(rows('a'));
    starts[1]!.resolve(rows('b'));
    expect((await a).value).toEqual(rows('a'));
    expect((await b).value).toEqual(rows('b'));
  });
});

describe('sessionReadModelCoalescingKey', () => {
  const owner = sessionReadAuthorityFromRequest('owner', undefined, undefined);

  test('ignores purpose and threadId order but separates principals and scopes', () => {
    const key = (
      authority: Parameters<typeof sessionReadModelCoalescingKey>[0],
      options: Parameters<typeof sessionReadModelCoalescingKey>[1] = {},
    ) => sessionReadModelCoalescingKey(authority, options);
    expect(key(owner, { threadIds: ['b', 'a', 'b'] })).toBe(
      key(sessionReadAuthorityFromRequest('owner', undefined, undefined), {
        threadIds: ['a', 'b'],
      }),
    );
    const distinct = [
      key(owner),
      key(sessionReadAuthorityFromRequest('other', undefined, undefined)),
      key(INTERNAL_SESSION_READ_SCOPE),
      key(owner, { threadIds: [] }),
      key(owner, { threadIds: ['a'] }),
      key(owner, { newestLimit: 2 }),
      key(owner, { newestLimit: 3 }),
    ];
    expect(new Set(distinct).size).toBe(distinct.length);
  });

  test('never shares a selection callback or an unbranded authority', () => {
    expect(
      sessionReadModelCoalescingKey(owner, { selectThreadIds: () => [] }),
    ).toBeUndefined();
    const forged = { mode: 'personal', userId: 'owner' } as never;
    expect(sessionReadModelCoalescingKey(forged, {})).toBeUndefined();
  });

  test('never shares a limit JSON cannot tell from no limit', () => {
    for (const newestLimit of [Number.NaN, Infinity, -Infinity])
      expect(
        sessionReadModelCoalescingKey(owner, { newestLimit }),
      ).toBeUndefined();
    expect(sessionReadModelCoalescingKey(owner, { newestLimit: 0 })).not.toBe(
      sessionReadModelCoalescingKey(owner, {}),
    );
  });
});
