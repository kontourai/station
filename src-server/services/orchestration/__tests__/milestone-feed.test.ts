import {
  MILESTONE_KINDS,
  type Milestone,
} from '@kontourai/station-contracts/milestone-feed';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { describe, expect, test, vi } from 'vitest';
import { EventBus } from '../event-bus.js';
import {
  type MilestoneFact,
  MilestoneFeed,
  type MilestoneRow,
  runMilestoneFeed,
  runtimeEventMilestones,
} from '../milestone-feed.js';

/** The numbers the API reference states. */
const CAPACITY = 500;
const POLLS_PER_CREDENTIAL = 4;
const POLLS_IN_ALL = 16;
const CURSOR_WIDTH = 51;

/** A Session id names its owner before the colon; `op:` is the operator. */
const isOperatorSession = (sessionId: string) => sessionId.startsWith('op:');

/** A feed on a clock the test owns, already turned on. */
function feedAt(options: { capacity?: number } = {}) {
  const clock = { now: 1_800_000_000_000 };
  const feed = new MilestoneFeed({
    now: () => clock.now,
    ...options,
    isOperatorSession,
  });
  feed.start();
  return {
    feed,
    clock,
    tick: (ms = 1) => {
      clock.now += ms;
    },
  };
}

const TURN = (n: number) => `turn:${String(n).padStart(64, '0')}`;
/** A moment that is told apart by its request id: `r1`, `r2`, … */
const needed = (sessionId: string, n: number): MilestoneFact => ({
  kind: 'person.needed',
  sessionId,
  requestId: `r${n}`,
});

/** What a row is to a reader, with nothing resolved beside it. */
const asMilestone = (row: MilestoneRow): Milestone => ({
  kind: row.kind,
  sessionId: row.sessionId,
  ...(row.requestId ? { requestId: row.requestId } : {}),
  ...(row.pullRequestRef ? { pullRequest: { ref: row.pullRequestRef } } : {}),
  occurredAt: row.occurredAt,
});

/** One read as the operator; `sees` is the read check on each row. */
const read = (
  feed: MilestoneFeed,
  options: {
    after?: string;
    limit?: number;
    binding?: string;
    sees?: (row: MilestoneRow) => boolean;
  } = {},
) =>
  feed.read({
    limit: options.limit ?? 50,
    binding: options.binding ?? 'operator\n',
    project: (row) =>
      (options.sees ?? (() => true))(row) ? asMilestone(row) : undefined,
    ...(options.after !== undefined ? { after: options.after } : {}),
  });
const requestsOf = (page: { milestones: readonly Milestone[] }) =>
  page.milestones.map((milestone) => milestone.requestId);

/** A runtime event as the engines publish it. */
const runtimeEvent = (
  fields: Record<string, unknown> & { method: string },
): CanonicalRuntimeEvent =>
  ({
    eventId: 'event-1',
    provider: 'codex',
    threadId: 'op:chat-1',
    createdAt: '2026-11-01T10:00:00.000Z',
    ...fields,
  }) as unknown as CanonicalRuntimeEvent;

/** A feed filled from a real bus by the real source, with the preview on. */
function fromBus() {
  const bus = new EventBus();
  const { feed, tick } = feedAt();
  feed.stop();
  const state = { on: true };
  const running = runMilestoneFeed(feed, () => state.on);
  running.addSource(runtimeEventMilestones(bus));
  running.sync();
  const emit = (event: CanonicalRuntimeEvent) =>
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, { event, globalSequence: 1 });
  return { bus, feed, tick, state, running, emit };
}

/** What the feed makes of one runtime event published on the bus. */
function milestoneOf(event: CanonicalRuntimeEvent) {
  const { feed, emit } = fromBus();
  emit(event);
  const [milestone, ...rest] = read(feed).milestones;
  expect(rest).toEqual([]);
  if (!milestone) return undefined;
  const { occurredAt: _occurredAt, ...fact } = milestone;
  return fact;
}

describe('what counts as a milestone', () => {
  const base = { sessionId: 'op:chat-1' };

  test('the kinds are a turn that finished, stopped or failed, a chat that needs a person, and pull request feedback: no scheduled run', () => {
    expect([...MILESTONE_KINDS]).toEqual([
      'turn.finished',
      'turn.stopped',
      'turn.failed',
      'person.needed',
      'pull-request.feedback-waiting',
    ]);
  });

  test('a completed turn finished; an error that names its turn failed', () => {
    expect(
      milestoneOf(runtimeEvent({ method: 'turn.completed', turnId: TURN(1) })),
    ).toEqual({ ...base, kind: 'turn.finished' });
    expect(
      milestoneOf(runtimeEvent({ method: 'runtime.error', turnId: TURN(1) })),
    ).toEqual({ ...base, kind: 'turn.failed' });
  });

  test.each([
    ['turn.aborted', {}],
    ['turn.completed', { finishReason: 'cancelled' }],
  ])(
    'a stopped turn (%s %o) is turn.stopped, as the Session digest reads it',
    (method, extra) => {
      expect(
        milestoneOf(runtimeEvent({ method, turnId: TURN(1), ...extra })),
      ).toEqual({ ...base, kind: 'turn.stopped' });
    },
  );

  test('an error that names no turn, and one the engine will retry, are not ends', () => {
    expect(
      milestoneOf(runtimeEvent({ method: 'runtime.error' })),
    ).toBeUndefined();
    expect(
      milestoneOf(
        runtimeEvent({
          method: 'runtime.error',
          turnId: TURN(1),
          retriable: true,
        }),
      ),
    ).toBeUndefined();
  });

  test.each(['approval', 'permission', 'confirmation', 'input'])(
    'an opened %s request needs a person',
    (requestType) => {
      expect(
        milestoneOf(
          runtimeEvent({
            method: 'request.opened',
            requestId: 'request-1',
            requestType,
            title: 'Run a command',
          }),
        ),
      ).toEqual({ ...base, kind: 'person.needed', requestId: 'request-1' });
    },
  );

  test.each([
    'turn.started',
    'content.text-delta',
    'request.resolved',
    'tool.completed',
    'session.exited',
  ])('%s is not a milestone', (method) => {
    expect(
      milestoneOf(
        runtimeEvent({ method, turnId: TURN(1), requestId: 'request-1' }),
      ),
    ).toBeUndefined();
  });

  test('an error and the abort that follows it are one end of one turn', () => {
    const { feed, emit, tick } = fromBus();
    emit(runtimeEvent({ method: 'runtime.error', turnId: TURN(1) }));
    tick();
    emit(runtimeEvent({ method: 'turn.aborted', turnId: TURN(1) }));
    emit(runtimeEvent({ method: 'turn.completed', turnId: TURN(2) }));
    expect(read(feed).milestones.map((milestone) => milestone.kind)).toEqual([
      'turn.failed',
      'turn.finished',
    ]);
  });
});

describe('a row holds ids and a time only, and no conversation or Project', () => {
  const SECRETS = {
    outputText: 'The answer is forty-two and here is the plan',
    title: 'Delete the production database',
    description: 'rm -rf of the customer folder',
    toolOutput: 'stdout: password=hunter2',
    path: 'fixture-folder/secret/notes.md',
    person: 'Fixture Person Name',
    login: 'fixture-person-login',
  };

  test('nothing an event says in words is kept', () => {
    const { feed, emit } = fromBus();
    const noisy = {
      outputText: SECRETS.outputText,
      title: SECRETS.title,
      description: SECRETS.description,
      message: SECRETS.toolOutput,
      reason: SECRETS.toolOutput,
      payload: { command: SECRETS.description, cwd: SECRETS.path },
      details: { output: SECRETS.toolOutput, path: SECRETS.path },
      metadata: {
        cwd: SECRETS.path,
        userName: SECRETS.person,
        login: SECRETS.login,
        projectId: 'project-from-the-event',
        conversationId: 'conversation-from-the-event',
      },
      principal: { id: 'human:local', kind: 'human', display: SECRETS.person },
      clientOrigin: { device: SECRETS.person },
      guardianReason: SECRETS.description,
      stopReason: SECRETS.outputText,
    };
    for (const event of [
      runtimeEvent({ ...noisy, method: 'turn.completed', turnId: TURN(1) }),
      runtimeEvent({ ...noisy, method: 'turn.aborted', turnId: TURN(2) }),
      runtimeEvent({ ...noisy, method: 'runtime.error', turnId: TURN(3) }),
      runtimeEvent({
        ...noisy,
        method: 'request.opened',
        requestId: 'request-1',
        requestType: 'approval',
      }),
    ])
      emit(event);
    const rows: MilestoneRow[] = [];
    read(feed, { sees: (row) => rows.push(row) > 0 });
    expect(rows.map((row) => row.kind)).toEqual([
      'turn.finished',
      'turn.stopped',
      'turn.failed',
      'person.needed',
    ]);
    const kept = JSON.stringify(rows);
    for (const [name, secret] of Object.entries(SECRETS))
      expect([name, kept.includes(secret)]).toEqual([name, false]);
    // Every field of a row is one of these: nothing names a conversation, a
    // Project, a turn or a position.
    const allowed = new Set([
      'kind',
      'sessionId',
      'scope',
      'requestId',
      'pullRequestRef',
      'occurredAt',
    ]);
    for (const row of rows) {
      expect(Object.keys(row).filter((key) => !allowed.has(key))).toEqual([]);
      expect(MILESTONE_KINDS).toContain(row.kind);
    }
    for (const text of ['project-from', 'conversation-from', 'turn:'])
      expect([text, kept.includes(text)]).toEqual([text, false]);
  });

  test('an id past the bound, shaped like a path, or written as a sentence is left out; a turn id is never kept', () => {
    const { feed, emit } = fromBus();
    for (const requestId of [
      'r'.repeat(513),
      '../../home/someone/notes.md',
      'please approve this now',
    ])
      emit(
        runtimeEvent({
          method: 'request.opened',
          requestId,
          requestType: 'approval',
        }),
      );
    for (const turnId of [
      'Please-read-etc-passwd',
      '3b9f0c1e-7a52-4d1b-9c0e-2f6a8b7d4e11',
      TURN(7),
    ])
      emit(runtimeEvent({ method: 'turn.completed', turnId }));
    // A Session id that is not an id names nothing: no milestone at all.
    emit(
      runtimeEvent({
        method: 'turn.completed',
        threadId: 'op:../../etc',
        turnId: TURN(9),
      }),
    );
    const { milestones } = read(feed);
    expect(milestones.map(({ kind, requestId }) => [kind, requestId])).toEqual([
      ['person.needed', undefined],
      ['person.needed', undefined],
      ['person.needed', undefined],
      ['turn.finished', undefined],
      ['turn.finished', undefined],
      ['turn.finished', undefined],
    ]);
    const serialized = JSON.stringify(milestones);
    for (const text of [
      'rrrrrrrr',
      'notes.md',
      'approve',
      'passwd',
      'etc',
      '3b9f0c1e',
      'turn:',
      'turnId',
    ])
      expect([text, serialized.includes(text)]).toEqual([text, false]);
  });

  test('a pull request moment keeps its number, and that it belongs to the conversation', () => {
    const { feed } = feedAt();
    expect(
      feed.publish({
        kind: 'pull-request.feedback-waiting',
        scope: 'conversation',
        sessionId: 'op:chat-1',
        pullRequestRef: '5868',
      }),
    ).toEqual({
      kind: 'pull-request.feedback-waiting',
      scope: 'conversation',
      sessionId: 'op:chat-1',
      pullRequestRef: '5868',
      occurredAt: expect.any(String),
    });
  });

  test('a milestone’s time is the clock when it was published', () => {
    const { feed, tick } = feedAt();
    feed.publish(needed('op:chat-1', 1));
    feed.publish(needed('op:chat-1', 2));
    tick(250);
    feed.publish(needed('op:chat-1', 3));
    expect(
      read(feed).milestones.map((milestone) => milestone.occurredAt),
    ).toEqual([
      '2027-01-15T08:00:00.000Z',
      '2027-01-15T08:00:00.000Z',
      '2027-01-15T08:00:00.250Z',
    ]);
  });
});

describe('one buffer, of the operator’s own Sessions', () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  test('a Session owned by anyone else never enters the buffer, never wakes a poll and never changes any response', async () => {
    const { feed } = feedAt({ capacity: 3 });
    feed.publish(needed('op:chat-1', 1));
    const before = read(feed);
    const firstRead = JSON.stringify(read(feed).milestones);
    let woken: string | undefined;
    void feed.nextChange({ timeoutMs: 60_000 }).then((outcome) => {
      woken = outcome;
    });

    // Far more than the buffer holds, from other owners and from none.
    for (let n = 0; n < 200; n += 1) {
      expect(feed.publish(needed('ben:chat-1', n))).toBeUndefined();
      expect(
        feed.publish({
          kind: 'turn.finished',
          sessionId: `cy:chat-${n}`,
          turnId: TURN(n),
        }),
      ).toBeUndefined();
    }
    await settle();
    expect(woken).toBeUndefined();
    expect([feed.size, feed.waiters]).toEqual([1, 1]);
    // Nothing a reader can see moved: not the rows, not `missed`, not where
    // the next page starts.
    expect(JSON.stringify(read(feed).milestones)).toBe(firstRead);
    const next = read(feed, { after: before.cursor });
    expect([next.milestones, next.missed]).toEqual([[], undefined]);
    // The reader's own next moment still arrives, and is the next one.
    feed.publish(needed('op:chat-1', 2));
    await settle();
    expect(woken).toBe('changed');
    expect(requestsOf(read(feed, { after: before.cursor }))).toEqual(['r2']);
  });

  test('a Session whose owner cannot be read is not published', () => {
    const feed = new MilestoneFeed({
      isOperatorSession: () => {
        throw new Error('records unavailable');
      },
    });
    feed.start();
    expect(feed.publish(needed('op:chat-1', 1))).toBeUndefined();
    expect(feed.size).toBe(0);
  });

  test('it holds its newest rows, five hundred by default', () => {
    const small = feedAt({ capacity: 2 });
    for (let n = 1; n <= 5; n += 1) small.feed.publish(needed('op:chat-1', n));
    expect(requestsOf(read(small.feed))).toEqual(['r4', 'r5']);
    const { feed } = feedAt();
    for (let n = 0; n < CAPACITY + 7; n += 1)
      feed.publish(needed('op:chat-1', n));
    expect(feed.size).toBe(CAPACITY);
  });
});

describe('rows are read in the order they were published', () => {
  test('a clock that moves backward cannot make a poll with limit one skip or reorder a row', () => {
    const { feed, clock } = feedAt();
    feed.publish(needed('op:one', 1));
    clock.now -= 60_000;
    feed.publish(needed('op:two', 2));
    clock.now += 120_000;
    feed.publish(needed('op:three', 3));
    clock.now -= 300_000;
    feed.publish(needed('op:four', 4));
    const seen: (string | undefined)[] = [];
    let after: string | undefined;
    for (let n = 0; n < 6; n += 1) {
      const page = read(feed, { limit: 1, ...(after ? { after } : {}) });
      seen.push(...requestsOf(page));
      expect(page.missed).toBeUndefined();
      after = page.cursor;
    }
    expect(seen).toEqual(['r1', 'r2', 'r3', 'r4']);
  });

  test('a page that fills resumes after its last milestone and loses none', () => {
    const { feed } = feedAt();
    for (let n = 1; n <= 7; n += 1) feed.publish(needed('op:chat-1', n));
    const seen: (string | undefined)[] = [];
    let after: string | undefined;
    for (let n = 0; n < 4; n += 1) {
      const page = read(feed, { limit: 3, ...(after ? { after } : {}) });
      seen.push(...requestsOf(page));
      after = page.cursor;
    }
    expect(seen).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7']);
  });
});

describe('a cursor', () => {
  test('has one width, however much the feed has published', () => {
    const { feed } = feedAt();
    const widths = new Set<number>();
    for (let n = 1; n <= 1_200; n += 1) {
      feed.publish(needed('op:chat', n));
      if (n % 7 === 0) widths.add(read(feed, { limit: 1 }).cursor.length);
    }
    widths.add(read(feed).cursor.length);
    widths.add(feed.startCursor('operator\n').length);
    expect([...widths]).toEqual([CURSOR_WIDTH]);
  });

  test('says nothing readable, and two for the same place differ', () => {
    const { feed } = feedAt();
    feed.publish(needed('op:chat-1', 1));
    const one = read(feed).cursor;
    const two = read(feed).cursor;
    expect(one).toMatch(/^m3\.[A-Za-z0-9_-]{48}$/u);
    expect(one).not.toBe(two);
    const body = Buffer.from(one.slice(3), 'base64url').toString('latin1');
    // Whole words only: single bytes of a random nonce prove nothing.
    for (const text of ['op:chat', 'chat-1']) expect(body).not.toContain(text);
    // Both continue from the same place.
    expect(read(feed, { after: one }).milestones).toEqual([]);
    expect(read(feed, { after: two }).missed).toBeUndefined();
  });

  test.each([
    ['not a cursor', () => 'not-a-cursor'],
    ['empty', () => ''],
    ['the right shape, never issued', () => `m3.${'A'.repeat(48)}`],
    ['an older format', () => `m2.${'0'.repeat(16)}.${'A'.repeat(40)}`],
    ['a megabyte of text', () => 'm3.'.padEnd(1_000_000, 'A')],
    [
      'one of this feed’s with a character changed',
      (good: string) =>
        `${good.slice(0, 20)}${good[20] === 'A' ? 'B' : 'A'}${good.slice(21)}`,
    ],
  ])(
    '%s is answered `missed: restarted` with what is held and a fresh cursor',
    (_name, make) => {
      const { feed } = feedAt();
      feed.publish(needed('op:chat-1', 1));
      feed.publish(needed('op:chat-1', 2));
      const good = read(feed).cursor;
      const page = read(feed, { after: make(good) });
      expect(page.missed).toEqual({ reason: 'restarted' });
      // Never a reseed and never a skip: everything held, said to be so.
      expect(requestsOf(page)).toEqual(['r1', 'r2']);
      const next = read(feed, { after: page.cursor });
      expect([next.milestones, next.missed]).toEqual([[], undefined]);
    },
  );

  test('issued for one filter is not another filter’s', () => {
    const { feed } = feedAt();
    feed.publish(needed('op:chat-1', 1));
    const all = read(feed, { binding: 'operator\n' });
    const narrowed = read(feed, {
      binding: 'operator\nproject-1',
      after: all.cursor,
    });
    expect([requestsOf(narrowed), narrowed.missed]).toEqual([
      ['r1'],
      { reason: 'restarted' },
    ]);
    expect(
      read(feed, { binding: 'operator\n', after: all.cursor }).missed,
    ).toBeUndefined();
  });

  test('from another feed (another boot) reads `missed: restarted`', () => {
    const earlier = feedAt();
    earlier.feed.publish(needed('op:chat-1', 1));
    const stale = read(earlier.feed).cursor;
    const { feed } = feedAt();
    feed.publish(needed('op:chat-1', 7));
    const page = read(feed, { after: stale });
    expect([requestsOf(page), page.missed]).toEqual([
      ['r7'],
      { reason: 'restarted' },
    ]);
  });

  test('for a reader that has read nothing puts everything held after it, and reports nothing missed', () => {
    const { feed } = feedAt({ capacity: 2 });
    for (let n = 1; n <= 5; n += 1) feed.publish(needed('op:chat-1', n));
    const start = feed.startCursor('operator\n');
    const page = read(feed, { after: start });
    expect([requestsOf(page), page.missed]).toEqual([['r4', 'r5'], undefined]);
    // It is a place like any other: falling behind it is still reported.
    for (let n = 6; n <= 9; n += 1) feed.publish(needed('op:chat-1', n));
    expect(read(feed, { after: start }).missed).toEqual({ reason: 'behind' });
  });
});

describe('a reader that falls behind is told', () => {
  test('a cursor older than what the buffer holds reads `missed: behind` and restarts from the earliest held', () => {
    const { feed } = feedAt({ capacity: 3 });
    feed.publish(needed('op:chat-1', 1));
    const first = read(feed);
    for (let n = 2; n <= 6; n += 1) feed.publish(needed('op:chat-1', n));
    const page = read(feed, { after: first.cursor });
    expect(page.missed).toEqual({ reason: 'behind' });
    expect(requestsOf(page)).toEqual(['r4', 'r5', 'r6']);
    expect(read(feed, { after: page.cursor }).missed).toBeUndefined();
  });

  test('a reader that keeps up is never told it missed anything', () => {
    const { feed } = feedAt({ capacity: 3 });
    let after: string | undefined;
    for (let n = 1; n <= 20; n += 1) {
      feed.publish(needed('op:chat-1', n));
      const page = read(feed, after ? { after } : {});
      expect([n, page.missed]).toEqual([n, undefined]);
      expect(requestsOf(page)).toEqual([`r${n}`]);
      after = page.cursor;
    }
  });

  test('a first read is not told about rows dropped before it', () => {
    const { feed } = feedAt({ capacity: 2 });
    for (let n = 1; n <= 5; n += 1) feed.publish(needed('op:chat-1', n));
    const page = read(feed);
    expect([requestsOf(page), page.missed]).toEqual([['r4', 'r5'], undefined]);
  });
});

describe('a row the read check leaves out is as if it had never been published', () => {
  const refused = (row: MilestoneRow) => !row.sessionId.includes('refused');

  test('it is not returned, and the check is asked once per row when it reads', () => {
    const { feed } = feedAt();
    feed.publish(needed('op:chat-1', 1));
    feed.publish(needed('op:refused', 2));
    feed.publish(needed('op:chat-1', 3));
    const asked: string[] = [];
    const page = read(feed, {
      sees: (row) => {
        asked.push(row.requestId!);
        return refused(row);
      },
    });
    expect(requestsOf(page)).toEqual(['r1', 'r3']);
    expect(asked).toEqual(['r1', 'r2', 'r3']);
    expect(JSON.stringify(page.milestones)).not.toContain('refused');
  });

  test('it changes neither the rows around it, nor `missed`, nor where a full page ends', () => {
    const plain = feedAt();
    const mixed = feedAt();
    for (const n of [1, 2, 3]) plain.feed.publish(needed('op:chat-1', n));
    mixed.feed.publish(needed('op:chat-1', 1));
    for (let n = 0; n < 9; n += 1) mixed.feed.publish(needed('op:refused', n));
    mixed.feed.publish(needed('op:chat-1', 2));
    mixed.feed.publish(needed('op:refused', 99));
    mixed.feed.publish(needed('op:chat-1', 3));
    const walk = (feed: MilestoneFeed) => {
      const pages: unknown[] = [];
      let after: string | undefined;
      for (let n = 0; n < 4; n += 1) {
        const page = read(feed, {
          sees: refused,
          limit: 2,
          ...(after ? { after } : {}),
        });
        pages.push([page.milestones, page.missed]);
        after = page.cursor;
      }
      return pages;
    };
    expect(walk(mixed.feed)).toEqual(walk(plain.feed));
  });

  test('a check that throws leaves the row out and nothing else', () => {
    const { feed } = feedAt();
    feed.publish(needed('op:chat-1', 1));
    feed.publish(needed('op:chat-1', 2));
    const page = read(feed, {
      sees: (row) => {
        if (row.requestId === 'r1') throw new Error('records unavailable');
        return true;
      },
    });
    expect(requestsOf(page)).toEqual(['r2']);
  });

  test('the server counts such rows, and the count is all it keeps of them', () => {
    const { feed } = feedAt();
    expect(feed.guardedRows).toBe(0);
    expect([feed.noteGuardedRow(), feed.noteGuardedRow()]).toEqual([1, 2]);
    expect(feed.guardedRows).toBe(2);
  });
});

describe('waiting for the next change', () => {
  test('settles when the operator’s Session publishes, and counts as waiting until then', async () => {
    const { feed } = feedAt();
    const change = feed.nextChange({ timeoutMs: 60_000 });
    expect(feed.waiters).toBe(1);
    feed.publish(needed('op:chat-1', 1));
    expect(await change).toBe('changed');
    expect(feed.waiters).toBe(0);
  });

  test('one publish wakes every waiting poll', async () => {
    const { feed } = feedAt();
    const first = feed.nextChange({ timeoutMs: 60_000 });
    const second = feed.nextChange({ timeoutMs: 60_000 });
    expect(() => feed.publish(needed('op:chat-1', 1))).not.toThrow();
    expect(await Promise.all([first, second])).toEqual(['changed', 'changed']);
  });

  test('settles at once when the feed is turned off, and when it already is', async () => {
    const { feed } = feedAt();
    const change = feed.nextChange({ timeoutMs: 60_000 });
    feed.stop();
    expect(await change).toBe('changed');
    expect(await feed.nextChange({ timeoutMs: 60_000 })).toBe('changed');
    expect(feed.waiters).toBe(0);
  });

  test('gives up when its budget runs out or its request is cancelled, and stops waiting', async () => {
    const { feed } = feedAt();
    expect(await feed.nextChange({ timeoutMs: 5 })).toBe('timeout');
    const controller = new AbortController();
    const change = feed.nextChange({
      timeoutMs: 60_000,
      signal: controller.signal,
    });
    controller.abort();
    expect(await change).toBe('aborted');
    expect(
      await feed.nextChange({ timeoutMs: 60_000, signal: controller.signal }),
    ).toBe('aborted');
    expect(feed.waiters).toBe(0);
  });
});

describe('poll slots', () => {
  test('one credential holds at most four, Station sixteen in all, and a released slot is free again', () => {
    const { feed } = feedAt();
    const slots = Array.from({ length: POLLS_PER_CREDENTIAL }, () =>
      feed.acquire('credential-a'),
    );
    expect(slots.every((slot) => slot.kind === 'held')).toBe(true);
    expect(feed.acquire('credential-a')).toEqual({
      kind: 'capacity',
      scope: 'credential',
    });
    // Other credentials fill the rest.
    const others = Array.from(
      { length: POLLS_IN_ALL - POLLS_PER_CREDENTIAL },
      (_unused, n) => feed.acquire(`credential-${Math.floor(n / 4) + 1}`),
    );
    expect(others.every((slot) => slot.kind === 'held')).toBe(true);
    expect(feed.activePolls).toBe(POLLS_IN_ALL);
    expect(feed.acquire('credential-z')).toEqual({
      kind: 'capacity',
      scope: 'station',
    });
    for (const slot of [...slots, ...others])
      if (slot.kind === 'held') {
        slot.release();
        // Releasing twice gives nothing back twice.
        slot.release();
      }
    expect(feed.activePolls).toBe(0);
    expect(feed.acquire('credential-a').kind).toBe('held');
  });
});

describe('the feed follows its preview', () => {
  const completed = (threadId: string, n: number) =>
    runtimeEvent({ method: 'turn.completed', threadId, turnId: TURN(n) });

  test('on, the orchestration event channel fills it; other channels do not', () => {
    const { bus, feed, emit } = fromBus();
    emit(completed('op:chat-1', 1));
    bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, {
      event: completed('op:chat-1', 2),
    });
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {});
    emit(completed('ben:chat-1', 3));
    expect(read(feed).milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'op:chat-1',
        occurredAt: expect.any(String),
      },
    ]);
  });

  test('turned off and on again while idle, nothing is left: not the rows, not a subscription', () => {
    const subscribed = new Set<unknown>();
    const bus = {
      subscribe: (listener: unknown) => {
        subscribed.add(listener);
        return () => subscribed.delete(listener);
      },
    };
    const { feed } = feedAt();
    feed.stop();
    const state = { on: true };
    const running = runMilestoneFeed(feed, () => state.on);
    running.addSource(runtimeEventMilestones(bus as never));
    running.sync();
    expect(subscribed.size).toBe(1);
    running.record(() => needed('op:chat-1', 1));
    const before = read(feed).cursor;
    expect(feed.size).toBe(1);
    const generation = feed.generation;

    // The change itself, with no event and no request in between.
    state.on = false;
    running.sync();
    expect([feed.active, feed.size, subscribed.size]).toEqual([false, 0, 0]);

    state.on = true;
    running.sync();
    expect([feed.active, feed.size, subscribed.size]).toEqual([true, 0, 1]);
    expect(feed.generation).not.toBe(generation);
    const page = read(feed, { after: before });
    expect(page.milestones).toEqual([]);
    // The reader that was following is told the feed started over.
    expect(page.missed).toEqual({ reason: 'restarted' });
  });

  test('off, a source that calls in is not asked for its moment: nothing is read or resolved', () => {
    const { feed } = feedAt();
    feed.stop();
    const state = { on: false };
    const enabled = vi.fn(() => state.on);
    const running = runMilestoneFeed(feed, enabled);
    running.sync();
    enabled.mockClear();
    const resolve = vi.fn(() => needed('op:chat-1', 1));
    running.record(resolve);
    expect(resolve).not.toHaveBeenCalled();
    // Not even the preview is asked.
    expect(enabled).not.toHaveBeenCalled();
    expect(feed.size).toBe(0);

    state.on = true;
    running.sync();
    running.record(resolve);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(feed.size).toBe(1);
    // A source that has nothing to say, or fails, publishes nothing.
    running.record(() => undefined);
    expect(() =>
      running.record(() => {
        throw new Error('records unavailable');
      }),
    ).not.toThrow();
    expect(feed.size).toBe(1);
  });

  test('work begun before the feed was turned off cannot publish into the next run', async () => {
    const { feed } = feedAt();
    feed.stop();
    const state = { on: true };
    const running = runMilestoneFeed(feed, () => state.on);
    let late!: (fact: MilestoneFact) => void;
    let subscriptions = 0;
    running.addSource((record) => {
      subscriptions += 1;
      // Keep the first run's way in, as a source with work in flight does.
      late ??= record;
      return () => {
        subscriptions -= 1;
      };
    });
    running.sync();
    state.on = false;
    running.sync();
    expect(subscriptions).toBe(0);
    state.on = true;
    running.sync();
    // The work begun in the earlier run completes now.
    late(needed('op:chat-1', 1));
    expect(feed.size).toBe(0);
  });

  test('nothing the feed or a source throws reaches the publisher', () => {
    const bus = new EventBus();
    const feed = new MilestoneFeed({
      isOperatorSession: () => {
        throw new Error('records unavailable');
      },
    });
    const running = runMilestoneFeed(feed, () => true);
    running.addSource(runtimeEventMilestones(bus));
    running.addSource(() => {
      throw new Error('cannot subscribe');
    });
    running.sync();
    const others: string[] = [];
    bus.subscribe((frame) => void others.push(frame.event));
    expect(() =>
      bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
        event: completed('op:chat-1', 1),
      }),
    ).not.toThrow();
    expect(others).toEqual([SERVER_EVENTS.ORCHESTRATION_EVENT]);
    expect(() => running.record(() => needed('op:chat-1', 2))).not.toThrow();
  });
});
