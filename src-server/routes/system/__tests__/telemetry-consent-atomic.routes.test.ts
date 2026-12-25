import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import {
  consentLockTiming,
  TelemetryLocalState,
} from '../../../services/telemetry-local-state.js';
import { TelemetryPublisherService } from '../../../services/telemetry-publisher-service.js';
import { UsageTelemetryService } from '../../../services/usage-telemetry-service.js';
import { createLogger } from '../../../utils/logger.js';
import { createConfigRoutes } from '../config.js';

const build = vi.hoisted(() => ({ endpoint: '' }));
vi.mock('../../../domain/telemetry-build-constants.js', () => ({
  get STATION_AUTHOR_TELEMETRY_ENDPOINT() {
    return build.endpoint;
  },
}));
const makeTempDir = trackTempDirs();

beforeEach(() => {
  // Only the clock: the service's own timers must not run during a test.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-20T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  build.endpoint = '';
});

/**
 * A real config route and a real telemetry service over one home, with the
 * transport recorded in process: what the host would send is what `sent`
 * holds.
 */
async function host(
  /** What the person saved; `undefined` is a host with no saved choice. */
  choices:
    | {
        operator: 'off' | 'lite' | 'full';
        kontour: 'off' | 'lite' | 'full';
      }
    | undefined,
  options: {
    kontourEndpoint?: boolean;
    dailyFacts?: ConstructorParameters<
      typeof UsageTelemetryService
    >[0]['dailyFacts'];
    onAppConfigPersisted?: (config: unknown) => void;
  } = {},
) {
  if (options.kontourEndpoint)
    build.endpoint = 'https://telemetry.example.test/v1/lite/station';
  const home = makeTempDir('station-consent-atomic-');
  const loader = new ConfigLoader({ projectHomeDir: home, watchFiles: false });
  await loader.loadAppConfig();
  const config = await loader.updateAppConfig({
    ...(choices ? { telemetryTier: choices } : {}),
    productTelemetryEndpoint: 'https://receiver.test/events',
  });
  const sent: Array<{ url: string; body: unknown }> = [];
  const logger = createLogger({ name: 'consent-atomic', level: 'error' });
  const service = new UsageTelemetryService({
    homeDir: home,
    appConfig: config,
    version: '1.2.3',
    logger,
    // A desktop start waits for the app's notice instead of printing its own.
    env: { STATION_STDOUT_HANDSHAKE: '1' },
    dailyFacts: options.dailyFacts,
    configStore: loader,
    fetch: async (url: string | Request | URL, init?: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(null, { status: 204 });
    },
  });
  const app = new Hono();
  app.route(
    '/config',
    withOperatorPrincipal(
      createConfigRoutes(
        loader,
        logger,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (updated, confirmation) => {
          service.reconfigure(updated);
          options.onAppConfigPersisted?.(updated);
          // As the runtime does: a saved choice is what a send rests on, and
          // a confirmation that cannot be written is logged, not a failed save.
          if (confirmation)
            try {
              await service.refreshLiteConfirmations(confirmation);
            } catch (error) {
              logger.warn('Usage sharing confirmation unavailable.', { error });
            }
        },
        undefined,
        () => service.canSaveAuthorFull(),
        undefined,
        undefined,
        (request) => service.beginConsent(request),
        (work) => service.withChoiceWriteLock(work),
      ),
    ),
  );
  const put = (body: unknown) =>
    app.request('/config/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  /**
   * Start the host and count a day of use: a day with no observed use sends
   * nothing, whatever is confirmed.
   */
  const started = async () => {
    // A choice this home already had was made the day before: only the days
    // after an answer are reported.
    const now = Date.now();
    vi.setSystemTime(now - 86_400_000);
    await service.refreshLiteConfirmations();
    vi.setSystemTime(now);
    await service.stationStarted();
    await service.track('client_connected', {
      surface: 'web',
      device_class: 'other',
      version: 'custom',
    });
  };
  /**
   * Count the day after the choice, then ask the host to send it the next
   * morning (day 0 is a choice made on Nov 20).
   */
  const sendYesterday = async (day = 0) => {
    const base = Date.UTC(2026, 10, 21 + day, 10);
    vi.setSystemTime(new Date(base));
    await started();
    vi.setSystemTime(new Date(base + 86_400_000));
    await service.flushDaily();
    vi.setSystemTime(new Date(base));
  };
  return {
    home,
    loader,
    service,
    put,
    sent,
    started,
    sendYesterday,
    logger,
    config,
  };
}

type Host = Awaited<ReturnType<typeof host>>;
const receiptFile = (h: Host) =>
  join(h.home, 'config', 'usage-telemetry-disclosure.json');
const tiers = async (h: Host) => (await h.loader.loadAppConfig()).telemetryTier;
const lite = async (h: Host) =>
  (await h.service.telemetryStatus()).liteInventoryRevision;
const full = async (h: Host) =>
  (await h.service.disclosure()).inventoryRevision;
const finish = async (h: Host) => {
  h.loader.dispose();
  await h.service.shutdown();
};

const liteChoice = (revision: string) => ({
  telemetryTier: { operator: 'lite', kontour: 'lite' },
  telemetryConsent: {
    acknowledgements: [],
    notices: [
      { publisher: 'operator', inventoryRevision: revision },
      { publisher: 'kontour', inventoryRevision: revision },
    ],
  },
});

test('a failed preference write leaves no Lite notice, changes no preference and sends nothing', async () => {
  // Anonymous is the default and nothing is saved yet, so the only thing
  // between this host and a send is a confirmed choice.
  const h = await host(undefined);
  try {
    vi.spyOn(h.loader, 'mutateAppConfig').mockRejectedValueOnce(
      new Error('disk full'),
    );
    const failed = await h.put(liteChoice(await lite(h)));
    expect(failed.status).toBeGreaterThanOrEqual(400);
    // Nothing the person chose is left behind.
    expect((await h.service.telemetryStatus()).liteNotices).toEqual({});
    expect(await tiers(h)).toBeUndefined();
    await h.sendYesterday();
    expect(h.sent, 'a failed choice let counts leave').toEqual([]);
    expect(
      (await h.service.telemetryStatus()).liteConfirmations,
      'a failed choice left a confirmation that could send',
    ).toEqual({});
  } finally {
    await finish(h);
  }
});

test('positive control: the same Lite choice landing records both notices, saves the choice and delivers', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    const landed = await h.put(liteChoice(await lite(h)));
    expect(landed.status).toBe(200);
    expect(
      Object.keys((await h.service.telemetryStatus()).liteNotices).sort(),
    ).toEqual(['kontour', 'operator']);
    expect(await tiers(h)).toEqual({ operator: 'lite', kontour: 'lite' });
    await h.sendYesterday();
    expect(h.sent.length).toBeGreaterThan(0);
  } finally {
    await finish(h);
  }
});

test('a second notice that is refused takes the first one back', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    const response = await h.put({
      telemetryTier: { operator: 'lite', kontour: 'lite' },
      telemetryConsent: {
        acknowledgements: [],
        notices: [
          { publisher: 'operator', inventoryRevision: await lite(h) },
          { publisher: 'kontour', inventoryRevision: 'not-the-shown-revision' },
        ],
      },
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe(
      'telemetry_notice_changed',
    );
    expect((await h.service.telemetryStatus()).liteNotices).toEqual({});
    expect(await tiers(h)).toEqual({ operator: 'off', kontour: 'off' });
  } finally {
    await finish(h);
  }
});

test('a failed Detailed save leaves no acknowledgement that could resume Detailed sending; the same save landing confirms it', async () => {
  // Detailed is saved already but unconfirmed, so the host sends only what a
  // notice allows. An acknowledgement alone would switch it to Detailed.
  const h = await host({ operator: 'full', kontour: 'full' });
  try {
    const choice = {
      telemetryTier: { operator: 'full', kontour: 'full' },
      telemetryConsent: {
        acknowledgements: [
          { publisher: 'operator', inventoryRevision: await full(h) },
        ],
        notices: [],
      },
    };
    expect(
      (await h.service.telemetryStatus()).publishers.operator,
    ).toMatchObject({ tier: 'lite', reason: 'disclosure' });
    vi.spyOn(h.loader, 'mutateAppConfig').mockRejectedValueOnce(
      new Error('disk full'),
    );
    const failed = await h.put(choice);
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(
      existsSync(receiptFile(h)),
      'an acknowledgement was left behind',
    ).toBe(false);
    expect(
      (await h.service.telemetryStatus()).publishers.operator,
      'a failed save switched the host to Detailed',
    ).toMatchObject({ tier: 'lite', reason: 'disclosure' });
    expect(h.service.active).toBe(false);
    await h.service.flush();
    expect(h.sent, 'a failed save let Detailed events leave').toEqual([]);

    // Positive control: with the write working, the receipt lands with the
    // choice and the host is confirmed for Detailed.
    const landed = await h.put(choice);
    expect(landed.status).toBe(200);
    expect(existsSync(receiptFile(h))).toBe(true);
    expect(
      (await h.service.telemetryStatus()).publishers.operator,
    ).toMatchObject({ tier: 'full' });
    expect(JSON.parse(readFileSync(receiptFile(h), 'utf8'))).toMatchObject({
      inventoryRevision: expect.any(String),
    });
  } finally {
    await finish(h);
  }
});

test('the status says when the operator has no destination, so a stale receipt does not read as deliverable', async () => {
  const h = await host({ operator: 'lite', kontour: 'lite' });
  try {
    await h.service.recordLiteNotice('operator', await lite(h));
    expect(
      (await h.service.telemetryStatus()).publishers.operator
        .endpointConfigured,
    ).toBe(true);
    // The address is removed after the receipt was recorded.
    h.service.reconfigure({
      ...(await h.loader.loadAppConfig()),
      productTelemetryEndpoint: undefined,
    });
    const status = await h.service.telemetryStatus();
    expect(status.publishers.operator.endpointConfigured).toBe(false);
    expect(status.liteNotices.operator).toBeDefined();
  } finally {
    await finish(h);
  }
});

test('receipts are refused without a choice, from an agent-shaped request body, or in an unknown shape', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    const noChoice = await h.put({
      telemetryConsent: { acknowledgements: [], notices: [] },
    });
    expect(noChoice.status).toBe(400);
    const extraKey = await h.put({
      telemetryTier: { operator: 'lite', kontour: 'lite' },
      telemetryConsent: { acknowledgements: [], notices: [], also: 1 },
    });
    expect(extraKey.status).toBe(400);
    expect(await tiers(h)).toEqual({ operator: 'off', kontour: 'off' });
  } finally {
    await finish(h);
  }
});

test('delivery is held from the first receipt until the choice lands, then goes out', async () => {
  const h = await host({ operator: 'lite', kontour: 'lite' });
  try {
    await h.started();
    const base = Date.UTC(2026, 10, 20, 10);
    const operation = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: await lite(h) }],
    });
    // The receipt stands, the preference has not landed: nothing may leave.
    vi.setSystemTime(new Date(base + 86_400_000));
    await h.service.flushDaily();
    expect(h.sent, 'a send went out on a half-applied choice').toEqual([]);

    await operation.commit();
    await h.service.flushDaily();
    expect(h.sent.length).toBeGreaterThan(0);
  } finally {
    await finish(h);
  }
});

test('a rolled-back choice puts the receipts back and releases the hold', async () => {
  const h = await host({ operator: 'lite', kontour: 'lite' });
  try {
    const operation = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: await lite(h) }],
    });
    expect(
      Object.keys((await h.service.telemetryStatus()).liteNotices),
    ).toEqual(['operator']);
    await operation.rollback();
    expect((await h.service.telemetryStatus()).liteNotices).toEqual({});
    // The hold is released: a following choice is not blocked.
    const next = await h.service.beginConsent({
      acknowledgements: [],
      notices: [],
    });
    await next.commit();
  } finally {
    await finish(h);
  }
});

const dailyFile = (h: Host) => join(h.home, 'config', 'telemetry-daily.json');
const DAY_AFTER = new Date('2026-11-21T10:00:00.000Z');

test('a daily flush that began before the choice cannot reserve or send on a receipt that has not committed', async () => {
  let pause = false;
  let entered!: () => void;
  const reachedFacts = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const h = await host(
    { operator: 'lite', kontour: 'off' },
    {
      dailyFacts: async () => {
        if (pause) {
          entered();
          await gate;
        }
        return {
          paired_devices_bucket: '0',
          private_plugins_bucket: '0',
          layouts_customized: false,
          home_replaced: false,
          branding_overridden: false,
        } as never;
      },
    },
  );
  try {
    await h.service.stationStarted();
    vi.setSystemTime(DAY_AFTER);
    pause = true;
    const flushing = h.service.flushDaily();
    await reachedFacts;
    const staged = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: await lite(h) }],
    });
    resume();
    await flushing;
    expect(h.sent, 'a flush already running sent on a staged receipt').toEqual(
      [],
    );
    await staged.rollback();
    // Nothing was reserved either: once the choice is undone the day is
    // still held back for want of a notice, not lost.
    await h.service.flushDaily();
    expect(h.sent).toEqual([]);
  } finally {
    resume();
    await finish(h);
  }
});

test('a new service over the same files undoes an unfinished choice before it admits anything', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  let fresh: UsageTelemetryService | undefined;
  try {
    await h.service.stationStarted();
    const staged = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: await lite(h) }],
    });
    // The first service never finishes: this is the process ending mid-save.
    endLockOwner(h);
    const attempts: string[] = [];
    fresh = new UsageTelemetryService({
      homeDir: h.home,
      configStore: h.loader,
      appConfig: await h.loader.loadAppConfig(),
      version: '1.2.3',
      logger: h.logger,
      env: { STATION_STDOUT_HANDSHAKE: '1' },
      fetch: async (url: string | Request | URL) => {
        attempts.push(String(url));
        return new Response(null, { status: 204 });
      },
    });
    vi.setSystemTime(DAY_AFTER);
    expect(
      (await fresh.telemetryStatus()).liteNotices,
      'the interrupted choice left its notice standing',
    ).toEqual({});
    await fresh.flushDaily();
    expect(attempts, 'a restart sent on an interrupted choice').toEqual([]);
    await staged.rollback();
  } finally {
    await fresh?.shutdown();
    await finish(h);
  }
});

test('a malformed old Detailed receipt is put back byte for byte, and no notice survives a failed save', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    await h.service.stationStarted();
    writeFileSync(receiptFile(h), '{bad');
    vi.spyOn(h.loader, 'mutateAppConfig').mockRejectedValueOnce(
      new Error('disk full'),
    );
    const failed = await h.put(liteChoice(await lite(h)));
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(readFileSync(receiptFile(h), 'utf8')).toBe('{bad');
    expect((await h.service.telemetryStatus()).liteNotices).toEqual({});
    vi.setSystemTime(DAY_AFTER);
    await h.service.flushDaily();
    expect(h.sent, 'a failed save left a notice that let counts go').toEqual(
      [],
    );
  } finally {
    await finish(h);
  }
});

test('a valid old receipt is restored with its exact bytes, whitespace included', async () => {
  const h = await host({ operator: 'full', kontour: 'off' });
  try {
    const revision = await full(h);
    await h.service.acknowledgeDisclosure(revision);
    const before = Buffer.from(
      `${JSON.stringify(JSON.parse(readFileSync(receiptFile(h), 'utf8')), null, 2)}\r\n`,
    );
    writeFileSync(receiptFile(h), before);
    vi.spyOn(h.loader, 'mutateAppConfig').mockRejectedValueOnce(
      new Error('disk full'),
    );
    const failed = await h.put({
      telemetryTier: { operator: 'full' },
      telemetryConsent: {
        acknowledgements: [
          { publisher: 'operator', inventoryRevision: revision },
        ],
        notices: [],
      },
    });
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(readFileSync(receiptFile(h)).equals(before)).toBe(true);
  } finally {
    await finish(h);
  }
});

test('a choice that fails before anything is staged releases the queue, and what was there still delivers', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    await h.started();
    const revision = await lite(h);
    await h.service.recordLiteNotice('operator', revision);
    const before = readFileSync(dailyFile(h));
    writeFileSync(dailyFile(h), '{bad');
    let failed: Response;
    try {
      failed = await h.put(liteChoice(revision));
    } finally {
      writeFileSync(dailyFile(h), before);
    }
    expect(failed.status).toBeGreaterThanOrEqual(400);
    // What was confirmed before still allows the due count.
    vi.setSystemTime(DAY_AFTER);
    await h.service.flushDaily();
    expect(h.sent.length, 'the hold was left on after a failed start').toBe(1);
    // And the next choice is not stuck behind the failed one.
    const next = await Promise.race([
      Promise.resolve(h.put(liteChoice(revision))).then(
        (response: Response) => response.status,
      ),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('still waiting'), 3000),
      ),
    ]);
    expect(next).toBe(200);
  } finally {
    await finish(h);
  }
});

test('a runtime effect that fails after the preference committed does not turn the save into a failure', async () => {
  const h = await host(
    { operator: 'off', kontour: 'off' },
    {
      onAppConfigPersisted: () => {
        throw new Error('runtime callback failed');
      },
    },
  );
  try {
    const response = await h.put(liteChoice(await lite(h)));
    expect(response.status, 'a committed save was reported as failed').toBe(
      200,
    );
    expect(await tiers(h)).toEqual({ operator: 'lite', kontour: 'lite' });
    expect(
      Object.keys((await h.service.telemetryStatus()).liteNotices).sort(),
    ).toEqual(['kontour', 'operator']);
  } finally {
    await finish(h);
  }
});

test('a choice that carries receipts carries nothing else', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    const response = await h.put({
      ...liteChoice(await lite(h)),
      defaultModel: 'something-else',
    });
    expect(response.status).toBe(400);
    expect(await tiers(h)).toEqual({ operator: 'off', kontour: 'off' });
    expect((await h.service.telemetryStatus()).liteNotices).toEqual({});
  } finally {
    await finish(h);
  }
});

test('rolling back one choice leaves a notice that another writer recorded meanwhile', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    const revision = await lite(h);
    const staged = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: revision }],
    });
    // Privacy & sharing records Kontour's notice on its own while the choice
    // is open: it waits behind the choice, then lands after the rollback.
    const meanwhile = h.service.recordLiteNotice('kontour', revision);
    await staged.rollback();
    await meanwhile;
    expect(
      Object.keys((await h.service.telemetryStatus()).liteNotices),
      'a rollback undid a write that was not its own',
    ).toEqual(['kontour']);
  } finally {
    await finish(h);
  }
});

test('the status says the host can take a choice and its receipts together', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    expect((await h.service.telemetryStatus()).bundledConsent).toBe(true);
  } finally {
    await finish(h);
  }
});

test('a rollback that cannot put its records back keeps every send closed, and the next start finishes the job', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  let next: UsageTelemetryService | undefined;
  try {
    await h.service.stationStarted();
    const staged = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: await lite(h) }],
    });
    const local = (
      h.service as unknown as {
        publishers: { local: { daily: (...a: unknown[]) => unknown } };
      }
    ).publishers.local;
    const daily = local.daily.bind(local);
    local.daily = () => Promise.reject(new Error('disk full'));
    await expect(staged.rollback()).rejects.toThrow(/could not undo/);
    // The notice is still standing, but nothing is admitted on it, and the
    // disk is still failing, so a flush cannot undo it either.
    vi.setSystemTime(DAY_AFTER);
    await h.service.flushDaily();
    expect(h.sent, 'a failed restore let counts go').toEqual([]);
    expect(
      existsSync(join(h.home, 'config', 'telemetry-consent-pending.json')),
    ).toBe(true);
    local.daily = daily;

    // A later start undoes it from the journal, before admitting anything.
    next = new UsageTelemetryService({
      homeDir: h.home,
      configStore: h.loader,
      appConfig: await h.loader.loadAppConfig(),
      version: '1.2.3',
      logger: h.logger,
      env: { STATION_STDOUT_HANDSHAKE: '1' },
      fetch: async (url: string | Request | URL, init?: RequestInit) => {
        h.sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return new Response(null, { status: 204 });
      },
    });
    expect((await next.telemetryStatus()).liteNotices).toEqual({});
    await next.flushDaily();
    expect(h.sent).toEqual([]);
    expect(
      existsSync(join(h.home, 'config', 'telemetry-consent-pending.json')),
    ).toBe(false);
  } finally {
    await next?.shutdown();
    await finish(h);
  }
});

test('a rollback keeps a notice that was written outside the queue after the choice staged it', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    const revision = await lite(h);
    const staged = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: revision }],
    });
    // A writer that does not go through the service's queue replaces it.
    vi.setSystemTime(new Date('2026-11-20T10:05:00.000Z'));
    const publishers = (
      h.service as unknown as {
        publishers: {
          recordNotice: (publisher: string, revision: string) => Promise<void>;
        };
      }
    ).publishers;
    await publishers.recordNotice('operator', revision);
    await staged.rollback();
    expect(
      (await h.service.telemetryStatus()).liteNotices.operator?.shownAt,
      'a rollback undid a write that was not its own',
    ).toBe('2026-11-20T10:05:00.000Z');
  } finally {
    await finish(h);
  }
});

test('a choice that cannot complete after the preference landed puts the preference back and reports failure', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    const begin = h.service.beginConsent.bind(h.service);
    vi.spyOn(h.service, 'beginConsent').mockImplementationOnce(
      async (request) => {
        const operation = await begin(request);
        return {
          ...operation,
          commit: () =>
            Promise.reject(new Error('journal could not be cleared')),
        };
      },
    );
    const response = await h.put(liteChoice(await lite(h)));
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await tiers(h)).toEqual({ operator: 'off', kontour: 'off' });
    expect((await h.service.telemetryStatus()).liteNotices).toEqual({});
    vi.setSystemTime(DAY_AFTER);
    await h.service.flushDaily();
    expect(h.sent).toEqual([]);
  } finally {
    await finish(h);
  }
});

// ---------------------------------------------------------------------------
// Round 4: the journal is the single authority for an unfinished choice. Each
// of these is an executed review probe, run through the real route and service.
// ---------------------------------------------------------------------------

const pendingFile = (h: Host) =>
  join(h.home, 'config', 'telemetry-consent-pending.json');
const lockFile = (h: Host) => join(h.home, 'config', 'telemetry-consent.lock');

/** A process id that belonged to a process that has since exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', '0'], { windowsHide: true });
  return child.pid;
}

/**
 * The process that holds the per-home lock ends: its lock file stays behind,
 * naming a process that is gone. (A test cannot end its own process.)
 */
function endLockOwner(h: Host) {
  if (!existsSync(lockFile(h))) return;
  const held = JSON.parse(readFileSync(lockFile(h), 'utf8'));
  writeFileSync(
    lockFile(h),
    `${JSON.stringify({ ...held, pid: deadPid() })}\n`,
  );
}

function freshOn(h: Host, appConfig = h.config) {
  return new UsageTelemetryService({
    homeDir: h.home,
    appConfig,
    version: '1.2.3',
    logger: h.logger,
    env: { STATION_STDOUT_HANDSHAKE: '1' },
    configStore: h.loader,
    fetch: async (url: string | Request | URL, init?: RequestInit) => {
      h.sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(null, { status: 204 });
    },
  });
}

test('probe 1: a second save while the first one is still not undone is refused and changes nothing', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    await h.started();
    const revision = await lite(h);
    const storage = vi.spyOn(TelemetryLocalState.prototype, 'daily');
    vi.spyOn(h.loader, 'mutateAppConfig').mockImplementationOnce(async () => {
      // From here the disk refuses every receipt write, so the undo fails.
      storage.mockRejectedValue(new Error('daily state unavailable'));
      throw new Error('first preference write failed');
    });
    const first = await h.put(liteChoice(revision));
    expect(first.status).toBe(500);
    expect(await first.json()).toMatchObject({
      code: 'telemetry_consent_recovery_pending',
    });
    const original = readFileSync(pendingFile(h), 'utf8');

    // The same failure again: the answer is the same, the journal is the first
    // one, and nothing leaves.
    vi.setSystemTime(new Date('2026-11-20T10:01:00.000Z'));
    const second = await h.put(liteChoice(revision));
    expect(second.status).toBe(500);
    expect(await second.json()).toMatchObject({
      code: 'telemetry_consent_recovery_pending',
    });
    expect(readFileSync(pendingFile(h), 'utf8')).toBe(original);
    vi.setSystemTime(DAY_AFTER);
    await h.service.flushDaily();
    expect(
      h.sent,
      'a count left while an earlier choice stood un-undone',
    ).toEqual([]);

    // Once the undo can run, the earlier choice's receipts are gone and the
    // person has to choose again.
    storage.mockRestore();
    expect((await h.service.telemetryStatus()).liteNotices).toEqual({});
    expect(existsSync(pendingFile(h))).toBe(false);
    await h.service.flushDaily();
    expect(h.sent).toEqual([]);
    expect((await h.put(liteChoice(revision))).status).toBe(200);
    await h.sendYesterday(1);
    expect(h.sent).toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('probe 2: a restart between the preference write and the journal completing puts the preference back too', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  let fresh: UsageTelemetryService | undefined;
  let request: Promise<Response> | undefined;
  let continueCommit: (() => void) | undefined;
  try {
    const revision = await lite(h);
    await h.service.stationStarted();
    const begin = h.service.beginConsent.bind(h.service);
    let reachedCommit!: () => void;
    const committing = new Promise<void>((resolve) => {
      reachedCommit = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      continueCommit = resolve;
    });
    vi.spyOn(h.service, 'beginConsent').mockImplementationOnce(
      async (...args) => {
        const operation = await begin(...args);
        return {
          ...operation,
          commit: async () => {
            reachedCommit();
            await resume;
            await operation.commit();
          },
        };
      },
    );
    request = Promise.resolve(h.put(liteChoice(revision)));
    await committing;
    // The preference is on disk, the journal still stands: the process ends.
    const interrupted = await h.loader.loadAppConfig();
    expect(interrupted.telemetryTier?.operator).toBe('lite');
    endLockOwner(h);
    fresh = freshOn(h, interrupted);
    await fresh.telemetryStatus();
    expect(existsSync(pendingFile(h))).toBe(false);
    expect(
      (await tiers(h))?.operator,
      'the interrupted choice kept its preference',
    ).toBe('off');
    expect((await fresh.telemetryStatus()).liteNotices).toEqual({});
    vi.setSystemTime(DAY_AFTER);
    await fresh.flushDaily();
    expect(h.sent, 'a restart sent on a choice that never completed').toEqual(
      [],
    );
    continueCommit?.();
    expect((await request).status).toBe(409);
    expect((await tiers(h))?.operator).toBe('off');
    expect(h.sent).toEqual([]);
  } finally {
    continueCommit?.();
    await request?.catch(() => undefined);
    await fresh?.shutdown();
    await finish(h);
  }
});

test('probe 3: a journal that is valid JSON with an invalid entry is not trusted, and keeps every send closed', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  let fresh: UsageTelemetryService | undefined;
  let staged:
    | Awaited<ReturnType<UsageTelemetryService['beginConsent']>>
    | undefined;
  try {
    await h.service.stationStarted();
    staged = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: await lite(h) }],
    });
    const journal = JSON.parse(readFileSync(pendingFile(h), 'utf8'));
    journal.records[0].kind = 'corrupt';
    const damaged = JSON.stringify(journal);
    writeFileSync(pendingFile(h), damaged);
    endLockOwner(h);
    fresh = freshOn(h);
    vi.setSystemTime(DAY_AFTER);
    await fresh.flushDaily();
    expect(h.sent, 'an unreadable journal let a count go').toEqual([]);
    expect(
      readFileSync(pendingFile(h), 'utf8'),
      'an unreadable journal was removed',
    ).toBe(damaged);
    // A new choice is refused rather than written over it.
    const refused = await h.put(liteChoice(await lite(h)));
    expect(refused.status).toBe(500);
    expect(await refused.json()).toMatchObject({
      code: 'telemetry_consent_recovery_pending',
    });
    expect(readFileSync(pendingFile(h), 'utf8')).toBe(damaged);
  } finally {
    await fresh?.shutdown();
    await staged?.rollback().catch(() => undefined);
    await finish(h);
  }
});

test('probe 4: a choice that cannot be staged or undone says recovery is pending', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    await h.started();
    const revision = await lite(h);
    const daily = TelemetryLocalState.prototype.daily;
    // Once the journal stands, the daily state refuses every write: staging
    // fails, and so does the undo.
    const storage = vi
      .spyOn(TelemetryLocalState.prototype, 'daily')
      .mockImplementation(function (this: TelemetryLocalState, update) {
        if (existsSync(pendingFile(h)))
          return Promise.reject(new Error('daily state unavailable'));
        return daily.call(this, update);
      });
    const failed = await h.put(liteChoice(revision));
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({
      code: 'telemetry_consent_recovery_pending',
    });
    expect(existsSync(pendingFile(h))).toBe(true);
    expect(h.sent).toEqual([]);
    storage.mockRestore();
    expect((await h.put(liteChoice(revision))).status).toBe(200);
    // With the choice finally saved, the day that was counted goes out.
    vi.setSystemTime(DAY_AFTER);
    await h.service.flushDaily();
    expect(h.sent).toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('probe 5: a choice whose preference cannot be put back keeps its journal while the new preference stands', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    const begin = h.service.beginConsent.bind(h.service);
    vi.spyOn(h.service, 'beginConsent').mockImplementationOnce(
      async (...args) => {
        const operation = await begin(...args);
        return {
          ...operation,
          commit: () =>
            Promise.reject(new Error('journal could not be cleared')),
        };
      },
    );
    const mutate = h.loader.mutateAppConfig.bind(h.loader);
    let writes = 0;
    vi.spyOn(h.loader, 'mutateAppConfig').mockImplementation(async (fn) => {
      writes += 1;
      // The first write (the choice) lands; every later one (the put-back) fails.
      if (writes > 1) throw new Error('config write failed');
      return mutate(fn);
    });
    const response = await h.put(liteChoice(await lite(h)));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      code: 'telemetry_consent_recovery_pending',
    });
    // The new preference survives, so the journal must too.
    expect((await tiers(h))?.operator).toBe('lite');
    expect(existsSync(pendingFile(h))).toBe(true);
    vi.setSystemTime(DAY_AFTER);
    await h.service.flushDaily();
    expect(h.sent).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('the journal names the prior and intended tier and every record before anything lands', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    const revision = await lite(h);
    const seen: Array<{ at: string; journal: any }> = [];
    const read = () => JSON.parse(readFileSync(pendingFile(h), 'utf8'));
    const record = TelemetryPublisherService.prototype.recordNotice;
    vi.spyOn(
      TelemetryPublisherService.prototype,
      'recordNotice',
    ).mockImplementation(function (this: TelemetryPublisherService, ...args) {
      seen.push({ at: 'first record written', journal: read() });
      return record.apply(this, args);
    });
    const mutate = h.loader.mutateAppConfig.bind(h.loader);
    vi.spyOn(h.loader, 'mutateAppConfig').mockImplementationOnce(async (fn) => {
      await mutate(async (current) => {
        const out = await fn(current);
        seen.push({ at: 'preference write', journal: read() });
        return out;
      });
      throw new Error('stop after the preference write');
    });
    expect((await h.put(liteChoice(revision))).status).toBe(400);
    const first = seen.find((entry) => entry.at === 'first record written');
    const preference = seen.find((entry) => entry.at === 'preference write');
    expect(first?.journal.tier).toBeNull();
    expect(first?.journal.records).toHaveLength(2);
    for (const entry of first?.journal.records ?? []) {
      expect(entry).toMatchObject({
        kind: 'notice',
        before: null,
        intended: {
          inventoryRevision: revision,
          shownAt: '2026-11-20T10:00:00.000Z',
        },
      });
    }
    expect(preference?.journal.tier).toEqual({
      prior: { operator: 'off', kontour: 'off' },
      intended: { operator: 'lite', kontour: 'lite' },
    });
    // The failed write was put back from that record.
    expect(await tiers(h)).toEqual({ operator: 'off', kontour: 'off' });
    expect(existsSync(pendingFile(h))).toBe(false);
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('a Detailed receipt is recorded with the bytes it will write, and those bytes are what lands', async () => {
  const h = await host({ operator: 'full', kontour: 'off' });
  try {
    const revision = await full(h);
    let journalAtWrite: any;
    const mutate = h.loader.mutateAppConfig.bind(h.loader);
    vi.spyOn(h.loader, 'mutateAppConfig').mockImplementationOnce(async (fn) => {
      journalAtWrite = JSON.parse(readFileSync(pendingFile(h), 'utf8'));
      return mutate(fn);
    });
    const response = await h.put({
      telemetryTier: { operator: 'full' },
      telemetryConsent: {
        acknowledgements: [
          { publisher: 'operator', inventoryRevision: revision },
        ],
        notices: [],
      },
    });
    expect(response.status).toBe(200);
    expect(journalAtWrite.records).toHaveLength(1);
    expect(journalAtWrite.records[0]).toMatchObject({
      kind: 'receipt',
      publisher: 'operator',
      before: null,
    });
    expect(
      Buffer.from(journalAtWrite.records[0].intended, 'base64').equals(
        readFileSync(receiptFile(h)),
      ),
    ).toBe(true);
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('a journal may only be created, never written over', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    const local = new TelemetryLocalState(h.home);
    const journal = {
      version: 1 as const,
      id: 'one',
      startedAt: '2026-11-20T10:00:00.000Z',
      tier: null,
      records: [],
    };
    await local.createConsentJournal(journal);
    await expect(
      local.createConsentJournal({ ...journal, id: 'two' }),
    ).rejects.toMatchObject({ code: 'EEXIST' });
    expect((await local.readConsentJournal())?.id).toBe('one');
    // Neither a replacement nor a removal by another choice's id takes it.
    await expect(
      local.replaceConsentJournal({ ...journal, id: 'two' }),
    ).rejects.toThrow();
    await expect(local.removeConsentJournal('two')).rejects.toThrow();
    expect((await local.readConsentJournal())?.id).toBe('one');
    await local.removeConsentJournal('one');
    expect(existsSync(pendingFile(h))).toBe(false);
  } finally {
    await finish(h);
  }
});

test('a journal that appears after the check is not written over', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    const planted = JSON.stringify({ version: 1, id: 'someone-else' });
    writeFileSync(pendingFile(h), planted);
    // The recovery check is made to miss it, as a journal created a moment
    // later would be.
    vi.spyOn(
      TelemetryLocalState.prototype,
      'readConsentJournal',
    ).mockResolvedValueOnce(undefined);
    const response = await h.put(liteChoice(await lite(h)));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      code: 'telemetry_consent_recovery_pending',
    });
    expect(readFileSync(pendingFile(h), 'utf8')).toBe(planted);
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('a journal path that cannot be read keeps every send closed', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    await h.service.stationStarted();
    // A directory where the journal belongs: it exists, and reading it fails.
    mkdirSync(pendingFile(h));
    vi.setSystemTime(DAY_AFTER);
    await h.service.flushDaily();
    expect(h.sent).toEqual([]);
    const response = await h.put(liteChoice(await lite(h)));
    expect(response.status).toBe(500);
    expect(existsSync(pendingFile(h))).toBe(true);
    expect(h.sent).toEqual([]);
  } finally {
    await finish(h);
  }
});

test('the headless startup notice offers the terminal path as commands that run when copied', async () => {
  const h = await host(undefined);
  try {
    const publishers = (
      h.service as unknown as {
        publishers: { notice: (headless: boolean) => Promise<void> };
      }
    ).publishers;
    const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await publishers.notice(true);
    const lines = written.mock.calls
      .map(([chunk]) => String(chunk))
      .join('')
      .split('\n');
    expect(lines.join('\n')).toContain(
      'Choose in Settings > Privacy & sharing.',
    );
    // One command per line, in the saved-Station form, with the note about
    // turning sharing off on its own line.
    expect(lines).toContain('  Or, from a terminal paired with this Station:');
    // The command line holds only the command, so copying it whole runs it.
    expect(lines).toContain(
      '    station telemetry confirm --tier lite --station=<name>',
    );
    for (const line of lines.filter((entry) =>
      /station (stations add|telemetry confirm)/.test(entry),
    ))
      expect(line.trim()).toMatch(/^station /);
    expect(lines).toContain(
      '  To turn sharing off instead, use --tier off in that command.',
    );
    expect(lines.join('\n')).not.toMatch(
      /station telemetry confirm(?! --tier lite --station)/,
    );
    expect(lines.join('\n')).not.toContain('[--tier lite|off]');
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('a separate receipt writer waits for a choice that is being applied, in any process', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    await h.service.stationStarted();
    const revision = await lite(h);
    const operation = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: revision }],
    });
    // Another process: its own local state over the same home.
    const other = new TelemetryLocalState(h.home);
    let acquired = false;
    const waiting = other.withConsentLock(async () => {
      acquired = true;
    });
    // Station's own startup notice writer, as a terminal start runs it.
    const publishers = (
      h.service as unknown as {
        publishers: { notice: (headless: boolean) => Promise<void> };
      }
    ).publishers;
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    let noticed = false;
    const startup = publishers.notice(true).then(() => {
      noticed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(acquired, 'another process took the lock mid-choice').toBe(false);
    expect(noticed, 'the startup notice wrote inside a choice').toBe(false);
    expect(
      JSON.parse(readFileSync(dailyFile(h), 'utf8')).notices.kontour,
    ).toBeUndefined();
    await operation.commit();
    await Promise.all([waiting, startup]);
    expect(acquired).toBe(true);
    expect(noticed, 'the startup notice never ran after the choice').toBe(true);
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('the separate receipt writers wait for a choice that is being applied', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    await h.service.stationStarted();
    const revision = await lite(h);
    const operation = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: revision }],
    });
    let noticeWritten = false;
    let receiptWritten = false;
    const notice = h.service.recordLiteNotice('kontour', revision).then(() => {
      noticeWritten = true;
    });
    const receipt = h.service.acknowledgeDisclosure(await full(h)).then(() => {
      receiptWritten = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(noticeWritten, 'a notice was written inside a choice').toBe(false);
    expect(receiptWritten, 'a receipt was written inside a choice').toBe(false);
    expect(existsSync(receiptFile(h))).toBe(false);
    expect(
      JSON.parse(readFileSync(dailyFile(h), 'utf8')).notices.kontour,
    ).toBeUndefined();
    await operation.commit();
    await Promise.all([notice, receipt]);
    expect(existsSync(receiptFile(h))).toBe(true);
    expect(
      JSON.parse(readFileSync(dailyFile(h), 'utf8')).notices.kontour,
    ).toBeDefined();
  } finally {
    await finish(h);
  }
});

test('a lock whose process is gone is broken, and a lock a live other process holds is waited for, then the choice is refused', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  const timing = { ...consentLockTiming };
  let other: ReturnType<typeof spawn> | undefined;
  try {
    const revision = await lite(h);
    // The process that held the lock ended without releasing it.
    writeFileSync(
      lockFile(h),
      `${JSON.stringify({ owner: 'gone', pid: deadPid() })}\n`,
    );
    expect((await h.put(liteChoice(revision))).status).toBe(200);
    expect(existsSync(lockFile(h)), 'the lock outlived its choice').toBe(false);

    // A different process that is alive holds it: never broken, the choice is
    // refused after the wait.
    other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const live = `${JSON.stringify({ owner: 'live', pid: other.pid })}\n`;
    writeFileSync(lockFile(h), live);
    consentLockTiming.waitMs = 200;
    const refused = await h.put({
      telemetryTier: { operator: 'off', kontour: 'off' },
      telemetryConsent: { acknowledgements: [], notices: [] },
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: 'telemetry_consent_busy',
    });
    expect(readFileSync(lockFile(h), 'utf8')).toBe(live);
    expect(await tiers(h)).toEqual({ operator: 'lite', kontour: 'lite' });

    // It ends; its lock is now a dead process's and is broken.
    other.kill();
    await new Promise((resolve) => other?.once('exit', resolve));
    consentLockTiming.waitMs = 5000;
    expect((await h.put(liteChoice(revision))).status).toBe(200);
  } finally {
    other?.kill();
    Object.assign(consentLockTiming, timing);
    await finish(h);
  }
});

test('a lock that names this process but an owner it does not hold is a dead run whose pid was reused, and is broken', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    writeFileSync(
      lockFile(h),
      `${JSON.stringify({ owner: 'a-run-that-died', pid: process.pid })}\n`,
    );
    const answer = await h.put(liteChoice(await lite(h)));
    expect(answer.status, 'a reused pid wedged the lock').toBe(200);
    expect(existsSync(lockFile(h))).toBe(false);
  } finally {
    await finish(h);
  }
});

test('R1: a restart that gets the dead run pid undoes its journal, and delivery and new choices resume', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  let fresh: UsageTelemetryService | undefined;
  try {
    await h.service.stationStarted();
    await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: await lite(h) }],
    });
    // The run dies holding the lock; the restarted process has the same pid
    // but is not the owner the lock names.
    const held = JSON.parse(readFileSync(lockFile(h), 'utf8'));
    expect(held.pid).toBe(process.pid);
    writeFileSync(
      lockFile(h),
      `${JSON.stringify({ ...held, owner: 'the-dead-run' })}\n`,
    );
    fresh = freshOn(h);
    await fresh.flushDaily();
    expect(existsSync(pendingFile(h)), 'the dead run journal stands').toBe(
      false,
    );
    expect(existsSync(lockFile(h))).toBe(false);
    expect((await h.put(liteChoice(await lite(h)))).status).toBe(200);
  } finally {
    await fresh?.shutdown();
    await finish(h);
  }
});

test('R2: a tier saved in Settings while a choice stands un-undone is not put back by recovery, and no count goes out', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    await h.service.stationStarted();
    await h.service.recordLiteNotice('operator', await lite(h));
    // Home: Don't share. The preference lands, completion fails, and the
    // put-back fails too.
    const begin = h.service.beginConsent.bind(h.service);
    vi.spyOn(h.service, 'beginConsent').mockImplementationOnce(
      async (...args) => {
        const operation = await begin(...args);
        return {
          ...operation,
          commit: () =>
            Promise.reject(new Error('journal could not be cleared')),
        };
      },
    );
    const mutate = h.loader.mutateAppConfig.bind(h.loader);
    let writes = 0;
    const spy = vi
      .spyOn(h.loader, 'mutateAppConfig')
      .mockImplementation(async (fn) => {
        writes += 1;
        if (writes > 1) throw new Error('config write failed');
        return mutate(fn);
      });
    const home = await h.put({
      telemetryTier: { operator: 'off', kontour: 'off' },
      telemetryConsent: { acknowledgements: [], notices: [] },
    });
    expect(home.status).toBe(500);
    expect(existsSync(pendingFile(h))).toBe(true);
    spy.mockRestore();

    // Settings: Anonymous, then Don't share. The unfinished choice is undone
    // first, under the lock, and then each write lands.
    expect((await h.put({ telemetryTier: { operator: 'lite' } })).status).toBe(
      200,
    );
    expect((await h.put({ telemetryTier: { operator: 'off' } })).status).toBe(
      200,
    );
    expect(existsSync(pendingFile(h))).toBe(false);
    await h.service.flushDaily();
    expect(
      (await tiers(h))?.operator,
      'recovery undid the saved Don’t share',
    ).toBe('off');
    vi.setSystemTime(DAY_AFTER);
    await h.service.flushDaily();
    expect(h.sent, 'a count went out after Don’t share was saved').toEqual([]);
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('R2: while the unfinished choice cannot be undone a tier change from Settings is refused, and one that changes no tier is not', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    await h.service.stationStarted();
    const revision = await lite(h);
    const storage = vi.spyOn(TelemetryLocalState.prototype, 'daily');
    vi.spyOn(h.loader, 'mutateAppConfig').mockImplementationOnce(async () => {
      storage.mockRejectedValue(new Error('daily state unavailable'));
      throw new Error('first preference write failed');
    });
    expect((await h.put(liteChoice(revision))).status).toBe(500);
    const original = readFileSync(pendingFile(h), 'utf8');

    const change = await h.put({ telemetryTier: { operator: 'off' } });
    expect(change.status).toBe(500);
    expect(await change.json()).toMatchObject({
      code: 'telemetry_consent_recovery_pending',
    });
    expect((await tiers(h))?.operator).toBe('lite');
    expect(readFileSync(pendingFile(h), 'utf8')).toBe(original);

    // A write that leaves every tier as it is still goes through.
    const same = await h.put({
      telemetryTier: { operator: 'lite', kontour: 'off' },
      defaultModel: 'a-model',
    });
    expect(same.status).toBe(200);
    expect(readFileSync(pendingFile(h), 'utf8')).toBe(original);
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('a tier write from Settings waits for a choice that is being applied', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    await h.service.stationStarted();
    const operation = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: await lite(h) }],
    });
    let landed = false;
    const write = Promise.resolve(
      h.put({ telemetryTier: { operator: 'off' } }),
    ).then((response: Response) => {
      landed = true;
      return response;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(landed, 'a tier was written inside a choice').toBe(false);
    expect((await tiers(h))?.operator).toBe('lite');
    await operation.rollback();
    expect((await write).status).toBe(200);
    expect((await tiers(h))?.operator).toBe('off');
  } finally {
    await finish(h);
  }
});

test('R3: a choice that fails before staging a notice on a home with no daily state fails without recovery pending', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    const revision = await lite(h);
    expect(existsSync(dailyFile(h))).toBe(false);
    vi.spyOn(
      TelemetryPublisherService.prototype,
      'recordNotice',
    ).mockRejectedValueOnce(new Error('disk full'));
    const first = await h.put(liteChoice(revision));
    expect(first.status).not.toBe(500);
    expect(await first.json()).toMatchObject({
      code: 'telemetry_consent_failed',
    });
    expect(existsSync(pendingFile(h))).toBe(false);
    vi.restoreAllMocks();
    expect((await h.put(liteChoice(revision))).status).toBe(200);
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('any other failure of a choice answers a fixed sentence and a stable code, not the underlying message', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    vi.spyOn(h.loader, 'mutateAppConfig').mockRejectedValueOnce(
      new Error('SECRET-DETAIL /private/path'),
    );
    const failed = await h.put(liteChoice(await lite(h)));
    expect(failed.status).toBe(400);
    const body = await failed.json();
    expect(body).toEqual({
      success: false,
      error:
        'This usage-sharing choice could not be saved, and nothing was changed. Try again.',
      code: 'telemetry_consent_failed',
    });
    expect(JSON.stringify(body)).not.toContain('SECRET-DETAIL');
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});

test('a lock another process broke as stale is not released by the choice that lost it', async () => {
  const h = await host({ operator: 'lite', kontour: 'off' });
  try {
    const operation = await h.service.beginConsent({
      acknowledgements: [],
      notices: [{ publisher: 'operator', inventoryRevision: await lite(h) }],
    });
    // Another process judged this one dead, broke the lock and holds its own.
    const theirs = `${JSON.stringify({ owner: 'theirs', pid: process.pid })}\n`;
    writeFileSync(lockFile(h), theirs);
    await expect(operation.commit()).rejects.toMatchObject({
      code: 'telemetry_consent_interrupted',
    });
    await operation.rollback();
    expect(readFileSync(lockFile(h), 'utf8')).toBe(theirs);
  } finally {
    await finish(h);
  }
});

test('the answers to a refused or un-undone choice are fixed sentences with a code, never the underlying error text', async () => {
  const h = await host({ operator: 'off', kontour: 'off' });
  try {
    const refused = await h.put({
      telemetryTier: { operator: 'lite', kontour: 'lite' },
      telemetryConsent: {
        acknowledgements: [],
        notices: [
          {
            publisher: 'operator',
            inventoryRevision: 'not-the-shown-revision',
          },
        ],
      },
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      success: false,
      error: 'What is included changed. Review it and try again.',
      code: 'telemetry_notice_changed',
    });

    await h.service.stationStarted();
    const daily = TelemetryLocalState.prototype.daily;
    vi.spyOn(TelemetryLocalState.prototype, 'daily').mockImplementation(
      function (this: TelemetryLocalState, update) {
        if (existsSync(pendingFile(h)))
          return Promise.reject(new Error('SECRET-DETAIL /private/path'));
        return daily.call(this, update);
      },
    );
    const pending = await h.put(liteChoice(await lite(h)));
    expect(pending.status).toBe(500);
    const body = (await pending.json()) as { error: string; code: string };
    expect(body.code).toBe('telemetry_consent_recovery_pending');
    expect(body.error).toBe(
      'Station could not undo this usage-sharing choice, so it sends nothing until that is undone.',
    );
    expect(JSON.stringify(body)).not.toContain('SECRET-DETAIL');
  } finally {
    vi.restoreAllMocks();
    await finish(h);
  }
});
