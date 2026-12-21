/**
 * #4992: concurrent requests that reach `listSessionReadModel` through the
 * real HTTP route share builds. The service test
 * (`session-read-model-coalescing.test.ts`) owns the freshness, permission
 * and cancellation contract; this file shows the route actually reaches it.
 *
 * Real route handler, real OrchestrationService, real file-backed EventStore
 * and SQLite worker. Physical listing reads are counted at the worker
 * boundary and builds through the service's diagnostics.
 */
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { SessionInventoryReader } from '../../../services/orchestration/session-inventory-reader.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
});

test('concurrent GET /sessions/read-model requests from one principal share builds and listing reads', async () => {
  const store = new EventStore(
    join(makeTempDir('route-read-model-coalescing-'), 'orchestration.sqlite'),
  );
  stores.push(store);
  const threadIds = Array.from({ length: 10 }, (_, index) => `route-${index}`);
  threadIds.forEach((threadId, index) => {
    const createdAt = new Date(2026, 0, 1, 0, 0, index).toISOString();
    store.upsertSession({
      provider: 'claude',
      threadId,
      status: 'ready',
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
      metadata: { userId: 'route-owner', agentSlug: 'claude' },
    } as never);
  });
  const service = new OrchestrationService({
    eventStore: store,
    adoptionLedger: store.createAdoptionLedger(),
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
  } as never);
  service.initialize();
  const app = createOrchestrationRoutes(service, {
    eventBus: new EventBus(),
    logger: { debug: vi.fn() },
    getUserId: () => 'route-owner',
  });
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
