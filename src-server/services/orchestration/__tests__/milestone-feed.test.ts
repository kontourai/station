import {
  MILESTONE_KINDS,
  type Milestone,
} from '@kontourai/station-contracts/milestone-feed';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import type {
  SchedulerJob,
  SchedulerLogEntry,
} from '@kontourai/station-contracts/scheduler';
import { describe, expect, test, vi } from 'vitest';
import { EventBus } from '../event-bus.js';
import {
  type MilestoneFact,
  MilestoneFeed,
  type MilestoneRow,
  milestoneOfRow,
  runMilestoneFeed,
  runtimeEventMilestones,
  scheduledRunMilestones,
  settledScheduledRun,
} from '../milestone-feed.js';

/** The numbers the API reference states. */
const PARTITION_CAPACITY = 500;
const MAX_PARTITIONS = 64;
const READERS_PER_READER = 4;
const CURSOR_WIDTH = 51;

/** A Session id names its owner before the colon: `ana:chat-1`. */
const ownerOf = (sessionId: string) => sessionId.split(':')[0]!;

/** A feed on a clock the test owns, already turned on. */
function feedAt(
  options: { partitionCapacity?: number; maxPartitions?: number } = {},
) {
  const clock = { now: 1_800_000_000_000 };
  const feed = new MilestoneFeed({
    now: () => clock.now,
    ...options,
    ownerOf,
    conversationOf: (sessionId) => `conversation-of-${ownerOf(sessionId)}`,
    projectOf: (sessionId) =>
      sessionId.includes('p1-') ? 'project-1' : undefined,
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

/** A reader of `owners`, who may see every row `sees` admits. */
const read = (
  feed: MilestoneFeed,
  owners: string | readonly string[],
  options: {
    after?: string;
    limit?: number;
    binding?: string;
    sees?: (row: MilestoneRow) => boolean;
  } = {},
) => {
  const list = typeof owners === 'string' ? [owners] : owners;
  return feed.read({
    limit: options.limit ?? 50,
    binding: options.binding ?? list.join(','),
    rules: {
      owners: list,
      project: (row) =>
        (options.sees ?? (() => true))(row)
          ? milestoneOfRow(row, true)
          : undefined,
    },
    ...(options.after !== undefined ? { after: options.after } : {}),
  });
};
const requestsOf = (page: { milestones: readonly Milestone[] }) =>
  page.milestones.map((milestone) => milestone.requestId);

/** A runtime event as the engines publish it. */
const runtimeEvent = (
  fields: Record<string, unknown> & { method: string },
): CanonicalRuntimeEvent =>
  ({
    eventId: 'event-1',
    provider: 'codex',
    threadId: 'ana:chat-1',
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
  const [milestone, ...rest] = read(feed, 'ana').milestones;
  expect(rest).toEqual([]);
  if (!milestone) return undefined;
  const { occurredAt: _occurredAt, ...fact } = milestone;
  return fact;
}

describe('what counts as a milestone', () => {
  const base = {
    sessionId: 'ana:chat-1',
    conversationId: 'conversation-of-ana',
  };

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
    expect(
      read(feed, 'ana').milestones.map((milestone) => milestone.kind),
    ).toEqual(['turn.failed', 'turn.finished']);
  });
});

describe('a milestone carries ids and times only', () => {
  const SECRETS = {
    outputText: 'The answer is forty-two and here is the plan',
    title: 'Delete the production database',
    description: 'rm -rf of the customer folder',
    toolOutput: 'stdout: password=hunter2',
    path: 'fixture-folder/secret/notes.md',
    person: 'Fixture Person Name',
    login: 'fixture-person-login',
  };

  test('nothing an event says in words reaches the serialized milestone', () => {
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
    const { milestones } = read(feed, 'ana');
    expect(milestones.map((milestone) => milestone.kind)).toEqual([
      'turn.finished',
      'turn.stopped',
      'turn.failed',
      'person.needed',
    ]);
    const serialized = JSON.stringify(milestones);
    for (const [name, secret] of Object.entries(SECRETS))
      expect([name, serialized.includes(secret)]).toEqual([name, false]);
    // Every field is one this contract names: no position and no turn id.
    const allowed = new Set([
      'kind',
      'sessionId',
      'conversationId',
      'projectId',
      'requestId',
      'pullRequest',
      'runId',
      'occurredAt',
    ]);
    for (const milestone of milestones) {
      expect(Object.keys(milestone).filter((key) => !allowed.has(key))).toEqual(
        [],
      );
      expect(MILESTONE_KINDS).toContain(milestone.kind);
    }
  });

  test('an id past the bound, shaped like a path, or written as a sentence is left out; a turn id is never carried', () => {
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
    // Whoever issued it, a turn id does not leave the server.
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
        threadId: 'ana:../../etc',
        turnId: TURN(9),
      }),
    );
    const { milestones } = read(feed, 'ana');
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

  test('a pull request moment carries its number, never its repository or owner', () => {
    const { feed } = feedAt();
    const row = feed.publish({
      kind: 'pull-request.feedback-waiting',
      scope: 'conversation',
      sessionId: 'ana:chat-1',
      conversationId: 'conversation-9',
      pullRequestRef: '5868',
    })!;
    expect(milestoneOfRow(row, true)).toEqual({
      kind: 'pull-request.feedback-waiting',
      sessionId: 'ana:chat-1',
      conversationId: 'conversation-9',
      pullRequest: { ref: '5868' },
      occurredAt: expect.any(String),
    });
    // Without the conversation, its id is left out.
    expect(milestoneOfRow(row, false).conversationId).toBeUndefined();
  });

  test('a milestone’s time is the clock when it was published, whatever else was', () => {
    const { feed, tick } = feedAt();
    feed.publish(needed('ana:chat-1', 1));
    for (let n = 0; n < 5; n += 1) feed.publish(needed('ben:chat-1', n));
    feed.publish(needed('ana:chat-1', 2));
    tick(250);
    feed.publish(needed('ana:chat-1', 3));
    expect(
      read(feed, 'ana').milestones.map((milestone) => milestone.occurredAt),
    ).toEqual([
      '2027-01-15T08:00:00.000Z',
      '2027-01-15T08:00:00.000Z',
      '2027-01-15T08:00:00.250Z',
    ]);
  });
});

describe('rows are read in the order they were published', () => {
  test('a clock that moves backward cannot make a poll with limit one skip or reorder a row', () => {
    const { feed, clock } = feedAt();
    feed.publish(needed('ana:one', 1));
    clock.now -= 60_000;
    feed.publish(needed('ana:two', 2));
    clock.now += 120_000;
    feed.publish(needed('ana:three', 3));
    clock.now -= 300_000;
    feed.publish(needed('ana:four', 4));
    const seen: (string | undefined)[] = [];
    let after: string | undefined;
    for (let n = 0; n < 6; n += 1) {
      const page = read(feed, 'ana', {
        limit: 1,
        ...(after ? { after } : {}),
      });
      seen.push(...requestsOf(page));
      expect(page.missed).toBeUndefined();
      after = page.cursor;
    }
    expect(seen).toEqual(['r1', 'r2', 'r3', 'r4']);
  });

  test('a reader of two owners reads their rows in one order, the order published', () => {
    const { feed, clock } = feedAt();
    feed.publish(needed('ana:chat', 1));
    clock.now -= 5_000;
    feed.publish(needed('device:chat', 2));
    feed.publish(needed('ana:chat', 3));
    feed.publish(needed('ben:chat', 4));
    expect(requestsOf(read(feed, ['ana', 'device']))).toEqual([
      'r1',
      'r2',
      'r3',
    ]);
  });
});

describe('each owner has a partition of their own', () => {
  test('another owner’s burst never tells a reader it missed anything, and changes nothing it sees', () => {
    const { feed } = feedAt({ partitionCapacity: 3 });
    feed.publish(needed('ana:chat-1', 1));
    const before = read(feed, 'ana');
    for (let n = 0; n < 50; n += 1) feed.publish(needed('ben:chat-1', n));
    const after = read(feed, 'ana', { after: before.cursor });
    expect(after.missed).toBeUndefined();
    expect(after.milestones).toEqual([]);
    // What Ana reads from the start is the same as before the burst.
    expect(read(feed, 'ana').milestones).toEqual(before.milestones);
    // Ben, who published past his partition's bound, is the one behind.
    const ben = read(feed, 'ben');
    expect(requestsOf(ben)).toEqual(['r47', 'r48', 'r49']);
  });

  test('a partition holds a fixed number of rows, each partition its own', () => {
    const { feed } = feedAt({ partitionCapacity: 2 });
    for (let n = 1; n <= 5; n += 1) feed.publish(needed('ana:chat-1', n));
    feed.publish(needed('ben:chat-1', 1));
    expect(requestsOf(read(feed, 'ana'))).toEqual(['r4', 'r5']);
    expect(requestsOf(read(feed, 'ben'))).toEqual(['r1']);
    expect(feed.size).toBe(3);
  });

  test('by default a partition holds five hundred rows', () => {
    const { feed } = feedAt();
    for (let n = 0; n < PARTITION_CAPACITY + 7; n += 1)
      feed.publish(needed('ana:chat-1', n));
    expect(feed.size).toBe(PARTITION_CAPACITY);
  });

  test('at the cap a new owner gets no partition: nothing of theirs is kept, their readers are told, and nobody else is touched', () => {
    const { feed } = feedAt({ maxPartitions: 2 });
    feed.publish(needed('ana:chat', 1));
    feed.publish(needed('ben:chat', 2));
    const anaBefore = read(feed, 'ana');
    const benBefore = read(feed, 'ben');
    const cyBefore = read(feed, 'cy');
    expect(cyBefore.missed).toBeUndefined();

    expect(feed.publish(needed('cy:chat', 3))).toBeUndefined();
    expect([feed.partitionCount, feed.size]).toEqual([2, 2]);
    // The owner without a partition is told, once, and from a first read.
    const cy = read(feed, 'cy', { after: cyBefore.cursor });
    expect([cy.milestones, cy.missed]).toEqual([[], { reason: 'behind' }]);
    expect(read(feed, 'cy', { after: cy.cursor }).missed).toBeUndefined();
    expect(read(feed, 'cy').missed).toEqual({ reason: 'behind' });
    // The existing owners keep their rows, their place and their silence.
    for (const [owner, before] of [
      ['ana', anaBefore],
      ['ben', benBefore],
    ] as const) {
      expect(read(feed, owner).milestones).toEqual(before.milestones);
      const next = read(feed, owner, { after: before.cursor });
      expect([owner, next.milestones, next.missed]).toEqual([
        owner,
        [],
        undefined,
      ]);
    }
    // And they still publish into their own partitions.
    feed.publish(needed('ana:chat', 4));
    expect(requestsOf(read(feed, 'ana', { after: anaBefore.cursor }))).toEqual([
      'r4',
    ]);
  });

  test('by default the feed holds sixty-four partitions', () => {
    const { feed } = feedAt();
    for (let n = 0; n < MAX_PARTITIONS + 5; n += 1)
      feed.publish(needed(`owner${n}:chat`, 1));
    expect(feed.partitionCount).toBe(MAX_PARTITIONS);
    // The first sixty-four are all still there.
    expect(requestsOf(read(feed, 'owner0'))).toEqual(['r1']);
    expect(requestsOf(read(feed, `owner${MAX_PARTITIONS - 1}`))).toEqual([
      'r1',
    ]);
    expect(read(feed, `owner${MAX_PARTITIONS}`).missed).toEqual({
      reason: 'behind',
    });
  });

  test('a Session with no recorded owner is readable by no one, so its moments are not kept', () => {
    const feed = new MilestoneFeed({ ownerOf: () => undefined });
    feed.start();
    expect(feed.publish(needed('ana:chat-1', 1))).toBeUndefined();
    expect(feed.size).toBe(0);
  });
});

describe('a cursor', () => {
  test('has one width, however much the feed has published', () => {
    const { feed } = feedAt();
    const widths = new Set<number>();
    for (let n = 1; n <= 1_200; n += 1) {
      feed.publish(needed('ana:chat', n));
      if (n % 7 === 0)
        widths.add(read(feed, 'ana', { limit: 1 }).cursor.length);
    }
    widths.add(read(feed, 'ana').cursor.length);
    widths.add(read(feed, 'nobody').cursor.length);
    expect([...widths]).toEqual([CURSOR_WIDTH]);
  });

  test('says nothing readable, and two for the same place differ', () => {
    const { feed } = feedAt();
    feed.publish(needed('ana:chat-1', 1));
    const one = read(feed, 'ana').cursor;
    const two = read(feed, 'ana').cursor;
    expect(one).toMatch(/^m3\.[A-Za-z0-9_-]{48}$/u);
    expect(one).not.toBe(two);
    const body = Buffer.from(one.slice(3), 'base64url').toString('latin1');
    // Whole words only: single bytes of a random nonce prove nothing.
    for (const text of ['ana:', 'chat-1']) expect(body).not.toContain(text);
    // Both continue from the same place.
    expect(read(feed, 'ana', { after: one }).milestones).toEqual([]);
    expect(read(feed, 'ana', { after: two }).missed).toBeUndefined();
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
      feed.publish(needed('ana:chat-1', 1));
      feed.publish(needed('ana:chat-1', 2));
      const good = read(feed, 'ana').cursor;
      const page = read(feed, 'ana', { after: make(good) });
      expect(page.missed).toEqual({ reason: 'restarted' });
      // Never a reseed and never a skip: everything held, said to be so.
      expect(requestsOf(page)).toEqual(['r1', 'r2']);
      expect(read(feed, 'ana', { after: page.cursor })).toMatchObject({
        milestones: [],
      });
      expect(read(feed, 'ana', { after: page.cursor }).missed).toBeUndefined();
    },
  );

  test('issued to one reader is not another reader’s, and one filter’s is not another’s', () => {
    const { feed } = feedAt();
    feed.publish(needed('ana:chat-1', 1));
    feed.publish(needed('ben:chat-1', 2));
    const ana = read(feed, 'ana', { binding: 'ana\n' });
    expect(ana.missed).toBeUndefined();
    // Ben presents Ana's cursor.
    const ben = read(feed, 'ben', { binding: 'ben\n', after: ana.cursor });
    expect([requestsOf(ben), ben.missed]).toEqual([
      ['r2'],
      { reason: 'restarted' },
    ]);
    // Ana presents her own cursor with another filter.
    const narrowed = read(feed, 'ana', {
      binding: 'ana\nproject-1',
      after: ana.cursor,
    });
    expect([requestsOf(narrowed), narrowed.missed]).toEqual([
      ['r1'],
      { reason: 'restarted' },
    ]);
    // With the binding it was issued to, it continues.
    expect(
      read(feed, 'ana', { binding: 'ana\n', after: ana.cursor }).missed,
    ).toBeUndefined();
  });

  test('from another feed (another boot) reads `missed: restarted`', () => {
    const earlier = feedAt();
    earlier.feed.publish(needed('ana:chat-1', 1));
    const stale = read(earlier.feed, 'ana').cursor;
    const { feed } = feedAt();
    feed.publish(needed('ana:chat-1', 7));
    const page = read(feed, 'ana', { after: stale });
    expect([requestsOf(page), page.missed]).toEqual([
      ['r7'],
      { reason: 'restarted' },
    ]);
  });
});

describe('a reader that falls behind is told', () => {
  test('a cursor older than what its partition holds reads `missed: behind` and restarts from the earliest held', () => {
    const { feed } = feedAt({ partitionCapacity: 3 });
    feed.publish(needed('ana:chat-1', 1));
    const first = read(feed, 'ana');
    for (let n = 2; n <= 6; n += 1) feed.publish(needed('ana:chat-1', n));
    const page = read(feed, 'ana', { after: first.cursor });
    expect(page.missed).toEqual({ reason: 'behind' });
    expect(requestsOf(page)).toEqual(['r4', 'r5', 'r6']);
    expect(read(feed, 'ana', { after: page.cursor }).missed).toBeUndefined();
  });

  test('a reader that keeps up is never told it missed anything', () => {
    const { feed } = feedAt({ partitionCapacity: 3 });
    let after: string | undefined;
    for (let n = 1; n <= 20; n += 1) {
      feed.publish(needed('ana:chat-1', n));
      const page = read(feed, 'ana', after ? { after } : {});
      expect([n, page.missed]).toEqual([n, undefined]);
      expect(requestsOf(page)).toEqual([`r${n}`]);
      after = page.cursor;
    }
  });

  test('a first read is not told about rows dropped before it', () => {
    const { feed } = feedAt({ partitionCapacity: 2 });
    for (let n = 1; n <= 5; n += 1) feed.publish(needed('ana:chat-1', n));
    const page = read(feed, 'ana');
    expect([requestsOf(page), page.missed]).toEqual([['r4', 'r5'], undefined]);
  });

  test('a page that fills resumes after its last milestone and loses none', () => {
    const { feed } = feedAt();
    for (let n = 1; n <= 7; n += 1) feed.publish(needed('ana:chat-1', n));
    const seen: (string | undefined)[] = [];
    let after: string | undefined;
    for (let n = 0; n < 4; n += 1) {
      const page = read(feed, 'ana', { limit: 3, ...(after ? { after } : {}) });
      seen.push(...requestsOf(page));
      after = page.cursor;
    }
    expect(seen).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7']);
  });
});

describe('inside a partition, a row the reader may not see leaves no trace in what is returned', () => {
  const hidden = (row: MilestoneRow) => !row.sessionId.includes('hidden');

  test('it is not returned, and the reader’s rule is asked once per row when it reads', () => {
    const { feed } = feedAt();
    feed.publish(needed('ana:chat-1', 1));
    feed.publish(needed('ana:hidden', 2));
    feed.publish(needed('ana:chat-1', 3));
    const asked: string[] = [];
    const page = read(feed, 'ana', {
      sees: (row) => {
        asked.push(row.requestId!);
        return hidden(row);
      },
    });
    expect(requestsOf(page)).toEqual(['r1', 'r3']);
    expect(asked).toEqual(['r1', 'r2', 'r3']);
    expect(JSON.stringify(page)).not.toContain('hidden');
  });

  test('hidden rows between two visible ones change neither of them', () => {
    const plain = feedAt();
    plain.feed.publish(needed('ana:chat-1', 1));
    plain.feed.publish(needed('ana:chat-1', 3));
    const mixed = feedAt();
    mixed.feed.publish(needed('ana:chat-1', 1));
    for (let n = 0; n < 9; n += 1) mixed.feed.publish(needed('ana:hidden', n));
    mixed.feed.publish(needed('ana:chat-1', 3));
    expect(read(mixed.feed, 'ana', { sees: hidden }).milestones).toEqual(
      read(plain.feed, 'ana').milestones,
    );
  });

  test('what remains: a reader behind in its own partition is told, even when it could have read none of what it missed', () => {
    const { feed } = feedAt({ partitionCapacity: 2 });
    feed.publish(needed('ana:chat-1', 1));
    const first = read(feed, 'ana', { sees: hidden });
    for (let n = 0; n < 5; n += 1) feed.publish(needed('ana:hidden', n));
    const page = read(feed, 'ana', { sees: hidden, after: first.cursor });
    expect([page.milestones, page.missed]).toEqual([[], { reason: 'behind' }]);
  });

  test('a rule that throws hides the row and nothing else', () => {
    const { feed } = feedAt();
    feed.publish(needed('ana:chat-1', 1));
    feed.publish(needed('ana:chat-1', 2));
    const page = read(feed, 'ana', {
      sees: (row) => {
        if (row.requestId === 'r1') throw new Error('records unavailable');
        return true;
      },
    });
    expect(requestsOf(page)).toEqual(['r2']);
  });
});

describe('waiting for the next change', () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  test('settles when one of the reader’s owners publishes, and not when another owner does', async () => {
    const { feed } = feedAt();
    let outcome: string | undefined;
    void feed
      .nextChange({ owners: ['ana'], timeoutMs: 60_000 })
      .then((value) => {
        outcome = value;
      });
    feed.publish(needed('ben:chat-1', 1));
    await settle();
    expect(outcome).toBeUndefined();
    feed.publish(needed('ana:chat-1', 2));
    await settle();
    expect(outcome).toBe('changed');
  });

  test('settles for the owner refused a partition, so its reader learns', async () => {
    const { feed } = feedAt({ maxPartitions: 1 });
    feed.publish(needed('ana:chat', 1));
    const change = feed.nextChange({ owners: ['cy'], timeoutMs: 60_000 });
    feed.publish(needed('cy:chat', 2));
    expect(await change).toBe('changed');
  });

  test('settles at once when the feed is turned off, and when it already is', async () => {
    const { feed } = feedAt();
    const change = feed.nextChange({ owners: ['ana'], timeoutMs: 60_000 });
    feed.stop();
    expect(await change).toBe('changed');
    expect(await feed.nextChange({ owners: ['ana'], timeoutMs: 60_000 })).toBe(
      'changed',
    );
  });

  test('gives up when its budget runs out or its request is cancelled', async () => {
    const { feed } = feedAt();
    expect(await feed.nextChange({ owners: ['ana'], timeoutMs: 5 })).toBe(
      'timeout',
    );
    const controller = new AbortController();
    const change = feed.nextChange({
      owners: ['ana'],
      timeoutMs: 60_000,
      signal: controller.signal,
    });
    controller.abort();
    expect(await change).toBe('aborted');
  });

  test('one publish wakes every waiting reader of that owner', async () => {
    const { feed } = feedAt();
    const first = feed.nextChange({ owners: ['ana'], timeoutMs: 60_000 });
    const second = feed.nextChange({ owners: ['ana'], timeoutMs: 60_000 });
    expect(() => feed.publish(needed('ana:chat-1', 1))).not.toThrow();
    expect(await Promise.all([first, second])).toEqual(['changed', 'changed']);
  });

  test('one reader holds at most four slots, and a released slot is free again', () => {
    const { feed } = feedAt();
    const slots = Array.from({ length: READERS_PER_READER }, () =>
      feed.acquire('person:ana'),
    );
    expect(slots.every((slot) => slot.kind === 'held')).toBe(true);
    expect(feed.acquire('person:ana')).toEqual({
      kind: 'capacity',
      scope: 'reader',
    });
    expect(feed.acquire('person:ben').kind).toBe('held');
    for (const slot of slots) if (slot.kind === 'held') slot.release();
    expect(feed.activeReaders).toBe(1);
    expect(feed.acquire('person:ana').kind).toBe('held');
  });
});

describe('the feed follows its preview', () => {
  const completed = (threadId: string, n: number) =>
    runtimeEvent({ method: 'turn.completed', threadId, turnId: TURN(n) });

  test('on, the orchestration event channel fills it; other channels do not', () => {
    const { bus, feed, emit } = fromBus();
    emit(completed('ana:p1-chat', 1));
    bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, {
      event: completed('ana:p1-chat', 2),
    });
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {});
    expect(read(feed, 'ana').milestones).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'ana:p1-chat',
        conversationId: 'conversation-of-ana',
        projectId: 'project-1',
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
    running.record(() => needed('ana:chat-1', 1));
    const before = read(feed, 'ana').cursor;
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
    const page = read(feed, 'ana', { after: before });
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
    const resolve = vi.fn(() => needed('ana:chat-1', 1));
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
    let send!: (data: string) => void;
    let settleRun!: (run: never) => void;
    const settledRun = vi.fn(
      () =>
        new Promise<never>((resolve) => {
          settleRun = resolve;
        }),
    );
    let subscriptions = 0;
    running.addSource(
      scheduledRunMilestones({
        subscribe: (listener) => {
          subscriptions += 1;
          send = listener;
          return () => {
            subscriptions -= 1;
          };
        },
        settledRun,
      }),
    );
    running.sync();
    send(JSON.stringify({ event: 'job.completed', job: 'j', id: 'run-1' }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(settledRun).toHaveBeenCalledTimes(1);
    state.on = false;
    running.sync();
    expect(subscriptions).toBe(0);
    state.on = true;
    running.sync();
    // The lookup begun in the earlier run completes now.
    settleRun({
      conversationId: 'conversation-1',
      sessionId: 'ana:chat-1',
      run: { providerId: 'built-in', jobName: 'j' },
    } as never);
    await new Promise((resolve) => setImmediate(resolve));
    expect(feed.size).toBe(0);
  });

  test('nothing the feed or a source throws reaches the publisher', () => {
    const bus = new EventBus();
    const feed = new MilestoneFeed({
      ownerOf: () => {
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
        event: completed('ana:chat-1', 1),
      }),
    ).not.toThrow();
    expect(others).toEqual([SERVER_EVENTS.ORCHESTRATION_EVENT]);
    expect(() => running.record(() => needed('ana:chat-1', 2))).not.toThrow();
  });
});

describe('a scheduled run', () => {
  const JOB: SchedulerJob = {
    name: 'nightly',
    provider: 'built-in',
    prompt: 'p',
    enabled: true,
    unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-1' },
  };
  const ENTRY: SchedulerLogEntry = {
    id: 'run-1',
    job: 'nightly',
    jobId: 'job-1',
    startedAt: '2026-11-01T10:00:00.000Z',
    success: true,
  };
  const scheduler = (
    job: SchedulerJob,
    entry: SchedulerLogEntry,
    output?: string,
  ) => ({
    listJobs: async () => [job],
    getJobLogs: async () => [entry],
    readOutputRef: vi.fn(async () => {
      if (output === undefined) throw new Error('no output');
      return output;
    }),
  });
  const current = (conversationId: string) => `session-of-${conversationId}`;

  test('is attributed to the chat its own record names, not the job’s target when it settles, and keeps the job’s name, not the job', async () => {
    // Claimed for chat B; the job was retargeted to chat A while it ran.
    const settled = await settledScheduledRun(
      scheduler(
        { ...JOB, target: { kind: 'conversation', conversationId: 'chat-a' } },
        {
          ...ENTRY,
          runTarget: { kind: 'conversation', conversationId: 'chat-b' },
        },
      ),
      current,
      'nightly',
      'run-1',
    );
    expect(settled).toEqual({
      conversationId: 'chat-b',
      sessionId: 'session-of-chat-b',
      run: {
        providerId: 'built-in',
        jobName: 'nightly',
        jobId: 'job-1',
        runTarget: { kind: 'conversation', conversationId: 'chat-b' },
      },
    });
  });

  test('a Project schedule’s run is attributed to the Task chat its stored output names', async () => {
    const source = scheduler(
      { ...JOB, projectId: 'project-1' },
      { ...ENTRY, runTarget: null, output: 'runs/run-1.out' },
      JSON.stringify({
        projectId: 'project-1',
        taskId: 'task-1',
        conversationId: 'conversation-task-1',
        sessionId: 'session-task-1',
      }),
    );
    expect(
      await settledScheduledRun(source, current, 'nightly', 'run-1'),
    ).toMatchObject({
      conversationId: 'conversation-task-1',
      sessionId: 'session-of-conversation-task-1',
      run: { providerId: 'built-in', jobName: 'nightly', runTarget: null },
    });
  });

  test.each([
    ['a file run', { ...JOB }, { ...ENTRY, runTarget: null }],
    [
      'a Project run that stored no output (it failed)',
      { ...JOB, projectId: 'project-1' },
      { ...ENTRY, runTarget: null, success: false },
    ],
    [
      'a dedicated target that never started its chat',
      { ...JOB },
      { ...ENTRY, runTarget: { kind: 'dedicated', agent: 'a' } },
    ],
    ['a run from before targets were recorded', { ...JOB }, { ...ENTRY }],
  ] as const)(
    '%s names no chat, so nothing is published',
    async (_name, job, entry) => {
      expect(
        await settledScheduledRun(
          scheduler(job as SchedulerJob, entry as SchedulerLogEntry),
          current,
          'nightly',
          'run-1',
        ),
      ).toBeUndefined();
    },
  );

  test('the frames the scheduler broadcasts become conversation-scoped milestones carrying the run’s read facts', async () => {
    const { feed } = feedAt();
    const running = runMilestoneFeed(feed, () => true);
    let send!: (data: string) => void;
    running.addSource(
      scheduledRunMilestones({
        subscribe: (listener) => {
          send = listener;
          return () => {};
        },
        settledRun: async (job, runId) =>
          job === 'nightly'
            ? {
                conversationId: 'conversation-1',
                sessionId: 'ana:chat-1',
                run: {
                  providerId: 'built-in',
                  jobName: 'nightly',
                  jobId: 'job-1',
                  runTarget: null,
                },
              }
            : runId === 'run-throws'
              ? Promise.reject(new Error('storage unavailable'))
              : undefined,
      }),
    );
    for (const frame of [
      { event: 'job.started', job: 'nightly', id: 'run-0' },
      { event: 'job.completed', job: 'nightly', id: 'run-1', success: true },
      {
        event: 'job.failed',
        job: 'nightly',
        id: 'run-2',
        error: 'The engine said something private',
      },
      { event: 'job.completed', job: 'file-run', id: 'run-3' },
      { event: 'job.completed', job: 'other', id: 'run-throws' },
    ])
      expect(() => send(JSON.stringify(frame))).not.toThrow();
    expect(() => send('not json')).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    const rows: MilestoneRow[] = [];
    read(feed, 'ana', { sees: (row) => rows.push(row) > 0 });
    expect(feed.holdsRun(['ana'])).toBe(true);
    expect(feed.holdsRun(['ben'])).toBe(false);
    expect(
      rows.map(({ kind, scope, sessionId, conversationId, runId, run }) => [
        kind,
        scope,
        sessionId,
        conversationId,
        runId,
        run?.jobId,
      ]),
    ).toEqual([
      [
        'run.finished',
        'conversation',
        'ana:chat-1',
        'conversation-1',
        'run-1',
        'job-1',
      ],
      [
        'run.failed',
        'conversation',
        'ana:chat-1',
        'conversation-1',
        'run-2',
        'job-1',
      ],
    ]);
    // What only the server reads is never part of a milestone.
    const sent = JSON.stringify(rows.map((row) => milestoneOfRow(row, true)));
    for (const text of ['private', 'nightly', 'job-1', 'built-in'])
      expect([text, sent.includes(text)]).toEqual([text, false]);
  });
});
