import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL } from '@kontourai/station-contracts/product-telemetry';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../src-server/__test-utils__/temp-dirs.js';
import { createUsageTelemetryDisclosureRoutes } from '../../../src-server/routes/operations/usage-telemetry-disclosure.js';
import { setGrantedPairingScope } from '../../../src-server/security/pairing-route-scopes.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../src-server/security/runtime-request-security.js';
import { UsageTelemetryService } from '../../../src-server/services/usage-telemetry-service.js';
import { call, fakeReceiver, provision, testEnv } from './helpers.ts';

const build = vi.hoisted(() => ({
  endpoint: 'https://telemetry.kontourai.io/v1/lite/station',
}));
vi.mock('../../../src-server/domain/telemetry-build-constants.js', () => ({
  STATION_AUTHOR_TELEMETRY_ENDPOINT: build.endpoint,
}));
const makeTempDir = trackTempDirs();

test('a Stable Station sends only a confirmed daily report to the Lite-only Kontour Worker', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-10-12T10:00:00Z');
  const worker = fakeReceiver();
  let live: UsageTelemetryService | undefined;
  try {
    const env = testEnv(worker);
    await provision(env);
    const sends: { url: string; body: unknown; status: number }[] = [];
    const home = makeTempDir('station-lite-worker-');
    live = new UsageTelemetryService({
      homeDir: home,
      appConfig: {
        defaultModel: 'fixture',
        invokeModel: 'fixture',
        structureModel: 'fixture',
        telemetryTier: { kontour: 'full', operator: 'off' },
      },
      version: '1.2.3',
      env: { STATION_CHANNEL: 'stable', STATION_STDOUT_HANDSHAKE: '1' },
      logger: { warn: vi.fn() },
      fetch: async (input, init) => {
        const url = String(input);
        const response = await call(env, new URL(url).pathname, init);
        sends.push({
          url,
          body: JSON.parse(String(init?.body)),
          status: response.status,
        });
        return response;
      },
    });
    // Answered the day before: only the days after an answer are reported.
    vi.setSystemTime('2026-10-11T10:00:00Z');
    await live.stationStarted();
    vi.setSystemTime('2026-10-12T10:00:00Z');
    const shown = await live.disclosure('kontour');
    await writeFile(
      join(home, 'config', 'usage-telemetry-disclosure-kontour.json'),
      JSON.stringify({
        acknowledgedAt: new Date().toISOString(),
        destination: build.endpoint,
        inventoryRevision: shown.inventoryRevision,
        publisher: 'kontour',
      }),
    );
    await live.track('plugin_installed', { plugin: 'custom' });
    await live.flush();
    expect(sends).toEqual([]);

    const routes = createUsageTelemetryDisclosureRoutes(live);
    const refused = await routes.request('/disclosure/acknowledgements', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        acknowledgementProtocol: PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
        inventoryRevision: shown.inventoryRevision,
        publisher: 'kontour',
        destination: build.endpoint,
      }),
    });
    expect(refused.status).toBe(409);
    expect(await live.canSaveAuthorFull()).toBe(false);
    await live.track('engine_turn', { engine: 'claude', outcome: 'completed' });
    vi.setSystemTime('2026-10-13T10:00:00Z');
    await live.flushDaily();
    expect(sends).toEqual([
      {
        url: build.endpoint,
        body: expect.objectContaining({
          event: 'station_daily',
          channel: 'stable',
          version: '1.2.3',
        }),
        status: 202,
      },
    ]);
    expect(sends[0].body).not.toHaveProperty('distinct_id');
    expect(await live.outbox('kontour')).toEqual([
      expect.objectContaining({ outcome: 'sent', tier: 'lite' }),
    ]);
    const read = await call(env, '/v1/operator/lite/insights', {
      operator: true,
    });
    expect(read.status).toBe(200);
    const insights = (await read.json()) as { totals: number[] };
    expect(insights.totals.at(-1)).toBe(1);
  } finally {
    try {
      await live?.shutdown();
    } finally {
      worker.storage.db.close();
      vi.useRealTimers();
    }
  }
});

test('opt-in survives a lost receipt and restart, stops on withdrawal and erases past days', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-01T12:00:00Z');
  const worker = fakeReceiver();
  const env = testEnv(worker, { INSTALLATION_ANALYTICS_ENABLED: 'true' });
  const home = makeTempDir('station-cohorts-');
  let enabled = false;
  const deliveries: string[] = [];
  let loseReceipt = true;
  let wrongReceipt = true;
  let unconfirmedErase = true;
  const start = () =>
    new UsageTelemetryService({
      homeDir: home,
      version: '1.2.3',
      logger: { warn: vi.fn() },
      env: { STATION_CHANNEL: 'stable', STATION_STDOUT_HANDSHAKE: '1' },
      appConfig: {
        defaultModel: 'fixture',
        invokeModel: 'fixture',
        structureModel: 'fixture',
        telemetryTier: { kontour: 'lite', operator: 'off' },
      },
      installationPreview: {
        select: (branches) =>
          enabled ? branches.enabled() : branches.disabled(),
      },
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname;
        const res = await call(env, path, init);
        if (init?.method === 'POST') {
          deliveries.push(path);
          if (loseReceipt) {
            loseReceipt = false;
            throw new Error('Lost response');
          }
          if (wrongReceipt) {
            wrongReceipt = false;
            return Response.json(
              { accepted: 'another-event' },
              { status: 202 },
            );
          }
        }
        if (init?.method === 'DELETE' && unconfirmedErase) {
          unconfirmedErase = false;
          return Response.json({ erased: 'true' });
        }
        return res;
      },
    });
  let live = start();
  try {
    await provision(env);
    await live.stationStarted();
    const api = () => createUsageTelemetryDisclosureRoutes(live);
    const controls = () => {
      const router = new Hono<{ Variables: Record<string, unknown> }>();
      router.use('*', async (c, next) => {
        setGrantedPairingScope(c, 'access:manage');
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
          kind: 'credential',
          credential: 'device',
          deviceId: 'device',
          deviceKind: 'device',
          source: 'bearer',
          authority: undefined,
        });
        await next();
      });
      return router.route('/', api());
    };
    const send = (action: string, revision = 'station-installation/v1') =>
      controls().request('/installation', {
        method: 'POST',
        body: JSON.stringify({ action, population: 'internal', revision }),
      });
    expect(
      (await api().request('/installation', { method: 'POST', body: '{}' }))
        .status,
    ).toBe(403);
    expect((await send('enroll')).status).toBe(404);
    enabled = true;
    expect((await send('enroll', 'stale')).status).toBe(409);
    await live.track('engine_turn', { engine: 'codex', outcome: 'completed' });
    expect((await send('enroll')).status).toBe(200);
    for (const outcome of ['aborted', 'failed'] as const)
      await live.track('engine_turn', { engine: 'codex', outcome });
    await live.flushDaily();
    expect(deliveries).toEqual([]);
    // Orchestration submits terminal outcomes without waiting for disk I/O.
    live.trackEngineTurn({ engine: 'codex', outcome: 'completed' });
    vi.setSystemTime('2026-12-02T01:00:00Z');
    await live.shutdown();
    live = start();
    await live.stationStarted();
    await live.flushDaily();
    expect(
      worker.rows('SELECT completed,aborted,failed FROM installation_days'),
    ).toEqual([{ completed: 1, aborted: 1, failed: 1 }]);
    expect((await (await send('status')).json()).data.pending).toBe(1);
    await live.shutdown();
    worker.restart();
    live = start();
    await live.stationStarted();
    vi.setSystemTime('2026-12-02T01:01:01Z');
    await live.flushDaily();
    expect((await (await send('status')).json()).data).toMatchObject({
      pending: 1,
      history: [],
    });
    vi.setSystemTime('2026-12-02T01:03:02Z');
    await live.flushDaily();
    expect(deliveries).toEqual([
      '/v1/installation/station',
      '/v1/installation/station',
      '/v1/installation/station',
    ]);
    const status = (await (await send('status')).json()).data;
    expect(status).toMatchObject({
      pending: 0,
      history: [{ day: '2026-12-01', completed: 1 }],
    });
    expect(JSON.stringify(status)).not.toMatch(/secret|eventId|code/);
    enabled = false;
    await live.flushDaily();
    expect(deliveries).toHaveLength(3);
    enabled = true;
    vi.setSystemTime('2026-12-03T12:00:00Z');
    await live.flushDaily();
    expect(deliveries).toHaveLength(3);
    await live.track('engine_turn', { engine: 'codex', outcome: 'completed' });
    expect((await send('stop')).status).toBe(200);
    expect((await send('enroll')).status).toBe(409);
    enabled = false;
    expect((await send('erase')).status).toBe(503);
    expect((await (await send('status')).json()).data).toMatchObject({
      enrolled: true,
      active: false,
    });
    expect((await send('erase')).status).toBe(200);
    expect(worker.rows('SELECT * FROM installation_days')).toHaveLength(0);
    enabled = true;
    expect((await send('enroll')).status).toBe(200);
    await live.track('engine_turn', { engine: 'codex', outcome: 'completed' });
    const choose = async (kontour: 'off' | 'lite') => {
      live.reconfigure({
        defaultModel: 'fixture',
        invokeModel: 'fixture',
        structureModel: 'fixture',
        telemetryTier: { kontour, operator: 'off' },
      });
      await live.refreshLiteConfirmations();
    };
    await choose('off');
    await choose('lite');
    expect((await (await send('status')).json()).data).toMatchObject({
      active: false,
      pending: 0,
      enrolled: true,
    });
  } finally {
    await live.shutdown();
    worker.storage.db.close();
    vi.useRealTimers();
  }
});
