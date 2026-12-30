import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ChatsLeftInIndex } from '../chats-left-in-index.js';
import { EventStore } from '../event-store.js';

const makeTempDir = trackTempDirs();
const AT = '2026-12-24T10:00:00.000Z';
let path: string;
let store: EventStore;
let inUse: boolean;
let forgotten: string[][];
let running: ChatsLeftInIndex[];

beforeEach(() => {
  vi.useFakeTimers();
  path = join(makeTempDir('left-in-index-'), 'orchestration.sqlite');
  store = new EventStore(path);
  inUse = false;
  forgotten = [];
  running = [];
});
afterEach(() => {
  for (const one of running) one.stop();
  vi.useRealTimers();
  store.close();
});

const chat = (threadId: string) =>
  store.upsertSession({
    provider: 'claude',
    threadId,
    status: 'ready',
    createdAt: AT,
    updatedAt: AT,
  });
/** What the start of Station makes. */
const start = () => {
  const left = new ChatsLeftInIndex({
    store: store.chatsLeftInIndex,
    forget: async (ids) => {
      if (inUse) throw new Error('The index is in use.');
      forgotten.push([...ids].sort());
    },
    logger: { warn: vi.fn() },
  });
  running.push(left);
  store.observeCommits({ threadDeleted: () => left.soon() });
  left.soon();
  return left;
};

test('whatever deletes a chat, the index hears of it, once for several', async () => {
  start();
  chat('one');
  chat('two');
  chat('stays');
  store.deleteThread('one');
  await store.deleteThreadInBackground('two');
  // One that was never there leaves no trace.
  store.deleteThread('never-was');
  await vi.advanceTimersByTimeAsync(1);
  expect(forgotten.flat().sort()).toEqual(['one', 'two']);
  expect(store.chatsLeftInIndex.all()).toEqual([]);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(forgotten.flat()).toHaveLength(2);
});

test('an index in use is asked again, by itself and after a restart', async () => {
  start();
  inUse = true;
  chat('one');
  store.deleteThread('one');
  await vi.advanceTimersByTimeAsync(5_001);
  expect(store.chatsLeftInIndex.all()).toEqual(['one']);
  for (const one of running) one.stop();
  store.close();
  store = new EventStore(path);
  inUse = false;
  start();
  await vi.advanceTimersByTimeAsync(1);
  expect(forgotten).toEqual([['one']]);
  expect(store.chatsLeftInIndex.all()).toEqual([]);
});

test('asked directly, it says when it could not, and still goes on', async () => {
  const left = start();
  inUse = true;
  await expect(left.forget(['kept-as-file'])).rejects.toThrow('in use');
  inUse = false;
  await vi.advanceTimersByTimeAsync(5_001);
  expect(forgotten).toEqual([['kept-as-file']]);
});

test('many at once go in parts that one statement can name', async () => {
  const left = start();
  await left.forget(Array.from({ length: 450 }, (_, index) => `c${index}`));
  expect(forgotten.map((ids) => ids.length)).toEqual([200, 200, 50]);
});
