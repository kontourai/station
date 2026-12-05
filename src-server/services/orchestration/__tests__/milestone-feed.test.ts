import { MILESTONE_KINDS } from '@kontourai/station-contracts/milestone-feed';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { describe, expect, test } from 'vitest';
import { EventBus } from '../event-bus.js';
import {
  decodeMilestoneCursor,
  encodeMilestoneCursor,
  MilestoneFeed,
  observeMilestones,
  observeScheduledRuns,
} from '../milestone-feed.js';

/** The numbers the API reference states. */
const CAPACITY = 1_000;
const READERS_PER_READER = 4;

const everything = () => () => true;
const cursorOf = (value: string) => decodeMilestoneCursor(value)!;

/** A feed on a clock the test owns: each `tick` is one millisecond later. */
function feedAt(start = 1_800_000_000_000, capacity?: number) {
  let now = start;
  const feed = new MilestoneFeed({
    now: () => now,
    ...(capacity ? { capacity } : {}),
    conversationOf: (sessionId) => `conversation-of-${sessionId}`,
    projectOf: (sessionId) =>
      sessionId.startsWith('p1-') ? 'project-1' : undefined,
  });
  return {
    feed,
    tick: (ms = 1) => {
      now += ms;
    },
  };
}

const finished = (sessionId: string, turnId: string) =>
  ({ kind: 'turn.finished', sessionId, turnId }) as const;

/** A runtime event as the engines publish it, with everything a turn carries. */
const runtimeEvent = (
  fields: Record<string, unknown> & { method: string },
): CanonicalRuntimeEvent =>
  ({
    eventId: 'event-1',
    provider: 'codex',
    threadId: 'session-1',
    createdAt: '2026-11-01T10:00:00.000Z',
    ...fields,
  }) as unknown as CanonicalRuntimeEvent;

/** What the feed makes of one runtime event published on the bus. */
function milestoneOf(event: CanonicalRuntimeEvent) {
  const bus = new EventBus();
  const feed = new MilestoneFeed();
  observeMilestones(feed, { enabled: () => true, eventBus: bus });
  bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, { event, globalSequence: 1 });
  const [milestone, ...rest] = feed.read({
    admitter: everything,
    limit: 10,
  }).milestones;
  expect(rest).toEqual([]);
  if (!milestone) return undefined;
  const { seq: _seq, occurredAt: _occurredAt, ...fact } = milestone;
  return fact;
}

describe('what counts as a milestone', () => {
  test('a completed turn finished; an aborted one, and an error that names its turn, failed', () => {
    expect(
      milestoneOf(runtimeEvent({ method: 'turn.completed', turnId: 'turn-1' })),
    ).toEqual({
      kind: 'turn.finished',
      sessionId: 'session-1',
      turnId: 'turn-1',
    });
    for (const method of ['turn.aborted', 'runtime.error'])
      expect(milestoneOf(runtimeEvent({ method, turnId: 'turn-1' }))).toEqual({
        kind: 'turn.failed',
        sessionId: 'session-1',
        turnId: 'turn-1',
      });
  });

  test('an error that names no turn, and one the engine will retry, are not ends', () => {
    expect(
      milestoneOf(runtimeEvent({ method: 'runtime.error' })),
    ).toBeUndefined();
    expect(
      milestoneOf(
        runtimeEvent({
          method: 'runtime.error',
          turnId: 'turn-1',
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
      ).toEqual({
        kind: 'person.needed',
        sessionId: 'session-1',
        requestId: 'request-1',
      });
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
        runtimeEvent({ method, turnId: 'turn-1', requestId: 'request-1' }),
      ),
    ).toBeUndefined();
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
    const bus = new EventBus();
    const { feed } = feedAt();
    observeMilestones(feed, { enabled: () => true, eventBus: bus });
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
      runtimeEvent({ ...noisy, method: 'turn.completed', turnId: 'turn-1' }),
      runtimeEvent({ ...noisy, method: 'turn.aborted', turnId: 'turn-2' }),
      runtimeEvent({ ...noisy, method: 'runtime.error', turnId: 'turn-3' }),
      runtimeEvent({
        ...noisy,
        method: 'request.opened',
        requestId: 'request-1',
        requestType: 'approval',
      }),
    ])
      bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, { event, globalSequence: 1 });
    const { milestones } = feed.read({ admitter: everything, limit: 10 });
    expect(milestones.map((milestone) => milestone.kind)).toEqual([
      'turn.finished',
      'turn.failed',
      'turn.failed',
      'person.needed',
    ]);
    const serialized = JSON.stringify(milestones);
    for (const [name, secret] of Object.entries(SECRETS))
      expect([name, serialized.includes(secret)]).toEqual([name, false]);
    // Every field is one this contract names, and every value is an id, a
    // kind or a time.
    const allowed = new Set([
      'seq',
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
      expect(new Date(milestone.occurredAt).toISOString()).toBe(
        milestone.occurredAt,
      );
    }
  });

  test('a pull request moment carries its number, never its repository or owner', () => {
    const { feed } = feedAt();
    const milestone = feed.publish({
      kind: 'pull-request.feedback-waiting',
      sessionId: 'session-1',
      pullRequestRef: '5868',
    })!;
    expect(milestone.pullRequest).toEqual({ ref: '5868' });
    expect(Object.keys(milestone).sort()).toEqual([
      'conversationId',
      'kind',
      'occurredAt',
      'pullRequest',
      'seq',
      'sessionId',
    ]);
  });
});

describe('the feed is bounded and in memory', () => {
  test('it holds the newest milestones and drops the oldest past its capacity', () => {
    const { feed, tick } = feedAt(undefined, 3);
    for (let n = 1; n <= 5; n += 1) {
      feed.publish(finished('session-1', `turn-${n}`));
      tick();
    }
    expect(feed.size).toBe(3);
    expect(
      feed
        .read({ admitter: everything, limit: 10 })
        .milestones.map((milestone) => milestone.turnId),
    ).toEqual(['turn-3', 'turn-4', 'turn-5']);
  });

  test('by default it holds a thousand milestones, however many are published', () => {
    const { feed, tick } = feedAt();
    for (let n = 0; n < CAPACITY + 50; n += 1) {
      feed.publish(finished(`session-${n}`, 'turn-1'));
      tick();
    }
    expect(feed.size).toBe(CAPACITY);
  });

  test('an error and the abort that follows it are one end of one turn', () => {
    const { feed, tick } = feedAt();
    feed.publish({ kind: 'turn.failed', sessionId: 's', turnId: 'turn-1' });
    tick();
    feed.publish({ kind: 'turn.failed', sessionId: 's', turnId: 'turn-1' });
    feed.publish(finished('s', 'turn-2'));
    expect(
      feed
        .read({ admitter: everything, limit: 10 })
        .milestones.map((milestone) => [milestone.kind, milestone.turnId]),
    ).toEqual([
      ['turn.failed', 'turn-1'],
      ['turn.finished', 'turn-2'],
    ]);
  });
});

describe('a reader that falls behind, or returns after a restart, is told', () => {
  test('a cursor older than what the feed holds reads `missed: behind` and restarts from the earliest held', () => {
    const { feed, tick } = feedAt(undefined, 3);
    feed.publish(finished('session-1', 'turn-1'));
    tick();
    const first = feed.read({ admitter: everything, limit: 10 });
    expect(first.missed).toBeUndefined();
    for (let n = 2; n <= 6; n += 1) {
      tick();
      feed.publish(finished('session-1', `turn-${n}`));
    }
    const behind = feed.read({
      admitter: everything,
      limit: 10,
      after: cursorOf(first.cursor),
    });
    expect(behind.milestones.map((milestone) => milestone.turnId)).toEqual([
      'turn-4',
      'turn-5',
      'turn-6',
    ]);
    expect(behind.missed).toEqual({
      reason: 'behind',
      earliestSeq: behind.milestones[0]!.seq,
    });
    // The page's own cursor is current again.
    expect(
      feed.read({
        admitter: everything,
        limit: 10,
        after: cursorOf(behind.cursor),
      }),
    ).toMatchObject({ milestones: [] });
    expect(
      feed.read({
        admitter: everything,
        limit: 10,
        after: cursorOf(behind.cursor),
      }).missed,
    ).toBeUndefined();
  });

  test('a reader that keeps up is never told it missed anything', () => {
    const { feed, tick } = feedAt(undefined, 3);
    let after = cursorOf(feed.read({ admitter: everything, limit: 10 }).cursor);
    const seen: string[] = [];
    for (let n = 1; n <= 12; n += 1) {
      tick();
      feed.publish(finished('session-1', `turn-${n}`));
      const page = feed.read({ admitter: everything, limit: 10, after });
      expect(page.missed).toBeUndefined();
      seen.push(...page.milestones.map((milestone) => milestone.turnId!));
      after = cursorOf(page.cursor);
    }
    expect(seen).toEqual(Array.from({ length: 12 }, (_, n) => `turn-${n + 1}`));
  });

  test('a cursor from before a restart reads `missed: restarted`', () => {
    const before = feedAt();
    before.feed.publish(finished('session-1', 'turn-1'));
    const old = cursorOf(
      before.feed.read({ admitter: everything, limit: 10 }).cursor,
    );
    // A restart: a new feed, with a new epoch and nothing held.
    const after = feedAt();
    expect(after.feed.epoch).not.toBe(before.feed.epoch);
    expect(
      after.feed.read({ admitter: everything, limit: 10, after: old }),
    ).toEqual({
      milestones: [],
      cursor: expect.any(String),
      missed: { reason: 'restarted' },
    });
    after.tick();
    after.feed.publish(finished('session-1', 'turn-2'));
    const page = after.feed.read({
      admitter: everything,
      limit: 10,
      after: old,
    });
    expect(page.missed).toEqual({
      reason: 'restarted',
      earliestSeq: page.milestones[0]!.seq,
    });
  });

  test('a page that fills resumes after its last milestone and loses none', () => {
    const { feed, tick } = feedAt();
    for (let n = 1; n <= 5; n += 1) {
      feed.publish(finished('session-1', `turn-${n}`));
      tick();
    }
    const first = feed.read({ admitter: everything, limit: 2 });
    const second = feed.read({
      admitter: everything,
      limit: 10,
      after: cursorOf(first.cursor),
    });
    expect(
      [...first.milestones, ...second.milestones].map(
        (milestone) => milestone.turnId,
      ),
    ).toEqual(['turn-1', 'turn-2', 'turn-3', 'turn-4', 'turn-5']);
  });

  test('a cursor this feed never wrote does not decode', () => {
    expect(decodeMilestoneCursor('not-a-cursor')).toBeUndefined();
    expect(decodeMilestoneCursor('m1.short.1')).toBeUndefined();
    const cursor = { epoch: '0123456789abcdef', seq: 1_800_000_000_123 };
    expect(decodeMilestoneCursor(encodeMilestoneCursor(cursor))).toEqual(
      cursor,
    );
  });
});

describe('a milestone the reader may not see leaves no trace', () => {
  const visible = () => (milestone: { sessionId: string }) =>
    milestone.sessionId === 'mine';

  test('it is not returned, and the reader is asked once per milestone when it reads', () => {
    const { feed, tick } = feedAt();
    feed.publish(finished('mine', 'turn-1'));
    tick();
    feed.publish(finished('theirs', 'turn-1'));
    tick();
    feed.publish(finished('mine', 'turn-2'));
    const asked: string[] = [];
    const page = feed.read({
      limit: 10,
      admitter: () => (milestone) => {
        asked.push(milestone.sessionId);
        return milestone.sessionId === 'mine';
      },
    });
    expect(page.milestones.map((milestone) => milestone.turnId)).toEqual([
      'turn-1',
      'turn-2',
    ]);
    expect(asked).toEqual(['mine', 'theirs', 'mine']);
  });

  test('positions are times, so hidden milestones leave no countable gap', () => {
    // Two readers' worth of history: three seconds of quiet, and three
    // seconds in which another person's chat finished two hundred turns.
    const quiet = feedAt();
    const busy = feedAt();
    for (const { feed, tick } of [quiet, busy]) {
      feed.publish(finished('mine', 'turn-1'));
      tick(1_000);
      if (feed === busy.feed)
        for (let n = 0; n < 200; n += 1) {
          feed.publish(finished('theirs', `turn-${n}`));
          tick(5);
        }
      else tick(1_000);
      tick(1_000);
      feed.publish(finished('mine', 'turn-2'));
    }
    const read = (feed: MilestoneFeed) =>
      feed
        .read({ admitter: visible, limit: 10 })
        .milestones.map(({ seq, occurredAt, turnId }) => ({
          seq,
          occurredAt,
          turnId,
        }));
    expect(read(busy.feed)).toEqual(read(quiet.feed));
    // And a position is exactly the milestone's own time.
    for (const milestone of busy.feed.read({ admitter: everything, limit: 500 })
      .milestones)
      expect(new Date(milestone.seq).toISOString()).toBe(milestone.occurredAt);
  });

  test('the cursor of a page that ends on a hidden milestone is the clock, not that milestone', () => {
    const { feed, tick } = feedAt();
    feed.publish(finished('mine', 'turn-1'));
    tick(10);
    const hidden = feed.publish(finished('theirs', 'turn-1'))!;
    tick(10);
    const page = feed.read({ admitter: visible, limit: 10 });
    expect(cursorOf(page.cursor).seq).toBe(hidden.seq + 10);
    // Nothing published is skipped by resuming from it.
    tick();
    feed.publish(finished('mine', 'turn-2'));
    expect(
      feed
        .read({ admitter: visible, limit: 10, after: cursorOf(page.cursor) })
        .milestones.map((milestone) => milestone.turnId),
    ).toEqual(['turn-2']);
  });

  test('`missed` names the earliest milestone the reader may read, never the earliest held', () => {
    const { feed, tick } = feedAt(undefined, 3);
    const stale = cursorOf(feed.read({ admitter: visible, limit: 10 }).cursor);
    for (const sessionId of ['theirs', 'theirs', 'theirs', 'theirs', 'mine']) {
      tick();
      feed.publish(finished(sessionId, `turn-${feed.size}-${sessionId}`));
      tick();
    }
    const page = feed.read({ admitter: visible, limit: 10, after: stale });
    const held = feed.read({ admitter: everything, limit: 10 }).milestones;
    expect(held[0]!.sessionId).toBe('theirs');
    expect(page.missed).toEqual({
      reason: 'behind',
      earliestSeq: page.milestones[0]!.seq,
    });
    expect(page.missed!.earliestSeq).not.toBe(held[0]!.seq);
    // With nothing the reader may read, it names nothing.
    expect(
      feed.read({ admitter: () => () => false, limit: 10, after: stale })
        .missed,
    ).toEqual({ reason: 'behind' });
  });
});

describe('a poll that holds open', () => {
  test('answers with the next milestone the reader may see, and not with one it may not', async () => {
    const { feed, tick } = feedAt();
    const mine = () => (milestone: { sessionId: string }) =>
      milestone.sessionId === 'mine';
    const waiting = feed.wait({
      reader: 'person:a',
      admitter: mine,
      limit: 10,
      timeoutMs: 5_000,
    });
    tick();
    feed.publish(finished('theirs', 'turn-1'));
    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(feed.activeReaders).toBe(1);
    tick();
    feed.publish(finished('mine', 'turn-1'));
    const outcome = await waiting;
    expect(outcome).toMatchObject({
      kind: 'page',
      milestones: [{ sessionId: 'mine', turnId: 'turn-1' }],
    });
    expect(feed.activeReaders).toBe(0);
  });

  test('gives up with an empty page when its budget runs out, and frees its slot', async () => {
    const { feed } = feedAt();
    const outcome = await feed.wait({
      reader: 'person:a',
      admitter: everything,
      limit: 10,
      timeoutMs: 20,
    });
    expect(outcome).toMatchObject({ kind: 'page', milestones: [] });
    expect(feed.activeReaders).toBe(0);
  });

  test('refuses one reader past its cap without holding a slot', async () => {
    const { feed } = feedAt();
    const controller = new AbortController();
    const held = Array.from({ length: READERS_PER_READER }, () =>
      feed.wait({
        reader: 'person:a',
        admitter: everything,
        limit: 10,
        timeoutMs: 60_000,
        signal: controller.signal,
      }),
    );
    expect(
      await feed.wait({
        reader: 'person:a',
        admitter: everything,
        limit: 10,
        timeoutMs: 60_000,
      }),
    ).toEqual({ kind: 'capacity', scope: 'reader' });
    // Another reader is not held to this one's cap.
    const other = feed.wait({
      reader: 'person:b',
      admitter: everything,
      limit: 10,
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

describe('the sources', () => {
  const completed = (threadId: string, turnId: string) => ({
    event: runtimeEvent({ method: 'turn.completed', threadId, turnId }),
    globalSequence: 1,
  });

  test('the orchestration event channel fills the feed; other channels do not', () => {
    const bus = new EventBus();
    const { feed } = feedAt();
    observeMilestones(feed, { enabled: () => true, eventBus: bus });
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, completed('p1-a', 'turn-1'));
    bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, completed('p1-a', 'turn-2'));
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {});
    expect(feed.read({ admitter: everything, limit: 10 }).milestones).toEqual([
      {
        seq: expect.any(Number),
        kind: 'turn.finished',
        sessionId: 'p1-a',
        conversationId: 'conversation-of-p1-a',
        projectId: 'project-1',
        turnId: 'turn-1',
        occurredAt: expect.any(String),
      },
    ]);
  });

  test('while the preview is off nothing is held, and what was held is dropped', () => {
    const bus = new EventBus();
    const { feed, tick } = feedAt();
    let on = true;
    observeMilestones(feed, { enabled: () => on, eventBus: bus });
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, completed('a', 'turn-1'));
    const before = cursorOf(
      feed.read({ admitter: everything, limit: 1 }).cursor,
    );
    expect(feed.size).toBe(1);
    on = false;
    tick();
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, completed('a', 'turn-2'));
    expect(feed.size).toBe(0);
    on = true;
    tick();
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, completed('a', 'turn-3'));
    const page = feed.read({ admitter: everything, limit: 10, after: before });
    expect(page.milestones.map((milestone) => milestone.turnId)).toEqual([
      'turn-3',
    ]);
    // The reader that was following is told it missed some.
    expect(page.missed?.reason).toBe('behind');
  });

  test('a moment that happened while the preview was off is a missed one, even when nothing was held', () => {
    const bus = new EventBus();
    const { feed, tick } = feedAt();
    let on = true;
    observeMilestones(feed, { enabled: () => on, eventBus: bus });
    const before = cursorOf(
      feed.read({ admitter: everything, limit: 1 }).cursor,
    );
    tick();
    // Off and on again with nothing in between: nothing was missed.
    on = false;
    on = true;
    expect(
      feed.read({ admitter: everything, limit: 1, after: before }).missed,
    ).toBeUndefined();
    on = false;
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, completed('a', 'turn-1'));
    on = true;
    expect(
      feed.read({ admitter: everything, limit: 1, after: before }),
    ).toMatchObject({ milestones: [], missed: { reason: 'behind' } });
  });

  test('a scheduled run that targets a chat settles as that chat’s milestone; one with no chat publishes nothing', async () => {
    const { feed } = feedAt();
    let send!: (data: string) => void;
    observeScheduledRuns((fact) => void feed.publish(fact), {
      subscribe: (listener) => {
        send = listener;
        return () => {};
      },
      sessionOfJob: async (job) =>
        job === 'targets-a-chat' ? 'p1-session' : undefined,
    });
    // The frames as the scheduler broadcasts them.
    for (const frame of [
      { event: 'job.started', job: 'targets-a-chat', id: 'run-0-1' },
      {
        event: 'job.completed',
        job: 'targets-a-chat',
        provider: 'built-in',
        id: 'run-1-1',
        success: true,
        duration_secs: 3,
      },
      {
        event: 'job.failed',
        job: 'targets-a-chat',
        provider: 'built-in',
        id: 'run-2-1',
        error: 'The engine said something private',
      },
      { event: 'job.completed', job: 'file-run', id: 'run-3-1' },
    ])
      send(JSON.stringify(frame));
    send('not json');
    await new Promise((resolve) => setImmediate(resolve));
    const { milestones } = feed.read({ admitter: everything, limit: 10 });
    expect(
      milestones.map(({ kind, sessionId, runId }) => [kind, sessionId, runId]),
    ).toEqual([
      ['run.finished', 'p1-session', 'run-1-1'],
      ['run.failed', 'p1-session', 'run-2-1'],
    ]);
    expect(JSON.stringify(milestones)).not.toContain('private');
    expect(JSON.stringify(milestones)).not.toContain('targets-a-chat');
  });
});
