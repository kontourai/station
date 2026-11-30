import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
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
  choices: {
    operator: 'off' | 'lite' | 'full';
    kontour: 'off' | 'lite' | 'full';
  },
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
    telemetryTier: choices,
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
        (updated) => {
          service.reconfigure(updated);
          options.onAppConfigPersisted?.(updated);
        },
        undefined,
        () => service.canSaveAuthorFull(),
        undefined,
        undefined,
        (request) => service.beginConsent(request),
      ),
    ),
  );
  const put = (body: unknown) =>
    app.request('/config/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  /** Count one day, then ask the host to send it the next morning (day 0 is Nov 20). */
  const sendYesterday = async (day = 0) => {
    const base = Date.UTC(2026, 10, 20 + day, 10);
    vi.setSystemTime(new Date(base));
    await service.stationStarted();
    vi.setSystemTime(new Date(base + 86_400_000));
    await service.flushDaily();
    vi.setSystemTime(new Date(base));
  };
  return { home, loader, service, put, sent, sendYesterday, logger, config };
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
  // Anonymous is the saved choice and nothing is recorded yet, so the only
  // thing between this host and a send is the notice.
  const h = await host({ operator: 'lite', kontour: 'lite' });
  try {
    vi.spyOn(h.loader, 'mutateAppConfig').mockRejectedValueOnce(
      new Error('disk full'),
    );
    const failed = await h.put(liteChoice(await lite(h)));
    expect(failed.status).toBeGreaterThanOrEqual(400);
    // Nothing the person chose is left behind.
    expect((await h.service.telemetryStatus()).liteNotices).toEqual({});
    expect(await tiers(h)).toEqual({ operator: 'lite', kontour: 'lite' });
    await h.sendYesterday();
    expect(h.sent, 'a failed choice let counts leave').toEqual([]);
    expect(
      (await h.service.outbox('operator')).some(
        (entry) => entry.tier === 'lite' && entry.reason === 'notice',
      ),
      'the due count was not held back for want of a notice',
    ).toBe(true);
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
    await h.service.stationStarted();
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
    const attempts: string[] = [];
    fresh = new UsageTelemetryService({
      homeDir: h.home,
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
    await h.service.stationStarted();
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
    // The notice that was there before still allows the due count.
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
          commit: () =>
            Promise.reject(new Error('journal could not be cleared')),
          rollback: () => operation.rollback(),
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
