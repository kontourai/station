/**
 * #2323 S5, through the PRODUCTION composition.
 *
 * The route-seam tests (`plugin-person-approval.routes.test.ts`) prove the
 * gates with a stand-in principal resolver and a hand-configured auth
 * boundary. They cannot see the three lines in `runtime-routes.ts` that make
 * those gates live in production:
 *
 * - `resolveCredentialDeviceKind` on the runtime security options, which is
 *   what binds `principal.deviceKind`. Without it every paired device reads
 *   as kind-unknown and a delegated Station is admitted as if it were a
 *   person;
 * - `resolvePrincipal` on the proposal routes, which decides operator-only
 *   reads;
 * - `viewerIsOperator` on the attention routes, which decides whether a
 *   viewer sees proposal items.
 *
 * So this drives the REAL `configureRuntimeRoutes` (real
 * `configureRuntimeHttp`, real pairing-scope table, real plugin and proposal
 * routes) with REAL paired-device credentials from a real
 * `EnvironmentSecurityService` on an isolated home, in the harness shape of
 * `runtime-routes-project-guest-admin.test.ts`. The attention projection is
 * the real `AttentionProjectionService` over the same proposal store, with
 * every other source empty; only its construction is local, because
 * `runtime-route-support.ts` builds the whole support runtime.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pairingScopePresetString } from '@kontourai/station-contracts';
import {
  PAIRING_SCOPE_CODING_EXEC,
  STATION_CONNECTION_REFUSED_CODE,
} from '@kontourai/station-contracts/environment-security';
import { resolveStationRoot } from '@kontourai/station-shared/runtime-path-resolver';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DEVICE_WITHOUT_HOST_SHELL } from '../../../__test-utils__/owner-standing.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { PluginLifecycleProposalService } from '../../../services/plugins/plugin-lifecycle-proposals.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import { configureRuntimeRoutes as configureRuntimeRoutesProduction } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

/**
 * Another Station is stopped at the gate, before these routes. Opened here to
 * show that they refuse it by themselves too.
 */
const stationGate = vi.hoisted(() => ({ open: false }));
vi.mock('../../../security/station-connection-calls.js', async (original) => {
  const actual =
    await original<
      typeof import('../../../security/station-connection-calls.js')
    >();
  return {
    ...actual,
    stationMayCall: (call: Parameters<typeof actual.stationMayCall>[0]) =>
      stationGate.open || actual.stationMayCall(call),
  };
});
/**
 * A person who is not the owner is stopped at the gate for other people,
 * before these routes. Opened here to show what the routes decide by
 * themselves.
 */
const personGate = vi.hoisted(() => ({ open: false }));
vi.mock(
  '../../bootstrap/account-bound-device-gate.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../bootstrap/account-bound-device-gate.js')
      >();
    return {
      ...actual,
      installPersonGate: (
        app: Parameters<typeof actual.installPersonGate>[0],
        deps: Parameters<typeof actual.installPersonGate>[1],
      ) =>
        actual.installPersonGate(app, {
          ...deps,
          personHeldToProjects: async (request) =>
            !personGate.open && (await deps.personHeldToProjects(request)),
        }),
    };
  },
);
afterEach(() => {
  stationGate.open = false;
  personGate.open = false;
});

/**
 * The Agent catalog's own install (`json-manifest-registry.ts`), which copies
 * a plugin tree into `plugins/`. Only the catalog and its network are stood
 * in for, and only while a test sets `install`; the route, its gates and the
 * composition are production's.
 */
const agentCatalog = vi.hoisted(() => ({
  install: undefined as
    | undefined
    | ((id: string) => Promise<{ success: boolean; message?: string }>),
}));
vi.mock('../../../providers/registries/registry.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../providers/registries/registry.js')
    >();
  return {
    ...actual,
    assertRegisteredAgentOwnership: (
      ...args: Parameters<typeof actual.assertRegisteredAgentOwnership>
    ) =>
      agentCatalog.install
        ? Promise.resolve()
        : actual.assertRegisteredAgentOwnership(...args),
    getAgentRegistryProvider: () =>
      agentCatalog.install
        ? {
            listAvailable: async () => [],
            listInstalled: async () => [],
            install: agentCatalog.install,
          }
        : actual.getAgentRegistryProvider(),
  };
});
vi.mock(
  '../../../services/plugins/plugin-install-transaction.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../services/plugins/plugin-install-transaction.js')
      >();
    return {
      ...actual,
      // Not a registry plugin, so the route takes the catalog's raw copy.
      resolvePluginRegistryInstall: (
        ...args: Parameters<typeof actual.resolvePluginRegistryInstall>
      ) =>
        agentCatalog.install
          ? Promise.resolve(null)
          : actual.resolvePluginRegistryInstall(...args),
    };
  },
);

vi.mock('../runtime-route-support.js', async () => {
  const { AttentionProjectionService } = await import(
    '../../../services/projects/attention-projection.js'
  );
  const { PluginLifecycleProposalService } = await import(
    '../../../services/plugins/plugin-lifecycle-proposals.js'
  );
  const runtimeSupportStub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: (context: {
      configLoader: { getProjectHomeDir(): string };
    }) => ({
      schedulerService: runtimeSupportStub,
      notificationService: runtimeSupportStub,
      // The REAL projection, reading proposals from the same home the
      // composition's routes write, as `runtime-route-support.ts` builds it.
      // Every other source is empty, so what reaches the inbox is decided by
      // the `isOperator` flag the mounted route hands it.
      attentionProjection: new AttentionProjectionService(
        { list: async () => [] },
        {
          listSessionReadModel: async () => [],
          readSessionFlowRun: async () => undefined,
          readSession: async () => undefined,
        } as never,
        { getRunConsole: async () => undefined } as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        null,
        undefined,
        new PluginLifecycleProposalService(
          context.configLoader.getProjectHomeDir(),
        ),
      ),
      webPushService: runtimeSupportStub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => runtimeSupportStub,
  };
});

function deepCallable(): unknown {
  return new Proxy(() => undefined, {
    get: (_target, property) =>
      property === 'then' ? undefined : deepCallable(),
    apply: () => deepCallable(),
  });
}

function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      return deepCallable();
    },
  }) as T;
}

const ORIGIN = 'https://station.example.test';
/** Stands for Station's own agent caller in `request` below. */
const INTERNAL_CALLER = '<station-internal-caller>';
const operatorApproval = { kind: 'presented-credential' } as const;

function ownedTempRoot(prefix: string): string {
  const ambientRoot = resolveStationRoot();
  const base = resolve(tmpdir());
  const insideSharedRoot =
    ambientRoot === base ||
    base.startsWith(
      ambientRoot.endsWith(sep) ? ambientRoot : ambientRoot + sep,
    );
  return mkdtempSync(
    join(insideSharedRoot ? dirname(ambientRoot) : base, prefix),
  );
}

describe('#2323 S5 plugin proposal gates over the production composition', () => {
  const directories: string[] = [];
  const stores: EventStore[] = [];
  const ambientHome = process.env.STATION_HOME;
  const ambientRoot = process.env.STATION_ROOT;
  const ambientOrigins = process.env.ALLOWED_ORIGINS;
  beforeEach(() => {
    const owned = ownedTempRoot('station-s5-wiring-');
    directories.push(owned);
    mkdirSync(join(owned, 'home'));
    mkdirSync(join(owned, 'root'));
    mkdirSync(join(owned, 'data'));
    process.env.STATION_HOME = join(owned, 'home');
    process.env.STATION_ROOT = join(owned, 'root');
    process.env.ALLOWED_ORIGINS = ORIGIN;
  });
  afterEach(() => {
    if (ambientHome === undefined) delete process.env.STATION_HOME;
    else process.env.STATION_HOME = ambientHome;
    if (ambientRoot === undefined) delete process.env.STATION_ROOT;
    else process.env.STATION_ROOT = ambientRoot;
    if (ambientOrigins === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = ambientOrigins;
    vi.restoreAllMocks();
    agentCatalog.install = undefined;
    for (const store of stores.splice(0)) store.close();
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true });
  });

  async function setup() {
    const owned = directories[directories.length - 1]!;
    const homeDir = join(owned, 'data');
    mkdirSync(join(homeDir, 'security'), { mode: 0o700, recursive: true });
    mkdirSync(join(homeDir, 'plugins'), { recursive: true });
    const security = new EnvironmentSecurityService({ homeDir });
    const { credential: operatorCredential } = await security.initialize();
    const storage = new FileStorageAdapter(homeDir);
    const manifests = new ProjectManifestStore(homeDir, storage);
    const projectService = new ProjectService(storage, manifests);
    const eventStore = new EventStore(join(homeDir, 'events.sqlite'));
    stores.push(eventStore);

    const app = new Hono();
    const context = deepStub({
      projectMembership: undefined,
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      storageAdapter: storage,
      projectService,
      app,
      port: 4321,
      host: '127.0.0.1',
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: async () => ({}),
        mutateAppConfig: async () => ({}),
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
      orchestrationEventStore: new Proxy(
        {
          // #2323 S4: a real installation journal on this home, so the
          // source status route reads real (empty) selections.
          createPackageMcpAdmissionJournal: () =>
            eventStore.createPackageMcpAdmissionJournal(),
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
      environmentSecurityService: security,
      taskGraphService: routeTaskGraphStub(),
    });
    const result = configureRuntimeRoutesProduction(
      context as unknown as Parameters<
        typeof configureRuntimeRoutesProduction
      >[0],
    );
    await result.kitLifecycleReady;

    /**
     * A real paired device of the given kind and scope. With `personLogin`
     * the operator binds it to that Tailscale person; without one it is the
     * operator's own device (authority model v2, RD-2).
     */
    const pair = (
      name: string,
      kind: 'device' | 'delegation',
      scope: string,
      personLogin?: string,
    ) => {
      const pairing = security.devicePairing;
      const offer = pairing.createOffer({
        endpoint: ORIGIN,
        scope,
        kind,
      });
      const base = {
        requesterPosition: 'off-box' as const,
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: name,
      };
      const pending = personLogin
        ? pairing.requestPairing({
            ...base,
            source: 'tailnet',
            requester: { provider: 'tailscale-serve', login: personLogin },
          })
        : pairing.requestPairing(base);
      pairing.confirmRequest(
        pending.requestId,
        { ...operatorApproval },
        personLogin
          ? {
              principalId: 'human:local:operator',
              kind: 'verified-ingress' as const,
            }
          : undefined,
        { matchNumber: pending.matchNumber, mayDeny: true },
      );
      return pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }).credential;
    };
    const request = (
      credential: string,
      path: string,
      init: RequestInit = {},
    ) =>
      credential === INTERNAL_CALLER
        ? // Station's own agent caller: the per-boot internal token, the
          // `local` marker, a direct loopback socket and no credential,
          // exactly what station-control sends.
          app.request(
            `http://127.0.0.1:4321${path}`,
            {
              ...init,
              headers: {
                ...(init.headers ?? {}),
                [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
                [INTERNAL_PROXY_CALLER_HEADER]: 'local',
              },
            },
            { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
          )
        : app.request(`${ORIGIN}${path}`, {
            ...init,
            headers: {
              ...(init.headers ?? {}),
              Authorization: `Bearer ${credential}`,
            },
          });
    return {
      app,
      homeDir,
      operatorCredential,
      pair,
      request,
      proposals: new PluginLifecycleProposalService(homeDir),
    };
  }

  /**
   * INVERTED (authority model v2, E-1/E-3): a person's paired device used to
   * pass this gate and reach install and remove. Station plugins are now the
   * operator's, so it is refused too, with its own code, before any lookup.
   */
  /**
   * RD-1 with RD-2 (owner decision 2026-12-21): a device the operator paired
   * without a host shell resolves to the operator, narrowed by its scope. It
   * manages no plugin, and no operator-only route that used to refuse its
   * `human:device:<id>` principal admits it now. The operator's own device
   * with owner standing, and the operator credential, are unchanged.
   */
  test('the operator’s narrower-paired device manages no plugin and reaches no operator-only route', async () => {
    const { pair, request, homeDir, operatorCredential } = await setup();
    mkdirSync(join(homeDir, 'plugins', 'installed-plugin'));
    const narrow = pair('Kitchen tablet', 'device', DEVICE_WITHOUT_HOST_SHELL);
    const owner = pair(
      'Operator laptop',
      'device',
      pairingScopePresetString('standard'),
    );
    const json = (method: string, body: unknown = {}) => ({
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const routes: [string, RequestInit][] = [
      [
        '/api/plugins/install',
        json('POST', {
          source: '/nonexistent/plugin',
          consent: {
            permissions: [],
            contentDigest: `sha256:${'a'.repeat(64)}`,
          },
        }),
      ],
      ['/api/plugins/installed-plugin', { method: 'DELETE' }],
      ['/api/plugins/installed-plugin/update', json('POST')],
      ['/api/plugins/installed-plugin/settings', json('PUT')],
      ['/api/plugins/installed-plugin/overrides', json('PUT')],
      ['/api/plugins/installed-plugin/grant', json('POST')],
      ['/api/plugins/safe-mode', json('PUT')],
      ['/api/plugins/reload', json('POST')],
      ['/api/plugins/installed-plugin/releases', json('POST')],
      // Guarded by the operator principal alone before this rule.
      ['/api/plugins/check-updates', { method: 'GET' }],
      ['/api/registry/plugins', { method: 'GET' }],
      ['/api/projects/missing/plugin-publish', json('POST')],
      ['/api/registry/sources', { method: 'GET' }],
      // Commit and push use this computer's git credentials.
      ['/api/coding/git/commit', json('POST')],
      ['/api/coding/git/push', json('POST')],
    ];
    for (const [path, init] of routes) {
      const refused = await request(narrow, path, init);
      expect({ path, status: refused.status }).toEqual({ path, status: 403 });
      for (const credential of [owner, operatorCredential]) {
        const admitted = await request(credential, path, init);
        const body = await admitted.text();
        expect({ path, refused: admitted.status === 403 }, body).toEqual({
          path,
          refused: false,
        });
      }
    }
  });

  test('the operator’s narrower-paired device says no device is the operator’s, gives none owner standing, and is shown no plugin proposals or sources', async () => {
    const { pair, request, operatorCredential } = await setup();
    const narrow = pair('Kitchen tablet', 'device', DEVICE_WITHOUT_HOST_SHELL);
    const owner = pair(
      'Operator laptop',
      'device',
      pairingScopePresetString('standard'),
    );
    const json = (method: string, body: unknown = {}) => ({
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    // "This is my device": the operator's own answer.
    for (const [credential, refused] of [
      [narrow, true],
      [owner, false],
      [operatorCredential, false],
    ] as const) {
      const answered = await request(
        credential,
        '/api/pairing/devices/any-device/owner',
        json('POST', { decision: 'mine' }),
      );
      expect({
        credential: credential === narrow ? 'narrow' : 'other',
        refused: answered.status === 401 || answered.status === 403,
      }).toEqual({
        credential: credential === narrow ? 'narrow' : 'other',
        refused,
      });
    }
    // Plugin proposals and sources lead to plugin management, which a
    // narrowed device has lost: it is shown none, the others are.
    for (const path of ['/api/plugin-proposals', '/api/plugin-sources']) {
      const hidden = await request(narrow, path);
      expect({ path, status: hidden.status }).toEqual({ path, status: 404 });
      for (const credential of [owner, operatorCredential]) {
        const shown = await request(credential, path);
        expect({ path, status: shown.status }).toEqual({ path, status: 200 });
      }
    }
  });

  test('a real delegation device and a person’s paired device are both refused on install and remove', async () => {
    const { pair, request, homeDir } = await setup();
    mkdirSync(join(homeDir, 'plugins', 'installed-plugin'));
    const delegation = pair(
      'Peer: box-b',
      'delegation',
      pairingScopePresetString('delegation'),
    );
    // RD-2 (inverted fixture): a device approved without a person binding is
    // the operator's, so another person's phone is bound to that person.
    const person = pair(
      'Phone',
      'device',
      DEVICE_WITHOUT_HOST_SHELL,
      'person@example.test',
    );
    const install = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: '/nonexistent/plugin',
        consent: { permissions: [], contentDigest: `sha256:${'a'.repeat(64)}` },
      }),
    };

    for (const [path, init] of [
      ['/api/plugins/install', install],
      ['/api/plugins/installed-plugin', { method: 'DELETE' }],
    ] as const) {
      const stoppedAtGate = await request(delegation, path, init);
      const gateBody = await readJson<{ code?: string }>(stoppedAtGate);
      expect({
        path,
        status: stoppedAtGate.status,
        code: gateBody.code,
      }).toEqual({ path, status: 403, code: STATION_CONNECTION_REFUSED_CODE });
      stationGate.open = true;
      const refused = await request(delegation, path, init);
      stationGate.open = false;
      const refusedBody = await readJson<{ code?: string }>(refused);
      expect({ path, status: refused.status, code: refusedBody.code }).toEqual({
        path,
        status: 403,
        code: 'person-approval-required',
      });
      // Another person's device is not the owner: the gate for other people
      // refuses it before the route.
      const personAtGate = await request(person, path, init);
      const personGateBody = await readJson<{ code?: string }>(personAtGate);
      expect({
        path,
        status: personAtGate.status,
        code: personGateBody.code,
      }).toEqual({ path, status: 403, code: 'station_owner_only' });
      // Behind that gate, the route refuses it by itself, before the command
      // gate or any lookup, on install and remove alike.
      personGate.open = true;
      const personRefused = await request(person, path, init);
      personGate.open = false;
      const personBody = await readJson<{ code?: string }>(personRefused);
      expect({
        path,
        status: personRefused.status,
        code: personBody.code,
      }).toEqual({ path, status: 403, code: 'plugin-operator-required' });
    }
    expect(existsSync(join(homeDir, 'plugins', 'installed-plugin'))).toBe(true);
  });

  /**
   * Authority model E-1: the Agent catalog's install copies a plugin tree
   * into `plugins/`, so it is installing a plugin. In production nobody but the operator reaches the copy:
   * Station's own callers are refused at the auth boundary (the route is not
   * a Station Control route), every other device by the composition's
   * `authorizeOperator`. The route's own plugin-operator check (pinned in
   * `plugin-operator-lifecycle.routes.test.ts`) holds where neither layer is.
   */
  test('the Agent catalog install, which copies a plugin tree, is the operator’s alone', async () => {
    const { pair, request, homeDir, operatorCredential } = await setup();
    const copied = join(homeDir, 'plugins', 'raw-agent');
    const install = vi.fn(async () => {
      mkdirSync(join(copied, 'dist'), { recursive: true });
      writeFileSync(
        join(copied, 'plugin.json'),
        JSON.stringify({ name: 'raw-agent', version: '1.0.0' }),
      );
      writeFileSync(join(copied, 'dist', 'bundle.js'), 'void "raw-agent";');
      return { success: true };
    });
    agentCatalog.install = install;
    const delegation = pair(
      'Peer: box-b',
      'delegation',
      pairingScopePresetString('delegation'),
    );
    const member = pair(
      'Admin phone',
      'device',
      `${DEVICE_WITHOUT_HOST_SHELL} ${PAIRING_SCOPE_CODING_EXEC}`,
    );
    const post = (headers: Record<string, string> = {}) => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ id: 'raw-agent' }),
    });

    const outcomes = [];
    for (const [caller, credential, init] of [
      ['internal token', INTERNAL_CALLER, post()],
      [
        'agent tool',
        INTERNAL_CALLER,
        post({
          [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
        }),
      ],
      ['delegation', delegation, post()],
      ['delegation behind the gate', delegation, post()],
      ['member with coding:exec', member, post()],
    ] as const) {
      stationGate.open = caller === 'delegation behind the gate';
      const response = await request(
        credential,
        '/api/registry/agents/install',
        init,
      );
      const body = await readJson<{ code?: string; error?: string }>(response);
      outcomes.push({
        caller,
        status: response.status,
        refusal: body.code ?? body.error,
      });
    }
    const notStationControl = 'station_control_route_unmapped';
    const notOperator = 'Only the Station operator can install sources.';
    expect(outcomes).toEqual([
      { caller: 'internal token', status: 403, refusal: notStationControl },
      { caller: 'agent tool', status: 403, refusal: notStationControl },
      {
        caller: 'delegation',
        status: 403,
        refusal: STATION_CONNECTION_REFUSED_CODE,
      },
      {
        caller: 'delegation behind the gate',
        status: 403,
        refusal: notOperator,
      },
      { caller: 'member with coding:exec', status: 403, refusal: notOperator },
    ]);
    expect(install).not.toHaveBeenCalled();
    expect(existsSync(copied)).toBe(false);

    // The control: the operator's install does copy the tree. Its bundle
    // still is not served, because the bundle route needs a current
    // installation record, which this raw copy never writes.
    const installed = await request(
      operatorCredential,
      '/api/registry/agents/install',
      post(),
    );
    expect(installed.status, await installed.text()).toBe(200);
    expect(install).toHaveBeenCalledOnce();
    expect(existsSync(join(copied, 'dist', 'bundle.js'))).toBe(true);
    const bundle = await request(
      operatorCredential,
      '/api/plugins/raw-agent/bundle.js',
    );
    expect(bundle.status).toBe(404);
  });

  test('proposal reads and proposal attention are the operator’s: a paired person, a delegated Station and Station’s own agents get 404 and no item', async () => {
    const { pair, request, operatorCredential, proposals } = await setup();
    const { proposal } = await proposals.propose({
      kind: 'install',
      source: 'https://github.com/org/pulse',
      rationale: 'Adds the pulse pane.',
      author: { principal: 'agent' },
    });
    // RD-2 (inverted fixture): a device approved without a person binding is
    // the operator's, so another person's phone is bound to that person.
    const person = pair(
      'Phone',
      'device',
      DEVICE_WITHOUT_HOST_SHELL,
      'person@example.test',
    );
    const delegation = pair(
      'Peer: box-b',
      'delegation',
      pairingScopePresetString('delegation'),
    );
    // Station's own agent caller resolves as the operator (home possession),
    // and still reads nothing (#2323 S5 delta review). Since #2377 slice A the
    // station-control authority guard refuses it first: no station-control
    // tool reads proposals or the attention inbox, so those routes are not in
    // the table and the internal token gets `station_control_route_unmapped`.
    const nonOperators = [
      ['person', person],
      ['delegation', delegation],
    ] as const;
    for (const path of [
      '/api/plugin-proposals',
      `/api/plugin-proposals/${proposal.id}`,
      '/api/attention',
    ]) {
      const refused = await request(INTERNAL_CALLER, path);
      expect({ path, status: refused.status }).toEqual({ path, status: 403 });
      expect(await readJson(refused)).toMatchObject({
        code: 'station_control_route_unmapped',
      });
    }

    // Another Station reaches none of them.
    for (const path of [
      '/api/plugin-proposals',
      `/api/plugin-proposals/${proposal.id}`,
      '/api/attention',
    ]) {
      const stoppedAtGate = await request(delegation, path);
      expect({ path, status: stoppedAtGate.status }).toEqual({
        path,
        status: 403,
      });
      expect(await readJson(stoppedAtGate)).toMatchObject({
        code: STATION_CONNECTION_REFUSED_CODE,
      });
    }

    // Another person's device reaches none of them either: they are the
    // owner's addresses.
    for (const path of [
      '/api/plugin-proposals',
      `/api/plugin-proposals/${proposal.id}`,
      '/api/attention',
    ]) {
      const stoppedAtGate = await request(person, path);
      expect({ path, status: stoppedAtGate.status }).toEqual({
        path,
        status: 403,
      });
      expect(await readJson(stoppedAtGate)).toMatchObject({
        code: 'station_owner_only',
      });
    }

    // Behind both gates, each route hides them by itself.
    stationGate.open = true;
    personGate.open = true;
    for (const [caller, credential] of nonOperators) {
      for (const path of [
        '/api/plugin-proposals',
        `/api/plugin-proposals/${proposal.id}`,
      ]) {
        const hidden = await request(credential, path);
        expect({ caller, path, status: hidden.status }).toEqual({
          caller,
          path,
          status: 404,
        });
      }
    }
    const listed = await request(operatorCredential, '/api/plugin-proposals');
    expect(listed.status).toBe(200);
    expect(
      (
        await readJson<{ proposals: Array<{ id: string }> }>(listed)
      ).proposals.map((entry) => entry.id),
    ).toEqual([proposal.id]);
    const read = await request(
      operatorCredential,
      `/api/plugin-proposals/${proposal.id}`,
    );
    expect(read.status).toBe(200);

    const inbox = async (credential: string) => {
      const response = await request(credential, '/api/attention');
      expect(response.status).toBe(200);
      return (
        await readJson<{
          data: { items: Array<{ kind: string; id: string }> };
        }>(response)
      ).data.items.filter((item) => item.kind === 'plugin-lifecycle-proposal');
    };
    for (const [caller, credential] of nonOperators) {
      expect({ caller, items: await inbox(credential) }).toEqual({
        caller,
        items: [],
      });
    }
    expect(await inbox(operatorCredential)).toEqual([
      expect.objectContaining({
        id: `plugin-lifecycle-proposal:${proposal.id}`,
      }),
    ]);
  });
  test('#2323 S4: plugin source status is mounted and scoped: a paired person and Station’s internal caller get 404, the operator gets the list', async () => {
    const { pair, request, operatorCredential, app } = await setup();
    // RD-2 (inverted fixture): a device approved without a person binding is
    // the operator's, so another person's phone is bound to that person.
    const person = pair(
      'Phone',
      'device',
      DEVICE_WITHOUT_HOST_SHELL,
      'person@example.test',
    );
    // Another person's device is not the owner: the gate for other people
    // refuses it before the handler.
    const atGate = await request(person, '/api/plugin-sources');
    expect(atGate.status).toBe(403);
    expect(await readJson(atGate)).toMatchObject({
      code: 'station_owner_only',
    });
    personGate.open = true;
    const hidden = await request(person, '/api/plugin-sources');
    personGate.open = false;
    // 404 from the handler, not a pairing-scope refusal: an unmapped family
    // would answer 403 before the handler ran.
    expect(hidden.status).toBe(404);

    // Station's own agent caller, as station-control sends it: the per-boot
    // internal token from a direct loopback socket, no credential. The real
    // auth boundary binds it as `internal`; since #2377 slice A the
    // station-control authority guard refuses it before the handler (no tool
    // reads plugin sources).
    const internal = await app.request(
      `${ORIGIN}/api/plugin-sources`,
      {
        headers: {
          [INTERNAL_PROXY_CALLER_HEADER]: 'local',
          [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        },
      },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
    );
    expect(internal.status).toBe(403);
    expect(await readJson(internal)).toMatchObject({
      code: 'station_control_route_unmapped',
    });

    const operator = await request(operatorCredential, '/api/plugin-sources');
    expect(operator.status).toBe(200);
    expect(await readJson<{ sources: unknown[] }>(operator)).toEqual({
      sources: [],
    });
  });
});
