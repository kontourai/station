/**
 * #5868: the milestone feed's read, against a real `EventStore` on a real
 * SQLite file. Every event is written through `EventStore.appendEvent`, the
 * writer the runtime uses. What is faked is only what lives outside the
 * store: who owns a Session, which Project it is in, and whether the reader
 * may read a conversation.
 */
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import {
  MILESTONE_EXAMINE_MAX,
  type MilestoneFeedReads,
  readMilestonePage,
} from '../milestone-feed.js';

const makeTempDir = trackTempDirs();
const OPERATOR = 'human:local:operator';
const OTHER = 'human:deployment:someone-else';

const stores: EventStore[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0))
    await expect
      .poll(() => store.close().kind, { timeout: 15_000 })
      .toBe('closed');
});

function world(options: { examineMax?: number; dir?: string } = {}) {
  const store = new EventStore(
    join(options.dir ?? makeTempDir('milestone-feed-'), 'orchestration.sqlite'),
  );
  stores.push(store);
  let tick = 0;
  const at = () => new Date(Date.UTC(2027, 0, 15, 8, 0, tick++)).toISOString();
  const owners: Record<string, string | undefined> = {};
  const projects: Record<string, string | undefined> = {};
  const closed = new Set<string>();

  const session = (
    threadId: string,
    owner: string | undefined,
    project: string | undefined,
  ) => {
    owners[threadId] = owner;
    projects[threadId] = project;
    store.appendEvent({
      eventId: `${threadId}:start`,
      threadId,
      sessionId: threadId,
      provider: 'codex',
      method: 'session.started',
      createdAt: at(),
      metadata: { ...(owner ? { userId: owner } : {}) },
    } as never);
    store.upsertSession({
      threadId,
      provider: 'codex',
      status: 'ready',
      createdAt: at(),
      updatedAt: at(),
    } as never);
  };
  const turn = (
    threadId: string,
    n: number,
    end:
      | 'completed'
      | 'cancelled'
      | 'aborted'
      | 'failed'
      | 'retriable-failed'
      | 'open',
  ) => {
    const turnId = `${threadId}-turn-${n}`;
    const base = { threadId, turnId, provider: 'codex' } as const;
    store.appendEvent({
      ...base,
      eventId: `${turnId}:start`,
      method: 'turn.started',
      createdAt: at(),
      prompt: 'SECRET-PROMPT',
    } as never);
    if (end === 'open') return;
    if (end === 'aborted')
      store.appendEvent({
        ...base,
        eventId: `${turnId}:end`,
        method: 'turn.aborted',
        createdAt: at(),
        reason: 'user-stop',
      } as never);
    else if (end === 'failed' || end === 'retriable-failed')
      store.appendEvent({
        ...base,
        eventId: `${turnId}:end`,
        method: 'runtime.error',
        createdAt: at(),
        severity: 'error',
        message: 'SECRET-ERROR',
        ...(end === 'retriable-failed' ? { retriable: true } : {}),
      } as never);
    else
      store.appendEvent({
        ...base,
        eventId: `${turnId}:end`,
        method: 'turn.completed',
        createdAt: at(),
        finishReason: end === 'cancelled' ? 'cancelled' : 'stop',
        outputText: 'SECRET-ANSWER',
      } as never);
  };
  const need = (threadId: string) =>
    store.appendEvent({
      eventId: `${threadId}:request:${tick}`,
      threadId,
      provider: 'codex',
      method: 'request.opened',
      requestId: `request-${tick}`,
      requestType: 'approval',
      title: 'SECRET-TITLE',
      createdAt: at(),
    } as never);
  /** Events that are none of a turn's end or an opened request. */
  const noise = (threadId: string, count: number) => {
    for (let n = 0; n < count; n += 1)
      store.appendEvent({
        eventId: `${threadId}:noise:${tick}`,
        threadId,
        turnId: `${threadId}-noise`,
        provider: 'codex',
        method: 'tool.started',
        createdAt: at(),
        toolCallId: `${threadId}:noise:${tick}`,
        toolName: 'Bash',
      } as never);
  };

  /** Everything the store was asked to examine, in order. */
  const scans: Array<{ after: number; examined: number; last: number }> = [];
  const scanning = new Proxy(store, {
    get(target, property) {
      if (property === 'scanMilestoneEvents')
        return (after: number, examine: number) => {
          const scan = target.scanMilestoneEvents(after, examine);
          scans.push({ after, examined: scan.examined, last: scan.last });
          return scan;
        };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const reads = (
    overrides: Partial<MilestoneFeedReads> = {},
  ): MilestoneFeedReads => ({
    eventStore: scanning,
    sessionOwnerId: (id) => owners[id],
    projectIdOf: (id) => projects[id],
    readsConversation: (id) => !closed.has(id),
    operatorId: OPERATOR,
    ...(options.examineMax ? { examineMax: options.examineMax } : {}),
    ...overrides,
  });
  /** The cursor of "from now". */
  const head = (r = reads()) =>
    readMilestonePage(r, { projectId: 'p1', limit: 50 })!.cursor;
  const read = (
    cursor: string | undefined,
    limit = 50,
    r: MilestoneFeedReads = reads(),
    projectId = 'p1',
  ) =>
    readMilestonePage(r, {
      projectId,
      limit,
      ...(cursor !== undefined ? { after: cursor } : {}),
    });
  return {
    store,
    session,
    turn,
    need,
    noise,
    reads,
    head,
    read,
    scans,
    closed,
  };
}

describe('what a milestone is, from the stored events', () => {
  test('a finished, a cancelled, an aborted and a failed turn and an opened request are each one milestone of their kind', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.turn('s1', 1, 'completed');
    w.turn('s1', 2, 'cancelled');
    w.turn('s1', 3, 'aborted');
    w.turn('s1', 4, 'failed');
    w.need('s1');
    const page = w.read(start)!;
    expect(page.milestones.map(({ kind }) => kind)).toEqual([
      'turn.finished',
      'turn.stopped',
      'turn.stopped',
      'turn.failed',
      'person.needed',
    ]);
    expect(page.more).toBe(false);
  });

  test('a turn that has not ended, a retried engine error and every other event are not milestones', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.turn('s1', 1, 'open');
    w.turn('s1', 2, 'retriable-failed');
    w.noise('s1', 5);
    expect(w.read(start)).toMatchObject({ milestones: [], more: false });
  });

  test('a row is the kind, the Session, the conversation and the time, and nothing the events said', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    const before = Date.now();
    w.turn('s1', 1, 'failed');
    w.need('s1');
    const page = w.read(start)!;
    // The time is when Station recorded the moment.
    for (const row of page.milestones) {
      expect(Date.parse(row.at)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(row.at)).toBeLessThanOrEqual(Date.now());
    }
    expect(page.milestones).toEqual([
      {
        kind: 'turn.failed',
        sessionId: 's1',
        conversationId: 's1',
        at: expect.any(String),
      },
      {
        kind: 'person.needed',
        sessionId: 's1',
        conversationId: 's1',
        at: expect.any(String),
      },
    ]);
    const text = JSON.stringify(page);
    for (const secret of ['SECRET', 'turn-1', 'request-', 'codex', 'Bash'])
      expect([secret, text.includes(secret)]).toEqual([secret, false]);
  });
});

describe('whose Sessions, in which Project', () => {
  test('only the operator’s own Sessions in the Project asked for appear', () => {
    const w = world();
    w.session('mine', OPERATOR, 'p1');
    w.session('mine-elsewhere', OPERATOR, 'p2');
    w.session('mine-global', OPERATOR, undefined);
    w.session('theirs', OTHER, 'p1');
    w.session('nobody', undefined, 'p1');
    const start = w.head();
    for (const id of [
      'mine',
      'mine-elsewhere',
      'mine-global',
      'theirs',
      'nobody',
    ])
      w.turn(id, 1, 'completed');
    expect(w.read(start)!.milestones.map((m) => m.sessionId)).toEqual(['mine']);
    expect(
      w.read(start, 50, w.reads(), 'p2')!.milestones.map((m) => m.sessionId),
    ).toEqual(['mine-elsewhere']);
  });

  test('a conversation the reader may not read is left out of its row, and the row stays', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.turn('s1', 1, 'completed');
    w.closed.add('s1');
    const page = w.read(start)!;
    expect(page.milestones).toEqual([
      { kind: 'turn.finished', sessionId: 's1', at: expect.any(String) },
    ]);
  });
});

describe('the cursor', () => {
  test('without one the page is empty and its cursor is the head: only later events follow, each once and in order', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    w.turn('s1', 1, 'completed');
    const first = w.read(undefined)!;
    expect(first).toMatchObject({ milestones: [], more: false });
    w.turn('s1', 2, 'failed');
    w.turn('s1', 3, 'completed');
    const second = w.read(first.cursor)!;
    expect(second.milestones.map((m) => m.kind)).toEqual([
      'turn.failed',
      'turn.finished',
    ]);
    const third = w.read(second.cursor)!;
    expect(third.milestones).toEqual([]);
    w.turn('s1', 4, 'aborted');
    expect(w.read(third.cursor)!.milestones.map((m) => m.kind)).toEqual([
      'turn.stopped',
    ]);
  });

  test('a page cut at its limit continues with nothing lost and nothing repeated', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    for (let n = 1; n <= 5; n += 1) w.turn('s1', n, 'completed');
    const seen: string[] = [];
    const mores: boolean[] = [];
    let cursor = start;
    for (let pages = 0; pages < 10; pages += 1) {
      const page = w.read(cursor, 2)!;
      seen.push(...page.milestones.map((m) => m.at));
      mores.push(page.more);
      cursor = page.cursor;
      if (!page.more) break;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect([...seen].sort()).toEqual(seen);
    expect(mores).toEqual([true, true, false]);
  });

  test.each([
    ['text', 'not-a-cursor'],
    ['empty', ''],
    ['a bare number', '12'],
    ['a negative position', 'abcdefabcdef--1'],
    ['a position with a sign or a fraction', 'abcdefabcdef-1.5'],
    ['a leading zero', 'abcdefabcdef-01'],
    ['trailing text', 'abcdefabcdef-1x'],
  ])('%s is not a cursor this store issued', (_name, cursor) => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    expect(w.read(cursor)).toBeUndefined();
  });

  test('a position past the head, and a cursor of another store, are refused', () => {
    const w = world();
    const other = world();
    w.session('s1', OPERATOR, 'p1');
    other.session('s1', OPERATOR, 'p1');
    const tag = w.head().split('-')[0];
    expect(w.read(`${tag}-99999`)).toBeUndefined();
    // The same position in another store's own identity.
    expect(w.read(other.head())).toBeUndefined();
    // The head itself is a position this store can have produced.
    expect(w.read(w.head())).toMatchObject({ milestones: [] });
  });
});

describe('across a restart', () => {
  test('an old cursor continues from where it was after the store is opened again, with nothing lost and nothing repeated', async () => {
    const dir = makeTempDir('milestone-restart-');
    const first = world({ dir });
    first.session('s1', OPERATOR, 'p1');
    const start = first.head();
    first.turn('s1', 1, 'completed');
    const seen = first.read(start)!;
    expect(seen.milestones.map((m) => m.kind)).toEqual(['turn.finished']);
    first.turn('s1', 2, 'failed');
    // Station stops, and starts again on the same record.
    await expect
      .poll(() => first.store.close().kind, { timeout: 15_000 })
      .toBe('closed');
    const second = world({ dir });
    const again = second.read(
      seen.cursor,
      50,
      second.reads({
        sessionOwnerId: () => OPERATOR,
        projectIdOf: () => 'p1',
      }),
    )!;
    expect(again.milestones.map((m) => m.kind)).toEqual(['turn.failed']);
    expect(
      second.read(
        again.cursor,
        50,
        second.reads({
          sessionOwnerId: () => OPERATOR,
          projectIdOf: () => 'p1',
        }),
      )!.milestones,
    ).toEqual([]);
  });
});

describe('bounded work', () => {
  test('one read examines at most the bound after its cursor, however many unrelated events follow, and says there is more', () => {
    const w = world({ examineMax: 25 });
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.noise('s1', 200);
    w.turn('s1', 1, 'completed');
    w.scans.length = 0;
    const page = w.read(start)!;
    expect(w.scans).toHaveLength(1);
    expect(w.scans[0]!.examined).toBe(25);
    expect(page).toMatchObject({ milestones: [], more: true });
    // The cursor is the last event examined: the read resumes there.
    expect(w.scans[0]!.last - w.scans[0]!.after).toBe(25);
    // Following it reaches the milestone, 25 events at a time, none missed.
    let cursor = page.cursor;
    let found = page.milestones.length;
    let reads = 1;
    for (; reads < 20 && found === 0; reads += 1) {
      w.scans.length = 0;
      const next = w.read(cursor)!;
      expect(w.scans[0]!.examined).toBeLessThanOrEqual(25);
      found += next.milestones.length;
      cursor = next.cursor;
    }
    expect(found).toBe(1);
    expect(reads).toBeLessThanOrEqual(10);
  });

  test('the default bound is 2,000 events, and a read past the end of the record examines none', () => {
    expect(MILESTONE_EXAMINE_MAX).toBe(2_000);
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.scans.length = 0;
    expect(w.read(start)).toMatchObject({ milestones: [], more: false });
    expect(w.scans).toEqual([
      { after: expect.any(Number), examined: 0, last: expect.any(Number) },
    ]);
  });

  test('both statements are index range seeks on the store’s own position, never a scan of the table', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.turn('s1', 1, 'completed');
    const database = (
      w.store as unknown as {
        db: {
          prepare(sql: string): {
            all(...values: unknown[]): Array<{ detail: string }>;
          };
        };
      }
    ).db;
    const prepare = vi.spyOn(database, 'prepare');
    // A fresh statement cache: the milestone statements are prepared now.
    (
      w.store as unknown as { readStatements: Map<string, unknown> }
    ).readStatements.clear();
    w.read(start);
    const statements = prepare.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => /global_sequence/u.test(sql) && /INDEXED BY/u.test(sql));
    prepare.mockRestore();
    expect(statements.length).toBeGreaterThanOrEqual(3);
    for (const sql of statements) {
      const values = (sql.match(/\?/gu) ?? []).map(() => 1);
      const plan = database
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...values)
        .map((row) => row.detail)
        .join(' | ');
      expect(plan).toMatch(
        /USING (COVERING )?INDEX idx_events_global_sequence/u,
      );
      expect(plan).not.toMatch(/SCAN orchestration_events(?! USING)/u);
    }
  });
});
