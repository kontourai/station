/**
 * What keeps the computer awake: a Session counts while it works here, and
 * not while it waits for a person, works on another Station, or was left
 * unsettled by an earlier process.
 */
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const tempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function station() {
  const store = new EventStore(join(tempDir('station-working-'), 'o.sqlite'));
  stores.push(store);
  const service = new OrchestrationService({
    eventStore: store,
    adoptionLedger: store.createAdoptionLedger(),
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
  } as never);
  service.initialize();
  const publish = (event: Record<string, unknown>) =>
    (
      Reflect.get(service, 'publishCanonicalEvent') as (
        event: unknown,
      ) => unknown
    ).call(service, {
      provider: 'claude',
      eventId: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      ...event,
    });
  const begin = (threadId: string) => {
    publish({ threadId, method: 'session.started', sessionId: threadId });
    publish({
      threadId,
      turnId: 't1',
      method: 'turn.started',
      prompt: 'work',
    });
  };
  const engine = (threadId: string, work: { open: boolean }) =>
    (Reflect.get(service, 'sessionAdapters') as Map<string, unknown>).set(
      threadId,
      {
        provider: 'claude',
        hasOpenEngineWork: () => work.open,
      },
    );
  return { service, store, publish, begin, engine };
}

test('a reply counts until it stops for an answer, and again once answered', () => {
  const { service, publish, begin } = station();
  begin('chat');
  begin('other');
  expect(service.countWorkingSessions()).toBe(2);
  const ask = { threadId: 'chat', turnId: 't1', requestId: 'r1' };
  publish({
    ...ask,
    method: 'request.opened',
    requestType: 'approval',
    title: 'Run a command',
  });
  expect(service.countWorkingSessions()).toBe(1);
  publish({ ...ask, method: 'request.resolved', status: 'approved' });
  expect(service.countWorkingSessions()).toBe(2);
  for (const threadId of ['chat', 'other'])
    publish({
      threadId,
      turnId: 't1',
      method: 'turn.completed',
      finishReason: 'stop',
    });
  expect(service.countWorkingSessions()).toBe(0);
});

test('a background task counts after the reply ended; an open chat does not', () => {
  const { service, engine } = station();
  const work = { open: true };
  engine('chat', work);
  expect(service.countWorkingSessions()).toBe(1);
  work.open = false;
  expect(service.countWorkingSessions()).toBe(0);
});

test('work on another Station is not this computer’s', () => {
  const { service, begin, engine } = station();
  begin('peer-delegation:job');
  engine('peer-delegation:job', { open: true });
  expect(service.countWorkingSessions()).toBe(0);
});

test('a turn an earlier process left open does not keep it awake for ever', () => {
  const { service, store } = station();
  store.upsertSession({
    provider: 'claude',
    threadId: 'crashed',
    status: 'running',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as never);
  store.appendEvent({
    eventId: 'crashed:turn',
    provider: 'claude',
    threadId: 'crashed',
    turnId: 't1',
    createdAt: new Date().toISOString(),
    method: 'turn.started',
    prompt: 'work',
  } as never);
  expect(service.countWorkingSessions()).toBe(0);
});
