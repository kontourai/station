import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, type Mock, test, vi } from 'vitest';
import { ConversationDeletionRefusedError } from '../conversation-deletion.js';
import {
  type CopiedChat,
  CopiedChatsDeletion,
  CopiedChatsDeletionStore,
} from '../copied-chats-deletion.js';

const PROJECT = 'acme-web';
let db: DatabaseSync;
let chats: Map<string, CopiedChat>;
let copying: boolean;
let neededByTask: Set<string>;
let removed: string[];
/** How many were gone each time the monitoring log was cleared. */
let cleared: number[];
let clearLog: () => Promise<void>;
let remove: (threadId: string) => Promise<'deleted' | 'finishing'>;
let flows: CopiedChatsDeletion[];
let refusal: Mock<
  (
    ids: readonly string[],
  ) => Promise<ConversationDeletionRefusedError | undefined>
>;

const refused = (code: 'chat_leads_task' | 'chat_busy') =>
  new ConversationDeletionRefusedError(code, code);

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'performance'],
  });
  db = new DatabaseSync(':memory:');
  chats = new Map(
    ['one', 'two', 'three', 'continued', 'split', 'shared'].map((threadId) => [
      threadId,
      {
        threadId,
        continued: threadId === 'continued',
        needed: threadId === 'split',
        shared: threadId === 'shared',
      },
    ]),
  );
  copying = false;
  neededByTask = new Set();
  removed = [];
  cleared = [];
  clearLog = async () => {
    cleared.push(removed.length);
  };
  flows = [];
  remove = async (threadId) => {
    removed.push(threadId);
    chats.delete(threadId);
    return 'deleted';
  };
  refusal = vi.fn(async (ids: readonly string[]) =>
    ids.some((id) => neededByTask.has(id))
      ? refused('chat_leads_task')
      : undefined,
  );
});
afterEach(() => {
  for (const one of flows) one.stop();
  vi.useRealTimers();
  db.close();
});

/** A new one is what a restart of Station makes. */
const flow = () => {
  const made = new CopiedChatsDeletion({
    store: new CopiedChatsDeletionStore(db),
    copies: (scope, threadId) =>
      scope === PROJECT
        ? [...chats.values()].filter(
            (chat) => !threadId || chat.threadId === threadId,
          )
        : [],
    copying: () => copying,
    refusal: (ids) => refusal(ids),
    remove: (threadId) => remove(threadId),
    clearMonitoringLog: () => clearLog(),
    logger: { warn: vi.fn() },
  });
  flows.push(made);
  return made;
};
const later = (ms = 1_000) => vi.advanceTimersByTimeAsync(ms);

test('says how many go, and how many stay and why', async () => {
  neededByTask.add('two');
  expect(await flow().read(PROJECT)).toEqual({
    deletable: 2,
    continued: 1,
    needed: 2,
    shared: 1,
  });
  expect(await flow().read(undefined)).toEqual({
    deletable: 0,
    continued: 0,
    needed: 0,
    shared: 0,
  });
});

test('asks once for all when nothing needs them', async () => {
  await flow().read(PROJECT);
  expect(refusal).toHaveBeenCalledTimes(1);
});

test('deletes them one after the other and leaves the others', async () => {
  const one = flow();
  expect(await one.start(PROJECT)).toMatchObject({
    deletion: { state: 'running', total: 3 },
  });
  await later();
  expect(removed).toEqual(['one', 'two', 'three']);
  expect(cleared).toEqual([3]);
  expect(await one.read(PROJECT)).toEqual({
    deletable: 0,
    continued: 1,
    needed: 1,
    shared: 1,
    deletion: { state: 'done', total: 3, deleted: 3, waiting: 0 },
  });
});

test('is not done before the monitoring log is, and tries that again by itself', async () => {
  const clear = clearLog;
  clearLog = async () => {
    throw new Error('The disk is full.');
  };
  const one = flow();
  await one.start(PROJECT);
  await later();
  expect((await one.read(PROJECT)).deletion).toMatchObject({
    state: 'running',
    deleted: 3,
  });
  clearLog = clear;
  await later(5_000);
  expect(cleared).toEqual([3]);
  expect((await one.read(PROJECT)).deletion).toMatchObject({ state: 'done' });
});

test('refused while copying is on, with nothing begun', async () => {
  copying = true;
  await expect(flow().start(PROJECT)).rejects.toMatchObject({
    code: 'copying_is_on',
  });
  await later();
  expect(removed).toEqual([]);
  expect((await flow().read(PROJECT)).deletion).toBeUndefined();
});

test('two requests at once begin one deletion', async () => {
  const one = flow();
  await Promise.all([one.start(PROJECT), one.start(PROJECT)]);
  await later();
  expect(removed).toEqual(['one', 'two', 'three']);
});

test('goes on after a restart with what is left', async () => {
  const first = flow();
  let release = () => {};
  const usual = remove;
  remove = async (threadId) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return usual(threadId);
  };
  await first.start(PROJECT);
  await later(0);
  first.stop();
  release();
  await later();
  expect(removed).toEqual(['one']);
  remove = usual;
  const second = flow();
  expect((await second.read(PROJECT)).deletion).toMatchObject({
    state: 'running',
    total: 3,
    deleted: 1,
  });
  second.resume();
  await later();
  expect(removed).toEqual(['one', 'two', 'three']);
  expect((await second.read(PROJECT)).deletion).toMatchObject({
    state: 'done',
    deleted: 3,
  });
});

test('copying turned on again: the one that has begun is finished, the rest is dropped', async () => {
  const one = flow();
  const usual = remove;
  remove = async (threadId) => {
    copying = true;
    return usual(threadId);
  };
  await one.start(PROJECT);
  await later();
  expect(removed).toEqual(['one']);
  // The one that went is done completely, or it could not be copied again.
  expect(cleared).toEqual([1]);
  const stopped = { state: 'stopped', total: 3, deleted: 1, waiting: 0 };
  expect((await one.read(PROJECT)).deletion).toEqual(stopped);
  // Also not when it is turned off again, or Station starts again.
  copying = false;
  flow().resume();
  await later(3_600_000);
  expect(removed).toEqual(['one']);
});

test('one that cannot go right now is tried again by itself, and one read says so', async () => {
  const one = flow();
  const usual = remove;
  let busy = true;
  remove = async (threadId) => {
    if (threadId === 'two' && busy) throw refused('chat_busy');
    return usual(threadId);
  };
  await one.start(PROJECT);
  await later();
  expect((await one.read(PROJECT)).deletion).toEqual({
    state: 'running',
    total: 3,
    deleted: 2,
    waiting: 1,
  });
  busy = false;
  await later(5_000);
  await later();
  expect((await one.read(PROJECT)).deletion).toEqual({
    state: 'done',
    total: 3,
    deleted: 3,
    waiting: 0,
  });
});

test('turned on again while the last ones wait: a read ends it at once', async () => {
  const one = flow();
  remove = async () => {
    throw refused('chat_busy');
  };
  await one.start(PROJECT);
  await later();
  copying = true;
  expect((await one.read(PROJECT)).deletion).toMatchObject({
    state: 'stopped',
    deleted: 0,
  });
});

test('one that is continued or led by a Task meanwhile stays, and is not counted', async () => {
  const one = flow();
  const usual = remove;
  remove = async (threadId) => {
    if (threadId === 'one')
      chats.set('two', {
        threadId: 'two',
        continued: true,
        needed: false,
        shared: false,
      });
    if (threadId === 'three') throw refused('chat_leads_task');
    return usual(threadId);
  };
  await one.start(PROJECT);
  await later();
  expect(removed).toEqual(['one']);
  expect((await one.read(PROJECT)).deletion).toEqual({
    state: 'done',
    total: 1,
    deleted: 1,
    waiting: 0,
  });
});

test('goes with its Project, and leaves nothing for a new one with the same slug', async () => {
  const one = flow();
  const usual = remove;
  let deleted!: () => void;
  // The Project is deleted while the first chat goes.
  remove = async (threadId) => {
    await new Promise<void>((resolve) => {
      deleted = resolve;
    });
    return usual(threadId);
  };
  await one.start(PROJECT);
  await vi.waitFor(() => expect(deleted).toBeDefined());
  one.forgetProject(PROJECT, new Date().toISOString());
  deleted();
  await later();
  // The one that had begun is finished; the others stay, like all its chats.
  expect(removed).toEqual(['one']);
  expect(cleared).toEqual([1]);
  expect((await one.read(PROJECT)).deletion).toBeUndefined();
  for (const table of ['copied_chat_deletions', 'copied_chat_deletion_items'])
    expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);

  // A clean-up that comes later does not touch the new Project's.
  remove = usual;
  const before = new Date(Date.now() - 60_000).toISOString();
  await one.start(PROJECT);
  one.forgetProject(PROJECT, before);
  await later();
  expect((await one.read(PROJECT)).deletion).toMatchObject({ state: 'done' });
});
