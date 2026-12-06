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
import {
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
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
import {
  type OrchestrationStreamPresenceSubject,
  orchestrationStreamPresenceSubjectForSession,
  orchestrationStreamPresenceSubjectFromAuthority,
  sameOrchestrationStreamPresenceSubject,
} from '../orchestration-stream-presence.js';

/** The numbers the API reference states. */
const PARTITION_CAPACITY = 500;
const MAX_PARTITIONS = 64;
const READERS_PER_READER = 4;

/** A Session id names its owner before the colon: `ana:chat-1`. */
const ownerOf = (sessionId: string) => sessionId.split(':')[0]!;
const subject = (owner: string) =>
  orchestrationStreamPresenceSubjectForSession(owner);

/** A feed on a clock the test owns, already turned on. */
function feedAt(
  options: { partitionCapacity?: number; maxPartitions?: number } = {},
) {
  let now = 1_800_000_000_000;
  const feed = new MilestoneFeed({
    now: () => now,
    ...options,
    partitionOf: (sessionId) => subject(ownerOf(sessionId)),
    conversationOf: (sessionId) => `conversation-of-${ownerOf(sessionId)}`,
    projectOf: (sessionId) =>
      sessionId.includes('p1-') ? 'project-1' : undefined,
  });
  feed.start();
  return {
    feed,
    tick: (ms = 1) => {
      now += ms;
    },
  };
}

/** A reader who owns everything `owner` owns, and may see every row of it. */
const reader = (
  owner: string,
  sees: (row: MilestoneRow) => boolean = () => true,
) => ({
  rules: () => ({
    reads: (partition: OrchestrationStreamPresenceSubject) =>
      sameOrchestrationStreamPresenceSubject(partition, subject(owner)),
    project: (row: MilestoneRow) =>
      sees(row) ? milestoneOfRow(row, true) : undefined,
  }),
});

const TURN = (n: number) => `turn:${String(n).padStart(64, '0')}`;
const finished = (sessionId: string, n: number): MilestoneFact => ({
  kind: 'turn.finished',
  sessionId,
  turnId: TURN(n),
});
const read = (feed: MilestoneFeed, owner: string, after?: string, limit = 50) =>
  feed.read({ ...reader(owner), limit, ...(after ? { after } : {}) });
const turnsOf = (page: { entries: readonly { milestone: Milestone }[] }) =>
  page.entries.map((entry) => entry.milestone.turnId);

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
  const [entry, ...rest] = read(feed, 'ana').entries;
  expect(rest).toEqual([]);
  if (!entry) return undefined;
  const { occurredAt: _occurredAt, ...fact } = entry.milestone;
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
    ).toEqual({ ...base, kind: 'turn.finished', turnId: TURN(1) });
    expect(
      milestoneOf(runtimeEvent({ method: 'runtime.error', turnId: TURN(1) })),
    ).toEqual({ ...base, kind: 'turn.failed', turnId: TURN(1) });
  });

  test.each([
    ['turn.aborted', {}],
    ['turn.completed', { finishReason: 'cancelled' }],
  ])(
    'a stopped turn (%s %o) is turn.stopped, as the Session digest reads it',
    (method, extra) => {
      expect(
        milestoneOf(runtimeEvent({ method, turnId: TURN(1), ...extra })),
      ).toEqual({ ...base, kind: 'turn.stopped', turnId: TURN(1) });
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
      read(feed, 'ana').entries.map((entry) => [
        entry.milestone.kind,
        entry.milestone.turnId,
      ]),
    ).toEqual([
      ['turn.failed', TURN(1)],
      ['turn.finished', TURN(2)],
    ]);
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
    const milestones = read(feed, 'ana').entries.map(
      (entry) => entry.milestone,
    );
    expect(milestones.map((milestone) => milestone.kind)).toEqual([
      'turn.finished',
      'turn.stopped',
      'turn.failed',
      'person.needed',
    ]);
    const serialized = JSON.stringify(milestones);
    for (const [name, secret] of Object.entries(SECRETS))
      expect([name, serialized.includes(secret)]).toEqual([name, false]);
    // Every field is one this contract names: no position among them.
    const allowed = new Set([
      'kind',
      'sessionId',
      'conversationId',
      'projectId',
      'turnId',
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

  test('an id past the bound, shaped like a path, or written as a sentence is left out', () => {
    const { feed, emit } = fromBus();
    emit(
      runtimeEvent({
        method: 'request.opened',
        requestId: 'r'.repeat(513),
        requestType: 'approval',
      }),
    );
    emit(
      runtimeEvent({
        method: 'request.opened',
        requestId: '../../home/someone/notes.md',
        requestType: 'approval',
      }),
    );
    emit(
      runtimeEvent({
        method: 'request.opened',
        requestId: 'please approve this now',
        requestType: 'approval',
      }),
    );
    // An engine's own turn id is free text: only a Station-issued one is kept.
    emit(
      runtimeEvent({
        method: 'turn.completed',
        turnId: 'Please-read-etc-passwd',
      }),
    );
    emit(
      runtimeEvent({
        method: 'turn.completed',
        turnId: '3b9f0c1e-7a52-4d1b-9c0e-2f6a8b7d4e11',
      }),
    );
    // A Session id that is not an id names nothing: no milestone at all.
    emit(
      runtimeEvent({
        method: 'turn.completed',
        threadId: 'ana:../../etc',
        turnId: TURN(9),
      }),
    );
    const milestones = read(feed, 'ana').entries.map(
      (entry) => entry.milestone,
    );
    expect(
      milestones.map(({ kind, requestId, turnId }) => [
        kind,
        requestId,
        turnId,
      ]),
    ).toEqual([
      ['person.needed', undefined, undefined],
      ['person.needed', undefined, undefined],
      ['person.needed', undefined, undefined],
      ['turn.finished', undefined, undefined],
      ['turn.finished', undefined, '3b9f0c1e-7a52-4d1b-9c0e-2f6a8b7d4e11'],
    ]);
    const serialized = JSON.stringify(milestones);
    for (const text of ['rrrrrrrr', 'notes.md', 'approve', 'passwd', 'etc'])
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
    feed.publish(finished('ana:chat-1', 1));
    for (let n = 0; n < 5; n += 1) feed.publish(finished('ben:chat-1', n));
    feed.publish(finished('ana:chat-1', 2));
    tick(250);
    feed.publish(finished('ana:chat-1', 3));
    expect(
      read(feed, 'ana').entries.map((entry) => entry.milestone.occurredAt),
    ).toEqual([
      '2027-01-15T08:00:00.000Z',
      '2027-01-15T08:00:00.000Z',
      '2027-01-15T08:00:00.250Z',
    ]);
  });
});

describe('each owner has a partition of their own', () => {
  test('another owner’s burst never tells a reader it missed anything, and changes nothing it sees', () => {
    const quiet = feedAt({ partitionCapacity: 3 });
    const busy = feedAt({ partitionCapacity: 3 });
    const pages = [quiet, busy].map(({ feed, tick }) => {
      const start = read(feed, 'ana').cursor;
      feed.publish(finished('ana:chat-1', 1));
      tick(1000);
      if (feed === busy.feed)
        for (let n = 0; n < 200; n += 1)
          feed.publish(finished('ben:chat-1', n));
      tick(1000);
      feed.publish(finished('ana:chat-1', 2));
      return read(feed, 'ana', start);
    });
    expect(pages[1]!.missed).toBeUndefined();
    expect(pages[1]!.entries.map((entry) => entry.milestone)).toEqual(
      pages[0]!.entries.map((entry) => entry.milestone),
    );
    // Ben, who did fall behind in his own partition, is told.
    expect(busy.feed.size).toBe(2 + 3);
  });

  test('on a hosted Station the tenant is part of the partition: the same account id in two tenants never meets', () => {
    const tenants = { a: tenantId('tenant-a'), b: tenantId('tenant-b') };
    const registry = {
      tenants: [{ id: tenants.a }, { id: tenants.b }],
    } as never;
    let now = 1_800_000_000_000;
    // A Session id names its tenant, then its owner: `a:ana:chat`.
    const feed = new MilestoneFeed({
      now: () => now,
      partitionCapacity: 3,
      partitionOf: (sessionId) => {
        const [tenant, owner] = sessionId.split(':') as ['a' | 'b', string];
        return orchestrationStreamPresenceSubjectForSession(owner, {
          tenantId: tenants[tenant],
          source: 'session',
        });
      },
    });
    feed.start();
    const hosted = (tenant: 'a' | 'b') => {
      const own = orchestrationStreamPresenceSubjectFromAuthority(
        sessionReadAuthorityFromRequest(
          'ana',
          { tenantId: tenants[tenant] },
          registry,
        ),
      )!;
      return {
        rules: () => ({
          reads: (partition: OrchestrationStreamPresenceSubject) =>
            sameOrchestrationStreamPresenceSubject(partition, own),
          project: (row: MilestoneRow) => milestoneOfRow(row, true),
        }),
      };
    };
    feed.publish(finished('a:ana:chat', 1));
    const start = feed.read({ ...hosted('a'), limit: 10 }).cursor;
    for (let n = 0; n < 40; n += 1) {
      now += 1;
      feed.publish(finished('b:ana:chat', n));
    }
    expect(
      feed.read({ ...hosted('a'), limit: 10, after: start }),
    ).toMatchObject({ entries: [] });
    expect(
      feed.read({ ...hosted('a'), limit: 10, after: start }).missed,
    ).toBeUndefined();
    expect(
      feed
        .read({ ...hosted('b'), limit: 10 })
        .entries.every((entry) => entry.milestone.sessionId === 'b:ana:chat'),
    ).toBe(true);
    expect(feed.partitionCount).toBe(2);
  });

  test('a partition holds a fixed number of rows, each partition its own', () => {
    const { feed, tick } = feedAt();
    for (let n = 0; n < PARTITION_CAPACITY + 40; n += 1) {
      feed.publish(finished('ana:chat-1', n));
      tick();
    }
    feed.publish(finished('ben:chat-1', 1));
    expect(read(feed, 'ana', undefined, 1000).entries).toHaveLength(
      PARTITION_CAPACITY,
    );
    expect(read(feed, 'ben').entries).toHaveLength(1);
    expect(feed.size).toBe(PARTITION_CAPACITY + 1);
  });

  test('the feed holds a fixed number of partitions; the one published to least recently goes, and only its reader is told', () => {
    const { feed, tick } = feedAt({ maxPartitions: 3 });
    for (const owner of ['ana', 'ben', 'cy']) {
      feed.publish(finished(`${owner}:chat-1`, 1));
      tick();
    }
    const cursors = Object.fromEntries(
      ['ana', 'ben', 'cy'].map((owner) => [owner, read(feed, owner).cursor]),
    );
    tick();
    feed.publish(finished('ben:chat-1', 2));
    tick();
    feed.publish(finished('dee:chat-1', 1));
    expect(feed.partitionCount).toBe(3);
    // Ana's was the least recently published to.
    expect(read(feed, 'ana', cursors.ana).missed).toEqual({ reason: 'behind' });
    expect(read(feed, 'ana', cursors.ana).entries).toEqual([]);
    expect(read(feed, 'ben', cursors.ben).missed).toBeUndefined();
    expect(turnsOf(read(feed, 'ben', cursors.ben))).toEqual([TURN(2)]);
    expect(read(feed, 'cy', cursors.cy).missed).toBeUndefined();
  });

  test('by default the feed holds sixty-four partitions', () => {
    const { feed } = feedAt({ partitionCapacity: 1 });
    for (let n = 0; n < MAX_PARTITIONS + 10; n += 1)
      feed.publish(finished(`owner-${n}:chat`, 1));
    expect(feed.partitionCount).toBe(MAX_PARTITIONS);
  });

  test('a Session with no recorded owner is readable by no one, so its moments are not kept', () => {
    const feed = new MilestoneFeed({ partitionOf: () => undefined });
    feed.start();
    expect(feed.publish(finished('nobody:chat', 1))).toBeUndefined();
    expect(feed.size).toBe(0);
  });
});

describe('a reader that falls behind, or returns after the feed started over, is told', () => {
  test('a cursor older than what its partition holds reads `missed: behind` and restarts from the earliest held', () => {
    const { feed, tick } = feedAt({ partitionCapacity: 3 });
    feed.publish(finished('ana:chat-1', 1));
    const first = read(feed, 'ana');
    expect(first.missed).toBeUndefined();
    for (let n = 2; n <= 6; n += 1) {
      tick();
      feed.publish(finished('ana:chat-1', n));
    }
    expect(feed.isBehind(first.cursor, reader('ana').rules().reads)).toBe(true);
    const behind = read(feed, 'ana', first.cursor);
    expect(turnsOf(behind)).toEqual([TURN(4), TURN(5), TURN(6)]);
    expect(behind.missed).toEqual({ reason: 'behind' });
    // Its start is where a reader told `missed` resumes: the same rows, and
    // no second `missed`.
    const resumed = read(feed, 'ana', behind.start);
    expect(resumed.missed).toBeUndefined();
    expect(turnsOf(resumed)).toEqual([TURN(4), TURN(5), TURN(6)]);
    expect(read(feed, 'ana', behind.cursor)).toMatchObject({ entries: [] });
    expect(read(feed, 'ana', behind.cursor).missed).toBeUndefined();
  });

  test('a reader that keeps up is never told it missed anything', () => {
    const { feed, tick } = feedAt({ partitionCapacity: 3 });
    let after = read(feed, 'ana').cursor;
    const seen: (string | undefined)[] = [];
    for (let n = 1; n <= 12; n += 1) {
      tick();
      feed.publish(finished('ana:chat-1', n));
      const page = read(feed, 'ana', after);
      expect(page.missed).toBeUndefined();
      seen.push(...turnsOf(page));
      after = page.cursor;
    }
    expect(seen).toEqual(Array.from({ length: 12 }, (_, n) => TURN(n + 1)));
  });

  test('a cursor from before a restart reads `missed: restarted`', () => {
    const before = feedAt();
    before.feed.publish(finished('ana:chat-1', 1));
    const old = read(before.feed, 'ana').cursor;
    // A restart: a new feed, with a new key and nothing held.
    const after = feedAt();
    expect(after.feed.acceptsCursor(old)).toBe(true);
    expect(read(after.feed, 'ana', old)).toMatchObject({
      entries: [],
      missed: { reason: 'restarted' },
    });
    after.feed.publish(finished('ana:chat-1', 2));
    const page = read(after.feed, 'ana', old);
    expect(page.missed).toEqual({ reason: 'restarted' });
    expect(turnsOf(page)).toEqual([TURN(2)]);
  });

  test('a page that fills resumes after its last milestone and loses none', () => {
    const { feed, tick } = feedAt();
    for (let n = 1; n <= 5; n += 1) {
      feed.publish(finished('ana:chat-1', n));
      tick();
    }
    const first = read(feed, 'ana', undefined, 2);
    const second = read(feed, 'ana', first.cursor);
    expect([...turnsOf(first), ...turnsOf(second)]).toEqual(
      [1, 2, 3, 4, 5].map(TURN),
    );
  });

  test('a cursor is opaque: it is not accepted unless this feed wrote it, and says nothing readable', () => {
    const { feed } = feedAt();
    for (let n = 1; n <= 7; n += 1) feed.publish(finished('ana:chat-1', n));
    const a = read(feed, 'ana').cursor;
    const b = read(feed, 'ana').cursor;
    // The same position twice is two different strings.
    expect(a).not.toBe(b);
    expect(turnsOf(read(feed, 'ana', a))).toEqual([]);
    for (const forged of [
      'not-a-cursor',
      'm1.0123456789abcdef.7',
      `${a.slice(0, -4)}AAAA`,
    ])
      expect([forged.slice(0, 12), feed.acceptsCursor(forged)]).toEqual([
        forged.slice(0, 12),
        false,
      ]);
    expect(feed.acceptsCursor(a)).toBe(true);
    // Its body is not the positions in the clear: nothing in it is the list
    // a position would be written as.
    const body = Buffer.from(a.split('.')[2]!, 'base64url').toString('latin1');
    expect(body).not.toContain(',[[');
    expect(body).not.toContain('"positions"');
  });
});

describe('inside a partition, a row the reader may not see leaves no trace in what is returned', () => {
  const mine = (row: MilestoneRow) => row.sessionId === 'ana:visible';

  test('it is not returned, and the reader’s rule is asked once per row when it reads', () => {
    const { feed, tick } = feedAt();
    feed.publish(finished('ana:visible', 1));
    tick();
    feed.publish(finished('ana:hidden', 1));
    tick();
    feed.publish(finished('ana:visible', 2));
    const asked: string[] = [];
    const page = feed.read({
      limit: 10,
      rules: () => ({
        reads: () => true,
        project: (row) => {
          asked.push(row.sessionId);
          return mine(row) ? milestoneOfRow(row, true) : undefined;
        },
      }),
    });
    expect(turnsOf(page)).toEqual([TURN(1), TURN(2)]);
    expect(asked).toEqual(['ana:visible', 'ana:hidden', 'ana:visible']);
  });

  test('hidden rows between two visible ones change neither of them', () => {
    const quiet = feedAt();
    const busy = feedAt();
    const pages = [quiet, busy].map(({ feed, tick }) => {
      feed.publish(finished('ana:visible', 1));
      tick(1000);
      if (feed === busy.feed)
        for (let n = 0; n < 50; n += 1) feed.publish(finished('ana:hidden', n));
      tick(1000);
      feed.publish(finished('ana:visible', 2));
      return feed.read({ ...reader('ana', mine), limit: 10 });
    });
    expect(pages[1]!.entries.map((entry) => entry.milestone)).toEqual(
      pages[0]!.entries.map((entry) => entry.milestone),
    );
  });

  test('what remains: a reader behind in its own partition is told, even when it could have read none of what it missed', () => {
    const { feed, tick } = feedAt({ partitionCapacity: 2 });
    const start = feed.read({ ...reader('ana', mine), limit: 10 }).cursor;
    for (let n = 0; n < 5; n += 1) {
      tick();
      feed.publish(finished('ana:hidden', n));
    }
    expect(
      feed.read({ ...reader('ana', mine), limit: 10, after: start }),
    ).toMatchObject({ entries: [], missed: { reason: 'behind' } });
  });
});

describe('a poll that holds open', () => {
  const waitFor = (
    feed: MilestoneFeed,
    owner: string,
    extra: Partial<Parameters<MilestoneFeed['wait']>[0]> = {},
  ) =>
    feed.wait({
      reader: `person:${owner}`,
      ...reader(owner, (row) => !row.sessionId.endsWith('hidden')),
      limit: 10,
      timeoutMs: 5_000,
      ...extra,
    });

  test('answers with the next milestone the reader may see, and not with one it may not', async () => {
    const { feed, tick } = feedAt();
    const waiting = waitFor(feed, 'ana');
    tick();
    feed.publish(finished('ana:hidden', 1));
    feed.publish(finished('ben:chat', 1));
    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(feed.activeReaders).toBe(1);
    tick();
    feed.publish(finished('ana:visible', 1));
    const outcome = await waiting;
    expect(outcome).toMatchObject({
      kind: 'page',
      entries: [{ milestone: { sessionId: 'ana:visible', turnId: TURN(1) } }],
    });
    expect(feed.activeReaders).toBe(0);
  });

  test('gives up with an empty page when its budget runs out, and frees its slot', async () => {
    const { feed } = feedAt();
    expect(await waitFor(feed, 'ana', { timeoutMs: 20 })).toMatchObject({
      kind: 'page',
      entries: [],
    });
    expect(feed.activeReaders).toBe(0);
  });

  test('delivers nothing once the reader’s credential has gone, however long it has waited', async () => {
    const { feed, tick } = feedAt();
    let current = true;
    const waiting = waitFor(feed, 'ana', { current: () => current });
    await new Promise((resolve) => setImmediate(resolve));
    current = false;
    tick();
    feed.publish(finished('ana:visible', 1));
    expect(await waiting).toEqual({ kind: 'revoked' });
    expect(feed.activeReaders).toBe(0);
  });

  test('ends at once when the feed is turned off', async () => {
    const { feed } = feedAt();
    const waiting = waitFor(feed, 'ana', { timeoutMs: 60_000 });
    await new Promise((resolve) => setImmediate(resolve));
    feed.stop();
    expect(await waiting).toEqual({ kind: 'stopped' });
    expect(await waitFor(feed, 'ana')).toEqual({ kind: 'stopped' });
    expect(feed.activeReaders).toBe(0);
  });

  test('refuses one reader past its cap without holding a slot', async () => {
    const { feed } = feedAt();
    const controller = new AbortController();
    const held = Array.from({ length: READERS_PER_READER }, () =>
      waitFor(feed, 'ana', { timeoutMs: 60_000, signal: controller.signal }),
    );
    expect(await waitFor(feed, 'ana', { timeoutMs: 60_000 })).toEqual({
      kind: 'capacity',
      scope: 'reader',
    });
    const other = waitFor(feed, 'ben', {
      timeoutMs: 60_000,
      signal: controller.signal,
    });
    expect(feed.activeReaders).toBe(READERS_PER_READER + 1);
    controller.abort();
    expect(await Promise.all([...held, other])).toEqual(
      Array.from({ length: READERS_PER_READER + 1 }, () => ({
        kind: 'aborted',
      })),
    );
    expect(feed.activeReaders).toBe(0);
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
    expect(read(feed, 'ana').entries.map((entry) => entry.milestone)).toEqual([
      {
        kind: 'turn.finished',
        sessionId: 'ana:p1-chat',
        conversationId: 'conversation-of-ana',
        projectId: 'project-1',
        turnId: TURN(1),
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
    running.record(finished('ana:chat-1', 1));
    const before = read(feed, 'ana').cursor;
    expect(feed.size).toBe(1);

    // The change itself, with no event and no request in between.
    state.on = false;
    running.sync();
    expect([feed.active, feed.size, subscribed.size]).toEqual([false, 0, 0]);
    // Off, a source that calls in publishes nothing.
    running.record(finished('ana:chat-1', 2));
    expect(feed.size).toBe(0);

    state.on = true;
    running.sync();
    expect([feed.active, feed.size, subscribed.size]).toEqual([true, 0, 1]);
    const page = read(feed, 'ana', before);
    expect(page.entries).toEqual([]);
    // The reader that was following is told the feed started over.
    expect(page.missed).toEqual({ reason: 'restarted' });
  });

  test('work begun before the feed was turned off cannot publish into the next run', async () => {
    const { feed } = feedAt();
    feed.stop();
    const state = { on: true };
    const running = runMilestoneFeed(feed, () => state.on);
    let send!: (data: string) => void;
    let settle!: (run: never) => void;
    const settledRun = vi.fn(
      () =>
        new Promise<never>((resolve) => {
          settle = resolve;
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
    settle({
      conversationId: 'conversation-1',
      sessionId: 'ana:chat-1',
      run: { job: { name: 'j' } },
    } as never);
    await new Promise((resolve) => setImmediate(resolve));
    expect(feed.size).toBe(0);
  });

  test('nothing the feed or a source throws reaches the publisher', () => {
    const bus = new EventBus();
    const feed = new MilestoneFeed({
      partitionOf: () => {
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
    expect(() => running.record(finished('ana:chat-1', 2))).not.toThrow();
    // A reader that throws is not the publisher's problem either.
    feed.subscribe(() => {
      throw new Error('reader failed');
    });
    const good = feedAt();
    good.feed.subscribe(() => {
      throw new Error('reader failed');
    });
    expect(() => good.feed.publish(finished('ana:chat-1', 1))).not.toThrow();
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

  test('is attributed to the chat its own record names, not the job’s target when it settles', async () => {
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
    expect(settled).toMatchObject({
      conversationId: 'chat-b',
      sessionId: 'session-of-chat-b',
      run: {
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
      run: { runTarget: null },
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
                run: { job: JOB, jobId: 'job-1', runTarget: null },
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
    const rows = feed
      .read({
        limit: 10,
        rules: () => ({ reads: () => true, project: (row) => row as never }),
      })
      .entries.map((entry) => entry.row);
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
    for (const text of ['private', 'nightly', 'job-1'])
      expect([text, sent.includes(text)]).toEqual([text, false]);
  });
});
