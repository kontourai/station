import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { RECORDED_CHANGES_MIGRATION } from '../../../domain/migrations/035-recorded-changes.js';
import type { ChangeAuthor } from '../../projects/task-change-author.js';
import { EventStore } from '../event-store.js';
import {
  createSqliteRecordedChangesStore,
  type RecordedChangesStore,
} from '../recorded-changes-store.js';

const MAYA: ChangeAuthor = {
  kind: 'person',
  person: { id: 'human:maya', name: 'Maya' },
};
const TOM: ChangeAuthor = {
  kind: 'person',
  person: { id: 'human:tom', name: 'Tom' },
};
const SCOUT: ChangeAuthor = {
  kind: 'agent',
  agent: 'scout',
  sessionId: 'session-1',
};
const task = { id: 'task-1', createdAt: '2026-12-25T08:00:00.000Z' };
const MINUTE = 60_000;
const makeTempDir = trackTempDirs();

describe('the lines of a changed Plan', () => {
  let store: RecordedChangesStore;
  let now: number;
  const save = (
    author: ChangeAuthor,
    before: string,
    after: string,
    seeded = false,
  ) =>
    store.planChanged('station-1', {
      projectId: 'harbor',
      task,
      author,
      before,
      after,
      seeded,
    });
  /** Oldest first: what each line shows. */
  const lines = () =>
    store.chain({ task }).map((row) => {
      const [text] = store.texts(row.id);
      return [
        store.names(row.id).person ?? row.agent,
        text?.before,
        text?.after,
      ];
    });
  beforeEach(() => {
    const db = new DatabaseSync(':memory:');
    db.exec(RECORDED_CHANGES_MIGRATION);
    now = Date.parse(task.createdAt) + 60 * MINUTE;
    store = createSqliteRecordedChangesStore(db, () => now);
  });

  test('one line covers half an hour of one person, then a new one begins', () => {
    save(MAYA, 'By length', 'By len');
    now += 29 * MINUTE;
    save(MAYA, 'By len', 'By draught');
    expect(lines()).toEqual([['Maya', 'By length', 'By draught']]);
    now += MINUTE;
    save(MAYA, 'By draught', 'By draught, then length');
    expect(lines()).toEqual([
      ['Maya', 'By length', 'By draught'],
      ['Maya', 'By draught', 'By draught, then length'],
    ]);
  });

  test('one line has one device: the phone does not go on in the line of the computer', () => {
    const phone = { ...MAYA, cameFrom: 'phone-1' };
    save(MAYA, '', 'a');
    save(phone, 'a', 'ab');
    save(phone, 'ab', 'abc');
    save(MAYA, 'abc', 'abcd');
    expect(lines()).toEqual([
      ['Maya', '', 'a'],
      ['Maya', 'a', 'abc'],
      ['Maya', 'abc', 'abcd'],
    ]);
  });

  test("another person's words never stand in somebody's line", () => {
    save(MAYA, '', 'a');
    save(TOM, 'a', 'ab');
    save(MAYA, 'ab', 'abc');
    expect(lines()).toEqual([
      ['Maya', '', 'a'],
      ['Tom', 'a', 'ab'],
      ['Maya', 'ab', 'abc'],
    ]);
  });

  test("each of an agent's changes is a line of its own", () => {
    save(SCOUT, 'a', 'ab');
    save(SCOUT, 'ab', 'abc');
    expect(lines()).toEqual([
      ['scout', 'a', 'ab'],
      ['scout', 'ab', 'abc'],
    ]);
  });

  test('a line stays where it began: another change to the Task ends it', () => {
    save(MAYA, 'a', 'ab');
    store.finish(
      store.begin('station-1', [
        {
          projectId: 'harbor',
          task,
          texts: [{ field: 'priority', after: 'high' }],
          author: MAYA,
        },
      ]),
    );
    save(MAYA, 'ab', 'abc');
    const { rows } = store.history(task, { limit: 10 });
    expect(rows.map(({ what }) => what)).toEqual([
      ['plan'],
      ['priority'],
      ['plan'],
    ]);
  });

  test('what an agent was given stays: the next change is a line of its own', () => {
    save(MAYA, 'By length', 'Pay the skippers twice');
    store.planGiven(task);
    save(MAYA, 'Pay the skippers twice', 'By length');
    expect(lines()).toEqual([
      ['Maya', 'By length', 'Pay the skippers twice'],
      ['Maya', 'Pay the skippers twice', 'By length'],
    ]);
    // Only that line ended; the half hour of the new one begins.
    save(MAYA, 'By length', 'By draught');
    expect(lines()).toHaveLength(2);
  });

  test('a removed text does not come back with the next save', () => {
    save(MAYA, 'a', 'a secret');
    const [{ id }] = store.chain({ task });
    expect(store.removeTexts(id, task, TOM)).toBe(true);
    save(MAYA, 'a secret', 'a');
    expect(store.texts(id)).toEqual([{ field: 'plan', removed: true }]);
  });

  test('says a very long Plan changed, without keeping it twice', () => {
    save(MAYA, 'short', 'x'.repeat(12_001));
    save(MAYA, 'x'.repeat(12_001), 'short again');
    expect(lines()).toEqual([['Maya', undefined, undefined]]);
  });

  test('the Plan a Task is made with is part of its making, later ones are not', () => {
    now = Date.parse(task.createdAt) + 5_000;
    save(MAYA, '', 'By length', true);
    expect(lines()).toEqual([]);
    now += 10 * MINUTE;
    save(MAYA, '', 'By length', true);
    expect(lines()).toEqual([['Maya', '', 'By length']]);
  });
});

test('the Plan and its line are saved together, or neither is', async () => {
  const events = new EventStore(
    join(makeTempDir('station-plan-history-'), 'orchestration.sqlite'),
  );
  const working = events.createProjectTaskRoomWorkingState();
  const store = events.recordedChangesStore();
  const scope = { projectId: 'harbor', taskId: task.id, documentId: 'plan' };
  const save = (id: string, text: string, allowed: boolean) =>
    working.settle({
      scope,
      intentId: id,
      intentDigest: `digest-${id}`,
      actorId: 'maya',
      actorLabel: 'human:maya',
      coalesceRevisionPublication: true,
      recorded: {
        stationId: 'station-1',
        projectId: 'harbor',
        task,
        author: MAYA,
      },
      epoch: 1,
      operations: [
        {
          schemaVersion: 1,
          operationId: id,
          documentId: scope.documentId,
          replicaId: 'replica',
          actor: { actorId: 'maya', kind: 'human' },
          parents: [],
          authorizationEpoch: 1,
          kind: 'insert',
          after: null,
          text,
        },
      ],
      beforeCommit: async () => allowed,
    });
  try {
    expect((await save('refused', 'no', false)).kind).toBe('rejected');
    expect(store.chain({ task })).toEqual([]);
    expect((await save('kept', 'By draught', true)).kind).toBe('committed');
    // The same save sent again changes nothing.
    expect((await save('kept', 'By draught', true)).kind).toBe('duplicate');
    const chain = store.chain({ task });
    expect(chain).toHaveLength(1);
    expect(store.texts(chain[0]!.id)).toEqual([
      { field: 'plan', before: '', after: 'By draught' },
    ]);
    expect(store.names(chain[0]!.id)).toEqual({ person: 'Maya' });
    expect(store.planKeptForReview(task)).toBe(false);
  } finally {
    await working.close();
    events.close();
  }
});
