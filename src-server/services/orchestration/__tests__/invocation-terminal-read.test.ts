import { expect, test, vi } from 'vitest';
import { EventStore } from '../event-store.js';
import { captureTurnIntent } from '../prepared-turn-intent.js';

const TERMINAL_METHODS = new Set([
  'turn.completed',
  'turn.aborted',
  'runtime.error',
]);

// #5739: the invocation-terminal lookup replayed and decoded every event of
// the Session to find one terminal, stalling the event loop on long Sessions.
test('an invocation terminal read decodes only terminal rows of a long Session', () => {
  const eventStore = new EventStore(':memory:');
  const claim = eventStore.sessionTurnBoundaryAuthority().reserve!(
    'child',
    '2029-01-01T00:00:00Z',
  );
  if (claim.kind !== 'owner') throw new Error('turn claim prerequisite');
  const input = captureTurnIntent(
    { threadId: 'child', input: 'work' },
    { binding: {}, requiresFreshCompanions: false },
  );
  const { invocationId } = input.intent;
  expect(
    claim.claim.prepareIntent!(input, undefined, '2029-01-01T00:00:01Z'),
  ).toEqual({ kind: 'applied' });
  expect(claim.claim.beginInvocation('2029-01-01T00:00:02Z')).toEqual({
    kind: 'applied',
  });
  expect(claim.claim.accepted('N', '2029-01-01T00:00:03Z')).toEqual({
    kind: 'applied',
  });
  eventStore.appendEvent({
    eventId: 'start',
    threadId: 'child',
    provider: 'claude',
    method: 'turn.started',
    turnId: 'N',
    invocationId,
    prompt: 'work',
    createdAt: '2029-01-01T00:00:04Z',
  });
  for (let i = 0; i < 50; i += 1)
    eventStore.appendEvent({
      eventId: `delta-${i}`,
      threadId: 'child',
      provider: 'claude',
      method: 'content.text-delta',
      turnId: 'N',
      invocationId,
      itemId: 'item-1',
      delta: `chunk ${i}`,
      createdAt: '2029-01-01T00:00:05Z',
    });
  eventStore.appendEvent({
    eventId: 'done',
    threadId: 'child',
    provider: 'claude',
    method: 'turn.completed',
    turnId: 'N',
    invocationId,
    outputText: 'finished',
    createdAt: '2029-01-01T00:00:06Z',
  });

  const db = (eventStore as unknown as { db: { prepare(sql: string): any } })
    .db;
  const prepare = db.prepare.bind(db);
  const scanned: string[] = [];
  vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    const statement = prepare(sql);
    if (
      !sql.startsWith(
        'SELECT id, provider, thread_id, turn_id, method, created_at, payload FROM orchestration_events',
      )
    )
      return statement;
    return new Proxy(statement, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== 'all' && key !== 'get') return value;
        return (...args: unknown[]) => {
          const result = value.apply(target, args);
          for (const row of key === 'all' ? result : result ? [result] : [])
            scanned.push(String(row.method));
          return result;
        };
      },
    });
  });

  const read = eventStore.readInvocationTerminal('child', invocationId, 'N');

  expect(read).toMatchObject({
    kind: 'found',
    fact: { terminalEventId: 'done', providerTurnId: 'N' },
  });
  expect(scanned).toContain('turn.completed');
  expect(scanned.filter((method) => !TERMINAL_METHODS.has(method))).toEqual(
    [],
  );
});
