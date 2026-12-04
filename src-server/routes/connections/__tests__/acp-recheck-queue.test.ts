// @vitest-environment node

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { loadACPConfigFile } from '../../../domain/config-loader-storage.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';

const temp = trackTempDirs();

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

function recheckApp(loadACPConfig: () => Promise<{ connections: unknown[] }>) {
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

describe('POST /registry/recheck queue', () => {
  test('a stalled configuration read does not hold the queue: a later check answers unobserved/timed_out within the budget, and one after the stall is released looks again', async () => {
    let stall = true;
    let release: () => void = () => {};
    const held = new Promise<{ connections: never[] }>((resolve) => {
      release = () => resolve({ connections: [] });
    });
    const { check, engineDiscovery } = recheckApp(() =>
      stall ? held : Promise.resolve({ connections: [] }),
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
    release();
    const afterwards = await vi.waitFor(async () => {
      const reply = await check();
      expect(reply.detection).toMatchObject({ status: 'observed' });
      return reply;
    });
    expect(afterwards.detection).toMatchObject({ status: 'observed' });
    expect(engineDiscovery.observeAfter).toHaveBeenCalledTimes(1);
  }, 15_000);

  test('five retries against a held configuration read leave one read pending, and once it is released a fresh check looks', async () => {
    let started = 0;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = true;
    const { check, engineDiscovery } = recheckApp(async () => {
      started += 1;
      if (holding) await held;
      return { connections: [] };
    });
    // The five retries take longer than the read's ceiling in real time. The
    // clocks are held still so they all fall before it: past it, the read is
    // retired and replaced (acp-recheck-read-ceiling.test.ts). The read's age
    // is on the monotonic clock, so that one is held too.
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    try {
      for (let retry = 1; retry <= 5; retry += 1) {
        const reply = await check();
        expect(reply.data).toEqual([]);
        expect(reply.detection).toEqual({
          status: 'unobserved',
          reason: 'timed_out',
        });
      }
    } finally {
      vi.useRealTimers();
    }
    // Every retry waited on the same read; none started another.
    expect(started).toBe(1);
    expect(engineDiscovery.observeAfter).not.toHaveBeenCalled();

    holding = false;
    release();
    await vi.waitFor(async () => {
      const after = await check();
      expect(after.detection).toMatchObject({ status: 'observed' });
    });
    // The released read was replaced by a read of its own, not reused.
    expect(started).toBe(2);
    expect(engineDiscovery.observeAfter).toHaveBeenCalledTimes(1);
  }, 15_000);

  test('a configuration that cannot be read answers unobserved/failed at once, not timed_out, with the same 200 reply and an empty list', async () => {
    const dir = temp('recheck-bad-config-');
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(join(dir, 'config', 'acp.json'), '{ "connections": [');
    const { check, engineDiscovery } = recheckApp(() => loadACPConfigFile(dir));
    const began = Date.now();
    const reply = await check();
    expect(Date.now() - began).toBeLessThan(BUDGET_MS);
    expect(reply).toEqual({
      success: true,
      data: [],
      detection: { status: 'unobserved', reason: 'failed' },
    });
    expect(engineDiscovery.observeAfter).not.toHaveBeenCalled();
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
