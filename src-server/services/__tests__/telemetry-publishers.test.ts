import { existsSync } from 'node:fs';
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
  type ProductTelemetryBatch,
  type StationDailyPing,
  TELEMETRY_OUTBOX_LIMITS,
  type TelemetryOutboxEntry,
} from '@kontourai/station-contracts/product-telemetry';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import {
  LITE_TELEMETRY_INVENTORY_REVISION,
  parseProductTelemetryBatch,
  parseStationDailyPing,
} from '@kontourai/station-shared/product-telemetry';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../domain/config-loader.js';
import { mergeAppConfigUpdate } from '../../domain/config-loader-app.js';
import { createUsageTelemetryDisclosureRoutes } from '../../routes/operations/usage-telemetry-disclosure.js';
import { createConfigRoutes } from '../../routes/system/config.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { createLogger } from '../../utils/logger.js';
import { TelemetryLocalState } from '../telemetry-local-state.js';
import { UsageTelemetryService } from '../usage-telemetry-service.js';

const credentialReads = vi.hoisted(() => ({
  paths: new Set<string>(),
  accessed: [] as string[],
  observe(input: unknown) {
    const path =
      input instanceof URL ? decodeURIComponent(input.pathname) : String(input);
    if (this.paths.has(path)) this.accessed.push(path);
  },
}));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const defaultExport = {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      credentialReads.observe(args[0]);
      return fs.readFileSync(...args);
    },
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      credentialReads.observe(args[0]);
      return fs.openSync(...args);
    },
    createReadStream: (...args: Parameters<typeof fs.createReadStream>) => {
      credentialReads.observe(args[0]);
      return fs.createReadStream(...args);
    },
  };
  return { ...fs, ...defaultExport, default: defaultExport };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  const defaultExport = {
    ...fs,
    readFile: (...args: Parameters<typeof fs.readFile>) => {
      credentialReads.observe(args[0]);
      return fs.readFile(...args);
    },
    open: (...args: Parameters<typeof fs.open>) => {
      credentialReads.observe(args[0]);
      return fs.open(...args);
    },
  };
  return { ...fs, ...defaultExport, default: defaultExport };
});

const build = vi.hoisted(() => ({
  endpoint: '',
}));
vi.mock('../../domain/telemetry-build-constants.js', () => ({
  get STATION_AUTHOR_TELEMETRY_ENDPOINT() {
    return build.endpoint;
  },
}));
const makeTempDir = trackTempDirs();
const services: UsageTelemetryService[] = [];
const servers: Server[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-10-12T10:00:00Z');
  build.endpoint = '';
});
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.shutdown()));
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        }),
    ),
  );
  credentialReads.paths.clear();
  credentialReads.accessed.length = 0;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function receiver(hold?: Promise<void>) {
  let received!: () => void;
  const entered = new Promise<void>((resolve) => {
    received = resolve;
  });
  const payloads: unknown[] = [];
  const headers: Array<string | undefined> = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const payload = JSON.parse(body);
    payloads.push(payload);
    received();
    await hold;
    headers.push(request.headers['x-api-key'] as string | undefined);
    const batch = payload as ProductTelemetryBatch;
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify(
        batch.events
          ? {
              receipt: {
                protocol: 'station-product-commit/v1',
                receiptId: '11111111-2222-4333-8444-555555555555',
                sourceId: '22222222-2222-4333-8444-555555555555',
                eventIds: batch.events.map((event) => event.event_id),
                inserted: batch.events.length,
                alreadyPresent: 0,
                storedAt: new Date().toISOString(),
              },
            }
          : {},
      ),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Receiver did not bind TCP');
  return {
    entered,
    endpoint: `http://127.0.0.1:${address.port}/v1/product/events`,
    payloads,
    headers,
  };
}
async function service(
  endpoint: string,
  config: Partial<AppConfig> = {},
  env: NodeJS.ProcessEnv = {},
  existingHome?: string,
  loggerOverride?: ConstructorParameters<
    typeof UsageTelemetryService
  >[0]['logger'],
  fetchOverride?: typeof globalThis.fetch,
  dailyUsage?: ConstructorParameters<
    typeof UsageTelemetryService
  >[0]['dailyUsage'],
) {
  const home = existingHome ?? makeTempDir('station-publishers-');
  const logger = loggerOverride ?? { warn: vi.fn() };
  const configValue: AppConfig = {
    defaultModel: 'fixture',
    invokeModel: 'fixture',
    structureModel: 'fixture',
    productTelemetryEndpoint: endpoint,
    telemetryTier: { operator: 'lite', kontour: 'lite' },
    ...config,
  };
  const live = new UsageTelemetryService({
    homeDir: home,
    appConfig: configValue,
    version: '1.2.3',
    env,
    logger,
    fetch: fetchOverride,
    dailyUsage,
  });
  services.push(live);
  return { live, home, config: configValue };
}
/**
 * The fixture's saved choice was made the day before: only the days after an
 * answer are reported, so today's use goes out tomorrow.
 */
async function answeredYesterday(live: UsageTelemetryService) {
  const now = Date.now();
  vi.setSystemTime(now - 86_400_000);
  await live.refreshLiteConfirmations();
  vi.setSystemTime(now);
}
async function flush(live: UsageTelemetryService) {
  await live.flushDaily();
  await live.flush();
}
function daily(payloads: unknown[]) {
  return payloads.filter(
    (payload): payload is StationDailyPing =>
      !!payload &&
      typeof payload === 'object' &&
      'event' in payload &&
      payload.event === 'station_daily',
  );
}

test('persists one daily attempt across simultaneous flushes and a real service restart', async () => {
  const sink = await receiver();
  const { live, home } = await service(sink.endpoint);
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('client_connected', {
    surface: 'web',
    device_class: 'other',
    version: 'custom',
  });
  await live.track('engine_turn', { engine: 'codex', outcome: 'completed' });
  await live.track('engine_connect_failed', { engine: 'codex' });
  await live.track('safe_mode_entered', { reason: 'user' });
  await Promise.all([flush(live), flush(live)]);
  expect(daily(sink.payloads)).toEqual([]);
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await Promise.all([flush(live), flush(live)]);
  const reopened = await service(sink.endpoint, {}, {}, home);
  await reopened.live.stationStarted();
  await flush(reopened.live);
  expect(daily(sink.payloads)).toHaveLength(1);
  const ping = parseStationDailyPing(daily(sink.payloads)[0], [], ['1.2.3']);
  expect(ping.surfaces_today).toEqual(['web']);
  expect(ping.engines_used_today).toEqual(['codex']);
  expect(ping.engine_connect_failures).toEqual([
    { engine: 'codex', bucket: '1' },
  ]);
  expect(ping.safe_mode_entered).toBe(1);
  expect(ping.first_active_this_week).toBe(true);
  expect(ping.first_active_this_month).toBe(true);
  expect(Object.keys(ping)).not.toContain('distinct_id');
  await expect(
    access(join(home, 'config', 'usage-telemetry-id')),
  ).rejects.toMatchObject({ code: 'ENOENT' });
  const persisted = JSON.parse(
    await readFile(join(home, 'config', 'telemetry-daily.json'), 'utf8'),
  );
  expect(persisted.firstRun).toBe('2026-10-11');
  expect(persisted.lastActiveDay).toBe('2026-10-12');
  expect(
    (await stat(join(home, 'config', 'telemetry-daily.json'))).size,
  ).toBeLessThan(16 * 1024);
  await reopened.live.track('engine_turn', {
    engine: 'claude',
    outcome: 'completed',
  });
  vi.setSystemTime('2026-10-14T10:00:00Z');
  await flush(reopened.live);
  expect(daily(sink.payloads)).toHaveLength(2);
});

test('catches up only the latest observed unsent day, preserves weekly and monthly flags', async () => {
  const sink = await receiver();
  const { live, home } = await service(sink.endpoint);
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'failed' });
  await live.shutdown();
  vi.setSystemTime('2026-10-13T10:00:00Z');
  const next = await service(sink.endpoint, {}, {}, home);
  await next.live.stationStarted();
  await flush(next.live);
  expect(daily(sink.payloads)).toHaveLength(1);
  expect(daily(sink.payloads)[0].engines_used_today).toEqual(['claude']);
  await flush(next.live);
  expect(daily(sink.payloads)).toHaveLength(1);
  vi.setSystemTime('2026-11-02T10:00:00Z');
  await next.live.stationStarted();
  await next.live.track('engine_turn', {
    engine: 'ollama',
    outcome: 'completed',
  });
  await flush(next.live);
  expect(daily(sink.payloads)).toHaveLength(1);
  vi.setSystemTime('2026-11-03T10:00:00Z');
  await flush(next.live);
  expect(daily(sink.payloads)).toHaveLength(2);
  expect(daily(sink.payloads)[1]).toMatchObject({
    engines_used_today: ['ollama'],
    first_active_this_week: true,
    first_active_this_month: true,
  });
});

test.each([
  [undefined, undefined, 'unknown'],
  ['beta', 'nightly', 'unknown'],
  ['stable', 'dev', 'stable'],
  [undefined, 'nightly', 'nightly'],
  ['private-build-label', undefined, 'unknown'],
] as const)(
  'daily channel serializes captured build stamp %s and environment fallback %s as %s',
  async (channel, fallback, expected) => {
    vi.stubGlobal('__STATION_SERVER_BUILD__', { channel });
    const sink = await receiver();
    const { live } = await service(
      sink.endpoint,
      {},
      { STATION_CHANNEL: fallback },
    );
    await answeredYesterday(live);
    await live.stationStarted();
    await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
    vi.setSystemTime('2026-10-13T10:00:00Z');
    await flush(live);
    expect(daily(sink.payloads)[0].channel).toBe(expected);
  },
);

test.each([
  [undefined, undefined],
  ['unknown', undefined],
  ['private-build-label', undefined],
  ['beta', undefined],
  ['source-checkout', 'source-checkout'],
] as const)(
  'Full channel %s serializes as %s without unknown',
  async (channel, expected) => {
    vi.stubGlobal('__STATION_SERVER_BUILD__', { channel });
    const sink = await receiver();
    const { live } = await service(sink.endpoint, {
      telemetryTier: { operator: 'full' },
    });
    await live.acknowledgeDisclosure(
      (await live.disclosure()).inventoryRevision,
    );
    await live.track('plugin_removed', { plugin: 'custom' });
    await live.flush();
    expect(sink.payloads).toHaveLength(1);
    const batch = parseProductTelemetryBatch(sink.payloads[0]);
    expect(batch.events[0].build.channel).toBe(expected);
    if (expected === undefined)
      expect(batch.events[0].build).not.toHaveProperty('channel');
  },
);

test('Full timestamps round down to the UTC minute at both publishers', async () => {
  const author = await receiver();
  const operator = await receiver();
  build.endpoint = author.endpoint;
  const { live } = await service(operator.endpoint, {
    telemetryTier: { operator: 'full', kontour: 'full' },
  });
  const revision = (await live.disclosure()).inventoryRevision;
  await live.acknowledgeDisclosure(revision);
  await live.acknowledgeDisclosure(revision, 'kontour', author.endpoint);
  vi.setSystemTime('2026-10-12T10:23:45.678Z');
  await live.track('plugin_removed', { plugin: 'custom' });
  await live.flush();
  for (const sink of [author, operator]) {
    expect(sink.payloads).toHaveLength(1);
    const batch = parseProductTelemetryBatch(sink.payloads[0]);
    expect(batch.events[0]).toMatchObject({
      occurred_at: '2026-10-12T10:23:00.000Z',
      observed_at: '2026-10-12T10:23:00.000Z',
    });
  }
});

test('daily sender maps a persisted malformed version to custom', async () => {
  const sink = await receiver();
  const { live, home } = await service(sink.endpoint);
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  const path = join(home, 'config', 'telemetry-daily.json');
  const state = JSON.parse(await readFile(path, 'utf8'));
  state.ping.version = 'private build';
  await writeFile(path, JSON.stringify(state));
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await live.flushDaily();
  expect(daily(sink.payloads)).toHaveLength(1);
  expect(daily(sink.payloads)[0].version).toBe('custom');
});

test('a dev running version sends one custom daily ping and saves its reservation', async () => {
  const sink = await receiver();
  const home = makeTempDir('station-publishers-dev-');
  const live = new UsageTelemetryService({
    homeDir: home,
    appConfig: {
      defaultModel: 'fixture',
      invokeModel: 'fixture',
      structureModel: 'fixture',
      productTelemetryEndpoint: sink.endpoint,
      telemetryTier: { operator: 'lite', kontour: 'off' },
    },
    version: 'dev',
    env: {},
    logger: { warn: vi.fn() },
  });
  services.push(live);
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await Promise.all([live.flushDaily(), live.flushDaily()]);
  expect(daily(sink.payloads)).toHaveLength(1);
  expect(daily(sink.payloads)[0].version).toBe('custom');
  const state = JSON.parse(
    await readFile(join(home, 'config', 'telemetry-daily.json'), 'utf8'),
  );
  expect(state.attempted.operator).toBe('2026-10-13');
  expect(state.reported.operator).toBe('2026-10-12');
  expect(await live.outbox('operator')).toMatchObject([
    { outcome: 'sent', payload: { event: 'station_daily', version: 'custom' } },
  ]);
});

test('keeps author inert with an empty build constant even when runtime environment supplies one', async () => {
  const operator = await receiver();
  const forbiddenAuthor = await receiver();
  const { live } = await service(
    operator.endpoint,
    {},
    { STATION_AUTHOR_TELEMETRY_ENDPOINT: forbiddenAuthor.endpoint },
  );
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await flush(live);
  expect(daily(operator.payloads)).toHaveLength(1);
  expect(forbiddenAuthor.payloads).toEqual([]);
});

test('independent sinks honor their own tier and never share operator credentials', async () => {
  const author = await receiver();
  const operator = await receiver();
  build.endpoint = author.endpoint;
  const { live, config } = await service(
    operator.endpoint,
    { productTelemetryEndpoint: undefined },
    {
      STATION_PRODUCT_TELEMETRY_KEY: 'operator-only',
      STATION_PRODUCT_TELEMETRY_ENDPOINT: operator.endpoint,
    },
  );
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await flush(live);
  expect(daily(author.payloads)).toHaveLength(1);
  expect(daily(operator.payloads)).toHaveLength(1);
  expect(author.headers).toEqual([undefined]);
  expect(operator.headers).toEqual([undefined]);
  expect(daily(author.payloads)[0].event_id).not.toBe(
    daily(operator.payloads)[0].event_id,
  );
  live.reconfigure({
    ...config,
    telemetryTier: { kontour: 'off', operator: 'lite' },
  });
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-14T10:00:00Z');
  await flush(live);
  expect(daily(author.payloads)).toHaveLength(1);
  expect(daily(operator.payloads)).toHaveLength(2);
  live.reconfigure({
    ...config,
    telemetryTier: { kontour: 'lite', operator: 'off' },
  });
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-15T10:00:00Z');
  await flush(live);
  // Kontour was off until that day: its reports start with the next one.
  expect(daily(author.payloads)).toHaveLength(1);
  expect(daily(operator.payloads)).toHaveLength(2);
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-16T10:00:00Z');
  await flush(live);
  expect(daily(author.payloads)).toHaveLength(2);
  expect(daily(operator.payloads)).toHaveLength(2);
});

test.each(['kontour', 'operator'] as const)(
  'changing the other publisher does not abort %s delivery already in flight',
  async (retained) => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const author = await receiver(retained === 'kontour' ? hold : undefined);
    const operator = await receiver(retained === 'operator' ? hold : undefined);
    build.endpoint = author.endpoint;
    const { live, config } = await service(operator.endpoint);
    await answeredYesterday(live);
    await live.stationStarted();
    await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
    vi.setSystemTime('2026-10-13T10:00:00Z');
    const flushing = flush(live);
    try {
      await (retained === 'kontour' ? author.entered : operator.entered);
      live.reconfigure({
        ...config,
        telemetryTier:
          retained === 'kontour'
            ? { kontour: 'lite', operator: 'off' }
            : { kontour: 'off', operator: 'lite' },
      });
    } finally {
      release();
    }
    await flushing;
    expect(
      (await live.outbox(retained)).some(
        (row) => row.tier === 'lite' && row.outcome === 'sent',
      ),
    ).toBe(true);
  },
);

test('never sends a Full event at Lite; Full needs its own receipt and uses the monthly ID', async () => {
  const sink = await receiver();
  const { live, home, config } = await service(sink.endpoint);
  await live.stationStarted();
  await live.acknowledgeDisclosure((await live.disclosure()).inventoryRevision);
  await live.track('plugin_installed', { plugin: 'custom' });
  await flush(live);
  expect(
    sink.payloads.every((payload) => !('events' in (payload as object))),
  ).toBe(true);
  expect(
    (await live.outbox('operator')).some(
      (row) =>
        row.tier === 'full' &&
        row.outcome === 'dropped' &&
        row.reason === 'disclosure',
    ),
  ).toBe(true);
  await live.acknowledgeDisclosure((await live.disclosure()).inventoryRevision);
  live.reconfigure({
    ...config,
    telemetryTier: { operator: 'full', kontour: 'full' },
  });
  await live.track('plugin_removed', { plugin: 'custom' });
  await flush(live);
  const batches = sink.payloads.filter(
    (payload): payload is ProductTelemetryBatch =>
      !!payload && typeof payload === 'object' && 'events' in payload,
  );
  expect(batches).toHaveLength(1);
  expect(
    batches[0].events.some((event) => event.event === 'plugin_removed'),
  ).toBe(true);
  expect(batches[0].distinct_id).toMatch(/^[a-f0-9]{64}$/);
  expect(
    (await live.outbox('operator')).some(
      (row) => row.tier === 'full' && row.outcome === 'sent',
    ),
  ).toBe(true);
  expect(
    await readFile(join(home, 'config', 'usage-telemetry-id'), 'utf8'),
  ).not.toContain(batches[0].distinct_id);
});

test('author Full consent is separate, destination-bound, and does not inherit operator credentials', async () => {
  const author = await receiver();
  const operator = await receiver();
  build.endpoint = author.endpoint;
  const { live, home } = await service(
    operator.endpoint,
    {
      productTelemetryEndpoint: undefined,
      telemetryTier: { operator: 'full', kontour: 'full' },
    },
    {
      STATION_PRODUCT_TELEMETRY_ENDPOINT: operator.endpoint,
      STATION_PRODUCT_TELEMETRY_KEY: 'operator-only',
    },
  );
  await live.stationStarted();
  await live.acknowledgeDisclosure((await live.disclosure()).inventoryRevision);
  expect((await live.telemetryStatus()).publishers.kontour.tier).toBe('lite');
  const app = createUsageTelemetryDisclosureRoutes(live);
  const shown = (await (
    await app.request('/disclosure?publisher=kontour')
  ).json()) as { data: { destination: string; inventoryRevision: string } };
  expect(shown.data.destination).toBe(author.endpoint);
  const acknowledge = (destination: string) =>
    app.request('/disclosure/acknowledgements', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        publisher: 'kontour',
        destination,
        inventoryRevision: shown.data.inventoryRevision,
        acknowledgementProtocol: 2,
      }),
    });
  expect((await acknowledge(operator.endpoint)).status).toBe(409);
  expect((await acknowledge(author.endpoint)).status).toBe(200);
  expect((await live.telemetryStatus()).publishers.kontour.tier).toBe('full');
  const disclosed = await live.disclosure('kontour');
  expect(disclosed.telemetryEnabled).toBe(true);
  expect(disclosed.enabledSource).toBe('config');
  expect(disclosed.publishers).toMatchObject({
    kontour: { tier: 'full', source: 'config', userChoice: 'full' },
    operator: { tier: 'full', source: 'config', userChoice: 'full' },
  });
  await live.track('plugin_installed', { plugin: 'custom' });
  await live.flush();
  expect(author.headers).toEqual([undefined]);
  expect(operator.headers).toEqual(['operator-only']);
  expect((author.payloads[0] as ProductTelemetryBatch).distinct_id).not.toBe(
    (operator.payloads[0] as ProductTelemetryBatch).distinct_id,
  );
  expect(author.payloads).toHaveLength(1);
  expect((author.payloads[0] as ProductTelemetryBatch).distinct_id).toMatch(
    /^[a-f0-9]{64}$/,
  );
  await live.recordTierLowering('operator');
  await live.submitFeedback({
    publisher: 'operator',
    action: 'tier-lowered',
    reason: 'privacy',
  });
  expect(operator.headers).toEqual(['operator-only', undefined]);
  const receiptPath = join(
    home,
    'config',
    'usage-telemetry-disclosure-kontour.json',
  );
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  expect(receipt).toMatchObject({
    publisher: 'kontour',
    destination: author.endpoint,
  });
  await writeFile(
    receiptPath,
    JSON.stringify({ ...receipt, destination: operator.endpoint }),
  );
  expect((await live.telemetryStatus()).publishers.kontour).toMatchObject({
    tier: 'lite',
    reason: 'disclosure',
  });
});

test.each(['kontour', 'operator'] as const)(
  'changing the other publisher does not fence %s Full delivery',
  async (retained) => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const author = await receiver(retained === 'kontour' ? hold : undefined);
    const operator = await receiver(retained === 'operator' ? hold : undefined);
    build.endpoint = author.endpoint;
    const { live, config } = await service(operator.endpoint, {
      telemetryTier: { operator: 'full', kontour: 'full' },
    });
    await live.stationStarted();
    const revision = (await live.disclosure()).inventoryRevision;
    await live.acknowledgeDisclosure(revision);
    await live.acknowledgeDisclosure(revision, 'kontour', author.endpoint);
    await live.track('plugin_removed', { plugin: 'custom' });
    const flushing = live.flush();
    try {
      await (retained === 'kontour' ? author.entered : operator.entered);
      live.reconfigure({
        ...config,
        telemetryTier:
          retained === 'kontour'
            ? { kontour: 'full', operator: 'off' }
            : { kontour: 'off', operator: 'full' },
      });
    } finally {
      release();
    }
    await flushing;
    expect(
      (await live.outbox(retained)).some(
        (row) => row.tier === 'full' && row.outcome === 'sent',
      ),
    ).toBe(true);
  },
);

test('shutdown aborts a pending daily request and records its dropped outcome before returning', async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sink = await receiver(hold);
  const { live } = await service(sink.endpoint);
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-13T10:00:00Z');
  const flushing = live.flushDaily();
  try {
    await sink.entered;
    await live.shutdown();
    await flushing;
  } finally {
    release();
  }
  expect(
    (await live.outbox('operator')).some(
      (row) =>
        row.tier === 'lite' &&
        row.reason === 'transport' &&
        row.outcome === 'dropped',
    ),
  ).toBe(true);
});

test('shared shutdown abort reaches Full while the daily ledger publication is contended', async () => {
  let releaseReceiver!: () => void;
  const hold = new Promise<void>((resolve) => {
    releaseReceiver = resolve;
  });
  const sink = await receiver(hold);
  let fullSignal: AbortSignal | undefined;
  const observeFetch: typeof globalThis.fetch = (input, init) => {
    if (typeof init?.body === 'string' && 'events' in JSON.parse(init.body))
      fullSignal = init.signal ?? undefined;
    return globalThis.fetch(input, init);
  };
  const { live, home } = await service(
    sink.endpoint,
    { telemetryTier: { operator: 'full', kontour: 'lite' } },
    {},
    undefined,
    undefined,
    observeFetch,
  );
  await live.acknowledgeDisclosure((await live.disclosure()).inventoryRevision);
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-13T10:00:00Z');
  const releaseLedger = await acquireFileMutationLockAsync(
    join(home, 'config', 'telemetry-outbox.json.mutation'),
  );
  const fullFlush = live.flush();
  let dailyFlush: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  try {
    await sink.entered;
    dailyFlush = live.flushDaily();
    await vi.waitFor(() => expect(daily(sink.payloads)).toHaveLength(1));
    const budget = new AbortController();
    stopping = live.shutdown(budget.signal);
    expect(
      fullSignal?.aborted,
      'the Full request must still be pending before budget expiry',
    ).toBe(false);
    budget.abort();
    expect(
      fullSignal?.aborted,
      'local ledger contention cannot delay the shared network abort',
    ).toBe(true);
  } finally {
    await releaseLedger();
    releaseReceiver();
    await Promise.all([fullFlush, dailyFlush, stopping]);
  }
});

test('DNT suppresses every publisher, including explicit feedback', async () => {
  const sink = await receiver();
  build.endpoint = sink.endpoint;
  const { live } = await service(sink.endpoint, {}, { DO_NOT_TRACK: 'yes' });
  for (const publisher of ['kontour', 'operator'] as const) {
    await expect(
      live.acknowledgeDisclosure(
        (await live.disclosure(publisher)).inventoryRevision,
        publisher,
        sink.endpoint,
      ),
    ).rejects.toThrow('DO_NOT_TRACK');
  }
  await live.stationStarted();
  await flush(live);
  await live.submitFeedback({
    publisher: 'operator',
    action: 'tier-lowered',
    reason: 'privacy',
  });
  expect(sink.payloads).toEqual([]);
  expect((await live.outbox()).every((row) => row.reason === 'DNT')).toBe(true);
});

test('DNT tierLowered guard leaves no lowering eligibility or ledger write', async () => {
  const sink = await receiver();
  const { live, home } = await service(
    sink.endpoint,
    {},
    { DO_NOT_TRACK: 'yes' },
  );
  await live.recordTierLowering('operator', 'privacy');
  await expect(
    access(join(home, 'config', 'telemetry-daily.json')),
  ).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await live.outbox()).toEqual([]);
  expect(sink.payloads).toEqual([]);
});

test('tier-lowering reasons share one persisted UTC-day budget with standalone feedback per publisher', async () => {
  const author = await receiver();
  const operator = await receiver();
  build.endpoint = author.endpoint;
  const { live, home } = await service(operator.endpoint);
  await Promise.all([
    live.recordTierLowering('operator', 'privacy'),
    live.recordTierLowering('operator', 'other'),
  ]);
  await live.recordTierLowering('kontour', 'privacy');
  const reopened = await service(operator.endpoint, {}, {}, home);
  await reopened.live.recordTierLowering('operator', 'other');
  await reopened.live.recordTierLowering('operator');
  expect(
    await reopened.live.submitFeedback({
      publisher: 'operator',
      action: 'tier-lowered',
      reason: 'privacy',
    }),
  ).toBe(false);
  expect(operator.payloads).toHaveLength(1);
  expect(author.payloads).toHaveLength(1);
  vi.setSystemTime('2026-10-13T00:00:00Z');
  await reopened.live.recordTierLowering('operator');
  expect(
    await reopened.live.submitFeedback({
      publisher: 'operator',
      action: 'tier-lowered',
      reason: 'privacy',
    }),
  ).toBe(true);
  await reopened.live.recordTierLowering('operator', 'other');
  await reopened.live.recordTierLowering('kontour', 'other');
  expect(operator.payloads).toHaveLength(2);
  expect(author.payloads).toHaveLength(2);
});

test('a headless start prints its sharing notice once even with stdout logs off', async () => {
  vi.stubEnv('STATION_STDOUT_LOGS', '0');
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const notices = () =>
    stderr.mock.calls.filter(([message]) =>
      String(message).includes('Station usage sharing:'),
    ).length;
  const sink = await receiver();
  const unconfirmed = { telemetryTier: undefined };
  const { live } = await service(sink.endpoint, unconfirmed);
  await live.stationStarted();
  await live.stationStarted();
  expect(notices()).toBe(1);
  // A Station with an interface shows the choice there instead.
  const ui = await service(sink.endpoint, unconfirmed, {
    STATION_STDOUT_HANDSHAKE: '1',
  });
  await ui.live.stationStarted();
  expect(notices()).toBe(1);
});

/** Counts one day of use with `engine`, at 10:00 UTC on that day. */
async function countUse(
  live: UsageTelemetryService,
  day: string,
  engine: 'claude' | 'codex' | 'ollama',
) {
  vi.setSystemTime(`${day}T10:00:00Z`);
  await live.track('engine_turn', { engine, outcome: 'completed' });
}
async function choose(
  live: UsageTelemetryService,
  config: AppConfig,
  telemetryTier: AppConfig['telemetryTier'],
  via: 'onboarding' | 'settings' | 'cli' = 'settings',
) {
  live.reconfigure({ ...config, telemetryTier });
  await live.refreshLiteConfirmations({ via, publishers: ['operator'] });
}
const enginesSent = (payloads: unknown[]) =>
  daily(payloads).map((ping) => ping.engines_used_today);

test('a yes reports only the days after it: nothing from the day before or from that day', async () => {
  const sink = await receiver();
  const { live, home, config } = await service(
    sink.endpoint,
    { telemetryTier: undefined },
    { STATION_STDOUT_HANDSHAKE: '1' },
  );
  await live.stationStarted();
  // An old shown notice is not an answer.
  await live.recordLiteNotice('operator', LITE_TELEMETRY_INVENTORY_REVISION);
  await countUse(live, '2026-10-12', 'claude');
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await live.flushDaily();
  expect(sink.payloads).toEqual([]);

  await choose(live, config, { operator: 'lite' }, 'onboarding');
  await countUse(live, '2026-10-13', 'codex');
  await live.flushDaily();
  expect(enginesSent(sink.payloads), 'the day before the yes').toEqual([]);

  await countUse(live, '2026-10-14', 'ollama');
  await live.flushDaily();
  expect(enginesSent(sink.payloads), 'the day of the yes').toEqual([]);

  vi.setSystemTime('2026-10-15T10:00:00Z');
  await live.flushDaily();
  expect(enginesSent(sink.payloads)).toEqual([['ollama']]);
  // Nor does the first report say that Station was already in use before it.
  expect(daily(sink.payloads)[0]).toMatchObject({
    first_active_this_week: true,
    first_active_this_month: true,
  });
  const state = JSON.parse(
    await readFile(join(home, 'config', 'telemetry-daily.json'), 'utf8'),
  );
  expect(state.confirmations.operator).toEqual({
    publisher: 'operator',
    tier: 'lite',
    inventoryRevision: LITE_TELEMETRY_INVENTORY_REVISION,
    confirmedAt: '2026-10-13T10:00:00.000Z',
    via: 'onboarding',
  });
});

test('turning sharing off and on again sends nothing from the time in between', async () => {
  const sink = await receiver();
  const { live, config } = await service(sink.endpoint);
  await live.stationStarted();
  await countUse(live, '2026-10-13', 'claude');
  vi.setSystemTime('2026-10-14T09:00:00Z');
  await live.flushDaily();
  expect(enginesSent(sink.payloads)).toEqual([['claude']]);

  await choose(live, config, { operator: 'off' });
  await countUse(live, '2026-10-14', 'codex');
  vi.setSystemTime('2026-10-15T10:00:00Z');
  await choose(live, config, { operator: 'lite' });
  await live.flushDaily();
  await countUse(live, '2026-10-15', 'codex');
  await countUse(live, '2026-10-16', 'ollama');
  await live.flushDaily();
  expect(enginesSent(sink.payloads)).toEqual([['claude']]);

  vi.setSystemTime('2026-10-17T10:00:00Z');
  await live.flushDaily();
  expect(enginesSent(sink.payloads)).toEqual([['claude'], ['ollama']]);
  // The week was already counted by the report from before the pause.
  expect(daily(sink.payloads)[1].first_active_this_week).toBe(false);
});

test('a day under Do Not Track is not sent once it is lifted', async () => {
  const sink = await receiver();
  const first = await service(sink.endpoint);
  await first.live.stationStarted();
  await first.live.shutdown();

  vi.setSystemTime('2026-10-14T10:00:00Z');
  const quiet = await service(
    sink.endpoint,
    {},
    { DO_NOT_TRACK: '1' },
    first.home,
  );
  await quiet.live.stationStarted();
  await countUse(quiet.live, '2026-10-14', 'codex');
  await quiet.live.shutdown();

  vi.setSystemTime('2026-10-15T10:00:00Z');
  const lifted = await service(sink.endpoint, {}, {}, first.home);
  await lifted.live.stationStarted();
  await lifted.live.flushDaily();
  expect(enginesSent(sink.payloads)).toEqual([]);
  await countUse(lifted.live, '2026-10-16', 'claude');
  vi.setSystemTime('2026-10-17T10:00:00Z');
  await lifted.live.flushDaily();
  expect(enginesSent(sink.payloads)).toEqual([['claude']]);
});

test('an older saved telemetryEnabled: true still counts as an answer', async () => {
  const sink = await receiver();
  const { live } = await service(sink.endpoint, {
    telemetryTier: undefined,
    telemetryEnabled: true,
  });
  await live.stationStarted();
  await countUse(live, '2026-10-13', 'claude');
  vi.setSystemTime('2026-10-14T10:00:00Z');
  await live.flushDaily();
  expect(enginesSent(sink.payloads)).toEqual([['claude']]);
});

test('sharing that was already on goes on without a gap after an update and a change of choice', async () => {
  const sink = await receiver();
  const first = await service(sink.endpoint);
  await first.live.stationStarted();
  await countUse(first.live, '2026-10-13', 'claude');
  await first.live.shutdown();
  // A home last run by a version that did not record since when it shares.
  const path = join(first.home, 'config', 'telemetry-daily.json');
  const { sharingSince: _since, ...older } = JSON.parse(
    await readFile(path, 'utf8'),
  );
  await writeFile(path, JSON.stringify(older));

  vi.setSystemTime('2026-10-14T10:00:00Z');
  const updated = await service(sink.endpoint, {}, {}, first.home);
  await updated.live.stationStarted();
  await updated.live.flushDaily();
  expect(enginesSent(sink.payloads)).toEqual([['claude']]);

  // Confirmed again elsewhere, then Detailed: a new confirmation each time,
  // but sharing was never off.
  await countUse(updated.live, '2026-10-14', 'codex');
  await choose(updated.live, updated.config, { operator: 'lite' }, 'cli');
  await choose(updated.live, updated.config, { operator: 'full' });
  vi.setSystemTime('2026-10-15T10:00:00Z');
  await updated.live.flushDaily();
  expect(enginesSent(sink.payloads)).toEqual([['claude'], ['codex']]);
});

/** The settings file, as far as the sharing choice reads and writes it. */
function settingsStore(initial: AppConfig) {
  const store = {
    saved: initial,
    fail: false,
    loadAppConfig: async () => store.saved,
    mutateAppConfig: async (
      mutate: (
        current: Readonly<AppConfig>,
      ) => Partial<AppConfig> | Promise<Partial<AppConfig>>,
    ) => {
      if (store.fail) throw new Error('The settings are read-only');
      store.saved = mergeAppConfigUpdate(
        store.saved,
        await mutate(store.saved),
      );
      return store.saved;
    },
  };
  return store;
}
/** A home whose saved choice an earlier version of Station confirmed. */
async function answeredUnderEarlierWords(
  endpoint: string,
  telemetryTier: AppConfig['telemetryTier'],
  receipts: 'earlier' | 'none' = 'earlier',
  env: NodeJS.ProcessEnv = {},
) {
  const before = await service(endpoint, { telemetryTier }, env);
  await before.live.stationStarted();
  await countUse(before.live, '2026-10-13', 'claude');
  await before.live.shutdown();
  const path = join(before.home, 'config', 'telemetry-daily.json');
  const state = JSON.parse(await readFile(path, 'utf8'));
  if (receipts === 'none') {
    delete state.confirmations;
    delete state.sharingSince;
  } else
    for (const receipt of Object.values(state.confirmations) as Array<{
      inventoryRevision: string;
    }>)
      receipt.inventoryRevision = 'the words that said anonymous';
  await writeFile(path, JSON.stringify(state));
  const store = settingsStore(before.config);
  const start = async () => {
    const live = new UsageTelemetryService({
      homeDir: before.home,
      appConfig: store.saved,
      configStore: store,
      version: '1.2.4',
      env: { STATION_STDOUT_HANDSHAKE: '1', ...env },
      logger: { warn: vi.fn() },
    });
    services.push(live);
    await live.stationStarted();
    return live;
  };
  return { store, start };
}

test.each(['earlier', 'none'] as const)(
  'a yes given under earlier words is asked about once more, and sends nothing until then (%s receipts)',
  async (receipts) => {
    const sink = await receiver();
    const { store, start } = await answeredUnderEarlierWords(
      sink.endpoint,
      { kontour: 'lite', operator: 'lite' },
      receipts,
    );
    vi.setSystemTime('2026-10-14T10:00:00Z');
    const live = await start();
    // As open as on a new Station: no saved choice, no confirmation.
    expect(store.saved.telemetryTier).toEqual({});
    const status = await live.telemetryStatus();
    expect(status.publishers.operator.userChoice).toBeUndefined();
    expect(status.publishers.operator.confirmationTier).toBeUndefined();
    expect(status.liteConfirmations).toEqual({});
    expect(status.askedAgain).toBe(true);
    await live.flushDaily();
    await countUse(live, '2026-10-14', 'codex');
    vi.setSystemTime('2026-10-15T10:00:00Z');
    await live.flushDaily();
    expect(sink.payloads).toEqual([]);

    // The same yes, now to the words shown today: only later days are sent.
    await choose(live, store.saved, { operator: 'lite' }, 'onboarding');
    expect((await live.telemetryStatus()).askedAgain).toBeUndefined();
    store.saved = { ...store.saved, telemetryTier: { operator: 'lite' } };
    await countUse(live, '2026-10-15', 'codex');
    await countUse(live, '2026-10-16', 'ollama');
    await live.shutdown();
    vi.setSystemTime('2026-10-17T10:00:00Z');
    const again = await start();
    expect(store.saved.telemetryTier).toEqual({ operator: 'lite' });
    await again.flushDaily();
    expect(enginesSent(sink.payloads)).toEqual([['ollama']]);
  },
);

test('a no given under earlier words stands and is not asked about again', async () => {
  const sink = await receiver();
  const { store, start } = await answeredUnderEarlierWords(sink.endpoint, {
    kontour: 'lite',
    operator: 'off',
  });
  vi.setSystemTime('2026-10-14T10:00:00Z');
  const live = await start();
  expect(store.saved.telemetryTier).toEqual({ operator: 'off' });
  const { publishers, liteConfirmations } = await live.telemetryStatus();
  expect(publishers.operator).toMatchObject({ tier: 'off', userChoice: 'off' });
  expect(liteConfirmations.operator).toMatchObject({ tier: 'off' });
  expect(liteConfirmations.kontour).toBeUndefined();
});

test('Detailed chosen under earlier words is asked about once more too', async () => {
  const sink = await receiver();
  const { store, start } = await answeredUnderEarlierWords(sink.endpoint, {
    kontour: 'off',
    operator: 'full',
  });
  vi.setSystemTime('2026-10-14T10:00:00Z');
  const live = await start();
  expect(store.saved.telemetryTier).toEqual({ kontour: 'off' });
  await flush(live);
  expect(sink.payloads).toEqual([]);
});

test('while the settings cannot be written, an earlier yes still sends nothing', async () => {
  const sink = await receiver();
  const { store, start } = await answeredUnderEarlierWords(sink.endpoint, {
    operator: 'lite',
    kontour: 'lite',
  });
  store.fail = true;
  vi.setSystemTime('2026-10-14T10:00:00Z');
  const live = await start();
  expect(store.saved.telemetryTier).toEqual({
    operator: 'lite',
    kontour: 'lite',
  });
  await countUse(live, '2026-10-14', 'codex');
  vi.setSystemTime('2026-10-15T10:00:00Z');
  await live.flushDaily();
  await live.shutdown();
  expect(sink.payloads).toEqual([]);
  // The next start asks.
  store.fail = false;
  await (await start()).flushDaily();
  expect(store.saved.telemetryTier).toEqual({});
  expect(sink.payloads).toEqual([]);
});

test('a choice made in the environment is not a person to ask again', async () => {
  const sink = await receiver();
  const { start } = await answeredUnderEarlierWords(
    sink.endpoint,
    undefined,
    'earlier',
    { STATION_TELEMETRY_TIER: 'lite' },
  );
  vi.setSystemTime('2026-10-14T10:00:00Z');
  const live = await start();
  expect((await live.telemetryStatus()).askedAgain).toBeUndefined();
  // It stands without an answer. As after any yes, reports begin with the day
  // after: here the day after the new words came into force.
  await countUse(live, '2026-10-14', 'codex');
  await countUse(live, '2026-10-15', 'ollama');
  vi.setSystemTime('2026-10-16T10:00:00Z');
  await live.flushDaily();
  expect(enginesSent(sink.payloads)).toEqual([['ollama']]);
});

test('Detailed keeps nothing from before it was confirmed', async () => {
  const sink = await receiver();
  const { live, config } = await service(sink.endpoint, {
    telemetryTier: { operator: 'off' },
  });
  await live.stationStarted();
  await live.track('plugin_removed', { plugin: 'custom' });
  live.reconfigure({ ...config, telemetryTier: { operator: 'full' } });
  await live.track('plugin_installed', { plugin: 'custom' });
  await live.acknowledgeDisclosure((await live.disclosure()).inventoryRevision);
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  await live.flush();
  expect(
    sink.payloads.flatMap((payload) =>
      parseProductTelemetryBatch(payload).events.map((event) => event.event),
    ),
  ).toEqual(['engine_turn']);
});

test.each([
  [{}, 0],
  [{ STATION_TELEMETRY_ENABLED: 'true' }, 0],
  [{ STATION_TELEMETRY_TIER: 'off' }, 0],
  [{ STATION_TELEMETRY_TIER: 'lite', DO_NOT_TRACK: '1' }, 0],
  [{ STATION_TELEMETRY_TIER: 'lite' }, 1],
] as const)(
  'headless daily delivery with %j sends %i requests',
  async (env, count) => {
    const sink = await receiver();
    const { live } = await service(
      sink.endpoint,
      { telemetryTier: undefined },
      env,
    );
    await answeredYesterday(live);
    await live.stationStarted();
    await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
    vi.setSystemTime('2026-10-13T10:00:00Z');
    await live.flushDaily();
    expect(sink.payloads).toHaveLength(count);
  },
);

test('feedback route rejects free text and skip, targets one publisher, and filters outbox', async () => {
  const operator = await receiver();
  const author = await receiver();
  build.endpoint = author.endpoint;
  const { live } = await service(operator.endpoint);
  await live.recordTierLowering('operator');
  const app = createUsageTelemetryDisclosureRoutes(live);
  const submit = (body: unknown) =>
    app.request('/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect(
    (
      await submit({
        publisher: 'operator',
        action: ['tier-lowered'],
        reason: 'privacy',
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await submit({
        publisher: ['operator'],
        action: 'tier-lowered',
        reason: 'privacy',
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await submit({
        publisher: 'operator',
        action: 'tier-lowered',
        reason: 'private free text',
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await submit({
        publisher: 'operator',
        action: 'tier-lowered',
        reason: 'privacy',
        id: 'forbidden',
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await submit({
        publisher: 'operator',
        action: 'tier-lowered',
        reason: 'privacy',
      })
    ).status,
  ).toBe(200);
  expect(operator.payloads).toEqual([
    { publisher: 'operator', action: 'tier-lowered', reason: 'privacy' },
  ]);
  expect(author.payloads).toEqual([]);
  expect(
    (
      await submit({
        publisher: 'kontour',
        action: 'plugin-uninstalled',
        reason: 'skip',
      })
    ).status,
  ).toBe(400);
  expect(author.payloads).toEqual([]);
  const result = await app.request('/outbox?publisher=operator');
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  const body = await result.json();
  expect(body).toMatchObject({
    success: true,
    data: [{ publisher: 'operator', payload: { reason: 'privacy' } }],
  });
  expect(body).toHaveProperty('data.length', 1);
  expect((await app.request('/outbox?publisher=private-name')).status).toBe(
    400,
  );
});

test('the feedback sender refuses extra fields from a direct service caller', async () => {
  const sink = await receiver();
  const { live } = await service(sink.endpoint);
  await live.recordTierLowering('operator');
  const feedback = {
    publisher: 'operator' as const,
    action: 'tier-lowered' as const,
    reason: 'privacy' as const,
    detail: 'private text must never leave the sender',
  };
  expect(await live.submitFeedback(feedback)).toBe(false);
  expect(sink.payloads).toEqual([]);
  const outbox = await live.outbox('operator');
  expect(outbox).toMatchObject([{ outcome: 'dropped', reason: 'invalid' }]);
  expect(JSON.stringify(outbox)).not.toContain(feedback.detail);
  expect(
    await live.submitFeedback({
      publisher: 'operator',
      action: 'tier-lowered',
      reason: 'privacy',
    }),
  ).toBe(true);
  expect(sink.payloads).toEqual([
    { publisher: 'operator', action: 'tier-lowered', reason: 'privacy' },
  ]);
});

test('outbox evicts oldest entries at both the 30-day and actual serialized 5 MiB bounds', async () => {
  const sink = await receiver();
  const { live, home } = await service(sink.endpoint);
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await flush(live);
  const outboxPath = join(home, 'config', 'telemetry-outbox.json');
  const produced: TelemetryOutboxEntry[] = JSON.parse(
    await readFile(outboxPath, 'utf8'),
  );
  const sample = produced.find((row) => row.tier === 'lite');
  if (!sample) throw new Error('Daily writer did not produce a ledger row');
  const expired = { ...sample, recordedAt: '2026-09-01T00:00:00.000Z' };
  const rows: TelemetryOutboxEntry[] = [expired];
  // Start below the actual writer bound, using its exact persisted row shape.
  const rowBytes =
    Buffer.byteLength(
      JSON.stringify(sample, null, 2)
        .split('\n')
        .map((line) => `  ${line}`)
        .join('\n'),
    ) + 2;
  const count = Math.floor(
    (TELEMETRY_OUTBOX_LIMITS.maxBytes - 2048) / rowBytes,
  );
  for (let index = 0; index < count; index++)
    rows.push({
      ...sample,
      recordedAt: new Date(
        Date.parse('2026-10-11T00:00:00Z') + index,
      ).toISOString(),
    });
  await writeFile(outboxPath, JSON.stringify(rows, null, 2));
  // Daily feedback crosses the byte bound while the seeded rows stay within retention.
  for (let index = 0; index < 12; index++) {
    vi.setSystemTime(
      new Date(Date.parse('2026-10-13T10:00:00Z') + index * 86_400_000),
    );
    await live.recordTierLowering('operator', 'privacy');
  }
  expect((await stat(outboxPath)).size).toBeLessThanOrEqual(
    TELEMETRY_OUTBOX_LIMITS.maxBytes,
  );
  const retained = await live.outbox();
  expect(retained.some((row) => row.recordedAt === expired.recordedAt)).toBe(
    false,
  );
  expect(retained.some((row) => row.recordedAt === rows[1].recordedAt)).toBe(
    false,
  );
  expect(retained.at(-1)?.payload).toEqual({
    publisher: 'operator',
    action: 'tier-lowered',
    reason: 'privacy',
  });
});

test('an internal agent cannot confirm sharing, attest notice, send feedback, or acknowledge either publisher through the real API', async () => {
  const sink = await receiver();
  const author = await receiver();
  build.endpoint = author.endpoint;
  const { live, home, config } = await service(
    sink.endpoint,
    { telemetryTier: undefined },
    { STATION_STDOUT_HANDSHAKE: '1' },
  );
  const loader = new ConfigLoader({ projectHomeDir: home, watchFiles: false });
  await loader.updateAppConfig(config);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  const fullRevision = (await live.disclosure()).inventoryRevision;
  let agent = true;
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: agent ? 'internal' : 'credential',
      credential: 'fixture-caller',
      authority: 'operator-credential',
      source: 'bearer',
    });
    await next();
  });
  app.route('/', createUsageTelemetryDisclosureRoutes(live));
  app.route(
    '/config',
    createConfigRoutes(
      loader,
      createLogger({ name: 'telemetry-agent-choice', level: 'error' }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async (updated, confirmation) => {
        live.reconfigure(updated);
        if (confirmation) await live.refreshLiteConfirmations(confirmation);
      },
    ),
  );
  const confirm = () =>
    app.request('/config/app?telemetryConfirmation=cli', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        telemetryTier: { operator: 'lite', kontour: 'off' },
      }),
    });
  const actions = [
    [
      '/feedback',
      { publisher: 'operator', action: 'tier-lowered', reason: 'privacy' },
    ],
    [
      '/lite-notices',
      {
        publisher: 'operator',
        inventoryRevision: LITE_TELEMETRY_INVENTORY_REVISION,
      },
    ],
    [
      '/disclosure/acknowledgements',
      {
        inventoryRevision: fullRevision,
        acknowledgementProtocol: PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
      },
    ],
    [
      '/disclosure/acknowledgements',
      {
        publisher: 'kontour',
        destination: author.endpoint,
        inventoryRevision: fullRevision,
        acknowledgementProtocol: PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
      },
    ],
  ] as const;
  const submit = (path: string, body: object) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  try {
    expect((await confirm()).status).toBe(403);
    for (const [path, body] of actions)
      expect((await submit(path, body)).status).toBe(403);
    // A full day after the refused attempts: it would go out had one counted.
    await countUse(live, '2026-10-13', 'claude');
    vi.setSystemTime('2026-10-14T10:00:00Z');
    await live.flushDaily();
    expect(sink.payloads).toEqual([]);
    expect(author.payloads).toEqual([]);
    const status = await live.telemetryStatus();
    expect(status.liteConfirmations).toEqual({});
    expect(status.liteNotices).toEqual({});
    expect(
      (await live.outbox()).some((entry) => 'action' in entry.payload),
    ).toBe(false);

    agent = false;
    const [feedback, ...disclosureActions] = actions;
    for (const [path, body] of disclosureActions)
      expect((await submit(path, body)).status).toBe(200);
    await live.flushDaily();
    expect(sink.payloads).toEqual([]);
    expect(author.payloads).toEqual([]);

    expect((await confirm()).status).toBe(200);
    await live.recordTierLowering('operator');
    expect((await submit(feedback[0], feedback[1])).status).toBe(200);
    await live.flushDaily();
    expect(sink.payloads).toEqual([feedback[1]]);
    await countUse(live, '2026-10-15', 'claude');
    vi.setSystemTime('2026-10-16T10:00:00Z');
    await live.flushDaily();
    expect(sink.payloads).toHaveLength(2);
    expect(daily(sink.payloads)).toHaveLength(1);
    expect(author.payloads).toEqual([]);
  } finally {
    loader.dispose();
  }
});

test.each([
  ['CLI start', { STATION_UI_PORT: '43180' }],
  ['service run', { STATION_UI_PORT: '43180', STATION_SERVICE_MANAGED: '1' }],
  ['Docker service', { STATION_UI_PORT: '3000', CI: '1' }],
  ['web server', {}],
] as const)(
  '%s sends an active day after a saved Lite choice',
  async (_mode, env) => {
    const sink = await receiver();
    const { live, home } = await service(sink.endpoint, {}, env);
    await answeredYesterday(live);
    await live.stationStarted();
    await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
    vi.setSystemTime('2026-10-13T10:00:00Z');
    await live.flushDaily();
    expect(daily(sink.payloads)).toHaveLength(1);
    expect(daily(sink.payloads)[0]).toMatchObject({
      version: '1.2.3',
      distribution: 'unknown',
      layouts_customized: 'unknown',
    });
    const state = JSON.parse(
      await readFile(join(home, 'config', 'telemetry-daily.json'), 'utf8'),
    );
    expect(state.notices).toEqual({});
    expect(state.confirmations.operator).toMatchObject({
      tier: 'lite',
      inventoryRevision: LITE_TELEMETRY_INVENTORY_REVISION,
    });
  },
);

test('a desktop restart with a saved confirmation arms the daily timer', async () => {
  const sink = await receiver();
  const { live, home, config } = await service(
    sink.endpoint,
    {},
    { STATION_STDOUT_HANDSHAKE: '1' },
  );
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  await live.shutdown();
  vi.setSystemTime('2026-10-13T10:00:00Z');
  let tick: (() => void) | undefined;
  const restarted = new UsageTelemetryService({
    homeDir: home,
    appConfig: config,
    version: '1.2.3',
    env: { STATION_STDOUT_HANDSHAKE: '1' },
    logger: { warn: vi.fn() },
    setInterval: ((callback: () => void) => {
      tick = callback;
      return { unref() {} };
    }) as unknown as typeof setInterval,
    clearInterval: vi.fn(),
  });
  services.push(restarted);
  await restarted.stationStarted();
  expect(tick).toBeTypeOf('function');
  tick!();
  await vi.waitFor(() => expect(daily(sink.payloads)).toHaveLength(1));
});

test('a late HTTP 2xx is recorded as sent after its publisher changes tier', async () => {
  let release!: () => void;
  let entered!: () => void;
  const pending = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sink = await receiver();
  const delayed: typeof fetch = async (input, init) => {
    const response = await globalThis.fetch(input, init);
    entered();
    await hold;
    return response;
  };
  const { live, config } = await service(
    sink.endpoint,
    {},
    {},
    undefined,
    undefined,
    delayed,
  );
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-13T10:00:00Z');
  const flushing = live.flushDaily();
  await pending;
  live.reconfigure({ ...config, telemetryTier: { operator: 'off' } });
  release();
  await flushing;
  expect(
    (await live.outbox('operator')).find((row) => row.tier === 'lite'),
  ).toMatchObject({ outcome: 'sent', reason: 'acknowledged' });
});

test('a forward then backward clock correction does not leave future daily reservations', async () => {
  const sink = await receiver();
  const { live } = await service(sink.endpoint);
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await live.flushDaily();
  vi.setSystemTime('2027-10-12T10:00:00Z');
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2027-10-13T10:00:00Z');
  await live.flushDaily();
  vi.setSystemTime('2026-10-14T10:00:00Z');
  await live.track('engine_turn', { engine: 'codex', outcome: 'completed' });
  vi.setSystemTime('2026-10-15T10:00:00Z');
  await live.flushDaily();
  expect(daily(sink.payloads)).toHaveLength(3);
  expect(daily(sink.payloads)[2].engines_used_today).toEqual(['codex']);
});

test('outbox enforces 30-day age retention independently of the byte bound', async () => {
  const home = makeTempDir('station-outbox-age-');
  const local = new TelemetryLocalState(home);
  const row: TelemetryOutboxEntry = {
    publisher: 'operator',
    tier: 'lite',
    recordedAt: '2026-10-12T10:00:00.000Z',
    outcome: 'sent',
    reason: 'acknowledged',
    payload: {
      publisher: 'operator',
      action: 'tier-lowered',
      reason: 'privacy',
    },
  };
  await local.record(row);
  const path = join(home, 'config', 'telemetry-outbox.json');
  await writeFile(
    path,
    JSON.stringify([{ ...row, recordedAt: '2026-09-11T10:00:00.000Z' }, row]),
  );
  expect((await stat(path)).size).toBeLessThan(2048);
  expect(await local.outbox()).toEqual([row]);
});

test('dropped Full observations are coalesced before disk publication and by day/reason', async () => {
  const { live, home } = await service('');
  await live.stationStarted();
  for (let index = 0; index < 200; index++)
    await live.track('plugin_installed', { plugin: 'custom' });
  const path = join(home, 'config', 'telemetry-outbox.json');
  await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
  const first = await live.outbox('operator');
  expect(first).toHaveLength(1);
  expect(first[0].payload).toEqual({ event: 'telemetry_dropped', count: 201 });
  await live.track('plugin_removed', { plugin: 'custom' });
  expect((await live.outbox('operator'))[0].payload).toEqual({
    event: 'telemetry_dropped',
    count: 202,
  });
});

test('tier-change reason sends once before applying Off; standalone feedback requires a recent lowering and is bounded', async () => {
  const sink = await receiver();
  const { live, home, config } = await service(sink.endpoint);
  const loader = new ConfigLoader({ projectHomeDir: home, watchFiles: false });
  await loader.loadAppConfig();
  await loader.updateAppConfig(config);
  const logger = createLogger({ name: 'tier-feedback', level: 'error' });
  const tiersAtSend: string[] = [];
  const routes = createConfigRoutes(
    loader,
    logger,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (updated) => live.reconfigure(updated),
    async (publisher, reason) => {
      tiersAtSend.push(
        (await loader.loadAppConfig()).telemetryTier?.[publisher] ?? 'lite',
      );
      await live.recordTierLowering(publisher, reason);
    },
  );
  const app = withOperatorPrincipal(routes);
  const feedback = createUsageTelemetryDisclosureRoutes(live);
  const put = (tier: string, reason?: string) =>
    app.request('/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        telemetryTier: { operator: tier },
        ...(reason ? { telemetryFeedbackReason: reason } : {}),
      }),
    });
  const submit = (publisher = 'operator') =>
    feedback.request('/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        publisher,
        action: 'tier-lowered',
        reason: 'privacy',
      }),
    });
  try {
    expect((await submit()).status).toBe(409);
    expect((await put('off', 'private free text')).status).toBe(400);
    expect((await put('off', 'privacy')).status).toBe(200);
    expect(tiersAtSend).toEqual(['lite']);
    expect(sink.payloads).toEqual([
      { publisher: 'operator', action: 'tier-lowered', reason: 'privacy' },
    ]);
    expect((await live.telemetryStatus()).publishers.operator.tier).toBe('off');
    expect((await put('off', 'privacy')).status).toBe(200);
    expect((await submit()).status).toBe(409);
    expect(sink.payloads).toHaveLength(1);
    expect((await put('lite')).status).toBe(200);
    expect((await put('off')).status).toBe(200);
    expect((await submit()).status).toBe(409);
    vi.setSystemTime('2026-10-13T00:00:00Z');
    expect((await put('lite')).status).toBe(200);
    expect((await put('off')).status).toBe(200);
    expect((await submit()).status).toBe(200);
    expect((await submit()).status).toBe(409);
    expect((await submit('kontour')).status).toBe(409);
    expect((await put('lite')).status).toBe(200);
    expect((await put('off')).status).toBe(200);
    expect((await submit()).status).toBe(409);
    vi.setSystemTime('2026-10-14T10:00:00Z');
    expect((await put('lite')).status).toBe(200);
    expect((await put('off')).status).toBe(200);
    vi.setSystemTime('2026-10-14T10:11:00Z');
    expect((await submit()).status).toBe(409);
    expect(sink.payloads).toHaveLength(2);
    expect((await put('lite')).status).toBe(200);
    await writeFile(join(home, 'config', 'telemetry-daily.json'), '{broken');
    expect((await put('off', 'privacy')).status).toBe(200);
    expect((await loader.loadAppConfig()).telemetryTier?.operator).toBe('off');
  } finally {
    loader.dispose();
  }
});

test('sends no request for an idle day even after confirmation', async () => {
  const sink = await receiver();
  const { live } = await service(sink.endpoint);
  await live.stationStarted();
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await live.flushDaily();
  expect(sink.payloads).toEqual([]);
});

test('a daily cycle leaves vendor credential files unread and out of the payload', async () => {
  const fakeHome = makeTempDir('telemetry-vendor-home-');
  vi.stubEnv('HOME', fakeHome);
  vi.stubEnv('USERPROFILE', fakeHome);
  vi.stubEnv('CODEX_HOME', join(fakeHome, '.codex'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(fakeHome, '.claude'));
  await mkdir(join(fakeHome, '.codex'), { recursive: true });
  await mkdir(join(fakeHome, '.claude'), { recursive: true });
  const sentinel = 'vendor-credential-sentinel-5702';
  for (const file of [
    '.codex/auth.json',
    '.claude.json',
    '.claude/.credentials.json',
  ]) {
    const path = join(fakeHome, file);
    await writeFile(path, JSON.stringify({ secret: sentinel }));
    credentialReads.paths.add(path);
  }

  // Verify the read observation seam with a deliberate control.
  const control = join(fakeHome, '.claude.json');
  expect(await readFile(control, 'utf8')).toContain(sentinel);
  expect(credentialReads.accessed.splice(0)).toEqual([control]);

  const sink = await receiver();
  const { live } = await service(sink.endpoint);
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await live.flushDaily();
  expect(daily(sink.payloads)).toHaveLength(1);
  expect(credentialReads.accessed).toEqual([]);
  expect(JSON.stringify(sink.payloads)).not.toContain(sentinel);
});

test('telemetry modules keep file reads in Station-home helpers and never import vendor auth or process launchers', async () => {
  const files = {
    'usage-telemetry-service': await readFile(
      new URL('../usage-telemetry-service.ts', import.meta.url),
      'utf8',
    ),
    'telemetry-publisher-service': await readFile(
      new URL('../telemetry-publisher-service.ts', import.meta.url),
      'utf8',
    ),
    'plugin-telemetry-service': await readFile(
      new URL('../plugin-telemetry-service.ts', import.meta.url),
      'utf8',
    ),
    'plugin-telemetry-transport': await readFile(
      new URL('../plugin-telemetry-transport.ts', import.meta.url),
      'utf8',
    ),
    'telemetry-response': await readFile(
      new URL('../telemetry-response.ts', import.meta.url),
      'utf8',
    ),
    'telemetry-local-state': await readFile(
      new URL('../telemetry-local-state.ts', import.meta.url),
      'utf8',
    ),
  };
  for (const [name, source] of Object.entries(files)) {
    const imports = [
      ...source.matchAll(
        /(?:from\s+|import\s*(?:\(\s*)?|(?:require|getBuiltinModule)\s*\(\s*)['"]([^'"]+)['"]/g,
      ),
    ].map((match) => match[1]);
    expect(
      imports.filter((specifier) =>
        /(?:providers\/auth(?:\/|$)|(?:app|codex|claude)[-_.]home|child_process)/i.test(
          specifier,
        ),
      ),
      name,
    ).toEqual([]);
    expect(source, name).not.toMatch(
      /\b(?:spawn(?:Sync)?|exec(?:File)?(?:Sync)?)\s*\(\s*['"](?:[^'"]*\/)?security(?:\s|['"])/,
    );
    if (name !== 'telemetry-local-state')
      expect(
        imports.filter((specifier) => /^(?:node:)?fs(?:\/|$)/.test(specifier)),
        name,
      ).toEqual([]);
  }
});

test('daily throughput adds declared disjoint cache components once and leaves cumulative Codex input intact', async () => {
  const sink = await receiver();
  const { live } = await service(
    sink.endpoint,
    {},
    {},
    undefined,
    undefined,
    undefined,
    () => [
      {
        sourceEventId: 'claude-turn',
        provider: 'claude',
        messages: 0,
        inputTokens: 100,
      },
      {
        sourceEventId: 'claude-turn',
        provider: 'claude',
        messages: 0,
        cacheReadTokens: 60_000,
      },
      {
        sourceEventId: 'claude-turn',
        provider: 'claude',
        messages: 0,
        cacheWriteTokens: 100,
      },
      {
        sourceEventId: 'claude-turn',
        provider: 'claude',
        messages: 0,
        outputTokens: 100,
      },
      {
        sourceEventId: 'codex-turn',
        provider: 'codex',
        messages: 0,
        inputTokens: 60_200,
        outputTokens: 100,
        cacheReadTokens: 60_000,
      },
    ],
  );
  await answeredYesterday(live);
  await live.stationStarted();
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await live.flushDaily();
  expect(daily(sink.payloads)[0].engine_tokens_today).toEqual([
    { engine: 'claude', bucket: '10k-100k' },
    { engine: 'codex', bucket: '10k-100k' },
  ]);
});

test('a failed usage read still sends the daily ping without a throughput field', async () => {
  const sink = await receiver();
  const { live } = await service(
    sink.endpoint,
    {},
    {},
    undefined,
    undefined,
    undefined,
    () => {
      throw new Error('accounting unavailable');
    },
  );
  await answeredYesterday(live);
  await live.stationStarted();
  await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await expect(live.flushDaily()).resolves.toBeUndefined();
  expect(daily(sink.payloads)).toHaveLength(1);
  expect(daily(sink.payloads)[0]).not.toHaveProperty('engine_tokens_today');
});

test('reads usage outside the daily-state mutation lock', async () => {
  const sink = await receiver();
  const home = makeTempDir('daily-read-lock-');
  const heldDuringReads: boolean[] = [];
  const { live } = await service(
    sink.endpoint,
    {},
    {},
    home,
    undefined,
    undefined,
    () => {
      heldDuringReads.push(
        existsSync(join(home, 'config', 'telemetry-daily.json.mutation')),
      );
      return [
        {
          sourceEventId: 'turn',
          provider: 'claude',
          messages: 0,
          inputTokens: 10,
        },
      ];
    },
  );
  await answeredYesterday(live);
  await live.stationStarted();
  vi.setSystemTime('2026-10-13T10:00:00Z');
  await live.flushDaily();
  expect(heldDuringReads.length).toBeGreaterThan(0);
  expect(heldDuringReads).not.toContain(true);
  expect(daily(sink.payloads)[0].engine_tokens_today).toEqual([
    { engine: 'claude', bucket: '1-10k' },
  ]);
});
