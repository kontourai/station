/**
 * #4992: requests that reach `listSessionReadModel` through the real HTTP
 * routes. Concurrent list requests share builds, and a `/events` subscriber
 * that fell back to snapshots rebuilds them at a bounded rate while streaming
 * continues. The service test (`session-read-model-coalescing.test.ts`) owns
 * the freshness, permission and cancellation contract.
 *
 * Real route handlers, real OrchestrationService, real file-backed EventStore
 * and SQLite worker. Physical listing reads are counted at the worker
 * boundary and builds through the service's diagnostics.
 */
import { join } from 'node:path';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, expect, type MockInstance, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { SessionInventoryReader } from '../../../services/orchestration/session-inventory-reader.js';
import { createOrchestrationRoutes } from '../orchestration.js';

// Captured before any test spies on it.
const workerRead = SessionInventoryReader.prototype.read;
const makeTempDir = trackTempDirs();
const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) close();
});

const OWNER = 'route-owner';

function seed(
  store: EventStore,
  threadId: string,
  index: number,
  cwd?: string,
) {
  const createdAt = new Date(2026, 0, 1, 0, 0, index).toISOString();
  store.upsertSession({
    provider: 'claude',
    threadId,
    status: 'ready',
    ...(cwd ? { cwd } : {}),
    createdAt,
    updatedAt: createdAt,
  });
  store.appendEvent({
    eventId: `${threadId}:start`,
    provider: 'claude',
    threadId,
    createdAt,
    method: 'session.started',
    sessionId: threadId,
    metadata: {
      userId: OWNER,
      agentSlug: 'claude',
      ...(cwd ? { projectSlug: 'demo' } : {}),
    },
  } as never);
  if (cwd)
    store.appendEvent({
      eventId: `${threadId}:configured`,
      provider: 'claude',
      threadId,
      createdAt,
      method: 'session.configured',
      cwd,
      metadata: { userId: OWNER, agentName: 'Tide\u202e\nreader' },
    } as never);
}

function routeWorld(count: number, cwd?: string) {
  const store = new EventStore(
    join(makeTempDir('route-read-model-coalescing-'), 'orchestration.sqlite'),
  );
  cleanup.push(() => store.close());
  const threadIds = Array.from({ length: count }, (_, index) => {
    const threadId = `route-${index}`;
    seed(store, threadId, index, cwd);
    return threadId;
  });
  const service = new OrchestrationService({
    eventStore: store,
    adoptionLedger: store.createAdoptionLedger(),
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
  } as never);
  service.initialize();
  const bus = new EventBus();
  const app = createOrchestrationRoutes(service, {
    eventBus: bus,
    logger: { debug: vi.fn() },
    getUserId: () => OWNER,
  });
  return { store, service, bus, app, threadIds };
}

test('a shared listing discloses folder writers only to this request’s current personal reader', async () => {
  const { service, bus, threadIds } = routeWorld(2, makeTempDir('writers-'));
  const coordinator = Reflect.get(service, 'sessionExecutionCoordinator');
  for (const threadId of threadIds)
    coordinator.observe({
      method: 'turn.started',
      threadId,
      turnId: `${threadId}-turn`,
    });
  // Reuse the same listing while request authority changes.
  const rows = await service.listSessionReadModel(
    sessionReadAuthorityFromRequest(OWNER, undefined, undefined),
    { purpose: 'session-list' },
  );
  vi.spyOn(service, 'listSessionReadModel').mockResolvedValue(rows);
  vi.spyOn(service, 'readTaskRoomExecutionBinding').mockImplementation((id) =>
    id === 'route-1'
      ? { projectId: 'demo', taskId: 'restricted-task' }
      : undefined,
  );
  const read = async (
    options: {
      task?: boolean;
      held?: boolean | 'unknown';
      forwarded?: boolean;
      internal?: boolean;
      expired?: boolean;
      hosted?: boolean;
      limited?: boolean;
    } = {},
  ) => {
    const request = new Request(
      'http://station.test/sessions/read-model' +
        (options.limited ? '?limit=2' : ''),
    );
    setRuntimeAuthenticatedRequestPrincipal(request, {
      kind: options.internal ? 'internal' : 'credential',
      authority: 'operator-credential',
      credential: 'fixture',
      source: 'bearer',
    });
    const app = createOrchestrationRoutes(service, {
      eventBus: bus,
      logger: { debug: vi.fn() },
      getUserId: () => OWNER,
      ...(options.hosted
        ? {
            hostedTenantRegistry: {
              schemaVersion: 1 as const,
              tenants: [],
              authorityToTenant: {},
            },
          }
        : {}),
      isRequestPrincipalCurrent: () => !options.expired,
      resolveInboundDeviceKind: () =>
        options.forwarded ? 'delegation' : undefined,
      heldToProjects: () => {
        if (options.held === 'unknown') throw new Error('roles unavailable');
        return options.held === true;
      },
      mayReadWriterTask: (caller, id) =>
        caller === request && options.task === true && id === 'restricted-task',
    });
    const response = await app.request(request);
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as { data: typeof rows };
    expect(data.map((row) => row.threadId)).toEqual(threadIds);
    return data[0]!;
  };
  try {
    expect((await read({ task: true })).workspaceWriters).toMatchObject([
      { kind: 'task', id: 'restricted-task', name: 'Tide reader' },
    ]);
    expect((await read()).workspaceWriters).toEqual([{ kind: 'anonymous' }]);
    for (const denied of [
      { held: true },
      { held: 'unknown' },
      { forwarded: true },
      { internal: true },
      { expired: true },
      { hosted: true },
      { limited: true },
    ] as const)
      expect(await read({ ...denied, task: true })).not.toHaveProperty(
        'workspaceWriters',
      );
    expect(rows[0]).not.toHaveProperty('workspaceWriters');
  } finally {
    await service.shutdown();
  }
});

test('concurrent GET /sessions/read-model requests from one principal share builds and listing reads', async () => {
  const { service, app, threadIds } = routeWorld(10);
  const project = vi.spyOn(SessionInventoryReader.prototype, 'project');

  const requests = 12;
  const responses = await Promise.all(
    Array.from({ length: requests }, () => app.request('/sessions/read-model')),
  );
  const bodies = (await Promise.all(
    responses.map((response) => response.json()),
  )) as Array<{ data: Array<{ threadId: string }> }>;

  for (const [index, response] of responses.entries()) {
    expect(response.status).toBe(200);
    expect(bodies[index]!.data.map((session) => session.threadId)).toEqual(
      threadIds,
    );
  }
  const list = service.sessionReadModelMeasurement().byPurpose['session-list'];
  expect(list?.reads).toBe(requests);
  // Requests reach the service in one burst or across a build already in
  // flight; either way a key runs one build and at most one waiting batch.
  const builds = list!.reads - list!.joinedReads;
  expect(builds).toBeGreaterThanOrEqual(1);
  expect(builds).toBeLessThanOrEqual(2);
  // One listing-facts read per build, whatever the request count.
  expect(project).toHaveBeenCalledTimes(builds);
});

/**
 * Hold the worker's next inventory response after its snapshot is taken.
 * The barrier is released in cleanup if a test fails while it is held.
 */
function holdNextInventoryRead(
  read: MockInstance<SessionInventoryReader['read']>,
) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => {
    markHeld = resolve;
  });
  read.mockImplementationOnce(async function (
    this: SessionInventoryReader,
    signal?: AbortSignal,
  ) {
    const snapshot = await workerRead.call(this, signal);
    markHeld();
    await released;
    return snapshot;
  });
  cleanup.push(release);
  return { held, release };
}

async function until(condition: () => boolean, label: string) {
  const deadline = performance.now() + 10_000;
  while (!condition()) {
    if (performance.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('an /events subscriber that fell back to snapshots starts at most one reconcile a second, delivers durable events and converges', async () => {
  const { store, service, bus, app } = routeWorld(3);
  const read = vi.spyOn(SessionInventoryReader.prototype, 'read');
  const reconcileStarts: number[] = [];
  const list = service.listSessionReadModel.bind(service);
  vi.spyOn(service, 'listSessionReadModel').mockImplementation(
    (authority, options) => {
      if (options.purpose === 'sse-overflow-reconcile')
        reconcileStarts.push(performance.now());
      return list(authority, options);
    },
  );

  // The connect snapshot is held so the live buffer overflows first.
  const connect = holdNextInventoryRead(read);
  const controller = new AbortController();
  cleanup.push(() => controller.abort());
  const response = await app.request('/events', { signal: controller.signal });
  expect(response.status).toBe(200);
  const frames: Array<{ event?: string; data: string }> = [];
  let readerError: unknown;
  let closing = false;
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const reading = (async () => {
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop()!;
        for (const block of blocks) {
          const lines = block.split('\n');
          frames.push({
            event: lines
              .find((line) => line.startsWith('event: '))
              ?.slice('event: '.length),
            data: lines
              .filter((line) => line.startsWith('data: '))
              .map((line) => line.slice('data: '.length))
              .join('\n'),
          });
        }
      }
    } catch (error) {
      if (!closing) readerError = error;
    }
  })();
  const snapshots = () =>
    frames
      .filter((frame) => frame.event === 'orchestration:snapshot')
      .map((frame) =>
        (
          JSON.parse(frame.data) as { sessions: Array<{ threadId: string }> }
        ).sessions.map((session) => session.threadId),
      );
  const changed = () =>
    bus.emit(SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED, {
      threadId: 'route-0',
      canRead: () => true,
    });

  await connect.held;
  // A durable event appended after connect reaches the client by replay.
  store.appendEvent({
    eventId: 'route-0:durable',
    provider: 'claude',
    threadId: 'route-0',
    turnId: 'durable-turn',
    createdAt: new Date(2026, 0, 2).toISOString(),
    method: 'turn.started',
    prompt: 'durable',
  } as never);
  // More frames than the stream buffers before it is caught up.
  for (let index = 0; index <= 16_384; index += 1) changed();
  const first = holdNextInventoryRead(read);
  connect.release();

  // Only a stream in snapshot fallback reconciles.
  await first.held;
  expect(reconcileStarts).toHaveLength(1);
  // Revisions that arrive during the reconcile require another one.
  changed();
  changed();
  first.release();
  await until(() => snapshots().length >= 2, 'first reconcile snapshot');
  expect(snapshots()[1]).not.toContain('route-late');

  // A Session created after that snapshot reaches a later one.
  seed(store, 'route-late', 50);
  changed();
  await until(
    () => snapshots().at(-1)?.includes('route-late') === true,
    'converged snapshot',
  );
  // Let any reconcile still owed run, then check the spacing.
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  expect(reconcileStarts.length).toBeGreaterThanOrEqual(2);
  expect(reconcileStarts.length).toBeLessThanOrEqual(3);
  for (let index = 1; index < reconcileStarts.length; index += 1)
    expect(
      reconcileStarts[index]! - reconcileStarts[index - 1]!,
    ).toBeGreaterThanOrEqual(990);

  const durable = frames.findIndex(
    (frame) =>
      frame.event === SERVER_EVENTS.ORCHESTRATION_EVENT &&
      (JSON.parse(frame.data) as { event?: { eventId?: string } }).event
        ?.eventId === 'route-0:durable',
  );
  expect(durable).toBeGreaterThan(-1);
  // Replay delivers the durable page before the reconcile snapshot.
  const reconcileSnapshot = frames.findIndex(
    (frame, index) =>
      frame.event === 'orchestration:snapshot' &&
      frames
        .slice(0, index)
        .some((earlier) => earlier.event === 'orchestration:snapshot'),
  );
  expect(durable).toBeLessThan(reconcileSnapshot);
  expect(readerError).toBeUndefined();

  closing = true;
  controller.abort();
  await reader.cancel().catch(() => {});
  await reading;
}, 30_000);
