// @vitest-environment node

import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';

/**
 * The re-check's queue, through the real route: every PATH read is counted at
 * the call the route makes, and the configuration read is the dependency a
 * test holds. The engine discovery is a stand-in that counts its looks.
 */
const pathReads = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../../providers/auth/cli-auth.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../providers/auth/cli-auth.js')
  >()),
  recaptureLoginShellPath: vi.fn(async () => {
    pathReads.count += 1;
    return true;
  }),
}));

const { createACPRoutes } = await import('../acp.js');

const BUDGET_MS = 300;

function recheckApp(loadACPConfig: () => Promise<{ connections: never[] }>) {
  const looks = { count: 0 };
  const engineDiscovery = {
    scansBegun: () => looks.count,
    observeAfter: vi.fn(async () => {
      looks.count += 1;
      return {
        status: 'observed' as const,
        observedAt: new Date().toISOString(),
        engines: [{ engineId: 'fixture', detected: true }],
      };
    }),
  };
  const routes = createACPRoutes(
    { acpBridge: {}, configLoader: { loadACPConfig } } as never,
    { engineDiscovery: engineDiscovery as never, recheckBudgetMs: BUDGET_MS },
  );
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      credential: 'operator-credential',
      authority: 'operator-credential',
      source: 'bearer',
    });
    await next();
  });
  app.route('/', routes);
  return {
    engineDiscovery,
    check: async (signal?: AbortSignal) =>
      json(await app.request('/registry/recheck', { method: 'POST', signal })),
  };
}

const stalled = () => new Promise<never>(() => {});

describe('POST /registry/recheck queue', () => {
  test('a stalled configuration read does not hold the queue: a later check answers unobserved/timed_out within the budget, and one after the stall is released looks again', async () => {
    let stall = true;
    const { check, engineDiscovery } = recheckApp(() =>
      stall ? stalled() : Promise.resolve({ connections: [] }),
    );
    const began = Date.now();
    const first = check();
    const later = check();
    const [firstReply, laterReply] = await Promise.all([first, later]);
    expect(firstReply.detection).toEqual({
      status: 'unobserved',
      reason: 'timed_out',
    });
    expect(laterReply.detection).toEqual({
      status: 'unobserved',
      reason: 'timed_out',
    });
    // Neither waited past its own budget (a queue that only let go when the
    // stalled read did would never answer).
    expect(Date.now() - began).toBeLessThan(BUDGET_MS * 4);
    expect(engineDiscovery.observeAfter).not.toHaveBeenCalled();

    stall = false;
    const afterwards = await check();
    expect(afterwards.detection).toMatchObject({ status: 'observed' });
    expect(engineDiscovery.observeAfter).toHaveBeenCalledTimes(1);
  });

  test('a request cancelled while it is still queued never reads the PATH or looks', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const { check, engineDiscovery } = recheckApp(async () => {
      reads += 1;
      await held;
      return { connections: [] };
    });
    pathReads.count = 0;
    const first = check();
    await vi.waitFor(() => expect(reads).toBe(1));
    const cancel = new AbortController();
    const queued = check(cancel.signal);
    cancel.abort();
    // It answers while the check ahead of it still holds the queue.
    const queuedReply = await queued;
    expect(queuedReply.detection).toEqual({
      status: 'unobserved',
      reason: 'failed',
    });
    release();
    expect((await first).detection.status).toBe('observed');
    expect(pathReads.count).toBe(1);
    expect(reads).toBe(1);
    expect(engineDiscovery.observeAfter).toHaveBeenCalledTimes(1);
  });

  test('checks made one after another each read the PATH and find the engine', async () => {
    const { check, engineDiscovery } = recheckApp(async () => ({
      connections: [],
    }));
    pathReads.count = 0;
    for (let round = 1; round <= 3; round += 1) {
      const reply = await check();
      expect(reply.detection).toMatchObject({
        status: 'observed',
        engines: [{ engineId: 'fixture', detected: true }],
      });
      expect(pathReads.count).toBe(round);
    }
    expect(engineDiscovery.observeAfter).toHaveBeenCalledTimes(3);
  });
});
