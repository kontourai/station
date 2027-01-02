import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_GRANT_PAIRING_SCOPE } from '@kontourai/station-contracts/environment-security';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import {
  parseHostedTenantRegistry,
  sessionReadAuthorityFromRequest,
  tenantExecutionContextFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { bindOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { readStreamUntil } from '../../../__test-utils__/sse-helpers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectFileTransactions } from '../../../domain/project-file-transactions.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { STATION_CONTROL_MCP_PATH } from '../../../routes/mcp/station-control-mcp-route.js';
import { assertRuntimeHttpRouteCoverage } from '../../../security/pairing-route-scopes.js';
import {
  RUNTIME_CREDENTIAL_AUTHORITY_VAR,
  type RuntimeCredentialAuthority,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { ApprovalRegistry } from '../../../services/approvals/approval-registry.js';
import { LaunchabilityRevision } from '../../../services/connections/launchability-revision.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import {
  ActionOperationService,
  FileActionOperationStore,
} from '../../../services/operations/action-operation-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_TENANT_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { composeLocalMedia } from '../../bootstrap/local-media-runtime.js';
import {
  buildRuntimeRouteVocabulary,
  labelRuntimeRoutePath,
} from '../../bootstrap/runtime-route-label.js';
import { withTenantExecutionContext } from '../../bootstrap/runtime-tenant-context.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
} from '../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes as configureRuntimeRoutesProduction } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

// Removed in an after-hook even when an assertion fails (#2421).
const makeTempDir = trackTempDirs();

// The routes open the home's project room databases; on Windows an open
// SQLite file keeps its home from being removed (EPERM), so each test closes
// the routes it configured before its homes go.
const openRoutes: { projectRoomRuntime: { close(): Promise<void> } }[] = [];
async function closeOpenRoutes() {
  for (const routes of openRoutes.splice(0))
    await routes.projectRoomRuntime.close();
}
afterEach(closeOpenRoutes);

async function configureRuntimeRoutes(
  context: Parameters<typeof configureRuntimeRoutesProduction>[0],
) {
  const result = configureRuntimeRoutesProduction(context);
  openRoutes.push(result);
  await result.kitLifecycleReady;
  return result;
}

const runtimeSupport = vi.hoisted(() => {
  const service = new Proxy({}, { get: () => () => undefined });
  return {
    notificationService: {
      list: vi.fn<() => Array<Record<string, unknown>>>(() => []),
    },
    webPushService: { getPublicKey: vi.fn(() => 'fixture-vapid-public-key') },
    service,
  };
});

vi.mock('../runtime-route-support.js', () => {
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: runtimeSupport.service,
      notificationService: runtimeSupport.notificationService,
      attentionProjection: runtimeSupport.service,
      webPushService: runtimeSupport.webPushService,
      // The real support composition disables Web Push from the immutable
      // hosted registry. Model that resolved availability here so this route
      // composition test exercises the public-route wiring too.
      webPushEnabled: process.env[registryFileEnv] === undefined,
    }),
    createRuntimeSystemRouteDeps: () => runtimeSupport.service,
  };
});

// Runtime HTTP credential policy is covered by its own boundary suite. This
// composition test needs the real hosted ingress middleware but not a second
// credential harness between ingress and the route callback under test.
vi.mock('../../bootstrap/runtime-http.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../bootstrap/runtime-http.js')>();
  return {
    configureRuntimeHttp: () => undefined,
    configureRuntimeRouteClassificationGate: () => undefined,
    installStationEnvelopeMarker: actual.installStationEnvelopeMarker,
    parseDeviceSessionCookie: actual.parseDeviceSessionCookie,
    LOOPBACK_DEVICE_SESSION_COOKIE: actual.LOOPBACK_DEVICE_SESSION_COOKIE,
  };
});

const registryFileEnv = 'STATION_HOSTED_TENANT_REGISTRY_FILE';

/**
 * A stand-in for an unstubbed member that is callable at EVERY depth.
 * A one-level proxy answers `deps.a.b()` but throws on `deps.a.b.c()`, so
 * adding a member to a production chain reds every fixture that never named
 * it (station#4283 did exactly that). Self-similarity makes chain depth a
 * non-event for fixtures that do not exercise the chain.
 */
function deepCallable(): unknown {
  const proxy: unknown = new Proxy(() => undefined, {
    // `then` must stay absent. A proxy that answers EVERY property is
    // THENABLE, so `await`ing an unstubbed member calls then(resolve,
    // reject), receives another proxy instead of a settled value, and hangs
    // forever — which is exactly how this shape failed CI at 4m57s against
    // the 5-minute lane budget while passing locally.
    get: (_target, property) => (property === 'then' ? undefined : proxy),
    apply: () => proxy,
  });
  return proxy;
}

function runtimeContext(
  app: Hono,
  homeDir: string,
  overrides: Record<string, unknown> = {},
) {
  const fallback = new Proxy(
    {
      deploymentAuthentication: undefined,
      app,
      port: 4321,
      host: '127.0.0.1',
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: () => ({}),
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map(),
      metricsLog: [],
      monitoringEvents: [],
      // Route composition now starts the boot-only completed-dispatch repair.
      // This fixture owns no durable dispatches, but it must explicitly model
      // the available empty authority rather than let the generic callable
      // fallback turn `sessionTurnBoundaryAuthority()` into undefined.
      orchestrationEventStore: new Proxy(
        {
          sessionTurnBoundaryAuthority: () => ({
            reconcile: () => ({ kind: 'available', interrupted: [] }),
          }),
        },
        {
          get(target, property) {
            if (property in target) return Reflect.get(target, property);
            return deepCallable();
          },
        },
      ),
      taskGraphService: routeTaskGraphStub(),
      environmentSecurityService: {
        devicePairing: {
          environmentId: () => 'test-environment',
          // A home that has not cut over (#6019): legacy access stands and
          // the cutover never fires during these tests.
          legacyAccessRetired: () => false,
          onLegacyAccessRetired: () => () => {},
        },
      },
      ...overrides,
    },
    {
      get(target, property) {
        if (property in target) return Reflect.get(target, property);
        return deepCallable();
      },
    },
  );
  // The /api/runs mount reads buildRuntimeContext().orchestrationEventStore
  // eagerly at registration (attribution lane); the composition fixture must
  // answer that chain without providing real stores — the same deep-callable
  // fallback serves.
  Reflect.set(fallback as object, 'buildRuntimeContext', () => fallback);
  return fallback as never;
}

function hostedHeaders(tenantId: string): Record<string, string> {
  return {
    [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
    [INTERNAL_TENANT_HEADER]: tenantId,
  };
}

function loopbackEnv() {
  return {
    incoming: { socket: { remoteAddress: '127.0.0.1' } },
  } as never;
}

async function initialize(app: Hono, token: string) {
  return app.request(
    `${STATION_CONTROL_MCP_PATH}?token=${encodeURIComponent(token)}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'runtime-composition-test', version: '1' },
        },
      }),
    },
    loopbackEnv(),
  );
}

describe('configureRuntimeRoutes hosted station-control MCP composition', () => {
  const directories: string[] = [];
  const originalRegistry = process.env[registryFileEnv];

  afterEach(async () => {
    await closeOpenRoutes();
    __resetStationControlMcpTokensForTests();
    runtimeSupport.notificationService.list.mockReset();
    runtimeSupport.notificationService.list.mockReturnValue([]);
    if (originalRegistry === undefined) delete process.env[registryFileEnv];
    else process.env[registryFileEnv] = originalRegistry;
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  // #5105: a hosted Station settles nothing on a merge, so it lists no
  // Settle when merged entry. A personal one lists the graduated entry
  // (2026-12-21), which cannot be switched.
  test('hosted runtimes list no Settle when merged; a personal runtime lists it graduated', async () => {
    const offered = async (hosted: boolean) => {
      const home = makeTempDir('station-lifecycle-previews-');
      if (hosted) {
        const registryPath = join(home, 'tenants.json');
        writeFileSync(
          registryPath,
          JSON.stringify({
            schemaVersion: 1,
            tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
          }),
        );
        process.env[registryFileEnv] = registryPath;
      } else delete process.env[registryFileEnv];
      const previews = new FeaturePreviewRegistry(
        home,
        createLogger({ name: 'lifecycle-previews-test', level: 'error' }),
      );
      const persistence = new FileStorageAdapter(home);
      const app = new Hono();
      bindOperatorPrincipal(app);
      await configureRuntimeRoutes(
        runtimeContext(app, home, {
          featurePreviews: previews,
          storageAdapter: persistence,
          knowledgeStoreProvider: new KnowledgeStoreProvider(persistence),
        }),
      );
      return previews;
    };
    const ids = (previews: FeaturePreviewRegistry) =>
      [...previews.list(), ...previews.graduated()]
        .map((preview) => preview.id)
        .filter((id) => id === 'settle-when-done');
    const hosted = await offered(true);
    expect(ids(hosted)).toEqual([]);
    await expect(hosted.setEnabled('settle-when-done', true)).rejects.toThrow();
    const personal = await offered(false);
    expect(ids(personal)).toEqual(['settle-when-done']);
    expect(
      personal.graduated().find((entry) => entry.id === 'settle-when-done'),
    ).toMatchObject({ enabled: false, graduated: true });
    await expect(
      personal.setEnabled('settle-when-done', true),
    ).rejects.toThrow();
  });

  // Settings shows Log requests in chat only beside this catalog entry, and
  // a hosted Station never offers the chat log card.
  test('only a personal runtime lists Log requests in chat, carrying the saved setting', async () => {
    const catalogEntry = async (hosted: boolean, saved: boolean) => {
      const home = makeTempDir('station-chat-log-catalog-');
      if (hosted) {
        const registryPath = join(home, 'tenants.json');
        writeFileSync(
          registryPath,
          JSON.stringify({
            schemaVersion: 1,
            tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
          }),
        );
        process.env[registryFileEnv] = registryPath;
      } else delete process.env[registryFileEnv];
      const persistence = new FileStorageAdapter(home);
      const app = new Hono();
      bindOperatorPrincipal(app);
      await configureRuntimeRoutes(
        runtimeContext(app, home, {
          featurePreviews: new FeaturePreviewRegistry(
            home,
            createLogger({ name: 'chat-log-catalog-test', level: 'error' }),
          ),
          configLoader: {
            getProjectHomeDir: () => home,
            loadAppConfig: async () => ({ chatServerLogApproval: saved }),
          },
          storageAdapter: persistence,
          knowledgeStoreProvider: new KnowledgeStoreProvider(persistence),
        }),
      );
      const response = await app.request(
        '/api/feature-previews',
        { headers: hosted ? hostedHeaders('alpha') : {} },
        loopbackEnv(),
      );
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as {
        data: Array<{ id: string; enabled: boolean; graduated?: boolean }>;
      };
      return data.find(({ id }) => id === 'chat-server-log-approval');
    };
    expect(await catalogEntry(true, true)).toBeUndefined();
    expect(await catalogEntry(false, false)).toEqual(
      expect.objectContaining({ enabled: false, graduated: true }),
    );
    expect(await catalogEntry(false, true)).toEqual(
      expect.objectContaining({ enabled: true, graduated: true }),
    );
  });

  // Local speech graduated on 2026-12-21; Walkthroughs stays a preview
  // (owner decision 2026-12-23). Clients read both entries as "this Station
  // serves it", so a hosted Station, which mounts no media routes, must not
  // list either.
  test('only a personal runtime lists Walkthroughs (a switch) and Local speech (read-only and on)', async () => {
    const catalog = async (hosted: boolean) => {
      const home = makeTempDir('station-local-media-catalog-');
      if (hosted) {
        const registryPath = join(home, 'tenants.json');
        writeFileSync(
          registryPath,
          JSON.stringify({
            schemaVersion: 1,
            tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
          }),
        );
        process.env[registryFileEnv] = registryPath;
      } else delete process.env[registryFileEnv];
      const persistence = new FileStorageAdapter(home);
      const app = new Hono();
      bindOperatorPrincipal(app);
      await configureRuntimeRoutes(
        runtimeContext(app, home, {
          featurePreviews: new FeaturePreviewRegistry(
            home,
            createLogger({ name: 'local-media-catalog-test', level: 'error' }),
          ),
          storageAdapter: persistence,
          knowledgeStoreProvider: new KnowledgeStoreProvider(persistence),
        }),
      );
      const read = async () => {
        const response = await app.request(
          '/api/feature-previews',
          { headers: hosted ? hostedHeaders('alpha') : {} },
          loopbackEnv(),
        );
        expect(response.status).toBe(200);
        const { data } = (await response.json()) as {
          data: Array<{ id: string; enabled: boolean; graduated?: boolean }>;
        };
        expect(data.length).toBeGreaterThan(0);
        return data.filter(({ id }) =>
          ['walkthroughs', 'local-speech'].includes(id),
        );
      };
      const before = await read();
      if (hosted) return before;
      // Local speech is not a switch any more: the update is refused and
      // nothing changes.
      const toggled = await app.request(
        '/api/feature-previews/local-speech',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        },
        loopbackEnv(),
      );
      expect(toggled.status).toBe(404);
      expect(await read()).toEqual(before);
      return before;
    };
    expect(await catalog(true)).toEqual([]);
    const personal = await catalog(false);
    expect(personal).toHaveLength(2);
    expect(personal).toContainEqual(
      expect.objectContaining({ id: 'walkthroughs', enabled: false }),
    );
    expect(
      personal.find(({ id }) => id === 'walkthroughs')?.graduated,
    ).not.toBe(true);
    expect(personal).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'local-speech',
          enabled: true,
          graduated: true,
        }),
      ]),
    );
  });

  // #5869: the real runtime composition binds the GitHub new item triggers
  // preview on a personal Station only.
  test('hosted runtimes do not offer GitHub new item triggers; a personal runtime offers it', async () => {
    const offered = async (hosted: boolean) => {
      const home = makeTempDir('station-new-items-previews-');
      if (hosted) {
        const registryPath = join(home, 'tenants.json');
        writeFileSync(
          registryPath,
          JSON.stringify({
            schemaVersion: 1,
            tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
          }),
        );
        process.env[registryFileEnv] = registryPath;
      } else delete process.env[registryFileEnv];
      const previews = new FeaturePreviewRegistry(
        home,
        createLogger({ name: 'new-items-previews-test', level: 'error' }),
      );
      const persistence = new FileStorageAdapter(home);
      const app = new Hono();
      bindOperatorPrincipal(app);
      await configureRuntimeRoutes(
        runtimeContext(app, home, {
          featurePreviews: previews,
          storageAdapter: persistence,
          knowledgeStoreProvider: new KnowledgeStoreProvider(persistence),
        }),
      );
      return previews;
    };
    // No switch is offered; a personal Station lists a graduated entry
    // carrying the GitHub automation observations setting.
    const ids = (previews: FeaturePreviewRegistry) => [
      ...previews
        .list()
        .map((preview) => preview.id)
        .filter((id) => id === 'github-automation-new-items'),
      ...previews
        .graduated()
        .map((preview) => `graduated:${preview.id}`)
        .filter((id) => id === 'graduated:github-automation-new-items'),
    ];
    const hosted = await offered(true);
    expect(ids(hosted)).toEqual([]);
    await expect(
      hosted.setEnabled('github-automation-new-items', true),
    ).rejects.toThrow();
    expect(ids(await offered(false))).toEqual([
      'graduated:github-automation-new-items',
    ]);
  });

  test.each([false, true])(
    'gateway mounting follows the host boundary (hosted: %s)',
    async (hosted) => {
      const home = makeTempDir('station-gateway-composition-');
      if (hosted) {
        const registryPath = join(home, 'tenants.json');
        writeFileSync(
          registryPath,
          JSON.stringify({
            schemaVersion: 1,
            tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
          }),
        );
        process.env[registryFileEnv] = registryPath;
      } else delete process.env[registryFileEnv];
      const previews = new FeaturePreviewRegistry(
        home,
        createLogger({ name: 'gateway-composition-test' }),
      );
      // Supply the setting on in both modes to exercise the route mount's own host guard.
      const localV1GatewayEnabled = () => true;
      const persistence = new FileStorageAdapter(home);
      const app = new Hono();
      app.use('/v1/*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
          kind: 'credential',
          credential: 'inference-credential',
          authority: 'device-credential',
          source: 'bearer',
        });
        await next();
      });
      await configureRuntimeRoutes(
        runtimeContext(app, home, {
          featurePreviews: previews,
          localV1GatewayEnabled,
          providerService: Object.assign(new LaunchabilityRevision(), {
            listProviderConnections: () => [],
          }),
          connectionService: { endWith: onTestFinished },
          environmentSecurityService: {
            devicePairing: {
              environmentId: () => 'test-environment',
              legacyAccessRetired: () => false,
              onLegacyAccessRetired: () => () => {},
            },
            // A device of the owner's: one that is not known has ended.
            identifyDevice: (credential: string) =>
              credential === 'inference-credential'
                ? { id: 'inference-device', kind: 'device' }
                : null,
          },
          storageAdapter: persistence,
          knowledgeStoreProvider: new KnowledgeStoreProvider(persistence),
        }),
      );
      expect(
        app.routes.some(
          ({ method, path }) => method === 'GET' && path === '/v1/models',
        ),
      ).toBe(!hosted);
      if (!hosted) {
        const response = await app.request(
          'http://127.0.0.1/v1/models',
          { headers: { host: '127.0.0.1' } },
          loopbackEnv(),
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ object: 'list', data: [] });
      }
    },
  );

  test('hosted runtimes do not offer or enable private memory', async () => {
    const home = makeTempDir('station-hosted-memory-');
    const registryPath = join(home, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
      }),
    );
    process.env[registryFileEnv] = registryPath;
    const previews = new FeaturePreviewRegistry(
      home,
      createLogger({ name: 'hosted-memory-test', level: 'error' }),
    );
    const persistence = new FileStorageAdapter(home);
    const app = new Hono();
    bindOperatorPrincipal(app);
    await configureRuntimeRoutes(
      runtimeContext(app, home, {
        featurePreviews: previews,
        storageAdapter: persistence,
        knowledgeStoreProvider: new KnowledgeStoreProvider(persistence),
      }),
    );
    expect(
      previews.list().some((preview) => preview.id === 'private-memory'),
    ).toBe(false);
    for (const [path, method] of [
      ['/api/knowledge/memory/root', 'POST'],
      ['/api/knowledge/memory/proposals', 'POST'],
      ['/api/knowledge/memory/proposals', 'GET'],
    ] as const) {
      const response = await app.request(
        path,
        { method, headers: hostedHeaders('alpha') },
        loopbackEnv(),
      );
      expect(response.status).toBe(404);
    }
  });

  test('author-private root is visible to its personal owner but refused in hosted mode', async () => {
    const homeDir = makeTempDir('station-private-hosted-');
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
      }),
    );
    const store = new KnowledgeStoreProvider(new FileStorageAdapter(homeDir));
    const root = await store.createRoot({
      scope: { kind: 'personal' },
      readPolicy: {
        kind: 'author-private',
        ownerId: LOCAL_OPERATOR_PRINCIPAL_ID,
      },
      adapterId: 'kit-default-store',
      storeRoot: join(homeDir, 'private'),
      displayName: 'Private',
    });
    const hostedRoot = await store.createRoot({
      scope: { kind: 'personal' },
      readPolicy: { kind: 'author-private', ownerId: 'tenant:alpha' },
      adapterId: 'kit-default-store',
      storeRoot: join(homeDir, 'hosted-private'),
      displayName: 'Hosted private',
    });
    const security = {
      devicePairing: {
        environmentId: () => 'test-environment',
        legacyAccessRetired: () => false,
        onLegacyAccessRetired: () => () => {},
      },
      authorizeCredential: () => true,
      resolveGrantedScope: () => DEFAULT_GRANT_PAIRING_SCOPE,
      verifyOperatorCredential: () => true,
      identifyDevice: () => null,
      canSharePersonalConversation: () => false,
    };
    const createApp = async (hosted: boolean) => {
      if (hosted) process.env[registryFileEnv] = registryPath;
      else delete process.env[registryFileEnv];
      const app = new Hono();
      bindOperatorPrincipal(app);
      app.use('*', async (c, next) => {
        (
          c as unknown as {
            set: (
              key: typeof RUNTIME_CREDENTIAL_AUTHORITY_VAR,
              value: RuntimeCredentialAuthority,
            ) => void;
          }
        ).set(RUNTIME_CREDENTIAL_AUTHORITY_VAR, 'operator-credential');
        await next();
      });
      await configureRuntimeRoutes(
        runtimeContext(app, homeDir, {
          knowledgeStoreProvider: store,
          environmentSecurityService: security,
        }),
      );
      return app;
    };
    const personal = await createApp(false);
    const personalList = await personal.request(
      '/api/knowledge/roots',
      {},
      loopbackEnv(),
    );
    expect(personalList.status).toBe(200);
    expect(
      (
        (await personalList.json()) as { data: Array<{ id: string }> }
      ).data.some((item) => item.id === root.id),
    ).toBe(true);
    const hosted = await createApp(true);
    const hostedList = await hosted.request(
      '/api/knowledge/roots',
      { headers: hostedHeaders('alpha') },
      loopbackEnv(),
    );
    expect(hostedList.status).toBe(200);
    expect(
      ((await hostedList.json()) as { data: Array<{ id: string }> }).data.some(
        (item) => item.id === hostedRoot.id,
      ),
    ).toBe(false);
    const read = await hosted.request(
      `/api/knowledge/roots/${hostedRoot.id}/records?type=raw`,
      { headers: hostedHeaders('alpha') },
      loopbackEnv(),
    );
    expect(read.status).toBe(403);
  });

  test('runtime-enumerates every Station HTTP/SSE/MCP route against the central capability table', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const app = new Hono();

    await configureRuntimeRoutes(runtimeContext(app, homeDir));

    expect(() => assertRuntimeHttpRouteCoverage(app.routes)).not.toThrow();
    const vocabulary = buildRuntimeRouteVocabulary(app.routes);
    expect(labelRuntimeRoutePath('/api/notifications', vocabulary)).toBe(
      'api/notifications',
    );
    expect(labelRuntimeRoutePath('/config/app', vocabulary)).toBe('config/app');
  });

  test('bypasses only generic internal-header ingress for an immutable token-bound tenant', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
      }),
    );
    process.env[registryFileEnv] = registryPath;

    const app = new Hono();
    await configureRuntimeRoutes(runtimeContext(app, homeDir));

    const { token: tokenOnly } = mintStationControlMcpToken(
      'token-only',
      'url-token',
    );
    const { token: unknown } = mintStationControlMcpToken(
      'unknown-tenant',
      'url-token',
      undefined,
      { tenantId: 'bravo' as any, source: 'session' },
    );
    const { token: valid } = mintStationControlMcpToken(
      'alpha-tenant',
      'url-token',
      undefined,
      { tenantId: 'alpha' as any, source: 'session' },
    );

    expect(
      (
        await app.request(
          STATION_CONTROL_MCP_PATH,
          { method: 'POST' },
          loopbackEnv(),
        )
      ).status,
    ).toBe(401);
    expect((await initialize(app, tokenOnly)).status).toBe(421);
    expect((await initialize(app, unknown)).status).toBe(421);
    const accepted = await initialize(app, valid);
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toContain('station-control');
  });

  // #2842: the hosted tenant gate is registered ahead of the runtime HTTP
  // boundary (mocked out above), so only composition's own early install can
  // mark its refusal as this Station's answer.
  test("marks the hosted tenant gate's refusal as this Station's own answer", async () => {
    const homeDir = makeTempDir('station-runtime-routes-');
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
      }),
    );
    process.env[registryFileEnv] = registryPath;
    const app = new Hono();
    await configureRuntimeRoutes(runtimeContext(app, homeDir));

    const response = await app.request('/api/projects', {}, loopbackEnv());

    expect(response.status).toBe(421);
    expect(await response.json()).toEqual({
      error: { code: 'tenant_context_required' },
    });
    expect(response.headers.get('x-station-envelope')).toBe('1');
  });

  test('does not mount setup import for a hosted operator', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
      }),
    );
    process.env[registryFileEnv] = registryPath;
    const app = new Hono();
    app.use('*', async (c, next) => {
      (
        c as unknown as {
          set: (
            key: typeof RUNTIME_CREDENTIAL_AUTHORITY_VAR,
            value: RuntimeCredentialAuthority,
          ) => void;
        }
      ).set(RUNTIME_CREDENTIAL_AUTHORITY_VAR, 'operator-credential');
      await next();
    });
    await configureRuntimeRoutes(runtimeContext(app, homeDir));
    const response = await app.request(
      '/api/setup-imports/sources',
      {
        headers: hostedHeaders('alpha'),
      },
      loopbackEnv(),
    );
    expect(response.status).toBe(404);
  });

  test('F6: the real runtime wiring refuses plugin command effects on a hosted registry and not on a personal runtime', async () => {
    const hostedHome = makeTempDir('station-runtime-routes-');
    const registryPath = join(hostedHome, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
      }),
    );
    process.env[registryFileEnv] = registryPath;
    const hosted = new Hono();
    await configureRuntimeRoutes(runtimeContext(hosted, hostedHome));
    const paths = [
      ['POST', '/api/plugins/demo/command-effects'],
      ['POST', '/api/plugins/command-effects/settlements'],
      ['GET', '/api/plugins/command-effects/withdrawals'],
      ['GET', '/api/plugins/command-effects/uncaptured'],
    ] as const;
    for (const [method, path] of paths) {
      const response = await hosted.request(
        path,
        {
          method,
          headers: {
            ...hostedHeaders('alpha'),
            'content-type': 'application/json',
          },
          ...(method === 'POST' ? { body: '{}' } : {}),
        },
        loopbackEnv(),
      );
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.json()).toMatchObject({
        error: 'Plugin commands are unavailable on hosted deployments',
      });
    }

    delete process.env[registryFileEnv];
    const personalHome = makeTempDir('station-runtime-routes-');
    const personal = new Hono();
    await configureRuntimeRoutes(runtimeContext(personal, personalHome));
    const response = await personal.request(
      '/api/plugins/command-effects/settlements',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      },
      loopbackEnv(),
    );
    expect(await response.text()).not.toContain(
      'Plugin commands are unavailable on hosted deployments',
    );
  });

  test('retains personal token-only MCP behavior when the runtime has no registry', async () => {
    delete process.env[registryFileEnv];
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const app = new Hono();
    await configureRuntimeRoutes(
      runtimeContext(app, homeDir, {
        getLiveAppConfig: () => ({ firstRun: { status: 'completed' } }),
      }),
    );
    const { token } = mintStationControlMcpToken(
      'personal-token-only',
      'url-token',
    );

    expect((await initialize(app, token)).status).toBe(200);
  });

  test('constructs independent alpha and bravo authorities for concurrent route reads', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [
          { id: 'alpha', authority: 'alpha.example.test' },
          { id: 'bravo', authority: 'bravo.example.test' },
        ],
      }),
    );
    process.env[registryFileEnv] = registryPath;

    const observed: unknown[] = [];
    let release: (() => void) | undefined;
    const bothArrived = new Promise<void>((resolve) => {
      release = resolve;
    });
    const orchestrationService = new Proxy(
      {
        listSessions: async (authority: unknown) => {
          observed.push(authority);
          if (observed.length === 2) release?.();
          await bothArrived;
          return [];
        },
      },
      {
        get: (target, property) =>
          property in target ? Reflect.get(target, property) : () => undefined,
      },
    );
    const app = new Hono();
    await configureRuntimeRoutes(
      runtimeContext(app, homeDir, { orchestrationService }),
    );

    const [alpha, bravo] = await Promise.all([
      app.request(
        '/api/orchestration/sessions',
        { headers: hostedHeaders('alpha') },
        loopbackEnv(),
      ),
      app.request(
        '/api/orchestration/sessions',
        { headers: hostedHeaders('bravo') },
        loopbackEnv(),
      ),
    ]);

    expect(alpha.status, await alpha.text()).toBe(200);
    expect(bravo.status).toBe(200);
    expect(observed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          mode: 'hosted',
          tenantExecutionContext: expect.objectContaining({
            tenantId: 'alpha',
          }),
        }),
        expect.objectContaining({
          mode: 'hosted',
          tenantExecutionContext: expect.objectContaining({
            tenantId: 'bravo',
          }),
        }),
      ]),
    );
    expect(observed[0]).not.toBe(observed[1]);
  });

  test('never resolves hosted Task-answer initial results through the personal Task graph', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [
          { id: 'alpha', authority: 'alpha.example.test' },
          { id: 'bravo', authority: 'bravo.example.test' },
        ],
      }),
    );
    process.env[registryFileEnv] = registryPath;
    const taskGraphAccess = vi.fn(() => []);
    const taskGraphService = new Proxy(
      { listTasks: taskGraphAccess },
      { get: (target, property) => Reflect.get(target, property) },
    );
    const mcpService = new Proxy(
      {
        getMCPUIToolCatalog: vi.fn().mockResolvedValue({
          available: true,
          tools: [
            {
              originalName: 'get_basis',
              annotations: { readOnlyHint: true },
            },
          ],
        }),
      },
      { get: (target, property) => Reflect.get(target, property) },
    );
    const app = new Hono();
    await configureRuntimeRoutes(
      runtimeContext(app, homeDir, { mcpService, taskGraphService }),
    );
    const accessesBefore = taskGraphAccess.mock.calls.length;

    const responses = await Promise.all(
      ['alpha', 'bravo'].map((tenant) =>
        app.request(
          '/integrations/station-control/ui/get_basis/initial-result',
          {
            method: 'POST',
            headers: {
              ...hostedHeaders(tenant),
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              arguments: {
                scope: 'task-answer',
                taskId: 'personal-task',
                answerReferenceId: 'personal-answer',
              },
            }),
          },
          loopbackEnv(),
        ),
      ),
    );

    for (const response of responses) {
      expect(response.status, await response.text()).toBe(200);
    }
    expect(taskGraphAccess).toHaveBeenCalledTimes(accessesBefore);
  });

  test('uses fresh alpha/bravo authorities for canonical monitoring reads and suppresses only hosted scheduler APIs', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [
          { id: 'alpha', authority: 'alpha.example.test' },
          { id: 'bravo', authority: 'bravo.example.test' },
        ],
      }),
    );
    process.env[registryFileEnv] = registryPath;

    const observedAuthorities: unknown[] = [];
    const orchestrationService = new Proxy(
      {
        canUserReadSession: (sessionId: string, authority: any) => {
          observedAuthorities.push(authority);
          return (
            sessionId ===
            `${authority.tenantExecutionContext?.tenantId}-session`
          );
        },
      },
      {
        get: (target, property) =>
          property in target ? Reflect.get(target, property) : () => undefined,
      },
    );
    const app = new Hono();
    await configureRuntimeRoutes(
      runtimeContext(app, homeDir, {
        orchestrationService,
        queryEventsFromDisk: async () => [
          { 'gen_ai.conversation.id': 'alpha-session', body: 'alpha-only' },
          { 'gen_ai.conversation.id': 'bravo-session', body: 'bravo-only' },
        ],
      }),
    );

    const [alpha, bravo] = await Promise.all([
      app.request(
        '/monitoring/events?start=2026-01-01',
        { headers: hostedHeaders('alpha') },
        loopbackEnv(),
      ),
      app.request(
        '/monitoring/events?start=2026-01-01',
        { headers: hostedHeaders('bravo') },
        loopbackEnv(),
      ),
    ]);
    const alphaBody = await alpha.json();
    const bravoBody = await bravo.json();
    expect(alphaBody).toMatchObject({
      success: true,
      data: [{ 'gen_ai.conversation.id': 'alpha-session' }],
    });
    expect(JSON.stringify(alphaBody)).not.toContain('bravo');
    expect(bravoBody).toMatchObject({
      success: true,
      data: [{ 'gen_ai.conversation.id': 'bravo-session' }],
    });
    expect(JSON.stringify(bravoBody)).not.toContain('alpha');
    expect(observedAuthorities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tenantExecutionContext: expect.objectContaining({
            tenantId: 'alpha',
          }),
        }),
        expect.objectContaining({
          tenantExecutionContext: expect.objectContaining({
            tenantId: 'bravo',
          }),
        }),
      ]),
    );
    const alphaAuthority = observedAuthorities.find(
      (authority: any) =>
        authority.tenantExecutionContext?.tenantId === 'alpha',
    );
    const bravoAuthority = observedAuthorities.find(
      (authority: any) =>
        authority.tenantExecutionContext?.tenantId === 'bravo',
    );
    expect(alphaAuthority).toBeDefined();
    expect(bravoAuthority).toBeDefined();
    expect(alphaAuthority).not.toBe(bravoAuthority);

    for (const tenant of ['alpha', 'bravo']) {
      const scheduler = await app.request(
        '/scheduler/providers',
        { headers: hostedHeaders(tenant) },
        loopbackEnv(),
      );
      expect(scheduler.status).toBe(404);
    }

    delete process.env[registryFileEnv];
    const personalApp = new Hono();
    await configureRuntimeRoutes(runtimeContext(personalApp, homeDir));
    expect((await personalApp.request('/scheduler/providers')).status).toBe(
      200,
    );
  });

  test('suppresses hosted task/workflow aliases and board intents before their local dependencies run', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [
          { id: 'alpha', authority: 'alpha.example.test' },
          { id: 'bravo', authority: 'bravo.example.test' },
        ],
      }),
    );
    process.env[registryFileEnv] = registryPath;

    const app = new Hono();
    await configureRuntimeRoutes(
      runtimeContext(app, homeDir, {
        projectService: {
          getProject: () => ({ workingDirectory: homeDir }),
        },
      }),
    );

    for (const tenant of ['alpha', 'bravo']) {
      const headers = hostedHeaders(tenant);
      const [
        workItems,
        workflow,
        operatingState,
        intent,
        starterCatalog,
        starterCandidate,
        starterLaunch,
        spatialBoard,
        spatialBoardMutation,
      ] = await Promise.all([
        app.request(
          '/api/projects/project/work-items',
          { headers },
          loopbackEnv(),
        ),
        app.request(
          '/api/projects/project/workflow/tasks',
          { headers },
          loopbackEnv(),
        ),
        app.request(
          '/api/projects/project/operating-state',
          { headers },
          loopbackEnv(),
        ),
        app.request(
          '/api/projects/project/operating-state/intent',
          {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({
              intent: { id: 'task-status', kind: 'station' },
            }),
          },
          loopbackEnv(),
        ),
        app.request('/api/starter-work', { headers }, loopbackEnv()),
        app.request(
          '/api/starter-work/inspect-approval/candidate',
          { headers },
          loopbackEnv(),
        ),
        app.request(
          '/api/starter-work/launch',
          {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({
              starterId: 'start-task',
              operationId: 'hosted-must-not-run',
              task: { projectId: 'project', title: 'private task' },
            }),
          },
          loopbackEnv(),
        ),
        app.request('/api/spatial-board', { headers }, loopbackEnv()),
        app.request(
          '/api/spatial-board/undo',
          {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ expectedRevision: 0 }),
          },
          loopbackEnv(),
        ),
      ]);

      expect(workItems.status).toBe(200);
      expect(await workItems.json()).toEqual({
        success: true,
        data: { providers: [] },
      });
      expect(workflow.status).toBe(200);
      expect(await workflow.json()).toEqual({ success: true, data: [] });
      expect(operatingState.status).toBe(404);
      expect(intent.status).toBe(404);
      expect(starterCatalog.status).toBe(404);
      expect(starterCandidate.status).toBe(404);
      expect(starterLaunch.status).toBe(404);
      expect(spatialBoard.status).toBe(404);
      expect(spatialBoardMutation.status).toBe(404);
    }
  });

  test('composes personal Session Starter continuation through the orchestration owner', async () => {
    delete process.env[registryFileEnv];
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const readSession = vi.fn(async (threadId: string) => ({
      session: {
        threadId,
        controlMode:
          threadId === 'external-session'
            ? 'read-only-attached'
            : 'station-owned',
      },
    }));
    const dispatchWithReceipt = vi.fn(async () => ({
      receipt: { commandId: 'command-receipt-1' },
      result: {
        threadId: 'continued-session',
        provider: 'claude',
        controlMode: 'station-owned',
        status: 'idle',
        createdAt: '2026-08-24T00:00:00.000Z',
        updatedAt: '2026-08-24T00:00:00.000Z',
      },
    }));
    const orchestrationService = new Proxy(
      { readSession, dispatchWithReceipt },
      {
        get: (target, property) =>
          property in target
            ? Reflect.get(target, property)
            : vi.fn(() => undefined),
      },
    );
    const app = new Hono();
    // The launching request is the operator's: its principal owns the child.
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        credential: 'operator-credential',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    await configureRuntimeRoutes(
      runtimeContext(app, homeDir, {
        orchestrationService,
        getLiveAppConfig: () => ({ firstRun: { status: 'completed' } }),
      }),
    );
    const response = await app.request(
      '/api/starter-work/launch',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          starterId: 'continue-session',
          operationId: 'continue-op-1',
          sourceSessionId: 'external-session',
        }),
      },
      loopbackEnv(),
    );
    expect(response.status).toBe(201);
    expect(dispatchWithReceipt).toHaveBeenCalledWith(
      {
        type: 'adoptSession',
        sourceThreadId: 'external-session',
        idempotencyKey: 'continue-op-1',
      },
      // The operator in person: its principal owns the child, and its
      // grant may give it full access.
      expect.objectContaining({ userId: LOCAL_OPERATOR_PRINCIPAL_ID }),
    );
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: {
        state: 'continued',
        session: { threadId: 'continued-session' },
        receipt: { id: 'command-receipt-1' },
      },
    });
  });

  test('composes personal inspection candidates through their real owner modules', async () => {
    delete process.env[registryFileEnv];
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const app = new Hono();
    await configureRuntimeRoutes(
      runtimeContext(app, homeDir, {
        getLiveAppConfig: () => ({ firstRun: { status: 'completed' } }),
      }),
    );
    const approval = await app.request(
      '/api/starter-work/inspect-approval/candidate',
      {},
      loopbackEnv(),
    );
    const receipt = await app.request(
      '/api/starter-work/inspect-receipt/candidate',
      {},
      loopbackEnv(),
    );
    const approvalBody = await approval.json();
    expect(approval.status).toBe(200);
    expect(receipt.status).toBe(200);
    expect(approvalBody).toMatchObject({
      success: true,
      data: { starterId: 'inspect-approval', state: 'missing' },
    });
    await expect(receipt.json()).resolves.toMatchObject({
      success: true,
      // Without a personal Starter Work registry there is no receipt target
      // to inspect. `missing` is the owner result; `unavailable` would imply
      // a known target whose inspection cannot currently proceed.
      data: { starterId: 'inspect-receipt', state: 'missing' },
    });
  });

  test('admits a same-tenant hosted session-resume intent through the existing fresh-authority binder', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [
          { id: 'alpha', authority: 'alpha.example.test' },
          { id: 'bravo', authority: 'bravo.example.test' },
        ],
      }),
    );
    process.env[registryFileEnv] = registryPath;

    const readSession = vi.fn(async (threadId: string, authority: any) =>
      threadId === 'alpha-session' &&
      authority.tenantExecutionContext?.tenantId === 'alpha'
        ? { session: { provider: 'station-agent', resumeCursor: 'cursor-1' } }
        : null,
    );
    const dispatch = vi.fn(async () => undefined);
    const orchestrationService = new Proxy(
      { canUserReadSession: () => true, dispatch, readSession },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (() => undefined),
      },
    );
    const app = new Hono();
    await configureRuntimeRoutes(
      runtimeContext(app, homeDir, {
        orchestrationService,
        projectService: {
          getProject: () => ({ workingDirectory: homeDir }),
        },
      }),
    );

    const response = await app.request(
      '/api/projects/project/operating-state/intent',
      {
        method: 'POST',
        headers: {
          ...hostedHeaders('alpha'),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          consent: true,
          intent: {
            id: 'resume-alpha',
            kind: 'session resume',
            authority: { product: 'station', command: 'session resume' },
            subjectRefs: [
              { product: 'station', kind: 'session', id: 'alpha-session' },
            ],
          },
        }),
      },
      loopbackEnv(),
    );

    expect(response.status).toBe(200);
    expect(readSession).toHaveBeenCalledWith(
      'alpha-session',
      expect.objectContaining({
        mode: 'hosted',
        tenantExecutionContext: expect.objectContaining({ tenantId: 'alpha' }),
      }),
    );
    expect(dispatch).toHaveBeenCalledWith(
      {
        type: 'startSession',
        input: {
          threadId: 'alpha-session',
          provider: 'station-agent',
          resumeCursor: 'cursor-1',
        },
      },
      expect.objectContaining({
        tenantExecutionContext: expect.objectContaining({ tenantId: 'alpha' }),
      }),
    );
  });

  test('binds hosted approval events and direct resolution while Web Push stays unavailable', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [
          { id: 'alpha', authority: 'alpha.example.test' },
          { id: 'bravo', authority: 'bravo.example.test' },
        ],
      }),
    );
    process.env[registryFileEnv] = registryPath;

    const eventBus = new EventBus();
    const approvalRegistry = new ApprovalRegistry(
      {
        debug() {},
        info() {},
        warn() {},
        error() {},
      },
      { eventBus },
    );
    const app = new Hono();
    await configureRuntimeRoutes(
      runtimeContext(app, homeDir, {
        eventBus,
        approvalRegistry,
        buildRuntimeContext: () => ({
          approvalRegistry,
          logger: { debug() {}, info() {}, warn() {}, error() {} },
        }),
        acpBridge: { getStatus: () => ({ connections: [] }) },
        orchestrationService: {
          bindMandatoryTaskContextVerifier: vi.fn(),
          // #5069: Project Pause registers its turn admission at composition.
          registerTurnAdmission: vi.fn(() => () => {}),
          bindConversationDeletion: vi.fn(),
          // Composition tells the service which channel runs others may read.
          bindChannelReaders: vi.fn(),
          sessionRecordedOwnerId: () => undefined,
          ownerWritesInSomebodyElses: () => false,
          canUserReadSession: (sessionId: string, authority: any) =>
            sessionId ===
            `${authority.tenantExecutionContext?.tenantId}-session`,
        },
      }),
    );

    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [
        { id: tenantId('alpha'), authority: 'alpha.example.test' },
        { id: tenantId('bravo'), authority: 'bravo.example.test' },
      ],
    });
    const bravoAuthority = sessionReadAuthorityFromRequest(
      'user',
      { tenantId: tenantId('bravo') },
      registry,
    );

    const events = await app.request(
      '/events',
      { headers: hostedHeaders('alpha') },
      loopbackEnv(),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const alphaPending = withTenantExecutionContext(
      tenantExecutionContextFromRequest({ tenantId: tenantId('alpha') }),
      () =>
        approvalRegistry.register('alpha-approval', {
          metadata: {
            conversationId: 'alpha-session',
            source: 'runtime',
            title: 'alpha',
          },
        }),
    );
    const alphaTimedOut = withTenantExecutionContext(
      tenantExecutionContextFromRequest({ tenantId: tenantId('alpha') }),
      () =>
        approvalRegistry.register('alpha-timeout', {
          metadata: {
            conversationId: 'alpha-session',
            source: 'runtime',
            title: 'alpha timeout',
          },
          timeoutMs: 1,
        }),
    );
    const bravoPending = approvalRegistry.register('bravo-approval', {
      authority: bravoAuthority,
      metadata: { source: 'runtime', title: 'bravo' },
    });
    const denied = await app.request(
      '/tool-approval/alpha-approval',
      {
        method: 'POST',
        headers: {
          ...hostedHeaders('bravo'),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ approved: true }),
      },
      loopbackEnv(),
    );
    expect(denied.status).toBe(404);
    expect(approvalRegistry.has('alpha-approval')).toBe(true);

    const resolved = await app.request(
      '/tool-approval/alpha-approval',
      {
        method: 'POST',
        headers: {
          ...hostedHeaders('alpha'),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ approved: true }),
      },
      loopbackEnv(),
    );
    expect(resolved.status).toBe(200);
    await expect(alphaPending).resolves.toBe(true);
    await expect(alphaTimedOut).resolves.toBe(false);
    // Resolution deletes the pending entry before emitting its lifecycle
    // event. The live SSE callback must still authorize it from immutable
    // conversation metadata through `canUserReadSession`.
    eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, { marker: 'liveness' });
    const payload = await readStreamUntil(events.body!, (text) =>
      text.includes('"marker":"liveness"'),
    );
    expect(payload).toContain('alpha-approval');
    expect(payload).toContain('"status":"approved"');
    expect(payload).toContain('alpha-timeout');
    expect(payload).toContain('"status":"expired"');
    expect(payload).not.toContain('bravo-approval');
    approvalRegistry.cancelAll();
    await expect(bravoPending).resolves.toBe(false);

    runtimeSupport.webPushService.getPublicKey.mockClear();
    for (const path of [
      '/api/system/vapid-public-key',
      '/api/system/push-subscribe',
      '/api/system/push-unsubscribe',
    ]) {
      const response = await app.request(
        path,
        {
          method: path.endsWith('vapid-public-key') ? 'GET' : 'POST',
          headers: hostedHeaders('alpha'),
        },
        loopbackEnv(),
      );
      expect(response.status).toBe(404);
    }
    expect(runtimeSupport.webPushService.getPublicKey).not.toHaveBeenCalled();
  });

  test('retains personal Web Push availability when no hosted registry is configured', async () => {
    delete process.env[registryFileEnv];
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const app = new Hono();
    await configureRuntimeRoutes(runtimeContext(app, homeDir));

    const response = await app.request('/api/system/vapid-public-key');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({
      publicKey: 'fixture-vapid-public-key',
      registration: { status: 'pairing-required' },
    });
  });

  test('filters hosted bare SSE notification content, ids, and counts through request authority', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'station-runtime-routes-'));
    directories.push(homeDir);
    const registryPath = join(homeDir, 'tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [
          { id: 'alpha', authority: 'alpha.example.test' },
          { id: 'bravo', authority: 'bravo.example.test' },
        ],
      }),
    );
    process.env[registryFileEnv] = registryPath;

    runtimeSupport.notificationService.list.mockReturnValue([
      { id: 'alpha-id', metadata: { sessionId: 'alpha-session' } },
      { id: 'bravo-id', metadata: { sessionId: 'bravo-session' } },
    ]);
    const eventBus = new EventBus();
    const app = new Hono();
    await configureRuntimeRoutes(
      runtimeContext(app, homeDir, {
        eventBus,
        acpBridge: { getStatus: () => ({ connections: [] }) },
        orchestrationService: new Proxy(
          {
            bindMandatoryTaskContextVerifier: vi.fn(),
            // #5069: Project Pause registers its turn admission at composition.
            registerTurnAdmission: vi.fn(() => () => {}),
            bindConversationDeletion: vi.fn(),
            // Composition tells the service which channel runs others may read.
            bindChannelReaders: vi.fn(),
            canUserReadSession: (sessionId: string, authority: any) =>
              sessionId ===
              `${authority.tenantExecutionContext?.tenantId}-session`,
          },
          { get: (target, property) => Reflect.get(target, property) },
        ),
      }),
    );

    const response = await app.request(
      '/events',
      { headers: hostedHeaders('alpha') },
      loopbackEnv(),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    eventBus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, {
      id: 'alpha-id',
      metadata: { sessionId: 'alpha-session' },
      body: 'alpha-only',
    });
    eventBus.emit(SERVER_EVENTS.NOTIFICATION_UPDATED, { id: 'bravo-id' });
    eventBus.emit(SERVER_EVENTS.NOTIFICATION_CLEARED, { clearedCount: 2 });
    eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, { marker: 'liveness' });
    const payload = await readStreamUntil(response.body!, (text) =>
      text.includes('"marker":"liveness"'),
    );

    expect(payload).toContain('alpha-id');
    expect(payload).toContain('alpha-only');
    expect(payload).not.toContain('bravo-id');
    expect(payload).not.toContain('clearedCount');
  });
});

test('personal Walkthrough imports bind canonical request authority before creating and reading operations', async () => {
  delete process.env[registryFileEnv];
  const home = makeTempDir('station-walkthrough-composition-');
  const files = new ProjectFileTransactions(home);
  await files.createProject('alpha', { id: 'project-alpha', slug: 'alpha' });
  const previews = new FeaturePreviewRegistry(
    home,
    createLogger({ name: 'walkthrough-composition', level: 'error' }),
  );
  const operations = new ActionOperationService(
    new FileActionOperationStore(home),
  );
  const media = composeLocalMedia(home);
  const app = new Hono();
  bindOperatorPrincipal(app); // Only authentication is substituted; production principal and actor binding execute.
  await configureRuntimeRoutes(
    runtimeContext(app, home, {
      featurePreviews: previews,
      mediaTools: media.mediaTools,
      actionOperations: operations,
      walkthroughImportDependencies: {
        resolver: {
          resolveFfmpeg: async () => ({
            status: 'needs-consent',
            downloads: [],
          }),
        },
        transcriber: { transcribeFile: vi.fn() },
      },
      projectService: {
        getProject: (slug: string) =>
          slug === 'alpha' ? { id: 'project-alpha', slug } : undefined,
      },
      environmentSecurityService: {
        devicePairing: {
          environmentId: () => 'test-environment',
          legacyAccessRetired: () => false,
          onLegacyAccessRetired: () => () => {},
        },
        authorizeCredential: () => true,
        resolveGrantedScope: () => DEFAULT_GRANT_PAIRING_SCOPE,
        verifyOperatorCredential: () => true,
      },
    }),
  );
  await previews.setEnabled('walkthroughs', true);
  const id = randomUUID();
  const response = await app.request(
    '/api/projects/alpha/walkthroughs/import?filename=screen.mp4',
    {
      method: 'POST',
      headers: { 'x-walkthrough-request-id': id },
      body: 'video bytes',
    },
    loopbackEnv(),
  );
  expect(
    response.status,
    'runtime must bind Walkthrough operation authority',
  ).toBe(202);
  expect(await response.json()).toMatchObject({
    data: { operation: { scope: { accountId: LOCAL_OPERATOR_PRINCIPAL_ID } } },
  });
  await vi.waitFor(async () => {
    const status = await app.request(
      `/api/projects/alpha/walkthroughs/imports/${id}`,
      {},
      loopbackEnv(),
    );
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({
      data: {
        outcome: {
          status: 'unavailable',
          reason: 'needs-consent',
          downloads: [],
        },
      },
    });
  });
});
