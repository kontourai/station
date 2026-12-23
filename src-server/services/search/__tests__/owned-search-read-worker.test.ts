/**
 * station#1707 — WHAT "READY" MEANS, AND WHEN THE READ BUDGET STARTS.
 *
 * Both properties belong to the owner module, so both are asserted against a
 * REAL `worker_threads` worker rather than a stub: a fake that resolves
 * readiness on request cannot tell you which event the owner subscribed to,
 * and that is the whole question here.
 *
 * The fixture holds its readiness sentinel — and its message handler — back
 * from its own start. Node emits `'online'` when the thread begins executing
 * JS, before a real entry module is transformed, evaluated and its database
 * opened; measured on a dev host at load ~20, `online` at 16-20ms against the
 * entry module's first signal at 56-78ms. An owner settling readiness on
 * `'online'` returns almost immediately and hands its caller a worker that
 * cannot yet answer, putting the rest of the boot back inside whatever budget
 * the caller then starts.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  closeSearchReader,
  createOwnedSearchReadWorker,
} from '../owned-search-read-worker.js';

const FIXTURE = new URL(
  './fixtures/readiness-worker.fixture.mjs',
  import.meta.url,
);

const directories: string[] = [];
const closers: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/**
 * The owner passes `owner.path` to the worker as `workerData.databasePath`,
 * which is the only channel into a fixture whose source it also chooses — so
 * the fixture's timings live in a JSON file at that path. Every case gets its
 * own, rather than sharing one mutable file.
 */
function readinessWorker(input: {
  readyDelayMs?: number;
  mode?: 'delayed' | 'throw' | 'never';
  deadlineMs?: number;
}) {
  const home = mkdtempSync(join(tmpdir(), 'station-readiness-worker-'));
  directories.push(home);
  const inputs = join(home, 'readiness-inputs.json');
  writeFileSync(
    inputs,
    JSON.stringify({
      mode: input.mode ?? 'delayed',
      readyDelayMs: input.readyDelayMs ?? 0,
    }),
  );
  const worker = createOwnedSearchReadWorker(
    { kind: 'transcript', path: inputs },
    {
      workerSourceUrl: FIXTURE,
      ...(input.deadlineMs === undefined
        ? {}
        : { deadlineMs: input.deadlineMs }),
    },
  );
  closers.push(() => worker.close());
  return worker;
}

describe('owned search read worker readiness (station#1707)', () => {
  test('readiness waits for the worker’s own sentinel, not the thread coming online', async () => {
    const readyDelayMs = 400;
    const worker = readinessWorker({ readyDelayMs });

    const started = performance.now();
    await worker.whenReady();
    const waited = performance.now() - started;

    // `online` fires within a few milliseconds of the spawn on any host, so
    // requiring most of the fixture's own delay is what separates "waited for
    // the sentinel" from "waited for the thread to exist". The margin is
    // deliberately generous: this asserts WHICH event was awaited, not how
    // fast the host is.
    expect(waited).toBeGreaterThan(readyDelayMs * 0.5);
  });

  test('a ready worker gets a fresh read deadline after being idle', async () => {
    const deadlineMs = 300;
    const worker = readinessWorker({ deadlineMs });
    // The worker still posts its own readiness and reply. Advance only the
    // owner's clock so thread scheduling cannot consume the test's read budget.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      await worker.whenReady();
      vi.advanceTimersByTime(deadlineMs + 1);
      const result = await worker.execute(
        (id) => JSON.stringify({ id, type: 'session-owner', threadId: 't' }),
        (value) => value as { state: string },
      );

      expect(result).toEqual({ state: 'available' });
    } finally {
      vi.useRealTimers();
    }
  });

  test('an entry module that fails to load settles readiness at once, not at the bound', async () => {
    // NOT a discriminating case for the sentinel-vs-'online' choice: it
    // passes either way, because Node emits 'online' for this worker too —
    // the thread did start executing JS before the module threw. What it
    // pins is the pre-existing error/exit settle, which worker-posted
    // readiness makes load-bearing: every broken entry module now reaches
    // this path, and it must not cost a caller the full bound.
    const deadlineMs = 3_000;
    const worker = readinessWorker({ mode: 'throw', deadlineMs });

    const started = performance.now();
    await worker.whenReady();
    const waited = performance.now() - started;

    expect(waited).toBeLessThan(deadlineMs / 2);
  });

  test('a worker that never announces readiness is bounded by the deadline', async () => {
    const deadlineMs = 300;
    const worker = readinessWorker({ mode: 'never', deadlineMs });

    const started = performance.now();
    await worker.whenReady();
    const waited = performance.now() - started;

    // The bound is what ends this wait — nothing else can — so it is both
    // floor and ceiling here. Without it a caller would wait forever.
    expect(waited).toBeGreaterThanOrEqual(deadlineMs * 0.8);
    expect(waited).toBeLessThan(deadlineMs * 6);
  });
});

/**
 * #2460: a read that produces no result reports WHICH lifecycle branch
 * produced it, so a fast refusal is distinguishable from a deadline in the
 * owner's log. Driven against real threads, not a stubbed lifecycle.
 */
describe('owned search read worker names why a read produced nothing (#2460)', () => {
  const read = (worker: ReturnType<typeof readinessWorker>) => {
    const reported: unknown[] = [];
    const result = worker.execute(
      (id) => JSON.stringify({ id, type: 'session-owner', threadId: 't' }),
      (value) => value as { state: string },
      undefined,
      (refusal) => reported.push(refusal),
    );
    return { result, reported };
  };

  test('a worker that throws reports worker-error with its class, not its message', async () => {
    const worker = readinessWorker({ mode: 'throw' });
    const { result, reported } = read(worker);

    expect(await result).toBeNull();
    expect(reported).toEqual([{ kind: 'worker-error', name: 'Error' }]);
  });

  test('a worker that never answers reports the deadline', async () => {
    const worker = readinessWorker({ mode: 'never', deadlineMs: 200 });
    const { result, reported } = read(worker);

    expect(await result).toBeNull();
    expect(reported).toEqual([{ kind: 'deadline' }]);
  });

  test('a closed owner reports closed without starting a thread', async () => {
    const worker = readinessWorker({});
    await worker.close();
    const { result, reported } = read(worker);

    expect(await result).toBeNull();
    expect(reported).toEqual([{ kind: 'closed' }]);
  });
});

describe('closing a reader at shutdown', () => {
  const makeTempDir = trackTempDirs();

  async function readerEndingWith(
    terminate: (worker: Worker) => Promise<number>,
  ) {
    const inputs = join(
      makeTempDir('station-reader-closing-'),
      'readiness-inputs.json',
    );
    writeFileSync(inputs, JSON.stringify({ mode: 'delayed', readyDelayMs: 0 }));
    const reader = createOwnedSearchReadWorker(
      { kind: 'transcript', path: inputs },
      { workerSourceUrl: FIXTURE, terminate },
    );
    await reader.whenReady();
    return reader;
  }

  test('a thread that takes longer than one answer to end is closed, not a failure', async () => {
    const reader = await readerEndingWith(async (worker) => {
      await new Promise((resolve) => setTimeout(resolve, 350));
      return worker.terminate();
    });
    expect(await reader.close()).toEqual({ state: 'winding-down' });
    expect(await closeSearchReader(reader)).toEqual({ state: 'closed' });
  });

  test('an ending that failed once is tried again', async () => {
    let tries = 0;
    const reader = await readerEndingWith((worker) => {
      tries += 1;
      return tries === 1
        ? Promise.reject(new Error('busy'))
        : worker.terminate();
    });
    expect(await closeSearchReader(reader)).toEqual({ state: 'closed' });
    expect(tries).toBe(2);
  });

  test('a thread that never ends is still reported, within the time allowed', async () => {
    let end = () => {};
    const reader = await readerEndingWith(
      (worker) =>
        new Promise((resolve) => {
          end = () => resolve(worker.terminate());
        }),
    );
    closers.push(() => {
      end();
      return closeSearchReader(reader);
    });
    const started = performance.now();
    expect(await closeSearchReader(reader, 300)).toEqual({
      state: 'winding-down',
    });
    expect(performance.now() - started).toBeGreaterThanOrEqual(299);
  });
});
