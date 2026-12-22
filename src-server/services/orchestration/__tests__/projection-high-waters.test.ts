/**
 * #4992: a listing validates every selected thread's latest
 * `global_sequence` on the serving connection. It reads them in one
 * statement (a correlated index seek per thread) instead of a statement
 * round trip per thread, with the same per-thread answers.
 *
 * Real file-backed EventStore and SQLite worker.
 */
import { join } from 'node:path';
import { StatementSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';

const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
});

function append(store: EventStore, threadId: string, eventId: string) {
  store.appendEvent({
    eventId,
    provider: 'codex',
    threadId,
    turnId: eventId,
    createdAt: '2026-12-10T00:00:00Z',
    method: 'turn.started',
    prompt: 'hello',
  } as never);
}

test('a warm listing validates every thread in one statement and still finds exactly the thread that moved', async () => {
  const store = new EventStore(
    join(makeTempDir('projection-high-waters-'), 'orchestration.sqlite'),
  );
  stores.push(store);
  const ids = Array.from({ length: 60 }, (_, index) => `thread-${index}`);
  for (const id of ids) append(store, id, `${id}:first`);
  // A selected thread with no events has no mark and is never cached.
  const selected = [...ids, 'thread-without-events'];

  const cold = store.listingProjections(selected);
  const first = store.listingProjections(
    selected,
    await cold.waitForProjection,
  );
  expect(first.waitForProjection).toBeUndefined();

  // Observe every statement execution in this isolate during the one
  // synchronous warm listing. The spies pass through; afterEach restores
  // them, and the assertions below read only calls made by that listing.
  const all = vi.spyOn(StatementSync.prototype, 'all');
  const get = vi.spyOn(StatementSync.prototype, 'get');
  const run = vi.spyOn(StatementSync.prototype, 'run');
  const iterate = vi.spyOn(StatementSync.prototype, 'iterate');
  const warm = store.listingProjections(selected);
  expect(warm.waitForProjection).toBeUndefined();
  expect(warm.projection).toEqual({ refreshed: 1, reused: 60 });
  // Exactly one execution: the high-water read for every selected thread.
  expect(get).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(iterate).not.toHaveBeenCalled();
  expect(all).toHaveBeenCalledTimes(1);
  expect(all.mock.calls[0]).toEqual([JSON.stringify(selected)]);
  const statement = all.mock.contexts[0] as StatementSync;
  expect(statement.sourceSQL).toMatch(/MAX\(global_sequence\)/);
  expect(statement.sourceSQL).toMatch(/FROM json_each\(\?\)/);

  append(store, 'thread-7', 'thread-7:second');
  const moved = store.listingProjections(selected);
  // Only the thread that moved needs another projection read.
  expect(moved.waitForProjection).toBeDefined();
  const settled = store.listingProjections(
    selected,
    await moved.waitForProjection,
  );
  expect(settled.counts?.get('thread-7')).toBe(2);
  expect(settled.counts?.get('thread-8')).toBe(1);
  expect(settled.counts?.has('thread-without-events')).toBe(false);
  expect(store.listingProjections(selected).projection).toEqual({
    refreshed: 1,
    reused: 60,
  });
});
