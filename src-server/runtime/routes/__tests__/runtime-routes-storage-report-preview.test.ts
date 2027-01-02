/**
 * #6294: the `storage-report` preview's two entry points outside Diagnostics,
 * at the REAL composition. `configureRuntimeRoutes` binds the preview on a
 * real `FeaturePreviewRegistry` over a temporary home and schedules the daily
 * sampler; the test runs the exact tick its timers run. The Station Control
 * `storage_report` tool is called through the real MCP server, the real
 * runtime auth boundary and the real authority guard, with callers resolved
 * from real Session records. A "restart" composes a second runtime with a new
 * registry over the same home, so the persisted choice alone governs it.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createStationControlMcpServer } from '../../../tools/station-control-mcp-server.js';
import {
  __resetStationControlStdioEntryForTests,
  stationControlCallerPrincipal,
  withStationControlCallerContext,
} from '../../../tools/station-control-shared.js';
import { createLogger } from '../../../utils/logger.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
} from '../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

const sampler = vi.hoisted(() => ({
  ticks: [] as Array<() => void>,
  samples: [] as Array<Promise<void>>,
  sampleCalls: 0,
  scheduled: [] as NodeJS.Timeout[][],
}));

// Records the composition's own tick and every sample it starts, then runs
// the real scheduler and the real sampler unchanged.
vi.mock('../../../services/infra/storage-report.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../services/infra/storage-report.js')
    >();
  return {
    ...actual,
    scheduleStorageSamples: (
      preview: Parameters<typeof actual.scheduleStorageSamples>[0],
      storage: Parameters<typeof actual.scheduleStorageSamples>[1],
      timers: NodeJS.Timeout[],
    ) => {
      const before = timers.length;
      const tick = actual.scheduleStorageSamples(
        preview,
        {
          sample: (enabled) => {
            sampler.sampleCalls += 1;
            const pending = storage.sample(enabled);
            sampler.samples.push(pending);
            return pending;
          },
        },
        timers,
      );
      sampler.scheduled.push(timers.slice(before));
      sampler.ticks.push(tick);
      return tick;
    },
  };
});

vi.mock('../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: stub,
      notificationService: stub,
      attentionProjection: stub,
      webPushService: stub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => stub,
  };
});

/** Answers every unlisted member with an inert, non-thenable proxy. */
function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      const proxy: unknown = new Proxy(() => undefined, {
        get: (_target, property) => (property === 'then' ? undefined : proxy),
      });
      return proxy;
    },
  }) as T;
}

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-storage-report';
const MEMBER = 'human:tailscale-serve:member';
const DAY_MS = 86_400_000;
const makeTempDir = trackTempDirs();
const realFetch = globalThis.fetch;

describe('storage-report preview: daily sampler and Station Control tool', () => {
  const closers: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    __resetStationControlMcpTokensForTests();
    __resetStationControlStdioEntryForTests();
    delete process.env.STATION_API_BASE;
    for (const close of closers.splice(0)) await close();
    sampler.ticks.length = 0;
    sampler.samples.length = 0;
    sampler.scheduled.length = 0;
    sampler.sampleCalls = 0;
  });

  /** One Station start over `home`: a new registry, store and composition. */
  async function start(home: string) {
    __resetStationServerSelfAttestationForTests();
    __resetStationControlMcpTokensForTests();
    const logger = createLogger({ name: 'storage-report-preview-test' });
    const featurePreviews = new FeaturePreviewRegistry(home, logger);
    const store = new EventStore(join(home, 'orchestration.sqlite'));
    const startSession = (threadId: string, owner: string) => {
      store.appendEvent({
        eventId: `${threadId}:start`,
        threadId,
        sessionId: threadId,
        provider: 'codex',
        method: 'session.started',
        createdAt: new Date().toISOString(),
        metadata: { userId: owner, agentSlug: 'codex-agent' },
      } as never);
      store.upsertSession({
        threadId,
        provider: 'codex',
        status: 'ready',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as never);
    };
    // A restart reopens the Sessions the first start recorded.
    if (!store.readSessionByThread('operator-session')) {
      startSession('operator-session', LOCAL_OPERATOR_PRINCIPAL_ID);
      startSession('member-session', MEMBER);
    }
    const orchestration = new OrchestrationService({
      eventStore: store,
      adoptionLedger: store.createAdoptionLedger(),
      eventBus: new EventBus(),
      adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
      logger: { debug() {}, warn() {} },
    });
    orchestration.initialize();
    const timers: NodeJS.Timeout[] = [];
    const app = new Hono();
    const context = deepStub({
      projectMembership: undefined,
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port: 4321,
      appConfig: {},
      eventBus: new EventBus(),
      configLoader: {
        getProjectHomeDir: () => home,
        loadAppConfig: () => ({}),
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentService: { listAgents: () => [] },
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map(),
      metricsLog: [],
      monitoringEvents: [],
      featurePreviews,
      timers,
      orchestrationEventStore: store,
      orchestrationService: orchestration,
      taskGraphService: routeTaskGraphStub(),
      projectService: { listProjects: () => [], getProject: () => undefined },
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        authorizeCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        verifyOperatorCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        resolveGrantedScope: (credential: string) =>
          credential === OPERATOR_CREDENTIAL
            ? 'orchestration:read orchestration:operate'
            : undefined,
        identifyDevice: () => undefined,
        canSharePersonalConversation: () => false,
        personalConversationOwnerIds: (id: string) => [id],
        devicePairing: deepStub({ listDevices: () => [] }),
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    const result = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    await result.kitLifecycleReady;
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      fetchSpy.mockRestore();
      await Promise.allSettled(sampler.samples);
      await mcp.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await orchestration.shutdown().catch(() => undefined);
      await expect
        .poll(() => store.close().kind, { timeout: 15_000 })
        .toBe('closed');
    };

    let resolvePort!: (port: number) => void;
    const listening = new Promise<number>((resolve) => {
      resolvePort = resolve;
    });
    const server = serve(
      { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
      (info) => resolvePort((info as AddressInfo).port),
    );
    const base = `http://127.0.0.1:${await listening}`;
    process.env.STATION_API_BASE = base;
    const storageReads: number[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        const response = await realFetch(input, init);
        if (url === `${base}/api/diagnostics/storage`)
          storageReads.push(response.status);
        return response;
      });

    const mcp = createStationControlMcpServer();
    const sent: any[] = [];
    const transport: any = {
      start: async () => {},
      close: async () => {},
      send: async (message: unknown) => {
        sent.push(message);
      },
    };
    await mcp.connect(transport);
    let nextId = 1;
    const rpc = async (method: string, params: object): Promise<any> => {
      nextId += 1;
      const id = nextId;
      setImmediate(() =>
        transport.onmessage({ jsonrpc: '2.0', id, method, params }),
      );
      for (let i = 0; i < 1_000; i += 1) {
        const found = sent.find((message) => message.id === id);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`no response for ${method}`);
    };
    await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'engine', version: '1' },
    });
    closers.unshift(stop);

    /** `storage_report` as an engine's MCP client calls it. */
    async function storageTool(session: 'operator-session' | 'member-session') {
      const { token } = mintStationControlMcpToken(session, 'sdk-in-process');
      const owner =
        session === 'operator-session' ? LOCAL_OPERATOR_PRINCIPAL_ID : MEMBER;
      const response = await withStationControlCallerContext(
        {
          token,
          resolve: () => ({
            sessionId: session,
            assurance: 'bound',
            principal: stationControlCallerPrincipal(owner, 'session-owner'),
          }),
        },
        () => rpc('tools/call', { name: 'storage_report', arguments: {} }),
      );
      const text = response.result?.content?.[0]?.text as string;
      return {
        isError: response.result?.isError === true,
        body: JSON.parse(text),
      };
    }

    const tick = sampler.ticks.at(-1);
    const scheduled = sampler.scheduled.at(-1);
    if (!tick || !scheduled)
      throw new Error('The composition scheduled no storage sampler');
    return {
      featurePreviews,
      storageReads,
      storageTool,
      scheduled,
      stop,
      /** Runs the composition's timer tick and waits for what it started. */
      async tick() {
        const before = sampler.samples.length;
        tick();
        await Promise.all(sampler.samples.slice(before));
      },
    };
  }

  test('off, on, off and off again after a restart: the sampler scans and saves only while on', async () => {
    const home = makeTempDir('station-storage-report-preview-');
    const samplePath = join(home, 'data', 'storage-report', 'daily-sizes.json');
    const clock = vi.spyOn(Date, 'now');
    let day = Math.floor(Date.UTC(2026, 11, 1) / DAY_MS);
    clock.mockImplementation(() => day * DAY_MS + 3_600_000);

    const first = await start(home);
    // The two timers the runtime stops at shutdown: unreferenced, so a
    // sampler never holds the process open.
    expect(first.scheduled).toHaveLength(2);
    for (const timer of first.scheduled) expect(timer.hasRef()).toBe(false);

    // Off by default: no sample started, nothing saved.
    await first.tick();
    expect(sampler.sampleCalls).toBe(0);
    expect(existsSync(join(home, 'data', 'storage-report'))).toBe(false);

    // On: today's sample is saved, once per UTC day.
    await first.featurePreviews.setEnabled('storage-report', true);
    await first.tick();
    expect(sampler.sampleCalls).toBe(1);
    const saved = JSON.parse(readFileSync(samplePath, 'utf8'));
    expect(Object.keys(saved)).toEqual([String(day)]);
    expect(saved[day]['orchestration.sqlite']).toBeGreaterThan(0);
    await first.tick();
    expect(readFileSync(samplePath, 'utf8')).toBe(JSON.stringify(saved));

    // Off again on the next day: a sample would be due, but none starts.
    await first.featurePreviews.setEnabled('storage-report', false);
    day += 1;
    await first.tick();
    expect(sampler.sampleCalls).toBe(2);
    expect(readFileSync(samplePath, 'utf8')).toBe(JSON.stringify(saved));
    await first.stop();

    // Restart with the choice still off: the new composition starts nothing.
    sampler.sampleCalls = 0;
    const second = await start(home);
    await second.tick();
    day += 1;
    await second.tick();
    expect(sampler.sampleCalls).toBe(0);
    expect(readFileSync(samplePath, 'utf8')).toBe(JSON.stringify(saved));

    // On again after the restart: the next day's sample is added.
    await second.featurePreviews.setEnabled('storage-report', true);
    await second.tick();
    expect(sampler.sampleCalls).toBe(1);
    expect(
      Object.keys(JSON.parse(readFileSync(samplePath, 'utf8'))).sort(),
    ).toEqual([String(day - 2), String(day)]);
  }, 60_000);

  test('turning the preview off while a scan runs saves nothing', async () => {
    const home = makeTempDir('station-storage-report-preview-');
    const station = await start(home);
    await station.featurePreviews.setEnabled('storage-report', true);
    const before = sampler.samples.length;
    // The tick selects "on" synchronously and starts the scan in a worker
    // process; the choice is persisted as off while that worker runs.
    (sampler.ticks.at(-1) as () => void)();
    expect(sampler.sampleCalls).toBe(1);
    await station.featurePreviews.setEnabled('storage-report', false);
    await Promise.all(sampler.samples.slice(before));
    expect(existsSync(join(home, 'data', 'storage-report'))).toBe(false);
  }, 60_000);

  test('the Station Control tool refuses off, reports on, refuses off again and refuses members in every state', async () => {
    const home = makeTempDir('station-storage-report-preview-');
    const first = await start(home);

    const disabled = await first.storageTool('operator-session');
    expect(disabled).toEqual({
      isError: true,
      body: {
        success: false,
        error:
          'Enable Database storage report in Settings → Advanced → Feature previews.',
        code: 'feature_preview_disabled',
        previewId: 'storage-report',
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
      },
    });
    const member = await first.storageTool('member-session');
    expect(member.isError).toBe(true);
    expect(member.body).toMatchObject({
      success: false,
      code: 'station_control_role_required',
    });

    await first.featurePreviews.setEnabled('storage-report', true);
    const enabled = await first.storageTool('operator-session');
    expect(enabled.isError).toBe(false);
    expect(enabled.body.success).toBe(true);
    expect(enabled.body.data.inventoryComplete).toBe(true);
    expect(enabled.body.data.stores).toContainEqual(
      expect.objectContaining({ path: 'orchestration.sqlite' }),
    );
    expect((await first.storageTool('member-session')).body.code).toBe(
      'station_control_role_required',
    );
    // Reading the report saves no daily sample.
    expect(existsSync(join(home, 'data', 'storage-report'))).toBe(false);

    await first.featurePreviews.setEnabled('storage-report', false);
    expect((await first.storageTool('operator-session')).body.code).toBe(
      'feature_preview_disabled',
    );
    await first.stop();

    const second = await start(home);
    const afterRestart = await second.storageTool('operator-session');
    expect(afterRestart.isError).toBe(true);
    expect(afterRestart.body.code).toBe('feature_preview_disabled');
    expect(second.storageReads).toEqual([404]);
    // A member's call is refused by the tool's own policy and sends no
    // request; the operator's three calls reached the route.
    expect(first.storageReads).toEqual([404, 200, 404]);
  }, 60_000);
});
