import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { ProviderTaskStopResult } from '../../../providers/adapter-shape';
import { EventBus } from '../../../services/orchestration/event-bus';
import { EventStore } from '../../../services/orchestration/event-store';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service';
import { createOrchestrationRoutes } from '../orchestration';

/**
 * `POST /sessions/:threadId/provider-tasks/:taskId/stop`, through the real
 * router and service: stopping an engine's task changes the Session, so only
 * a caller who may change it reaches the adapter. Anyone else gets the
 * not-found of a missing Session.
 */
const NOW = '2026-12-23T10:00:00.000Z';
const THREAD = 'session-provider-task';

const makeTempDir = trackTempDirs();
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const directory = makeTempDir('station-provider-task-stop-');
  const store = new EventStore(join(directory, 'events.sqlite'));
  const adapter = new GateTestAdapter() as GateTestAdapter & {
    stopProviderTask?: (
      threadId: string,
      taskId: string,
    ) => Promise<ProviderTaskStopResult>;
  };
  vi.spyOn(adapter, 'hasSession').mockResolvedValue(true);
  const stop = vi.fn(
    async (
      _threadId: string,
      taskId: string,
    ): Promise<ProviderTaskStopResult> => ({
      outcome: 'stopped',
      taskId,
    }),
  );
  adapter.stopProviderTask = stop;
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  service.initialize();
  await awaitSessionAttachmentSettled(service);
  store.upsertSession({
    provider: 'claude',
    threadId: THREAD,
    status: 'ready',
    createdAt: NOW,
    updatedAt: NOW,
  });
  store.appendEvent({
    eventId: 'configured-provider-task',
    provider: 'claude',
    threadId: THREAD,
    method: 'session.configured',
    sessionId: THREAD,
    createdAt: NOW,
    metadata: { userId: 'owner' },
  });
  let user = 'owner';
  let principalCurrent = true;
  const app = createOrchestrationRoutes(service, {
    eventBus: new EventBus(),
    logger: { debug: vi.fn() },
    getUserId: () => user,
    isRequestPrincipalCurrent: () => principalCurrent,
  });
  cleanups.push(async () => {
    await service.shutdown();
    store.close();
  });
  return {
    app,
    stop,
    setUser: (value: string) => {
      user = value;
    },
    revoke: () => {
      principalCurrent = false;
    },
  };
}

const post = (f: Awaited<ReturnType<typeof fixture>>, thread = THREAD) =>
  f.app.request(`/sessions/${thread}/provider-tasks/task-1/stop`, {
    method: 'POST',
  });

describe('engine task stop route', () => {
  test("the Session's owner stops the task", async () => {
    const f = await fixture();
    const response = await post(f);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      data: { outcome: 'stopped', taskId: 'task-1' },
    });
    expect(f.stop).toHaveBeenCalledWith(THREAD, 'task-1');
  });

  test('another person is told there is no such Session, and nothing is stopped', async () => {
    const f = await fixture();
    f.setUser('someone-else');
    const response = await post(f);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      success: false,
      error: 'Session not found',
    });
    expect(f.stop).not.toHaveBeenCalled();
  });

  test('a caller whose access ended stops nothing', async () => {
    const f = await fixture();
    f.revoke();
    expect((await post(f)).status).toBe(404);
    expect(f.stop).not.toHaveBeenCalled();
  });

  test('a Session Station does not know reads as missing', async () => {
    const f = await fixture();
    expect((await post(f, 'session-unknown')).status).toBe(404);
    expect(f.stop).not.toHaveBeenCalled();
  });
});
