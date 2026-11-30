import { existsSync, readFileSync } from 'node:fs';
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
  options: { kontourEndpoint?: boolean } = {},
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
        (updated) => service.reconfigure(updated),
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
  return { home, loader, service, put, sent, sendYesterday };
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

    operation.commit();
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
    next.commit();
  } finally {
    await finish(h);
  }
});
