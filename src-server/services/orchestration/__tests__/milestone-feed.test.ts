/**
 * #5868: the milestone feed's read, against a real `EventStore` on a real
 * SQLite file. Every event is written through `EventStore.appendEvent`, the
 * writer the runtime uses. What is faked is only what lives outside the
 * store: who owns a Session and which Project it is in.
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
  type End =
    | 'completed'
    | 'cancelled'
    | 'aborted'
    | 'failed'
    | 'retriable-failed';
  const begin = (threadId: string, n: number) =>
    store.appendEvent({
      threadId,
      turnId: `${threadId}-turn-${n}`,
      provider: 'codex',
      eventId: `${threadId}-turn-${n}:start`,
      method: 'turn.started',
      createdAt: at(),
      prompt: 'SECRET-PROMPT',
    } as never);
  /** One stored terminal event of a turn; `suffix` names a later one. */
  const end = (threadId: string, n: number, how: End, suffix = 'end') => {
    const turnId = `${threadId}-turn-${n}`;
    const base = {
      threadId,
      turnId,
      provider: 'codex',
      eventId: `${turnId}:${suffix}`,
    } as const;
    if (how === 'aborted')
      store.appendEvent({
        ...base,
        method: 'turn.aborted',
        createdAt: at(),
        reason: 'user-stop',
      } as never);
    else if (how === 'failed' || how === 'retriable-failed')
      store.appendEvent({
        ...base,
        method: 'runtime.error',
        createdAt: at(),
        severity: 'error',
        message: 'SECRET-ERROR',
        ...(how === 'retriable-failed' ? { retriable: true } : {}),
      } as never);
    else
      store.appendEvent({
        ...base,
        method: 'turn.completed',
        createdAt: at(),
        finishReason: how === 'cancelled' ? 'cancelled' : 'stop',
        outputText: 'SECRET-ANSWER',
      } as never);
  };
  const turn = (threadId: string, n: number, how: End | 'open') => {
    begin(threadId, n);
    if (how !== 'open') end(threadId, n, how);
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

  /** Events of one turn that are none of its end: what a long turn writes. */
  const inTurn = (threadId: string, n: number, count: number) => {
    const turnId = `${threadId}-turn-${n}`;
    for (let k = 0; k < count; k += 1)
      store.appendEvent({
        eventId: `${turnId}:work:${tick}`,
        threadId,
        turnId,
        provider: 'codex',
        method: 'tool.started',
        createdAt: at(),
        toolCallId: `${turnId}:work:${tick}`,
        toolName: 'Bash',
      } as never);
  };

  /** Everything the store was asked to examine, in order. */
  const scans: Array<{
    after: number;
    examined: number;
    last: number;
    head: number;
  }> = [];
  /** Every earlier-end lookup the store was asked for: the rows it visited. */
  const lookups: Array<{ globalSequence: number; visited: number }> = [];
  const scanning = new Proxy(store, {
    get(target, property) {
      if (property === 'readMilestoneTurnEnd')
        return (globalSequence: number, lookback: number) => {
          const facts = target.readMilestoneTurnEnd(globalSequence, lookback);
          lookups.push({ globalSequence, visited: facts.visited });
          return facts;
        };
      if (property === 'scanMilestoneEvents')
        return (after: number, examine: number) => {
          const scan = target.scanMilestoneEvents(after, examine);
          scans.push({
            after,
            examined: scan.examined,
            last: scan.last,
            head: scan.head,
          });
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
    begin,
    end,
    need,
    noise,
    inTurn,
    reads,
    head,
    read,
    scans,
    lookups,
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

  test('a row is the kind, the Session and the time, and nothing the events said, no conversation', () => {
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
        at: expect.any(String),
      },
      {
        kind: 'person.needed',
        sessionId: 's1',
        at: expect.any(String),
      },
    ]);
    const text = JSON.stringify(page);
    for (const secret of [
      'SECRET',
      'turn-1',
      'request-',
      'codex',
      'Bash',
      'conversation',
    ])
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
});

describe('one row per turn', () => {
  test('a Stop is one row: the abort and the engine’s later cancelled completion, read in separate requests', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.begin('s1', 1);
    w.end('s1', 1, 'aborted');
    const first = w.read(start)!;
    expect(first.milestones.map((m) => m.kind)).toEqual(['turn.stopped']);
    // The engine's late completion of the same turn, after the first read.
    w.end('s1', 1, 'cancelled', 'late');
    const second = w.read(first.cursor)!;
    expect(second.milestones).toEqual([]);
    // A fresh follower from the same start sees the one row, not two.
    expect(w.read(start)!.milestones.map((m) => m.kind)).toEqual([
      'turn.stopped',
    ]);
  });

  test('both terminal events in one page are one row, whichever came first', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.begin('s1', 1);
    w.end('s1', 1, 'aborted');
    w.end('s1', 1, 'cancelled', 'late');
    w.begin('s1', 2);
    w.end('s1', 2, 'completed');
    w.end('s1', 2, 'aborted', 'late');
    expect(w.read(start)!.milestones.map((m) => m.kind)).toEqual([
      'turn.stopped',
      'turn.finished',
    ]);
  });

  test('a retried engine error before the end is not the turn’s end, and the first real end is the row', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.begin('s1', 1);
    w.end('s1', 1, 'retriable-failed', 'retry');
    w.end('s1', 1, 'completed');
    w.end('s1', 1, 'failed', 'later');
    expect(w.read(start)!.milestones.map((m) => m.kind)).toEqual([
      'turn.finished',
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
    const sessionIds = ['s1', 's2', 's3', 's4', 's5'];
    for (const id of sessionIds) w.session(id, OPERATOR, 'p1');
    const start = w.head();
    for (const id of sessionIds) w.turn(id, 1, 'completed');
    const seen: string[] = [];
    const mores: boolean[] = [];
    let cursor = start;
    for (let pages = 0; pages < 10; pages += 1) {
      const page = w.read(cursor, 2)!;
      seen.push(...page.milestones.map((m) => m.sessionId));
      mores.push(page.more);
      cursor = page.cursor;
      if (!page.more) break;
    }
    expect(seen).toEqual(sessionIds);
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

describe('a window that ends the record', () => {
  test('an exhausted window moves the cursor to the head it saw, so a deleted tail never makes a follower spin', () => {
    const w = world();
    w.session('keep', OPERATOR, 'p1');
    const start = w.head();
    w.session('gone', OPERATOR, 'p1');
    w.turn('gone', 1, 'completed');
    w.turn('gone', 2, 'failed');
    // The only Session holding events past the cursor is deleted.
    w.store.deleteThread('gone');
    const page = w.read(start)!;
    expect(page.milestones).toEqual([]);
    expect(page.more).toBe(false);
    expect(page.cursor).not.toBe(start);
    const scan = w.scans.at(-1)!;
    expect(scan.examined).toBeLessThan(2_000);
    expect(page.cursor.endsWith(`-${scan.head}`)).toBe(true);
    // The next read from that cursor has nothing to look at.
    w.scans.length = 0;
    const again = w.read(page.cursor)!;
    expect(again).toMatchObject({ milestones: [], more: false });
    expect(again.cursor).toBe(page.cursor);
    expect(w.scans[0]!.examined).toBe(0);
  });

  test('a window cut by the bound keeps the last event it examined, and a page cut by the limit keeps the last row', () => {
    const w = world({ examineMax: 10 });
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.noise('s1', 30);
    const page = w.read(start)!;
    expect(page.more).toBe(true);
    expect(page.cursor.endsWith(`-${w.scans.at(-1)!.last}`)).toBe(true);
    expect(w.scans.at(-1)!.last).toBeLessThan(w.scans.at(-1)!.head);
  });
});

describe('Sessions that retention archived', () => {
  const archive = (w: ReturnType<typeof world>, keep: string) =>
    w.store.runConversationRetention({
      days: 30,
      now: Date.UTC(2027, 6, 1),
      runtimeBlocked: (id) => id === keep,
    });

  test('a read across an archived range neither throws nor repeats, and the cursor moves on; the archived milestone is not returned, nor is it when the Session is restored behind the cursor', () => {
    const w = world();
    w.session('old', OPERATOR, 'p1');
    w.session('live', OPERATOR, 'p1');
    const start = w.head();
    w.turn('old', 1, 'completed');
    w.turn('live', 1, 'completed');
    expect(archive(w, 'live').moved.map((m) => m.conversationId)).toEqual([
      'old',
    ]);
    // The archived Session's events are out of the table the feed reads.
    const page = w.read(start)!;
    expect(page.milestones.map((m) => m.sessionId)).toEqual(['live']);
    expect(page.more).toBe(false);
    expect(w.read(page.cursor)!.milestones).toEqual([]);
    // Reopening restores the old events at their old positions, behind the
    // cursor: only what is written after the restore is new.
    w.turn('old', 2, 'failed');
    const after = w.read(page.cursor)!;
    expect(after.milestones.map((m) => [m.sessionId, m.kind])).toEqual([
      ['old', 'turn.failed'],
    ]);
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

describe('the earlier-end lookup is bounded', () => {
  test('a terminal event after 5,000 events of its own turn visits at most 200 index rows, and is the row', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    w.begin('s1', 1);
    w.inTurn('s1', 1, 5_000);
    const start = w.head();
    w.end('s1', 1, 'completed');
    w.lookups.length = 0;
    const page = w.read(start)!;
    expect(page.milestones.map((m) => m.kind)).toEqual(['turn.finished']);
    expect(w.lookups.map((l) => l.visited)).toEqual([200]);
  });

  test('a Stop, then the engine’s late cancelled completion after 5,000 events, is one row, and the late one finds the abort at the first row it visits', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    w.begin('s1', 1);
    w.inTurn('s1', 1, 5_000);
    const start = w.head();
    w.end('s1', 1, 'aborted');
    const first = w.read(start)!;
    expect(first.milestones.map((m) => m.kind)).toEqual(['turn.stopped']);
    w.end('s1', 1, 'cancelled', 'late');
    w.lookups.length = 0;
    const second = w.read(first.cursor)!;
    expect(second.milestones).toEqual([]);
    expect(w.lookups.map((l) => l.visited)).toEqual([1]);
    expect(w.read(start)!.milestones.map((m) => m.kind)).toEqual([
      'turn.stopped',
    ]);
  });

  test('the lookback stops at the first terminal event it meets, newest first', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    w.begin('s1', 1);
    w.end('s1', 1, 'failed', 'first');
    w.inTurn('s1', 1, 30);
    const start = w.head();
    w.end('s1', 1, 'completed', 'second');
    w.lookups.length = 0;
    expect(w.read(start)!.milestones).toEqual([]);
    // 30 events of work, then the first end: 31 rows, not the whole turn.
    expect(w.lookups.map((l) => l.visited)).toEqual([31]);
  });

  test('a retried engine error among the 200 is not an end and does not stop the look', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    w.begin('s1', 1);
    w.end('s1', 1, 'retriable-failed', 'retry');
    w.inTurn('s1', 1, 5);
    const start = w.head();
    w.end('s1', 1, 'completed', 'done');
    w.lookups.length = 0;
    expect(w.read(start)!.milestones.map((m) => m.kind)).toEqual([
      'turn.finished',
    ]);
    // begin + retry + 5 work events, all visited.
    expect(w.lookups.map((l) => l.visited)).toEqual([7]);
  });

  test('the limit: a second terminal event more than 200 of the turn’s own events after the first is a second row; one inside it is not', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.begin('s1', 1);
    w.end('s1', 1, 'completed', 'first');
    w.inTurn('s1', 1, 199);
    w.end('s1', 1, 'completed', 'near');
    w.begin('s1', 2);
    w.end('s1', 2, 'completed', 'first');
    w.inTurn('s1', 2, 200);
    w.end('s1', 2, 'completed', 'far');
    const page = w.read(start)!;
    // Turn 1: its first end, and the second is within reach. Turn 2: the
    // second is 201 rows after the first, out of reach.
    expect(page.milestones).toHaveLength(3);
  });

  test('only an event that would become a row is looked up: a terminal event of someone else’s or another Project’s Session is not', () => {
    const w = world();
    w.session('mine', OPERATOR, 'p1');
    w.session('theirs', OTHER, 'p1');
    w.session('elsewhere', OPERATOR, 'p2');
    w.session('detached', OPERATOR, undefined);
    const start = w.head();
    for (const id of ['theirs', 'elsewhere', 'detached'])
      w.turn(id, 1, 'completed');
    w.lookups.length = 0;
    expect(w.read(start)!.milestones).toEqual([]);
    expect(w.lookups).toEqual([]);
    w.turn('mine', 1, 'completed');
    expect(w.read(start)!.milestones).toHaveLength(1);
    expect(w.lookups).toHaveLength(1);
  });

  test('a page makes at most `limit` lookups, however many terminal events the window holds', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    for (let n = 1; n <= 12; n += 1) w.turn('s1', n, 'completed');
    w.lookups.length = 0;
    const page = w.read(start, 3)!;
    expect(page.milestones).toHaveLength(3);
    expect(w.lookups).toHaveLength(3);
  });

  test('a look that gives no row still counts: a late second end spends the page’s one look, and the next page reaches the row behind it', () => {
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    w.session('s2', OPERATOR, 'p1');
    w.begin('s1', 1);
    w.end('s1', 1, 'aborted');
    const start = w.head();
    // The engine's late cancelled completion of the stopped turn, then
    // another turn's first end.
    w.end('s1', 1, 'cancelled', 'late');
    w.turn('s2', 1, 'completed');
    w.lookups.length = 0;
    const first = w.read(start, 1)!;
    expect(w.lookups).toHaveLength(1);
    expect(first.milestones).toEqual([]);
    expect(first.more).toBe(true);
    expect(first.cursor).not.toBe(start);
    w.lookups.length = 0;
    const second = w.read(first.cursor, 1)!;
    expect(w.lookups).toHaveLength(1);
    expect(second.milestones.map((m) => m.sessionId)).toEqual(['s2']);
    expect(w.read(second.cursor, 1)).toMatchObject({
      milestones: [],
      more: false,
    });
  });

  test('a Session attached from outside Station names a slug and no Project id, so it is not in the feed: no row, and the cursor moves past it', () => {
    const w = world();
    // The attachment record's Project is a slug: the reader's Project lookup
    // for it finds no id.
    w.session('attached', OPERATOR, undefined);
    const start = w.head();
    w.turn('attached', 1, 'completed');
    w.need('attached');
    const page = w.read(start)!;
    expect(page.milestones).toEqual([]);
    expect(page.more).toBe(false);
    expect(page.cursor).not.toBe(start);
    expect(w.read(page.cursor)).toMatchObject({ milestones: [], more: false });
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

  test('the default bound is 2,000 events: one read past 2,100 unrelated events examines 2,000, says there is more, and the pages after it reach the head with the milestone once', () => {
    expect(MILESTONE_EXAMINE_MAX).toBe(2_000);
    const w = world();
    w.session('s1', OPERATOR, 'p1');
    const start = w.head();
    w.noise('s1', 2_100);
    w.turn('s1', 1, 'completed');
    w.scans.length = 0;
    const first = w.read(start)!;
    expect(w.scans).toHaveLength(1);
    expect(w.scans[0]!.examined).toBe(2_000);
    expect(first).toMatchObject({ milestones: [], more: true });
    expect(first.cursor.endsWith(`-${w.scans[0]!.after + 2_000}`)).toBe(true);
    const rows: string[] = [];
    let cursor = first.cursor;
    for (let pages = 0; pages < 5; pages += 1) {
      const page = w.read(cursor)!;
      rows.push(...page.milestones.map((m) => m.kind));
      cursor = page.cursor;
      if (!page.more) break;
    }
    expect(rows).toEqual(['turn.finished']);
    expect(w.read(cursor)).toMatchObject({ milestones: [], more: false });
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
      w.store as unknown as { cachedStatements: Map<string, unknown> }
    ).cachedStatements.clear();
    w.read(start);
    const statements = prepare.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => /INDEXED BY/u.test(sql));
    prepare.mockRestore();
    // The window, the rows, and a turn's end (its facts and the earlier-end
    // lookup are one statement).
    expect(statements.length).toBeGreaterThanOrEqual(3);
    const plans: string[] = [];
    for (const sql of statements) {
      const values = (sql.match(/\?/gu) ?? []).map(() => 1);
      const plan = database
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...values)
        .map((row) => row.detail)
        .join(' | ');
      expect(plan).toMatch(
        /USING (COVERING )?INDEX idx_events_(global_sequence|thread_turn_sequence)/u,
      );
      expect(plan).not.toMatch(/SCAN orchestration_events(?! USING)/u);
      plans.push(plan);
    }
    // The earlier-end lookback is a search by Session and turn, walked in
    // the index's own order (no sort, so its `LIMIT` stops the walk).
    const all = plans.join(String.fromCharCode(10));
    expect(all).toMatch(
      /SEARCH orchestration_events USING (COVERING )?INDEX idx_events_thread_turn_sequence \(thread_id=\? AND turn_id=\? AND sequence<\?\)/u,
    );
    expect(all).not.toMatch(/TEMP B-TREE/u);
  });
});
