// @vitest-environment node

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';

const temp = trackTempDirs();

/**
 * The re-check's shared configuration read has a life of its own: a read that
 * never settles is retired after a ceiling, a fresh read replaces it, and only
 * so many retired reads may stay pending. Every case goes through the real
 * route; the held read is the dependency (the loader, or the file read the real
 * loader makes), and time is faked: the test moves the monotonic clock the
 * read's age is measured on, and can move the wall clock separately.
 */
vi.mock('../../../providers/auth/cli-auth.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../providers/auth/cli-auth.js')
  >()),
  recaptureLoginShellPath: vi.fn(async () => true),
}));

// The real file read, except that a test can hold the read of the ACP config.
const fileReads = vi.hoisted(() => ({
  hold: false,
  signals: [] as (AbortSignal | undefined)[],
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: ((path: unknown, options?: { signal?: AbortSignal }) => {
      if (fileReads.hold && String(path).endsWith('acp.json')) {
        fileReads.signals.push(options?.signal);
        // Never settles, and ignores the signal: the worst a disk can do.
        return new Promise<never>(() => {});
      }
      return (actual.readFile as (...args: unknown[]) => unknown)(
        path,
        options,
      );
    }) as typeof actual.readFile,
  };
});

const { createACPRoutes } = await import('../acp.js');

const BUDGET_MS = 100;
const CEILING_MS = BUDGET_MS * 4;
// The cases through the real loader do real file I/O in the fresh read, so
// their budget leaves a slow host room.
const REAL_IO_BUDGET_MS = 400;
const REAL_IO_CEILING_MS = REAL_IO_BUDGET_MS * 4;
const START = new Date('2026-12-04T00:00:00Z').getTime();

beforeEach(() => {
  // Both clocks are the test's: the read's age is on the monotonic one, the
  // wall clock is what an operator or time sync can move under it.
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
  vi.setSystemTime(START);
  fileReads.hold = false;
  fileReads.signals.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

/** Time passes on both clocks. */
function later(ms: number) {
  vi.advanceTimersByTime(ms);
}

function recheckApp(configLoader: unknown, budgetMs = BUDGET_MS) {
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
  const routes = createACPRoutes({ acpBridge: {}, configLoader } as never, {
    engineDiscovery: engineDiscovery as never,
    recheckBudgetMs: budgetMs,
  });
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
    check: async () =>
      json(await app.request('/registry/recheck', { method: 'POST' })),
  };
}

/**
 * The real loader's configuration read (home-schema wait, then the file), and
 * nothing else: with no home directory to name, the route skips the Agent
 * registry lookup, which takes a process-wide lock this test does not hold.
 */
function onlyConfigReads(loader: ConfigLoader) {
  return {
    loadACPConfig: (signal?: AbortSignal) => loader.loadACPConfig(signal),
  };
}

/** A loader whose reads each take the next behaviour: hold, or answer. */
function scriptedLoader(behaviours: ('hold' | 'answer')[]) {
  const reads: { signal: AbortSignal | undefined; release: () => void }[] = [];
  return {
    reads,
    loader: {
      loadACPConfig: (signal?: AbortSignal) => {
        const behaviour = behaviours[reads.length] ?? 'answer';
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        reads.push({ signal, release });
        // A held read ignores its signal, and never settles on its own.
        return behaviour === 'hold'
          ? held.then(() => ({ connections: [] }))
          : Promise.resolve({ connections: [] });
      },
    },
  };
}

const STUCK = {
  status: 'unobserved',
  reason: 'failed',
  cause: 'settings_unreadable',
};

describe('POST /registry/recheck shared configuration read', () => {
  test('before the ceiling, rechecks join the one read: exactly one physical read, nothing looked for', async () => {
    const { loader, reads } = scriptedLoader(['hold']);
    const { check, engineDiscovery } = recheckApp(loader);
    for (let retry = 0; retry < 3; retry += 1) {
      expect((await check()).detection).toEqual({
        status: 'unobserved',
        reason: 'timed_out',
      });
      later(CEILING_MS / 4 - 1);
    }
    expect(reads).toHaveLength(1);
    expect(engineDiscovery.observeAfter).not.toHaveBeenCalled();
  });

  test('a read that never settles does not end Try again: after the ceiling a recheck gets a fresh observation with the first read still held', async () => {
    const { loader, reads } = scriptedLoader(['hold']);
    const { check, engineDiscovery } = recheckApp(loader);
    expect((await check()).detection).toMatchObject({ reason: 'timed_out' });
    expect(reads).toHaveLength(1);

    later(CEILING_MS + 1);
    const fresh = await check();
    expect(fresh.detection).toMatchObject({
      status: 'observed',
      engines: [{ engineId: 'fixture', detected: true }],
    });
    // The first read was never released; a second one answered.
    expect(reads).toHaveLength(2);
    expect(engineDiscovery.observeAfter).toHaveBeenCalledTimes(1);
    // The retired read was told to stop; the fresh one was not.
    expect(reads[0]?.signal?.aborted).toBe(true);
    expect(reads[1]?.signal?.aborted).toBe(false);
  });

  test('a wall clock moved back does not stretch the ceiling: the read is retired by elapsed time, and a fresh observation follows with the first read still held', async () => {
    const { loader, reads } = scriptedLoader(['hold']);
    const { check, engineDiscovery } = recheckApp(loader);
    expect((await check()).detection).toMatchObject({ reason: 'timed_out' });

    // An hour back on the wall clock, then more than the ceiling of real time.
    vi.setSystemTime(START - 60 * 60 * 1000);
    later(CEILING_MS + 1);
    expect(Date.now()).toBeLessThan(START);

    expect((await check()).detection).toMatchObject({ status: 'observed' });
    expect(reads).toHaveLength(2);
    expect(reads[0]?.signal?.aborted).toBe(true);
    expect(engineDiscovery.observeAfter).toHaveBeenCalledTimes(1);
  });

  test('with two retired reads still pending no third read starts: the reply is unobserved/failed with its own cause, and a settled retired read makes room again', async () => {
    const { loader, reads } = scriptedLoader(['hold', 'hold', 'answer']);
    const { check, engineDiscovery } = recheckApp(loader);
    await check();
    later(CEILING_MS + 1);
    expect((await check()).detection).toMatchObject({ reason: 'timed_out' });
    expect(reads).toHaveLength(2);

    later(CEILING_MS + 1);
    const refused = await check();
    expect(refused).toEqual({ success: true, data: [], detection: STUCK });
    // The third read was never started, and nothing was looked for.
    expect(reads).toHaveLength(2);
    expect(engineDiscovery.observeAfter).not.toHaveBeenCalled();
    // Asking again changes nothing while both are still pending.
    expect((await check()).detection).toEqual(STUCK);
    expect(reads).toHaveLength(2);

    reads[0]?.release();
    await vi.waitFor(async () => {
      expect((await check()).detection).toMatchObject({ status: 'observed' });
    });
    expect(reads).toHaveLength(3);
    expect(engineDiscovery.observeAfter).toHaveBeenCalledTimes(1);
  });

  test('retiring a read aborts the signal the file read gets, and a fresh read goes through', async () => {
    const home = temp('recheck-ceiling-file-');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'acp.json'),
      JSON.stringify({ connections: [] }),
    );
    const loader = new ConfigLoader({ projectHomeDir: home });
    const { check, engineDiscovery } = recheckApp(
      onlyConfigReads(loader),
      REAL_IO_BUDGET_MS,
    );
    fileReads.hold = true;
    expect((await check()).detection).toMatchObject({ reason: 'timed_out' });
    expect(fileReads.signals).toHaveLength(1);
    expect(fileReads.signals[0]).toBeInstanceOf(AbortSignal);
    expect(fileReads.signals[0]?.aborted).toBe(false);

    fileReads.hold = false;
    later(REAL_IO_CEILING_MS + 1);
    expect((await check()).detection).toMatchObject({ status: 'observed' });
    expect(fileReads.signals[0]?.aborted).toBe(true);
    expect(engineDiscovery.observeAfter).toHaveBeenCalledTimes(1);
  });

  test('retiring a read aborts the signal the home-schema wait gets, and a fresh read goes through', async () => {
    const home = temp('recheck-ceiling-schema-');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'acp.json'),
      JSON.stringify({ connections: [] }),
    );
    const loader = new ConfigLoader({ projectHomeDir: home });
    const real = loader.ensureHomeSchema.bind(loader);
    const waits: (AbortSignal | undefined)[] = [];
    vi.spyOn(loader, 'ensureHomeSchema').mockImplementation(
      (signal?: AbortSignal) => {
        waits.push(signal);
        // The first wait never settles, whatever the signal says.
        return waits.length === 1 ? new Promise<void>(() => {}) : real(signal);
      },
    );
    const { check } = recheckApp(onlyConfigReads(loader), REAL_IO_BUDGET_MS);
    expect((await check()).detection).toMatchObject({ reason: 'timed_out' });
    expect(waits).toHaveLength(1);
    expect(waits[0]?.aborted).toBe(false);

    later(REAL_IO_CEILING_MS + 1);
    expect((await check()).detection).toMatchObject({ status: 'observed' });
    expect(waits[0]?.aborted).toBe(true);
    expect(waits[1]?.aborted).toBe(false);
  });
});
