import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { RECORDED_CHANGES_MIGRATION } from '../../../domain/migrations/035-recorded-changes.js';
import { EventStore } from '../../orchestration/event-store.js';
import { createSqliteRecordedChangesStore } from '../../orchestration/recorded-changes-store.js';
import type { ChangeAuthor } from '../task-change-author.js';
import {
  type AuthoredTaskGraph,
  TaskChangeAuthorMissingError,
  TaskGraphService,
} from '../task-graph-service.js';

const MAYA: ChangeAuthor = {
  kind: 'person',
  person: { id: 'human:tailscale-serve:maya@example.test', name: 'Maya' },
};

let home: string;
let db: DatabaseSync;
const open = (database = db) => {
  const store = createSqliteRecordedChangesStore(database);
  const graph = new TaskGraphService(home, {
    resolveProjectWorkspace: () => home,
    recordedChanges: { store, stationId: () => 'station-1' },
  });
  return { store, graph };
};
const file = () => join(home, 'task-graph.json');
const chainOf = (
  store: ReturnType<typeof open>['store'],
  task: { id: string; createdAt: string },
) => store.chain({ task });

// Before the hook below: hooks run last to first, and the database closes first.
const makeTempDir = trackTempDirs();
beforeEach(() => {
  home = makeTempDir('station-task-record-');
  db = new DatabaseSync(':memory:');
  db.exec(RECORDED_CHANGES_MIGRATION);
});

afterEach(() => {
  db.close();
});

describe('who changed a Task', () => {
  test('records a new repair reason even while the Task stays blocked', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Repair the build' });
    const repair = graph.by({ kind: 'automation', automation: 'rule:build' });
    const first = { ran: false, reason: 'docker', at: task.createdAt } as const;
    const next = { ...first, reason: 'space' } as const;
    for (const stop of [first, next]) {
      await expect(
        repair.blockTaskForRepairStop({
          taskId: task.id,
          createdAt: task.createdAt,
          stop,
        }),
      ).resolves.toBe(true);
    }
    const replaced = chainOf(store, task).at(-2)!;
    expect(replaced).toMatchObject({
      event: 'begun',
      what: ['repair_stop'],
      authorKind: 'automation',
    });
    expect(store.texts(replaced.id)).toEqual([
      {
        field: 'repair_stop',
        before: JSON.stringify(first),
        after: JSON.stringify(next),
      },
    ]);

    await graph.by(MAYA).updateTaskStatus(task.id, 'ready');
    expect(store.texts(chainOf(store, task).at(-2)!.id)).toContainEqual({
      field: 'repair_stop',
      before: JSON.stringify(next),
    });
  });

  test('records what changed, by whom, and keeps the sign-in out of it', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    await graph.by(MAYA).updateTaskTitle(task.id, 'Berths', task.createdAt);

    const chain = chainOf(store, task);
    expect(chain.map(({ event }) => event)).toEqual([
      'begun',
      'done',
      'begun',
      'done',
    ]);
    expect(chain[0]!.what).toContain('created');
    expect(chain[2]!.what).toEqual(['title']);
    expect(store.texts(chain[2]!.id)).toEqual([
      { field: 'title', before: 'Berth plan', after: 'Berths' },
    ]);
    // One number for one person, and it says nothing about the sign-in.
    expect(chain[2]!.person).toBe(chain[0]!.person);
    expect(JSON.stringify(chain)).not.toMatch(/maya|tailscale/i);
  });

  test('one save that links two things of a kind is saved, with both', async () => {
    const { store } = open();
    const task = { id: 'task-1', createdAt: '2026-12-25T08:00:00.000Z' };
    const [id] = store.begin('station-1', [
      {
        projectId: 'harbor',
        task,
        texts: [
          { field: 'link', after: 'first' },
          { field: 'link', after: 'second' },
        ],
        author: MAYA,
      },
    ]);
    expect(store.texts(id!).map(({ after }) => after)).toEqual([
      'first',
      'second',
    ]);
  });

  test('refuses a change that names no author, and saves nothing', async () => {
    const { store, graph } = open();
    await expect(
      graph.createTask({ projectId: 'harbor', title: 'Nobody' }),
    ).rejects.toBeInstanceOf(TaskChangeAuthorMissingError);
    expect(graph.listTasks()).toEqual([]);
    expect(store.chain({ projectId: 'harbor' })).toEqual([]);
  });

  test('when the record cannot be saved, the change does not happen', async () => {
    const { graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    db.exec(
      `CREATE TRIGGER full BEFORE INSERT ON recorded_changes BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
    );
    await expect(
      graph.by(MAYA).updateTaskTitle(task.id, 'Berths', task.createdAt),
    ).rejects.toThrow('disk full');
    expect(graph.readTask(task.id)?.title).toBe('Berth plan');
  });

  test('a save that fails is recorded as not done', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    const inner = graph as unknown as { store: { write(data: unknown): void } };
    const write = vi.spyOn(inner.store, 'write').mockImplementationOnce(() => {
      throw new Error('no space');
    });
    await expect(
      graph.by(MAYA).updateTaskTitle(task.id, 'Berths', task.createdAt),
    ).rejects.toThrow('no space');
    write.mockRestore();
    expect(chainOf(store, task).map(({ event }) => event)).toEqual([
      'begun',
      'done',
      'begun',
      'not_done',
    ]);
  });

  test('a start that ran out is put back by Station, not by the next person', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    const other = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Other' });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const start = graph.createTaskDispatchAdapters().graph;
      await expect(
        start.reserve(task.id, {
          author: MAYA,
          fullAccessGrant: null,
          ownerUserId: 'human:local:operator',
        }),
      ).resolves.toMatchObject({ kind: 'reserved' });
      vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
      await graph
        .by(MAYA)
        .updateTaskTitle(other.id, 'Renamed', other.createdAt);
    } finally {
      vi.useRealTimers();
    }

    // Maya's start, which moved it to In progress, stays hers.
    expect(chainOf(store, task).at(-4)).toMatchObject({
      what: ['status'],
      authorKind: 'person',
    });
    const put = chainOf(store, task).at(-2)!;
    expect(put).toMatchObject({
      event: 'begun',
      what: ['status'],
      authorKind: 'station',
      reason: 'expired_start',
    });
    expect(put.person).toBeUndefined();
    expect(chainOf(store, other).at(-2)).toMatchObject({
      what: ['title'],
      authorKind: 'person',
    });
  });

  test('Station bookkeeping that nobody sees leaves no entry', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    const before = chainOf(store, task).length;
    await graph.by(MAYA).updateTaskTitle(task.id, 'Berth plan', task.createdAt);
    expect(chainOf(store, task)).toHaveLength(before);
  });
});

describe('reading the history of a Task', () => {
  test('tells how long it was where, and who had it, without any text', async () => {
    const { store, graph } = open();
    const changes = graph.by(MAYA);
    const task = await changes.createTask({
      projectId: 'harbor',
      title: 'Berth plan',
      agentId: 'scout',
    });
    await changes.updateTaskStatus(task.id, 'ready');
    await changes.updateTaskTitle(task.id, 'Berths', task.createdAt);
    await changes.updateTaskStatus(task.id, 'in_progress');
    db.exec('DELETE FROM recorded_change_texts');
    expect(
      store
        .states(task)
        .map(({ statusBefore, statusAfter, heldByAgent }) => [
          statusBefore,
          statusAfter,
          heldByAgent,
        ]),
    ).toEqual([
      [undefined, task.status, 'scout'],
      [task.status, 'ready', 'scout'],
      ['ready', 'in_progress', 'scout'],
    ]);
  });

  test('names the agent asked in its chat, whom the Task itself does not name', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    await graph.by(MAYA).startTaskRoomWork(task.id, task.createdAt, 'scout');
    expect(graph.readTask(task.id)?.agentId).toBeUndefined();
    expect(store.states(task).at(-1)).toMatchObject({
      statusAfter: 'in_progress',
      heldByAgent: 'scout',
      authorKind: 'person',
    });
  });

  test('comes page by page, newest page first', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    for (const title of ['A', 'B', 'C'])
      await graph.by(MAYA).updateTaskTitle(task.id, title, task.createdAt);
    const all = chainOf(store, task);
    const last = store.chain({ task }, { limit: 3 });
    expect(last).toEqual(all.slice(-3));
    expect(store.chain({ task }, { limit: 3, before: last[0]!.seq })).toEqual(
      all.slice(-6, -3),
    );
  });
});

test('clearing a chat leaves the record of what its agent did', async () => {
  const events = new EventStore(join(home, 'events.sqlite'));
  try {
    const store = events.recordedChangesStore();
    const graph = new TaskGraphService(home, {
      resolveProjectWorkspace: () => home,
      recordedChanges: { store, stationId: () => 'station-1' },
    });
    const task = await graph
      .by({ kind: 'agent', agent: 'scout', sessionId: 'chat-1' })
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    events.appendEventIfAbsent({
      eventId: 'started',
      threadId: 'chat-1',
      provider: 'claude',
      method: 'session.started',
      createdAt: '2026-12-25T00:00:00.000Z',
      sessionId: 'chat-1',
    });
    expect(events.countEventsByThreads(['chat-1']).get('chat-1')).toBe(1);
    const before = store.chain({ task });
    events.deleteThread('chat-1');
    expect(events.countEventsByThreads(['chat-1']).get('chat-1') ?? 0).toBe(0);
    expect(store.chain({ task })).toEqual(before);
    expect(before[0]).toMatchObject({ agent: 'scout', sessionId: 'chat-1' });
  } finally {
    events.close();
  }
});

describe('a text that should not have been written', () => {
  test('goes for good, also where the next change replaced it or somebody copied it; the lines stay', async () => {
    db = new DatabaseSync(join(home, 'e.sqlite'));
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(RECORDED_CHANGES_MIGRATION);
    const { store, graph } = open();
    const task = await graph.by(MAYA).createTask({
      projectId: 'harbor',
      title: 'Berth plan',
      description: 'The gate code is 4711',
    });
    expect(readFileSync(join(home, 'e.sqlite-wal')).includes('4711')).toBe(
      true,
    );
    // Nothing in the product changes a description after the Task is made.
    const later = store.begin('station-1', [
      {
        projectId: 'harbor',
        task: { id: task.id, createdAt: task.createdAt },
        texts: [
          {
            field: 'description',
            before: 'The gate code is 4711',
            after: 'By length',
          },
        ],
        author: MAYA,
      },
    ]);
    store.finish(later);
    // Copied into another field, beside one that has nothing to do with it.
    const copied = store.begin('station-1', [
      {
        projectId: 'harbor',
        task: { id: task.id, createdAt: task.createdAt },
        texts: [
          {
            field: 'title',
            before: 'Berth plan',
            after: 'The gate code is 4711',
          },
          { field: 'priority', before: 'normal', after: 'high' },
        ],
        author: MAYA,
      },
    ]);
    store.finish(copied);
    const made = chainOf(store, task)[0]!.id;
    const TOM: ChangeAuthor = {
      kind: 'person',
      person: { id: 'human:deployment:tom', name: 'Tom' },
    };

    expect(store.removeTexts(made, task, TOM)).toBe(true);
    const everything = () =>
      JSON.stringify(db.prepare('SELECT * FROM recorded_change_texts').all());
    expect(everything()).not.toContain('4711');
    // Not left behind in the files either.
    for (const name of readdirSync(home).filter((n) => n.startsWith('e.')))
      expect(readFileSync(join(home, name)).includes('4711')).toBe(false);
    expect(store.texts(later[0]!)).toEqual([
      { field: 'description', removed: true },
    ]);
    expect(store.texts(copied[0]!)).toEqual([
      { field: 'title', removed: true },
      { field: 'priority', before: 'normal', after: 'high' },
    ]);
    const chain = chainOf(store, task);
    expect(chain.filter(({ event }) => event === 'begun')).toHaveLength(3);
    const removals = chain.filter(({ event }) => event === 'text_removed');
    expect(removals.map(({ id }) => id).sort()).toEqual(
      [made, later[0]!, copied[0]!].sort(),
    );
    // Tom took it away; Maya's change stays Maya's.
    expect(removals[0]!.person).not.toBe(chain[0]!.person);
    expect(store.names(made)).toEqual({ person: 'Maya' });
    expect(store.removeTexts(made, { ...task, id: 'another' }, TOM)).toBe(
      false,
    );
  });
});

describe('after a stop', () => {
  const cutOff = async (written: boolean) => {
    const first = open();
    const task = await first.graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    const store = first.store as {
      finish(ids: readonly string[]): void;
      abandon(ids: readonly string[]): void;
    };
    store.finish = () => {
      throw new Error('stopped');
    };
    store.abandon = () => undefined;
    if (!written) {
      const inner = first.graph as unknown as {
        store: { write(data: unknown): void };
      };
      inner.store.write = () => {
        throw new Error('stopped');
      };
    }
    await first.graph
      .by(MAYA)
      .updateTaskTitle(task.id, 'Berths', task.createdAt)
      .catch(() => undefined);
    const next = open();
    await next.graph.settleRecordedChanges();
    return { ...next, task };
  };

  test('a change that reached the Task is done', async () => {
    const { store, graph, task } = await cutOff(true);
    expect(graph.readTask(task.id)?.title).toBe('Berths');
    expect(chainOf(store, task).at(-1)).toMatchObject({ event: 'done' });
  });

  test('a change that never reached the Task did not happen', async () => {
    const { store, graph, task } = await cutOff(false);
    expect(graph.readTask(task.id)?.title).toBe('Berth plan');
    const chain = chainOf(store, task);
    expect(chain.at(-1)).toMatchObject({ event: 'not_done' });
    // A new entry, pointing to the old one. The old one stays as it was.
    expect(chain.at(-1)!.id).toBe(chain.at(-2)!.id);
    expect(chain.at(-2)!.event).toBe('begun');
  });
});

describe('a backup that came back', () => {
  test('an older Task file is "restored", once, and a done change stays done', async () => {
    const first = open();
    const task = await first.graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    const backup = readFileSync(file(), 'utf8');
    await first.graph
      .by(MAYA)
      .updateTaskTitle(task.id, 'Berths', task.createdAt);
    writeFileSync(file(), backup);

    const next = open();
    await next.graph.settleRecordedChanges();
    const chain = chainOf(next.store, task);
    expect(chain.at(-1)).toMatchObject({
      event: 'restored',
      stateOf: chain[0]!.id,
      authorKind: 'station',
    });
    expect(chain.some(({ event }) => event === 'not_done')).toBe(false);

    const again = open();
    await again.graph.settleRecordedChanges();
    expect(chainOf(again.store, task)).toHaveLength(chain.length);
  });

  test('an older record says that earlier changes are missing', async () => {
    const first = open();
    const task = await first.graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    db = new DatabaseSync(':memory:');
    db.exec(RECORDED_CHANGES_MIGRATION);

    const next = open();
    await next.graph.settleRecordedChanges();
    expect(chainOf(next.store, task)).toMatchObject([
      { event: 'gap', authorKind: 'station', reason: 'backup' },
    ]);
  });

  type Data = { tasks: { id: string }[] };
  /** No function deletes a Task yet. This is the save it will make. */
  const deleteTask = (graph: TaskGraphService, id: string) => {
    const inner = graph as unknown as {
      author: { run(author: ChangeAuthor, change: () => unknown): unknown };
      mutateStore(
        change: (data: Data) => { data: Data; result: null },
      ): Promise<null>;
    };
    return inner.author.run(MAYA, () =>
      inner.mutateStore((data) => ({
        data: { ...data, tasks: data.tasks.filter((task) => task.id !== id) },
        result: null,
      })),
    ) as Promise<null>;
  };

  test.each([
    ['', false],
    [', also when Station stops before it says so', true],
  ])('a deleted Task is no backup%s', async (_name, stops) => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    if (stops)
      (store as { finish(ids: readonly string[]): void }).finish = () => {
        throw new Error('stopped');
      };
    await deleteTask(graph, task.id);
    for (const next of [open(), open()]) {
      await next.graph.settleRecordedChanges();
      expect(chainOf(next.store, task).map(({ event }) => event)).toEqual([
        'begun',
        'done',
        'begun',
        'done',
      ]);
    }
    expect(chainOf(store, task)[2]!.what).toEqual(['deleted']);

    // Then nothing says any more what it was. Who deleted it stays.
    const other = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Another' });
    const others = chainOf(store, other);
    store.forget({ task });
    const left = chainOf(store, task);
    expect(left.map(({ event, what }) => [event, what])).toEqual([
      ['begun', ['deleted']],
      ['done', []],
    ]);
    expect(store.names(left[0]!.id)).toEqual({ person: 'Maya' });
    expect(
      JSON.stringify(db.prepare('SELECT * FROM recorded_change_texts').all()),
    ).not.toContain('Berth plan');
    // Only that one: everything else is as locked as before.
    expect(chainOf(store, other)).toEqual(others);
    expect(() => db.exec('DELETE FROM recorded_changes')).toThrow(
      'only ever added',
    );
    const again = open();
    await again.graph.settleRecordedChanges();
    expect(chainOf(again.store, task)).toEqual(left);
  });

  test('Tasks from before the record stay as they are: nothing is invented', async () => {
    const plain = new TaskGraphService(home, {
      resolveProjectWorkspace: () => home,
    });
    const task = await plain.createTask({
      projectId: 'harbor',
      title: 'From before',
    });
    const { store, graph } = open();
    await graph.settleRecordedChanges();
    expect(chainOf(store, task)).toEqual([]);
  });
});

describe('a Task that moves to another Station', () => {
  const move = (graph: TaskGraphService, taskId: string) =>
    graph.by(MAYA).transferRoom(
      {
        taskId,
        operation: 'a'.repeat(64),
        action: 'export',
        current: () => true,
      },
      async () => ({ kind: 'exported' }),
    );

  test('says who moved it, and once', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    await move(graph, task.id);
    await graph.settleRecordedChanges();
    const moves = chainOf(store, task).slice(2);
    expect(moves).toMatchObject([
      { event: 'done', what: ['moving_away'], authorKind: 'person' },
    ]);
  });

  test('after a stop it is recorded without a person, never as somebody', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    const add = vi.spyOn(store, 'add').mockImplementationOnce(() => {
      throw new Error('stopped');
    });
    await move(graph, task.id);
    add.mockRestore();
    const next = open();
    await next.graph.settleRecordedChanges();
    expect(chainOf(next.store, task).at(-1)).toMatchObject({
      what: ['moving_away'],
      authorKind: 'not_recorded',
    });
  });
});

describe('every write', () => {
  // One that changes a Task past `mutateStore` and `transferRoom` would leave
  // no entry, so there may be none.
  test('of the Task file goes through the record', () => {
    const source = readFileSync(
      new URL('../task-graph-service.ts', import.meta.url),
      'utf8',
    );
    expect(source.match(/this\.store\.write\(/g)).toHaveLength(2);
    expect(source).toMatch(/this\.saveRecorded\([\s\S]*?this\.store\.write\(/);
    expect(source).toMatch(/this\.recordMoves\(data, author\)/);
  });

  test('that people see can be read back from the entries alone', async () => {
    const { store, graph } = open();
    const changes = graph.by(MAYA);
    const parent = await changes.createTask({
      projectId: 'harbor',
      title: 'Season',
    });
    const task = await changes.createTask({
      projectId: 'harbor',
      title: 'Berth plan',
      description: 'By length',
      priority: 'high',
    });
    await changes.updateTaskStatus(task.id, 'ready');
    await changes.updateTaskStatus(task.id, 'in_progress');
    await changes.updateTaskTitle(task.id, 'Berths', task.createdAt);
    await changes.setCloseOnMerge(task.id, true);
    await changes.setPullRequestWatch(task.id, 'off');
    await changes.setCloseOnMerge(task.id, false);
    await changes.updateTaskStatus(task.id, 'review');

    const stands: Record<string, string | undefined> = {};
    for (const entry of chainOf(store, task))
      for (const { field, after } of store.texts(entry.id))
        stands[field] = after;
    const now = graph.readTask(task.id)!;
    expect(stands).toMatchObject({
      title: now.title,
      description: now.description,
      priority: now.priority,
      status: now.status,
      pull_request_watch: now.pullRequestWatch,
    });
    expect(stands.close_on_merge).toBeUndefined();
    expect(chainOf(store, parent)).toHaveLength(2);
  });

  test('is offered to the product only with an author', () => {
    const { graph } = open();
    // Compiled, not run: without `by` the product has no such function.
    const product: AuthoredTaskGraph = graph;
    // @ts-expect-error a change needs `by(author)`
    void product.updateTaskStatus;
    // @ts-expect-error a change needs `by(author)`
    void product.createTask;
    expect(product.by(MAYA).updateTaskStatus).toBeTypeOf('function');
  });
});

describe('a finished change from another store', () => {
  const invited = {
    id: 'invite-1',
    projectId: 'harbor',
    at: '2026-12-24T10:00:00.000Z',
    texts: [{ field: 'invited', after: 'editor' }],
    author: MAYA,
    aboutInvitation: 'invitation-9',
  };

  test('stands in the Project once, with the time of the change', () => {
    const { store } = open();
    expect(store.add('station-1', invited)).toBe('recorded');
    expect(store.add('station-1', invited)).toBe('already_there');
    expect(store.chain({ projectId: 'harbor' })).toMatchObject([
      {
        id: 'invite-1',
        event: 'done',
        at: invited.at,
        aboutInvitation: 'invitation-9',
        authorKind: 'person',
      },
    ]);
  });

  test('about a Task it does not look like a restored backup', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'Berth plan' });
    store.add('station-1', {
      ...invited,
      id: 'share-1',
      task: { id: task.id, createdAt: task.createdAt },
    });
    const next = open();
    await next.graph.settleRecordedChanges();
    expect(chainOf(next.store, task).map(({ event }) => event)).toEqual([
      'begun',
      'done',
      'done',
    ]);
  });
});

describe('the list of people', () => {
  const people = () =>
    db
      .prepare('SELECT principal_id, number, belongs_to FROM recorded_people')
      .all() as {
      principal_id: string;
      number: string;
      belongs_to: string | null;
    }[];
  const one = (id: string) =>
    people().find(({ principal_id }) => principal_id === id);
  const PHONE = 'human:device:phone';
  const LOGIN = 'human:tailscale-serve:maya@example.test';
  const as = (person: Extract<ChangeAuthor, { kind: 'person' }>['person']) => ({
    kind: 'person' as const,
    person,
  });

  test('taking something away for good changes nothing for other tables', () => {
    const { store } = open();
    const usual = () => db.prepare('PRAGMA secure_delete').get();
    const before = usual();
    store.forget({ person: LOGIN });
    expect(usual()).toEqual(before);
  });

  test('learns whose a device is, also later, and the entries stay', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(as({ id: PHONE }))
      .createTask({ projectId: 'harbor', title: 'A' });
    expect(one(PHONE)?.belongs_to).toBeNull();
    const before = chainOf(store, task);

    await graph
      .by(as({ id: PHONE, askedForBy: LOGIN }))
      .updateTaskTitle(task.id, 'B', task.createdAt);
    expect(one(PHONE)?.belongs_to).toBe(one(LOGIN)?.number);

    // Tied to somebody: that counts more than who once asked for it.
    const MAYAS = 'human:deployment:maya';
    await graph
      .by(as({ id: MAYAS, device: PHONE }))
      .updateTaskTitle(task.id, 'C', task.createdAt);
    expect(one(PHONE)?.belongs_to).toBe(one(MAYAS)?.number);
    expect(chainOf(store, task).slice(0, before.length)).toEqual(before);
  });

  test('forgets a name, or the person altogether; the entries stay', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(MAYA)
      .createTask({ projectId: 'harbor', title: 'A' });
    const before = chainOf(store, task);
    const number = before[0]!.person!;
    expect(store.names(before[0]!.id)).toEqual({ person: 'Maya' });

    store.forget({ person: LOGIN });
    expect(store.names(before[0]!.id)).toEqual({});
    expect(store.knows(number)).toBe(false);
    expect(store.person(LOGIN)).toBe(number);

    // Invited again, and at work: a member like any other.
    await graph
      .by(as({ id: LOGIN, name: 'Maya', device: PHONE }))
      .updateTaskTitle(task.id, 'Back', task.createdAt);
    expect(store.knows(number)).toBe(true);
    expect(store.names(before[0]!.id)).toEqual({});
    const after = chainOf(store, task);
    await graph
      .by(as({ id: PHONE }))
      .updateTaskTitle(task.id, 'From the phone', task.createdAt);
    expect(one(PHONE)).toBeDefined();

    store.forget({ person: LOGIN, number: true });
    expect(one(LOGIN)).toBeUndefined();
    // Nothing leads back to them through what they used.
    expect(people().some(({ belongs_to }) => belongs_to === number)).toBe(
      false,
    );
    expect(chainOf(store, task).slice(0, after.length)).toEqual(after);
    // The same sign-in would be somebody new.
    await graph.by(MAYA).updateTaskTitle(task.id, 'B', task.createdAt);
    expect(one(LOGIN)?.number).not.toBe(number);
  });
});

describe('the device a change came from', () => {
  const devices = () =>
    db
      .prepare(
        `SELECT c.event, d.device_id FROM recorded_change_devices d
           JOIN recorded_changes c ON c.seq = d.seq ORDER BY d.seq`,
      )
      .all()
      .map((row) => Object.values(row as object).join(' '));
  const LOGIN = 'human:tailscale-serve:maya@example.test';
  const on = (cameFrom?: string, id = LOGIN) => ({
    kind: 'person' as const,
    person: { id },
    ...(cameFrom ? { cameFrom } : {}),
  });

  test('stands beside the entry, once, and in nothing the store answers', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(on('phone-1'))
      .createTask({ projectId: 'harbor', title: 'A' });
    // At the computer itself: no device, and none is made up.
    await graph.by(on()).updateTaskTitle(task.id, 'B', task.createdAt);
    expect(devices()).toEqual(['begun phone-1']);
    const { rows } = store.history(task, { limit: 50 });
    // The same person twice, told apart only here.
    expect(new Set(rows.map(({ person }) => person)).size).toBe(1);
    const answers = [
      rows,
      store.chain({ task }),
      store.states(task),
      rows.map(({ id }) => [store.names(id), store.texts(id)]),
    ];
    expect(JSON.stringify(answers)).not.toContain('phone-1');
  });

  test('goes with the names of a person, also from their device before it was known as theirs', async () => {
    const { store, graph } = open();
    const PHONE = 'human:device:phone-1';
    const task = await graph
      .by(on('phone-1', PHONE))
      .createTask({ projectId: 'harbor', title: 'A' });
    await graph
      .by({
        ...on('phone-1'),
        person: { id: LOGIN, device: PHONE },
      })
      .updateTaskTitle(task.id, 'B', task.createdAt);
    await graph
      .by(on('desk-2', 'human:deployment:theo'))
      .updateTaskTitle(task.id, 'C', task.createdAt);
    const before = chainOf(store, task);

    store.forget({ person: LOGIN });

    expect(devices()).toEqual(['begun desk-2']);
    expect(chainOf(store, task)).toEqual(before);
  });

  test('goes with the record of the device, and with the Task', async () => {
    const { store, graph } = open();
    const make = (device: string) =>
      graph
        .by(on(device))
        .createTask({ projectId: 'harbor', title: `From ${device}` });
    await make('phone-1');
    const second = await make('desk-2');
    store.keepDevices(['desk-2', 'never-used']);
    expect(devices()).toEqual(['begun desk-2']);
    store.forget({ task: second });
    expect(devices()).toEqual([]);
  });

  test('an earlier Station had no such table: its entries stay, and have no device', async () => {
    const { store, graph } = open();
    db.exec('DROP TABLE recorded_change_devices');
    const task = await graph
      .by(on())
      .createTask({ projectId: 'harbor', title: 'A' });
    const before = chainOf(store, task);

    // The start after the update.
    db.exec(RECORDED_CHANGES_MIGRATION);
    store.keepDevices([]);

    expect(chainOf(store, task)).toEqual(before);
    expect(devices()).toEqual([]);
    await graph.by(on('phone-1')).updateTaskTitle(task.id, 'B', task.createdAt);
    expect(chainOf(store, task).slice(0, before.length)).toEqual(before);
    expect(devices()).toEqual(['begun phone-1']);
  });

  test('who takes a text away has a device of their own', async () => {
    const { store, graph } = open();
    const task = await graph
      .by(on('phone-1'))
      .createTask({ projectId: 'harbor', title: 'A secret' });
    const [change] = store.chain({ task });
    store.removeTexts(change!.id, task, on('desk-2'));
    expect(devices()).toEqual(['begun phone-1', 'text_removed desk-2']);
  });
});

test('an entry can neither be changed nor removed', async () => {
  const { graph } = open();
  await graph.by(MAYA).createTask({ projectId: 'harbor', title: 'Berth plan' });
  expect(() =>
    db.exec(`UPDATE recorded_changes SET person = 'somebody else'`),
  ).toThrow('only ever added');
  expect(() => db.exec('DELETE FROM recorded_changes')).toThrow(
    'only ever added',
  );
  // Replacing one is changing it by another name.
  expect(() =>
    db.exec(
      `INSERT OR REPLACE INTO recorded_changes
         SELECT seq, change_id, event, chain, station_id, project_id, task_id,
           task_created_at, at, recorded_at, what, state_of, status_before,
           status_after, held_by_agent, author_kind, 'somebody else', agent,
           session_id, turn_id, credential, owner, acting_for, automation,
           reason, about_person, about_invitation, approval
         FROM recorded_changes WHERE event = 'begun'`,
    ),
  ).toThrow('only ever added');
  // What stands beside it can go, when somebody leaves or a Task is deleted.
  db.exec('DELETE FROM recorded_change_names');
  db.exec('DELETE FROM recorded_change_texts');
});
