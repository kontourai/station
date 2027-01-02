import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';

const makeTempDir = trackTempDirs();
const THREAD = 'long-chat';
const AT = '2026-12-01T00:00:00.000Z';
let path: string;
let store: EventStore;

beforeEach(() => {
  path = join(makeTempDir('named-event-reads-'), 'orchestration.sqlite');
  store = new EventStore(path);
  store.upsertSession({
    provider: 'claude',
    threadId: THREAD,
    status: 'ready',
    createdAt: AT,
    updatedAt: AT,
  });
  const base = { provider: 'claude', threadId: THREAD, createdAt: AT } as const;
  // A chat without a project: nothing in its history names one.
  store.appendEvent({
    ...base,
    eventId: 'started',
    method: 'session.started',
    sessionId: THREAD,
    metadata: { userId: 'owner', agentSlug: 'claude' },
  });
  store.appendEvent({
    ...base,
    eventId: 'turn',
    turnId: 'turn-1',
    method: 'turn.started',
    prompt: 'hello',
  });
  for (let index = 0; index < 40; index++)
    store.appendEvent({
      ...base,
      eventId: `delta-${index}`,
      turnId: 'turn-1',
      itemId: 'answer',
      method: 'content.text-delta',
      delta: String(index),
    });
  store.appendEvent({
    ...base,
    eventId: 'done',
    turnId: 'turn-1',
    method: 'turn.completed',
    finishReason: 'stop',
  });
});

afterEach(() => store.close());

/**
 * Plans of the event reads `run` prepares, taken from its own SQL. The spy sits
 * on the driver, so it also sees what the EventStore constructor prepares.
 */
function eventReadPlans(run: () => void, match: RegExp): string[] {
  const spy = vi.spyOn(DatabaseSync.prototype, 'prepare');
  let statements: string[];
  try {
    run();
    statements = spy.mock.calls.map(([sql]) => sql);
  } finally {
    spy.mockRestore();
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return statements
      .filter((sql) => match.test(sql))
      .map((sql) =>
        db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all()
          .map((row) => String(row.detail))
          .join(' | '),
      );
  } finally {
    db.close();
  }
}

test('a store looks up a projectless chat once, by method, not by walking its history', () => {
  store.close();
  // This chat is older than the note of how far old chats were looked at.
  const older = new DatabaseSync(path);
  older.exec('DELETE FROM orchestration_conversation_project_progress');
  older.close();
  const lookUps = () =>
    eventReadPlans(() => {
      store = new EventStore(path);
    }, /SELECT payload FROM orchestration_events[\s\S]*metadata\.projectSlug/);
  const plans = lookUps();
  expect(plans).toHaveLength(1);
  expect(plans[0]).toContain('(thread_id=? AND method=?');

  // The next start knows the answer and doesn't ask again.
  store.close();
  expect(lookUps()).toEqual([]);
});

test('named event reads seek their methods and keep history order', () => {
  const methods = ['turn.completed', 'session.started', 'turn.started'];
  const order = ['session.started', 'turn.started', 'turn.completed'];
  const payloadPlans = eventReadPlans(() => {
    expect(
      store.listEventPayloads(THREAD, methods).map((event) => event.method),
    ).toEqual(order);
  }, /AS payload, observed_at FROM orchestration_events/);
  const eventPlans = eventReadPlans(() => {
    expect(
      store.listEventsByMethods(THREAD, methods).map((event) => event.method),
    ).toEqual(order);
  }, /SELECT id, provider, thread_id[\s\S]*method IN/);
  const usagePlans = eventReadPlans(() => {
    // Both boundary events are also usage facts. Count each just once.
    expect(
      store.listUsageEventPayloads(THREAD).map((event) => event.method),
    ).toEqual(order);
  }, /FROM orchestration_events\b/);
  for (const plans of [payloadPlans, eventPlans, usagePlans]) {
    expect(plans).toHaveLength(1);
    expect(plans[0]).toContain('(thread_id=? AND method=?');
  }
});

test('event pages seek past the cursor by method and stop in history order without sorting', () => {
  const methods = [
    'turn.completed',
    'turn.started',
    'turn.started',
    'session.started',
  ];
  const plans = eventReadPlans(() => {
    expect(
      store
        .listEventsByMethodsAfterSequence(THREAD, methods, 1, 2)
        .map((event) => event.method),
    ).toEqual(['turn.started', 'turn.completed']);
  }, /FROM orchestration_events\b/);
  expect(plans).toHaveLength(1);
  expect(plans[0]).toContain('(thread_id=? AND method=? AND sequence>?)');
  expect(plans[0]).not.toContain('TEMP B-TREE');

  // A caller may supply more methods than SQLite allows in a compound query.
  const many = Array.from({ length: 501 }, (_, index) => `other.${index}`);
  expect(
    store
      .listEventsByMethodsAfterSequence(THREAD, [...many, ...methods], 1, 1)
      .map((event) => event.method),
  ).toEqual(['turn.started']);
});

test('usage keeps a non-Station provider and the latest event outside the named methods', () => {
  const threadId = 'relay';
  for (const [eventId, provider] of [
    ['leading', 'station-agent'],
    ['engine', 'codex'],
    ['middle', 'station-agent'],
    ['latest', 'station-agent'],
  ] as const) {
    store.appendEvent({
      threadId,
      eventId,
      provider,
      createdAt: AT,
      turnId: 'relay-turn',
      itemId: 'answer',
      method: 'content.text-delta',
      delta: eventId,
    });
  }
  expect(
    store.listUsageEventPayloads(threadId).map((event) => event.eventId),
  ).toEqual(['engine', 'latest']);
});
