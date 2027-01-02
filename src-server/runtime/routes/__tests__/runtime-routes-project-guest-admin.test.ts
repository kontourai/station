/**
 * #488 backend slice through the PRODUCTION composition.
 *
 * Drives the REAL `configureRuntimeRoutes` (real `configureRuntimeHttp`
 * pairing-scope enforcement, the REAL extracted account-bound device gate,
 * the REAL pairing host routes including the operator rescope endpoint, the
 * REAL membership + project routes) over real credentials: a real
 * `EnvironmentSecurityService` device registry on an isolated home, real
 * operator credential, real account-bound device pairing, and real account
 * sessions through the same provider-module loader production uses (the
 * only fixture is the provider module itself, exactly as
 * `authority-observation.routes.test.ts` establishes).
 *
 * Proves, per account-bound guest admin device with a successful
 * prerequisite Project read:
 *
 * - Project read 200, then `GET .../access` 200 and the four exact admin
 *   POST leaves 200 (`invitations`, `invitations/:id/revoke`, `members`,
 *   `transfer` as owner) — the allowlist, the pairing scopes
 *   (`orchestration:read` / `orchestration:operate`), and the membership
 *   predicates composing, with `enable-sharing` still operator-only;
 * - the guest grant is exactly `read+operate` rescoped via the existing
 *   operator HTTP endpoint — never `standard` (no `terminal:operate`) and
 *   never `access:manage`: read-only shows GET-yes/POST-no, terminal /
 *   pairing-management / inference-adjacent / private / nested-admin
 *   surfaces stay denied, and generic Project mutation stays banned;
 * - viewer/contributor are denied administration despite holding
 *   `orchestration:operate`; downgrade and revocation take effect on the
 *   very next request; owner transfer stays owner-only; stale revisions
 *   and wrong-Project scopes conflict;
 * - credential revocation (device), account revocation (logout), and
 *   member revocation each fail closed independently.
 *
 * No paid models, no mail: invitations are single-use links (`email:
 * null`), acceptance travels the real `accept-invitation` route.
 */

import crypto from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { S3Client } from '@aws-sdk/client-s3';
import { PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH } from '@kontourai/station-contracts';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { UNKNOWN_CLIENT_ORIGIN } from '@kontourai/station-contracts/client-origin';
import {
  type DevicePairingAccessRequestResponse,
  STATION_CALLER_HEADER,
} from '@kontourai/station-contracts/environment-security';
import { SSE_PLANNED_RECONNECT_EVENT } from '@kontourai/station-contracts/http';
import type { AccountSharingSettingView } from '@kontourai/station-contracts/local-accounts';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import type { ProjectMembershipScope } from '@kontourai/station-contracts/project-membership';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { resolveStationRoot } from '@kontourai/station-shared/runtime-path-resolver';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  accountConflict,
  otherPersonsDevice,
} from '../../../../tests/helpers/account-replies.js';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { SoftwareAuthenticator } from '../../../__test-utils__/software-authenticator.js';
import { readStreamUntil } from '../../../__test-utils__/sse-helpers.js';
import { removeTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { EXTERNAL_SURFACE_CAPABILITY_TABLE } from '../../../security/pairing-route-scopes.js';
import { resolveStationBrowserOrigins } from '../../../security/station-browser-origins.js';
import { LaunchabilityRevision } from '../../../services/connections/launchability-revision.js';
import { ConsentChannelService } from '../../../services/consent/consent-channel.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { createApplicationSessionRuntime } from '../../../services/identity/application-session-runtime.js';
import { loadDeploymentAuthentication } from '../../../services/identity/deployment-authentication-loader.js';
import { deploymentAccountPrincipal } from '../../../services/identity/deployment-authentication-service.js';
import { loadLocalAccounts } from '../../../services/identity/local-account-runtime.js';
import { OperatorPasskeyEnrollmentService } from '../../../services/identity/operator-passkey-enrollment.js';
import { LazyOperatorPasskeyRegistry } from '../../../services/identity/operator-passkey-registry.js';
import { OperatorSessionService } from '../../../services/identity/operator-sessions.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import {
  capturePluginRuntimeArtifact,
  pluginInstallationGeneration,
} from '../../../services/plugins/plugin-runtime-artifact.js';
import { PluginVisibilityService } from '../../../services/plugins/plugin-visibility-service.js';
import { PROJECT_ACCESS_RECHECK } from '../../../services/projects/project-access-recheck.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { createProjectMembershipRuntime } from '../../../services/projects/project-membership-runtime.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { DevicePairingError } from '../../../services/ssh/device-pairing-service.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_INGRESS_IDENTITY_HEADER,
} from '../../../utils/internal-api-token.js';
import { STATION_OWNER_ONLY_SIGNED_IN } from '../../bootstrap/account-bound-device-gate.js';
import { PLANNED_STREAM_LIFETIME_MS } from '../../bootstrap/planned-stream-end.js';
import { createConsentApp } from '../../consent/consent-listener.js';
import {
  configureRuntimeRoutes as configureRuntimeRoutesProduction,
  isProjectMemberDraftLease,
  isProjectMemberPluginScaffold,
} from '../runtime-routes.js';

/** The `privateMemory` setting (it replaced the private-memory preview). */
let privateMemorySetting = false;

vi.mock('../runtime-route-support.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../runtime-route-support.js')>();
  const runtimeSupportStub = new Proxy({}, { get: () => () => undefined });
  return {
    ...actual,
    configureRuntimeSupportServices: () => ({
      schedulerService: runtimeSupportStub,
      notificationService: runtimeSupportStub,
      attentionProjection: runtimeSupportStub,
      webPushService: runtimeSupportStub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => runtimeSupportStub,
  };
});

// The gate for other people closes most addresses before their route. Held
// open here, the routes show what they refuse by themselves.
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
const STATION_ID = 'guest-admin-fixture';
const PROVIDER_ISSUER = `urn:station:${STATION_ID}`;
const GUEST_SUBJECT = 'guest-person';
const PEER_SUBJECT = 'peer-person';
const GUEST_GRANT = 'orchestration:read orchestration:operate';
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

function writeProviderModule(homeDirectory: string): string {
  const modulePath = join(homeDirectory, 'fixture-provider.mjs');
  writeFileSync(
    modulePath,
    `
import { existsSync } from 'node:fs';
const revoked = new Set();
/** Whether this account's sign-in service gives no answer at all just now. */
function silent(subject) {
  return existsSync(${JSON.stringify(join(homeDirectory, 'silent-'))} + subject);
}
function subjectOf(request) {
  const cookie = request.headers.get('cookie') ?? '';
  const match = cookie.match(/fixture_account=(owner|guest|peer)/);
  return match ? match[1] + '-person' : null;
}
export async function createStationAuthenticationProvider(host) {
  return {
    version: 'station.authentication/v1',
    issuer: 'urn:station:' + host.stationId,
    displayName: 'Disposable two-account test provider',
    sessionCookies: ['fixture_account'],
    endpoints: [
      {path:'/login',methods:['POST'],operation:'begin-login'},
      {path:'/logout',methods:['POST'],operation:'logout'}
    ],
    async authenticate(request) {
      const cookie = request.headers.get('cookie') ?? '';
      if (cookie.includes('fixture_account=outage')) throw new Error('PRIVATE_PROVIDER_FAILURE');
      const subject = subjectOf(request);
      if (silent(subject)) throw new Error('PRIVATE_PROVIDER_FAILURE');
      if (!subject || revoked.has(subject)) return {kind:'invalid',reason:'revoked'};
      return {kind:'authenticated',session:{
        subject,displayName:subject,sessionId:'session-' + subject,
        authenticatedAt:new Date(Date.now()-1000).toISOString(),
        expiresAt:new Date(Date.now()+60000).toISOString(),contacts:[]
      }};
    },
    sessionReferences: {
      async verify(sessionId) {
        const subject = sessionId.slice('session-'.length);
        if (!sessionId.startsWith('session-') || revoked.has(subject))
          return {kind:'invalid',reason:'revoked'};
        return {kind:'authenticated',session:{
          subject,displayName:subject,sessionId,
          authenticatedAt:new Date(Date.now()-1000).toISOString(),
          expiresAt:new Date(Date.now()+60000).toISOString(),contacts:[]
        }};
      },
      async revoke(sessionId) { revoked.add(sessionId.slice('session-'.length)); }
    },
    async handle(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/logout')) {
        const subject = subjectOf(request);
        if (subject) revoked.add(subject);
      }
      return Response.json({accepted:true});
    }
  };
}
`,
  );
  return modulePath;
}

/**
 * Read a guarded body to completion WITHOUT treating a read failure as
 * success: the caller must assert the returned error IS the canonical
 * delivery denial AND that zero bytes arrived. A revocation landing after
 * the 200 Response was returned cannot change its status, so the stream
 * error is the expected denial signal — never a 500, never a swallowed
 * failure.
 */
async function drainGuardedBody(response: Response) {
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let error: unknown = null;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (next.value) chunks.push(next.value);
    }
  } catch (caught) {
    error = caught;
  } finally {
    reader.releaseLock();
  }
  return {
    bytes: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))),
    error,
  };
}

/**
 * Read a Project Room `/room/events` stream until a `changed` frame reports at
 * least `lastSeq`: the commit notification the Room store raises when a message
 * lands. No timer of its own; the scaled test timeout bounds a publication that
 * never happens.
 */
async function readRoomChangedAtLeast(response: Response, lastSeq: number) {
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) throw new Error(`Room stream ended: ${buffered}`);
      buffered += decoder.decode(next.value, { stream: true });
      const frames = buffered.split('\n\n');
      buffered = frames.pop()!;
      for (const frame of frames) {
        const event = /^event: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (event === 'revoked') throw new Error(`Room stream ${frame}`);
        if (
          event === 'changed' &&
          (JSON.parse(data!) as { lastSeq: number }).lastSeq >= lastSeq
        )
          return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function expectDeliveryDenied(drained: { bytes: Buffer; error: unknown }) {
  expect(String(drained.error)).toContain(
    'Project authorization ended before response delivery.',
  );
  expect(drained.bytes.length).toBe(0);
}

describe('project guest administration over the production composition', () => {
  const directories: string[] = [];
  const ambientHome = process.env.STATION_HOME;
  const ambientRoot = process.env.STATION_ROOT;
  const ambientOrigins = process.env.ALLOWED_ORIGINS;
  beforeEach(() => {
    const owned = ownedTempRoot('station-guest-admin-');
    directories.push(owned);
    mkdirSync(join(owned, 'home'));
    mkdirSync(join(owned, 'root'));
    mkdirSync(join(owned, 'data'));
    process.env.STATION_HOME = join(owned, 'home');
    process.env.STATION_ROOT = join(owned, 'root');
    process.env.ALLOWED_ORIGINS = `${ORIGIN},http://localhost:4322`;
    vi.stubEnv('STATION_UI_PORT', '4322');
  });
  const roomClosers: (() => Promise<void>)[] = [];
  const agentClosers: (() => Promise<void>)[] = [];
  const fixtureClosers: (() => void | Promise<void>)[] = [];
  afterEach(async () => {
    personGate.open = false;
    for (const close of roomClosers.splice(0)) await close();
    for (const close of agentClosers.splice(0)) await close();
    for (const close of fixtureClosers.splice(0).reverse()) await close();
    if (ambientHome === undefined) delete process.env.STATION_HOME;
    else process.env.STATION_HOME = ambientHome;
    if (ambientRoot === undefined) delete process.env.STATION_ROOT;
    else process.env.STATION_ROOT = ambientRoot;
    if (ambientOrigins === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = ambientOrigins;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    removeTempDirs(directories.splice(0));
  });

  /** Makes a stream give up asking quickly; the schedule has its own tests. */
  function giveUpSoon() {
    const schedule = PROJECT_ACCESS_RECHECK as unknown as {
      delaysMs: number[];
    };
    const { delaysMs } = schedule;
    schedule.delaysMs = [20, 20];
    fixtureClosers.push(() => {
      schedule.delaysMs = delaysMs;
    });
  }

  async function setup(
    withAgent = false,
    useLocalAccounts = false,
    withPasskey = false,
  ) {
    const owned = directories[directories.length - 1];
    const homeDir = join(owned, 'data');
    mkdirSync(join(homeDir, 'security'), { mode: 0o700, recursive: true });
    // A Station home's config folder is private: saving app config chmods it
    // to 0700. Account sharing refuses a folder others can read.
    mkdirSync(join(homeDir, 'config'), { mode: 0o700, recursive: true });
    const security = new EnvironmentSecurityService({ homeDir });
    const { credential: operatorCredential } = await security.initialize();
    const consentOrigin = 'https://station.example.test:8443';
    const registry = withPasskey
      ? new LazyOperatorPasskeyRegistry(homeDir)
      : undefined;
    if (registry)
      roomClosers.push(async () => {
        registry.close();
      });
    const operatorSessions = registry
      ? new OperatorSessionService({
          registry,
          origin: consentOrigin,
          identifyDevice: (credential) => security.identifyDevice(credential),
          epoch: () =>
            security.pseudonymizePairingAuditSource(
              'operator-session-epoch.v1',
            ),
        })
      : undefined;
    const operatorPasskeys = registry
      ? new OperatorPasskeyEnrollmentService({
          registry,
          origin: consentOrigin,
        })
      : undefined;
    const consentChannel = new ConsentChannelService(
      withPasskey ? { trustedOrigin: consentOrigin } : {},
    );
    consentChannel.markListening(withPasskey ? 4324 : 4444);
    const modulePath = writeProviderModule(homeDir);
    const authentication = await loadDeploymentAuthentication(
      { modulePath, publicOrigin: ORIGIN },
      { stationId: STATION_ID, homeDirectory: homeDir },
    );
    if (!authentication) throw new Error('fixture provider failed to load');

    const storage = new FileStorageAdapter(homeDir);
    const knowledgeStoreProvider = new KnowledgeStoreProvider(storage);
    const manifests = new ProjectManifestStore(homeDir, storage);
    const projectService = new ProjectService(storage, manifests);
    // Under the Station's own id, as in production: a member and the owner
    // then share one room and one list of shared Tasks.
    const membership = createProjectMembershipRuntime(
      homeDir,
      security.devicePairing.environmentId(),
      storage,
    );
    fixtureClosers.push(() => membership.close());
    const localAccounts = await loadLocalAccounts(
      { publicOrigin: useLocalAccounts ? ORIGIN : 'http://localhost:4321' },
      { stationId: STATION_ID, homeDirectory: homeDir },
      membership.service,
      resolveStationBrowserOrigins({ port: 4321, host: '127.0.0.1' }),
    );
    fixtureClosers.push(() => localAccounts.service.close());
    const applicationSessions = createApplicationSessionRuntime(
      homeDir,
      STATION_ID,
      localAccounts,
      (value: string) => security.devicePairing.identifyDevice(value),
    );
    fixtureClosers.push(() => applicationSessions?.close());

    fixtureClosers.push(() => applicationSessions?.close());

    let appConfig: Record<string, unknown> = {};
    privateMemorySetting = false;
    const app = new Hono();
    // A real bus, so /events relays through the production gates.
    const eventBus = new EventBus();
    const adapter = new GateTestAdapter();
    const start = vi.spyOn(adapter, 'startSession');
    const send = vi.spyOn(adapter, 'sendTurn');
    let sessions: OrchestrationService | undefined;
    let agentEvents: EventStore | undefined;
    let beforeSessionResolve: (() => Promise<void>) | undefined;
    if (withAgent) {
      const events = new EventStore(
        join(homeDir, 'room-provider-events.sqlite'),
      );
      agentEvents = events;
      const live = new Set<string>();
      vi.spyOn(adapter, 'hasSession').mockImplementation(
        async (id?: string) => id !== undefined && live.has(id),
      );
      start.mockImplementation(async (input) => {
        live.add(input.threadId);
        const session = {
          provider: 'claude' as const,
          threadId: input.threadId,
          status: 'ready' as const,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          metadata: input.metadata,
          cwd: input.cwd,
        };
        adapter.events.push({
          eventId: crypto.randomUUID(),
          provider: 'claude',
          threadId: input.threadId,
          method: 'session.started',
          sessionId: input.threadId,
          createdAt: session.createdAt,
          metadata: input.metadata,
        });
        await vi.waitFor(() =>
          expect(events.findSessionOwnerUserId(input.threadId)).toBe(
            input.metadata?.userId,
          ),
        );
        return session;
      });
      sessions = new OrchestrationService({
        adapterRegistry: createGateTestRegistry(adapter),
        eventBus,
        eventStore: events,
        adoptionLedger: events.createAdoptionLedger(),
        resolveSessionAgent: async (input) => {
          const before = beforeSessionResolve;
          beforeSessionResolve = undefined;
          await before?.();
          return createSessionAgentResolver({
            loadAgentSpec: async () => ({ name: 'Room Agent', prompt: '' }),
            resolveToolServer: async () => null,
            resolveSkillDir: async () => null,
          })(input);
        },
        logger: { debug() {}, warn() {} },
      });
      agentClosers.push(async () => {
        await sessions!.shutdown();
        events.close();
      });
    }

    const featurePreviews = new FeaturePreviewRegistry(homeDir, {
      debug() {},
      info() {},
      warn() {},
      error() {},
    } as never);
    const graph = new TaskGraphService(homeDir, {
      resolveProjectWorkspace: () => undefined,
    });
    const roomConnection = (id: string) =>
      id === engineConnectionId('claude')
        ? {
            id,
            name: 'Claude',
            kind: 'agent',
            type: 'claude',
            enabled: true,
            status: 'ready',
            capabilities: ['agent-runtime'],
            config: { provider: 'claude' },
            prerequisites: [],
          }
        : null;
    const context = deepStub({
      projectMembership: membership.service,
      projectSharedTasks:
        useLocalAccounts || withAgent ? membership.sharedTasks : undefined,
      deploymentAuthentication: useLocalAccounts
        ? localAccounts
        : authentication,
      localAccounts,
      // #4305: the Settings-controlled sharing route, mounted for real.
      accountSharing: () => ({
        lockedBy: [],
        active: {
          projectSharing: false,
          localAccounts: false,
          externalProvider: false,
        },
      }),
      featurePreviews,
      applicationSessions,
      storageAdapter: storage,
      knowledgeStoreProvider,
      resolveEmbeddingProvider: () => ({
        id: 'stub-embedder',
        displayName: 'Stub embedder',
        dimensions: () => 4,
        embed: async (texts: string[]) => texts.map(() => [1, 0, 0, 0]),
      }),
      projectService,
      app,
      port: 4321,
      host: '127.0.0.1',
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: async () => ({ ...appConfig }),
        readAppConfigSync: () => ({
          ...appConfig,
          privateMemory: privateMemorySetting,
        }),
        mutateAppConfig: async (
          mutate: (current: Record<string, unknown>) => Record<string, unknown>,
        ) => {
          appConfig = { ...appConfig, ...mutate({ ...appConfig }) };
          return { ...appConfig };
        },
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentService: {
        listAgents: () => [],
        ...(withAgent
          ? {
              getAgent: async () => ({
                name: 'Room Agent',
                prompt: '',
                execution: { agentConnectionId: engineConnectionId('claude') },
              }),
            }
          : {}),
      },
      ...(sessions
        ? {
            orchestrationService: sessions,
            getLiveAppConfig: () => ({}),
            providerService: Object.assign(new LaunchabilityRevision(), {
              listProviderConnections: () => [],
            }),
            connectionService: {
              endWith: (end: () => void) => {
                fixtureClosers.push(end);
              },
              checkGatedModelConnectionIds: () => new Map(),
              getConnection: async (id: string) => roomConnection(id),
              readConnection: async (id: string) => {
                const connection = roomConnection(id);
                return connection
                  ? { status: 'found', connection }
                  : { status: 'absent' };
              },
            },
          }
        : {}),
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
          createPackageMcpAdmissionJournal: () => undefined,
          // The real EventStore answers a sequence number; a callable here
          // would start read state with a baseline that never decodes.
          contentUpgradeFence: () => 0,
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
      consentChannel,
      operatorSessions,
      operatorPasskeys,
      eventBus,
      operationalEventPublisher: { append: () => ({ kind: 'appended' }) },
      taskGraphService: graph,
    });
    const result = configureRuntimeRoutesProduction(
      context as unknown as Parameters<
        typeof configureRuntimeRoutesProduction
      >[0],
    );
    roomClosers.push(async () => {
      await result.kitLifecycleReady.catch(() => undefined);
      await result.projectTaskRoomRuntime?.close();
      await result.projectRoomRuntime.close();
    });
    await result.kitLifecycleReady;

    const request = (path: string, init: RequestInit = {}, env?: never) =>
      app.request(`${ORIGIN}${path}`, init, env);
    const ownerHeaders = (extra?: RequestInit) => ({
      ...extra,
      headers: {
        ...(extra?.headers ?? {}),
        Authorization: `Bearer ${operatorCredential}`,
        Cookie: 'fixture_account=owner',
      },
    });
    const operatorHeaders = (extra?: RequestInit) => ({
      ...extra,
      headers: {
        ...(extra?.headers ?? {}),
        Authorization: `Bearer ${operatorCredential}`,
      },
    });

    /** Pair an account-bound device with an EXPLICIT scope string. */
    const pairAccountBound = (
      name: string,
      scope: string,
      subject: string = GUEST_SUBJECT,
    ) => {
      const pairing = security.devicePairing;
      const offer = pairing.createOffer({ endpoint: ORIGIN, scope });
      const pending = pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: name,
        requesterPosition: 'unproven',
        source: 'same-origin',
        accountCandidate: {
          issuer: useLocalAccounts
            ? localAccounts.service.describe().issuer
            : PROVIDER_ISSUER,
          subject,
          displayName: 'Guest Person',
        },
        accountCandidateSessionId: 'candidate-proof',
        requireAccountBinding: true,
      });
      pairing.confirmRequest(
        pending.requestId,
        { ...operatorApproval },
        {
          principalId: deploymentAccountPrincipal(
            useLocalAccounts
              ? localAccounts.service.describe().issuer
              : PROVIDER_ISSUER,
            subject,
            'Guest Person',
          ).id,
          kind: 'account',
        },
        // The approver ticks everything the device asks for.
        { matchNumber: pending.matchNumber, mayDeny: true, scope },
      );
      return pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      });
    };
    /** Pair one of the owner's own devices: it is tied to nobody else. */
    const pairOwnDevice = (name: string, scope: string) => {
      const pairing = security.devicePairing;
      const offer = pairing.createOffer({ endpoint: ORIGIN, scope });
      const pending = pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: name,
        requesterPosition: 'unproven',
        source: 'same-origin',
      });
      pairing.confirmRequest(
        pending.requestId,
        { ...operatorApproval },
        undefined,
        // The approver ticks everything the device asks for.
        { matchNumber: pending.matchNumber, mayDeny: true, scope },
      );
      return pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      });
    };
    const ownDeviceHeaders =
      (credential: string) =>
      (extra?: RequestInit): RequestInit => ({
        ...extra,
        headers: {
          ...(extra?.headers ?? {}),
          Authorization: `Bearer ${credential}`,
          Origin: ORIGIN,
        },
      });
    const guestHeaders =
      (credential: string, accountCookie = 'fixture_account=guest') =>
      (extra?: RequestInit) => ({
        ...extra,
        headers: {
          ...(extra?.headers ?? {}),
          Authorization: `Bearer ${credential}`,
          Cookie: accountCookie,
          // Cookie-authenticated mutations require a trusted origin.
          Origin: ORIGIN,
        },
      });

    /**
     * A person signed in to their account on one of the owner's devices. With
     * the owner's own proof the same request would be the owner's.
     */
    let sharedDevice: ReturnType<typeof pairOwnDevice> | undefined;
    const signedInHeaders = (account: 'guest' | 'peer') => {
      sharedDevice ??= pairOwnDevice('Shared browser', GUEST_GRANT);
      return guestHeaders(
        sharedDevice.credential,
        `fixture_account=${account}`,
      );
    };
    /** The owner at the computer, with that person signed in alongside. */
    const ownerAlongsideHeaders = (account: 'guest' | 'peer') =>
      guestHeaders(operatorCredential, `fixture_account=${account}`);

    /**
     * Owner (local operator console) enables sharing and invites the
     * guest account as admin; the guest joins over the real
     * accept-invitation route with its bound device credential.
     */
    const shareWithGuestAdmin = async (
      slug: string,
      name: string,
      workingDirectory?: string,
    ) => {
      const project = await projectService.createProject({
        name,
        slug,
        ...(workingDirectory ? { workingDirectory } : {}),
      });
      const enabled = await request(
        `/api/projects/${slug}/access/enable`,
        ownerHeaders({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ localProjectId: project.id }),
        }),
      );
      expect(enabled.status, await enabled.clone().text()).toBe(200);
      const scope = (
        await readJson<{ data: { scope: ProjectMembershipScope } }>(enabled)
      ).data.scope;
      const invited = await request(
        `/api/projects/${slug}/access/invitations`,
        ownerHeaders({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scope,
            email: null,
            role: 'admin',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          }),
        }),
      );
      expect(invited.status, await invited.clone().text()).toBe(200);
      const token = (await readJson<{ data: { token: string } }>(invited)).data
        .token;
      const { credential } = pairAccountBound(`${slug}-kiosk`, GUEST_GRANT);
      const guest = guestHeaders(credential);
      const accepted = await request(
        '/api/account-auth/accept-invitation',
        guest({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        }),
      );
      expect(accepted.status, await accepted.clone().text()).toBe(200);
      return { project, scope, credential, guest };
    };

    return {
      app,
      graph,
      eventBus,
      homeDir,
      beforeSessionResolve: (effect: () => Promise<void>) => {
        beforeSessionResolve = effect;
      },
      adapter,
      start,
      send,
      sessions,
      agentEvents,
      request,
      security,
      authentication,
      consentChannel,
      operatorSessions,
      operatorPasskeys,
      operatorCredential,
      projectService,
      knowledgeStoreProvider,
      featurePreviews,
      membership,
      localAccounts,
      storage,
      ownerHeaders,
      operatorHeaders,
      pairAccountBound,
      pairOwnDevice,
      ownDeviceHeaders,
      guestHeaders,
      signedInHeaders,
      ownerAlongsideHeaders,
      shareWithGuestAdmin,
    };
  }

  /** The gate's answer to somebody signed in on one of the owner's devices. */
  async function expectOwnerOnly(response: Response, label: string) {
    expect(response.status, label).toBe(403);
    expect(await response.json(), label).toEqual(STATION_OWNER_ONLY_SIGNED_IN);
  }

  test('real local accounts read only individually shared children through exact Device leaves', async () => {
    process.env.ALLOWED_ORIGINS = `${ORIGIN},http://localhost:6242`;
    const h = await setup(false, true);
    const project = await h.projectService.createProject({
      name: 'Local relationships',
      slug: 'local-relationships',
    });
    const bootstrap = {
      current: async () => ({
        principal: humanPrincipal('fixture', 'operator', 'Operator'),
        verifiedEmails: [],
      }),
      operator: async () => {},
    };
    const enabled = await h.membership.service.enable(
      project.slug,
      project.id,
      bootstrap,
    );
    const serveEnv = {
      incoming: { socket: { remoteAddress: '127.0.0.1' } },
    } as never;
    const serveHeaders = {
      [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
      [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
        JSON.stringify({
          provider: 'tailscale-serve',
          login: 'device-owner@example.test',
        }),
      ).toString('base64url'),
    };
    const people: {
      cookie: string;
      clientInstanceId: string;
      paired: ReturnType<typeof h.pairAccountBound>;
      authenticated: Extract<
        Awaited<ReturnType<typeof h.localAccounts.service.authenticate>>,
        { kind: 'authenticated' }
      >;
    }[] = [];
    for (const username of ['relationalice', 'relationbob']) {
      const invitation = await h.membership.service.invite(
        enabled.scope,
        {
          email: null,
          role: username === 'relationalice' ? 'admin' : 'viewer',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
        bootstrap,
      );
      const response = await h.localAccounts.service.handle(
        new Request(`${ORIGIN}/api/account-auth/sign-up/username`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            'Content-Type': 'application/json',
            'x-station-invitation': invitation.token,
          },
          body: JSON.stringify({
            username,
            password: 'Relationship password 12345',
            name: username,
          }),
        }),
        '/sign-up/username',
      );
      expect(response.status, await response.clone().text()).toBe(200);
      const login = await h.localAccounts.service.handle(
        new Request(`${ORIGIN}/api/account-auth/sign-in/username`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username,
            password: 'Relationship password 12345',
          }),
        }),
        '/sign-in/username',
      );
      expect(login.status, await login.clone().text()).toBe(200);
      const cookie = login.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; ');
      const authenticated = await h.localAccounts.service.authenticate(
        new Request(ORIGIN, { headers: { Cookie: cookie } }),
      );
      if (authenticated.kind !== 'authenticated')
        throw new Error(`real local login failed: ${authenticated.kind}`);
      expect(
        h.localAccounts.service.captureCurrentSession(new Request(ORIGIN))(),
      ).toBe(false);
      const verifiedRequest = new Request(ORIGIN, {
        headers: { Cookie: cookie },
      });
      await h.localAccounts.service.authenticate(verifiedRequest);
      expect(
        h.localAccounts.service.captureCurrentSession(verifiedRequest)(),
        JSON.stringify(authenticated.session),
      ).toBe(true);
      const accepted = await h.request(
        '/api/account-auth/accept-invitation',
        {
          method: 'POST',
          headers: {
            ...serveHeaders,
            Cookie: cookie,
            Origin: ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ token: invitation.token }),
        },
        serveEnv,
      );
      expect(accepted.status, `accept: ${await accepted.clone().text()}`).toBe(
        200,
      );
      const clientInstanceId = crypto.randomUUID();
      const requested = await h.request(
        '/.well-known/station/v1/pairing/access-request',
        {
          method: 'POST',
          headers: {
            ...serveHeaders,
            Cookie: cookie,
            Origin: ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            deviceName: username,
            showsMatchNumber: true,
            requireAccountBinding: true,
            clientInstanceId,
          }),
        },
        serveEnv,
      );
      expect(
        requested.status,
        `access-request: ${await requested.clone().text()}`,
      ).toBe(202);
      const access =
        await readJson<DevicePairingAccessRequestResponse>(requested);
      expect(access.accountCandidate?.subject).toBe(
        authenticated.session.subject,
      );
      const approved = await h.request(
        `/api/pairing/requests/${access.requestId}/confirm`,
        h.operatorHeaders({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bindAccountIdentity: true,
            matchNumber: access.matchNumber,
          }),
        }),
      );
      expect(approved.status, `approve: ${await approved.clone().text()}`).toBe(
        200,
      );
      const exchanged = await h.request(
        '/.well-known/station/v1/pairing/exchange',
        {
          method: 'POST',
          headers: {
            ...serveHeaders,
            Cookie: cookie,
            Origin: ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            offerId: access.offerId,
            proof: access.proof,
            requestId: access.requestId,
            clientInstanceId,
          }),
        },
        serveEnv,
      );
      expect(
        exchanged.status,
        `exchange: ${await exchanged.clone().text()}`,
      ).toBe(200);
      const paired =
        await readJson<ReturnType<typeof h.pairAccountBound>>(exchanged);
      people.push({ cookie, authenticated, paired, clientInstanceId });
    }
    // A correlation id and shared WhoIs do not let Bob replace Alice's Device.
    const sharedId = people[0]!.clientInstanceId;
    const exchangeFor = async (
      cookie: string | undefined,
      answer: 'account' | 'mine',
    ) => {
      const headers = {
        ...serveHeaders,
        ...(cookie ? { Cookie: cookie } : {}),
        Origin: ORIGIN,
        'Content-Type': 'application/json',
      };
      const request = await h.request(
        '/.well-known/station/v1/pairing/access-request',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            deviceName: 'Replacement browser',
            showsMatchNumber: true,
            clientInstanceId: sharedId,
            ...(answer === 'account' ? { requireAccountBinding: true } : {}),
          }),
        },
        serveEnv,
      );
      expect(
        request.status,
        `replacement request: ${await request.clone().text()}`,
      ).toBe(202);
      const offer = await readJson<DevicePairingAccessRequestResponse>(request);
      const approved = await h.request(
        `/api/pairing/requests/${offer.requestId}/confirm`,
        h.operatorHeaders({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            matchNumber: offer.matchNumber,
            ...(answer === 'account'
              ? { bindAccountIdentity: true }
              : { bindVerifiedIdentity: false }),
          }),
        }),
      );
      expect(
        approved.status,
        `replacement approval: ${await approved.clone().text()}`,
      ).toBe(200);
      const result = await h.request(
        '/.well-known/station/v1/pairing/exchange',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            offerId: offer.offerId,
            proof: offer.proof,
            requestId: offer.requestId,
            clientInstanceId: sharedId,
          }),
        },
        serveEnv,
      );
      expect(
        result.status,
        `replacement exchange: ${await result.clone().text()}`,
      ).toBe(200);
      return readJson<ReturnType<typeof h.pairAccountBound>>(result);
    };
    const alice = people[0]!;
    const bob = people[1]!;
    const aliceProject = () =>
      h.request(
        `/api/projects/${project.slug}`,
        {
          headers: {
            ...serveHeaders,
            Cookie: alice.cookie,
            Authorization: `Bearer ${alice.paired.credential}`,
          },
        },
        serveEnv,
      );
    expect((await aliceProject()).status).toBe(200);
    const bobCollision = await exchangeFor(bob.cookie, 'account');
    expect(bobCollision.device.principalBinding).toMatchObject({
      kind: 'account',
      subject: bob.authenticated.session.subject,
    });
    expect(
      h.security.devicePairing.identifyDevice(alice.paired.credential),
      'Bob must not revoke Alice',
    ).toBeTruthy();
    expect((await aliceProject()).status).toBe(200);
    const unbound = await exchangeFor(undefined, 'mine');
    expect(
      h.security.devicePairing.identifyDevice(alice.paired.credential),
    ).toBeTruthy();
    expect(
      h.security.devicePairing.identifyDevice(bobCollision.credential),
    ).toBeTruthy();
    const aliceOld = alice.paired;
    alice.paired = await exchangeFor(alice.cookie, 'account');
    expect(
      h.security.devicePairing.identifyDevice(aliceOld.credential),
    ).toBeFalsy();
    expect(
      h.security.devicePairing
        .listDevices()
        .find((device) => device.id === aliceOld.device.id)?.revocation,
    ).toMatchObject({ reason: 'same-client-replacement' });
    expect(
      h.security.devicePairing.identifyDevice(alice.paired.credential),
    ).toBeTruthy();
    expect(
      h.security.devicePairing.identifyDevice(bobCollision.credential),
    ).toBeTruthy();
    expect(
      h.security.devicePairing.identifyDevice(unbound.credential),
    ).toBeTruthy();
    expect((await aliceProject()).status).toBe(200);
    const parent = await h.graph.createTask({
      projectId: project.id,
      title: 'Shared parent',
    });
    const child = await h.graph.createTask({
      projectId: project.id,
      title: 'Private child title',
    });
    const access = {
      expectedProject: { id: project.id, createdAt: project.createdAt },
      canonicalProject: () => project,
      canReadTask: () => true,
      canMutateTask: () => true,
      canReadConversation: () => false,
    };
    await h.graph.setTaskParent(
      {
        operationId: 'seed-parent',
        child: { taskId: child.id, taskCreatedAt: child.createdAt },
        parent: { taskId: parent.id, taskCreatedAt: parent.createdAt },
        expectedRevision: 0,
      },
      access,
    );
    const share = (task: typeof parent) =>
      h.membership.sharedTasks.share({
        scope: enabled.scope,
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        sharedBy: humanPrincipal('fixture', 'operator', 'Operator').id,
      });
    share(parent);
    const serveRequest = (path: string, credential: string, cookie?: string) =>
      h.request(
        path,
        {
          headers: {
            ...serveHeaders,
            Authorization: `Bearer ${credential}`,
            ...(cookie ? { Cookie: cookie } : {}),
          },
        },
        serveEnv,
      );
    const room = `/api/projects/${project.slug}/room`;
    const initialScope = h.security.devicePairing.effectiveScope(
      people[0]!.paired.credential,
    );
    expect(initialScope).toBe('orchestration:read');
    const beforePromotion = await h.request(
      `${room}/init`,
      h.guestHeaders(
        people[0]!.paired.credential,
        people[0]!.cookie,
      )({
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedProjectId: project.id }),
      }),
    );
    expect(beforePromotion.status).toBe(403);
    expect(await beforePromotion.json()).toMatchObject({
      error: { code: 'insufficient_scope' },
    });
    const promoted = await h.request(
      `/api/pairing/devices/${people[0]!.paired.device.id}/scope`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: GUEST_GRANT.split(' ') }),
      }),
    );
    expect(promoted.status, await promoted.clone().text()).toBe(200);
    const initialized = await h.request(
      `${room}/init`,
      h.guestHeaders(
        people[0]!.paired.credential,
        people[0]!.cookie,
      )({
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedProjectId: project.id }),
      }),
    );
    expect(
      initialized.status,
      `room init: ${await initialized.clone().text()}`,
    ).toBe(200);
    const roomRead = await serveRequest(
      room,
      people[1]!.paired.credential,
      people[1]!.cookie,
    );
    expect(roomRead.status, `room read: ${await roomRead.clone().text()}`).toBe(
      200,
    );
    expect(
      (
        await serveRequest(
          room,
          people[0]!.paired.credential,
          people[1]!.cookie,
        )
      ).status,
    ).toBe(403);
    const projectRead = await serveRequest(
      `/api/projects/${project.slug}`,
      people[0]!.paired.credential,
      people[0]!.cookie,
    );
    expect(projectRead.status, await projectRead.clone().text()).toBe(200);
    expect(
      (
        await serveRequest(
          `/api/projects/${project.slug}`,
          people[0]!.paired.credential,
          people[1]!.cookie,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await h.request(
          `/api/projects/${project.slug}`,
          { headers: serveHeaders },
          serveEnv,
        )
      ).status,
    ).not.toBe(200);
    const url = `/api/tasks/${parent.id}/children?taskCreatedAt=${encodeURIComponent(parent.createdAt)}`;
    const read = (index: number, withCookie = true) =>
      h.request(url, {
        headers: {
          Authorization: `Bearer ${people[index]!.paired.credential}`,
          ...(withCookie ? { Cookie: people[index]!.cookie } : {}),
        },
      });
    const serveRelationship = await serveRequest(
      url,
      people[0]!.paired.credential,
      people[0]!.cookie,
    );
    expect(
      serveRelationship.status,
      await serveRelationship.clone().text(),
    ).toBe(200);
    expect(
      (await serveRequest(url, people[0]!.paired.credential, people[1]!.cookie))
        .status,
    ).toBe(403);
    for (const index of [0, 1]) {
      const response = await read(index);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(
        (await readJson<{ data: { children: unknown[] } }>(response)).data
          .children,
      ).toEqual([]);
    }
    share(child);
    expect(
      (
        await readJson<{ data: { children: { title: string }[] } }>(
          await read(0),
        )
      ).data.children.map((t) => t.title),
    ).toEqual(['Private child title']);
    const listChildren = h.graph.listTaskChildren.bind(h.graph);
    vi.spyOn(h.graph, 'listTaskChildren').mockImplementationOnce((...args) => {
      const children = listChildren(...args);
      const previous = h.membership.sharedTasks.admission(child.id)!;
      h.membership.sharedTasks.unshare(child.id, previous.shareId);
      share(child);
      return children;
    });
    const turnover = await read(0);
    expect(turnover.status).toBe(200);
    expect(
      (await readJson<{ data: { children: unknown[] } }>(turnover)).data
        .children,
    ).toEqual([]);
    expect(
      (await readJson<{ data: { children: unknown[] } }>(await read(0))).data
        .children,
    ).toHaveLength(1);
    // A Device without a cookie composes its exact approved account and live standing.
    expect((await read(1, false)).status).toBe(200);
    const mismatch = await h.request(url, {
      headers: {
        Authorization: `Bearer ${people[0]!.paired.credential}`,
        Cookie: people[1]!.cookie,
      },
    });
    expect({ status: mismatch.status, body: await mismatch.json() }).toEqual(
      otherPersonsDevice,
    );
    const denied = await h.request(`/api/tasks/${parent.id}/children`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${people[0]!.paired.credential}`,
        Cookie: people[0]!.cookie,
        Origin: ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        operationId: 'member-cannot-edit',
        parent: { taskId: parent.id, taskCreatedAt: parent.createdAt },
        task: { projectId: project.id, title: 'Denied child' },
      }),
    });
    expect(denied.status).toBe(404);
    expect(
      (
        await h.request(`/api/tasks/${parent.id}/dispatch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${people[0]!.paired.credential}`,
            Cookie: people[0]!.cookie,
            Origin: ORIGIN,
          },
        })
      ).status,
    ).toBe(403);
    // One of Station's own accounts signed in on a device that isn't tied to
    // it: here the two conflict, and nothing is written. Beside the owner's
    // own proof the request is the owner's.
    const sharedDevice = h.pairOwnDevice('Shared browser', GUEST_GRANT);
    const editAs = (credential: string, operationId: string, login = {}) =>
      h.request(
        `/api/tasks/${parent.id}/children`,
        {
          method: 'POST',
          headers: {
            ...login,
            Authorization: `Bearer ${credential}`,
            Cookie: people[0]!.cookie,
            Origin: ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            operationId,
            parent: { taskId: parent.id, taskCreatedAt: parent.createdAt },
            task: { projectId: project.id, title: 'Operator-authorized child' },
          }),
        },
        serveEnv,
      );
    const memberEdit = await editAs(
      sharedDevice.credential,
      'member-on-the-owners-device',
    );
    expect(memberEdit.status).toBe(403);
    expect(await memberEdit.json()).toEqual({
      error: { code: 'account_identity_conflict' },
      details: { accountSignOutHelps: true },
    });
    const operatorAccountEdit = await editAs(
      h.operatorCredential,
      'account-with-independent-operator',
      serveHeaders,
    );
    const sdk = await import('@kontourai/station-sdk/client');
    const deviceUnauthorized = vi.fn();
    const accountUnauthorized = vi.fn();
    sdk.setClientCredentialResolver(() => ({
      origin: ORIGIN,
      credential: sharedDevice.credential,
      onUnauthorized: deviceUnauthorized,
      onAccountUnauthorized: accountUnauthorized,
    }));
    // One person's Tailscale login with another person's sign-in.
    const transport = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async (input, init) => {
        const request = new Request(input, init);
        request.headers.set('Cookie', people[1]!.cookie);
        for (const [name, value] of Object.entries(serveHeaders))
          request.headers.set(name, value);
        return h.app.request(request, undefined, serveEnv);
      });
    try {
      const conflict = await sdk.getJson(
        `${ORIGIN}/api/projects/${project.slug}`,
      );
      expect({
        status: conflict.status,
        body: await conflict.json(),
        deviceUnauthorized: deviceUnauthorized.mock.calls.length,
        accountUnauthorized: accountUnauthorized.mock.calls.length,
      }).toEqual({
        ...accountConflict,
        deviceUnauthorized: 0,
        accountUnauthorized: 0,
      });
    } finally {
      transport.mockRestore();
      sdk.setClientCredentialResolver(undefined);
    }
    expect(
      operatorAccountEdit.status,
      await operatorAccountEdit.clone().text(),
    ).toBe(200);
    // The local UI is an allowed Station origin but is not the auth origin.
    // Hostile and missing Origins must not consume the account session.
    for (const origin of ['https://attacker.example.test', undefined]) {
      const deniedLogout = await h.request('/api/account-auth/sign-out', {
        method: 'POST',
        headers: {
          Cookie: people[1]!.cookie,
          Authorization: `Bearer ${h.operatorCredential}`,
          ...(origin ? { Origin: origin } : {}),
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      expect(deniedLogout.status).toBe(403);
    }
    const alternateOrigin = 'http://localhost:6242';
    const foreignLogin = await h.request('/api/account-auth/sign-in/username', {
      method: 'POST',
      headers: { Origin: alternateOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'relationbob',
        password: 'Relationship password 12345',
      }),
    });
    expect(foreignLogin.status).toBe(403);
    expect(
      (
        await h.request('/api/account-auth/session', {
          headers: { Cookie: people[1]!.cookie, Origin: ORIGIN },
        })
      ).status,
    ).toBe(200);
    const logout = await h.request(
      '/api/account-auth/sign-out',
      {
        method: 'POST',
        headers: {
          ...serveHeaders,
          Cookie: people[1]!.cookie,
          Authorization: `Bearer ${h.operatorCredential}`,
          Origin: alternateOrigin,
          'Content-Type': 'application/json',
        },
        body: '{}',
      },
      serveEnv,
    );
    expect(logout.status, await logout.clone().text()).toBe(200);
    const clearedCookies = logout.headers.getSetCookie();
    expect(clearedCookies).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/session_token=.*Max-Age=0/i),
      ]),
    );
    expect(clearedCookies.join(';')).not.toContain('station-device');
    expect(
      (
        await h.request('/api/account-auth/session', {
          headers: { Cookie: people[1]!.cookie },
        })
      ).status,
    ).toBe(401);
    const ownerAfterLogout = await h.request(
      `/api/projects/${project.slug}`,
      h.operatorHeaders(),
    );
    expect(ownerAfterLogout.status, await ownerAfterLogout.clone().text()).toBe(
      200,
    );
    h.localAccounts.administration.setDisabled(
      people[1]!.authenticated.session.subject,
      true,
    );
    expect((await read(1, false)).status).not.toBe(200);
    const originalProject = h.storage.getProject(project.slug);
    vi.spyOn(h.graph, 'listTaskChildren').mockImplementationOnce((...args) => {
      const children = listChildren(...args);
      vi.spyOn(h.storage, 'getProject').mockImplementation((slug) =>
        slug === project.slug
          ? { ...originalProject, createdAt: '2001-01-01T00:00:00.000Z' }
          : originalProject,
      );
      return children;
    });
    expect((await read(0)).status).toBe(404);
    vi.restoreAllMocks();
    // An open stream asks the sign-in again on every frame: once this
    // session is signed out, the next record ends it unseen.
    const streamAbort = new AbortController();
    const live = await h.request('/events', {
      headers: {
        Authorization: `Bearer ${people[0]!.paired.credential}`,
        Cookie: people[0]!.cookie,
      },
      signal: streamAbort.signal,
    });
    expect(live.status).toBe(200);
    const liveReader = live.body!.getReader();
    const liveDecoder = new TextDecoder();
    let liveText = '';
    const liveUntil = async (marker: string) => {
      const deadline = Date.now() + 8_000;
      while (!liveText.includes(marker)) {
        const chunk = await Promise.race([
          liveReader.read().catch(() => ({ done: true as const })),
          new Promise<'timeout'>((resolve) =>
            setTimeout(
              () => resolve('timeout'),
              Math.max(0, deadline - Date.now()),
            ),
          ),
        ]);
        if (chunk === 'timeout')
          throw new Error(
            `neither ${marker} nor an end; received ${JSON.stringify(liveText.slice(-300))}`,
          );
        if (chunk.done) return { ended: true, seen: liveText };
        liveText += liveDecoder.decode(chunk.value, { stream: true });
      }
      return { ended: false, seen: liveText };
    };
    try {
      await liveUntil('data:');
      h.eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, {
        source: 'config',
        marker: 'before-sign-out',
      });
      expect((await liveUntil('before-sign-out')).ended, 'control').toBe(false);
      // "Cannot tell" (the sign-in store not answering for a moment) holds
      // the next record back and keeps the stream open; once the store
      // answers again the record arrives.
      const prepare = DatabaseSync.prototype.prepare;
      let locked = true;
      const lock = vi
        .spyOn(DatabaseSync.prototype, 'prepare')
        .mockImplementation(function (this: DatabaseSync, sql: string) {
          if (locked && /FROM session s JOIN user u/.test(sql))
            throw Object.assign(new Error('database is locked'), {
              errcode: 5,
            });
          return prepare.call(this, sql);
        });
      try {
        h.eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, {
          source: 'config',
          marker: 'while-locked',
        });
        const pending = liveUntil('while-locked');
        expect(
          await Promise.race([
            pending.then(() => 'delivered'),
            new Promise((resolve) => setTimeout(() => resolve('held'), 1_000)),
          ]),
          'held while it cannot tell',
        ).toBe('held');
        locked = false;
        expect((await pending).ended, 'still open, then delivered').toBe(false);
      } finally {
        lock.mockRestore();
      }
      // Signed out while the store again cannot be read: the record waiting
      // for an answer is never delivered, and the stream ends once the
      // store answers that the session has ended.
      locked = true;
      const lockAgain = vi
        .spyOn(DatabaseSync.prototype, 'prepare')
        .mockImplementation(function (this: DatabaseSync, sql: string) {
          if (locked && /FROM session s JOIN user u/.test(sql))
            throw Object.assign(new Error('database is locked'), {
              errcode: 5,
            });
          return prepare.call(this, sql);
        });
      let afterSignOut: { ended: boolean; seen: string };
      try {
        h.eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, {
          source: 'config',
          marker: 'after-sign-out',
        });
        const waiting = liveUntil('after-sign-out');
        await h.localAccounts.service.revokeSessionReference(
          people[0]!.authenticated.session.sessionId,
          new AbortController().signal,
        );
        locked = false;
        afterSignOut = await waiting;
      } finally {
        lockAgain.mockRestore();
      }
      expect(afterSignOut.ended, 'ended once signed out').toBe(true);
      expect(afterSignOut.seen).not.toContain('after-sign-out');
    } finally {
      streamAbort.abort();
      await liveReader.cancel().catch(() => {});
    }
    expect((await read(0)).status).not.toBe(200);
    expect(
      (await serveRequest(url, people[0]!.paired.credential, people[0]!.cookie))
        .status,
    ).not.toBe(200);
  });

  // A Tailscale login, the device's own credential and an account, all in one
  // request. Every account locks the owner's device this way, their own too.
  // A Station of its own for each: Station takes three sign-ins in ten seconds.
  test.each([
    ['the owner’s own', 'owners.own'],
    ['somebody else’s', 'somebody.else'],
  ])(
    'an account signed in on the owner’s device over Tailscale is signed out from exactly there, and the device is the owner’s again: %s',
    async (_whose, username) => {
      const h = await setup(false, true);
      const project = await h.projectService.createProject({
        name: 'Kept private',
        slug: 'kept-private',
      });
      const enabled = await h.membership.service.enable(
        project.slug,
        project.id,
        {
          current: async () => ({
            principal: humanPrincipal('fixture', 'operator', 'Operator'),
            verifiedEmails: [],
          }),
          operator: async () => {},
        },
      );
      const account = async (path: string, body: object, token?: string) => {
        const answer = await h.localAccounts.service.handle(
          new Request(`${ORIGIN}/api/account-auth${path}`, {
            method: 'POST',
            headers: {
              Origin: ORIGIN,
              'Content-Type': 'application/json',
              ...(token ? { 'x-station-invitation': token } : {}),
            },
            body: JSON.stringify(body),
          }),
          path,
        );
        expect(answer.status, await answer.clone().text()).toBe(200);
        return answer.headers
          .getSetCookie()
          .map((value) => value.split(';')[0])
          .join('; ');
      };
      const env = {
        incoming: { socket: { remoteAddress: '127.0.0.1' } },
      } as never;
      const device = h.pairOwnDevice('Owner phone', GUEST_GRANT);
      const headers = (cookie?: string) => ({
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
          JSON.stringify({
            provider: 'tailscale-serve',
            login: 'owner@example.test',
          }),
        ).toString('base64url'),
        Authorization: `Bearer ${device.credential}`,
        ...(cookie ? { Cookie: cookie } : {}),
      });
      const observe = (cookie?: string) =>
        h.request('/api/auth/authority', { headers: headers(cookie) }, env);
      const before = await observe();
      expect(before.status, await before.clone().text()).toBe(200);
      const owner = await before.json();

      const invitation = await h.membership.service.invite(
        enabled.scope,
        {
          email: null,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
        {
          current: async () => ({
            principal: humanPrincipal('fixture', 'operator', 'Operator'),
            verifiedEmails: [],
          }),
          operator: async () => {},
        },
      );
      const password = 'A password for this test 12345';
      await account(
        '/sign-up/username',
        { username, password, name: username },
        invitation.token,
      );
      const here = await account('/sign-in/username', { username, password });
      const elsewhere = await account('/sign-in/username', {
        username,
        password,
      });

      const locked = await observe(here);
      expect(locked.status).toBe(401);
      expect(locked.headers.get('X-Station-Authentication-Failure')).toBe(
        'account',
      );
      expect(await locked.json()).toEqual({
        error: { code: 'account_identity_conflict' },
        details: { accountSignOutHelps: true },
      });
      // Whose it is, for whoever carries the sign-in.
      const whose = await h.request(
        '/api/account-auth/session',
        { headers: headers(here) },
        env,
      );
      expect(whose.status, await whose.clone().text()).toBe(200);
      expect(await whose.json()).toMatchObject({
        data: { principal: { display: username } },
      });

      const out = await h.request(
        '/api/account-auth/sign-out',
        {
          method: 'POST',
          headers: {
            ...headers(here),
            Origin: ORIGIN,
            'Content-Type': 'application/json',
          },
          body: '{}',
        },
        env,
      );
      expect(out.status, await out.clone().text()).toBe(200);
      expect(out.headers.getSetCookie().join(';')).toMatch(
        /session_token=.*Max-Age=0/i,
      );
      const after = await observe();
      expect(after.status).toBe(200);
      expect(await after.json()).toEqual(owner);

      // It ended this sign-in, not the same person's on another browser.
      const session = async (cookie: string) =>
        (
          await h.request('/api/account-auth/session', {
            headers: { Cookie: cookie },
          })
        ).status;
      expect(await session(here)).toBe(401);
      expect(await session(elsewhere)).toBe(200);
    },
  );

  test('production Task relationship mount writes with ordinary operator authority and refuses account snapshots', async () => {
    const h = await setup();
    const project = await h.projectService.createProject({
      name: 'Relationships',
      slug: 'relationships',
    });
    const parent = await h.graph.createTask({
      projectId: project.id,
      title: 'Outcome',
    });
    const path = `/api/tasks/${parent.id}/children`;
    const input = {
      operationId: 'production-child',
      parent: { taskId: parent.id, taskCreatedAt: parent.createdAt },
      task: { projectId: project.slug, title: 'Deliverable' },
    };
    const post = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    };
    const created = await h.request(path, h.operatorHeaders(post));
    expect(created.status, await created.clone().text()).toBe(200);
    const body = await readJson<{ data: { task: { id: string } } }>(created);
    expect(h.graph.readTask(body.data.task.id)?.parent?.taskId).toBe(parent.id);
    const list = await h.request(
      `${path}?taskCreatedAt=${encodeURIComponent(parent.createdAt)}`,
      h.operatorHeaders(),
    );
    expect(list.status).toBe(200);
    expect(
      (
        await readJson<{ data: { children: { id: string }[] } }>(list)
      ).data.children.map((task) => task.id),
    ).toEqual([body.data.task.id]);
    const before = readFileSync(join(h.homeDir, 'task-graph.json'), 'utf8');
    expect(
      (
        await h.request(
          path,
          h.signedInHeaders('guest')({
            ...post,
            body: JSON.stringify({ ...input, operationId: 'denied-account' }),
          }),
        )
      ).status,
    ).toBe(404);
    expect(readFileSync(join(h.homeDir, 'task-graph.json'), 'utf8')).toBe(
      before,
    );
    // The same account signed in beside the owner's own proof changes nothing
    // for the owner.
    const alongside = await h.request(
      path,
      h.ownerAlongsideHeaders('guest')({
        ...post,
        body: JSON.stringify({ ...input, operationId: 'owner-alongside' }),
      }),
    );
    expect(alongside.status, await alongside.clone().text()).toBe(200);
  });

  test('read markers: an account-bound member reads and marks their own Project room markers through the production gate (#3075)', async () => {
    const h = await setup();
    const { project, scope, guest } = await h.shareWithGuestAdmin(
      'markers',
      'Markers',
    );
    const other = await h.shareWithGuestAdmin('markers-b', 'Markers B');
    const post = (
      headers: (init?: RequestInit) => RequestInit,
      path: string,
      value: unknown,
    ) =>
      h.request(
        path,
        headers({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(value),
        }),
      );
    const open = async (
      headers: (init?: RequestInit) => RequestInit,
      slug: string,
      projectId: string,
    ) => {
      const opened = await post(headers, `/api/projects/${slug}/room/init`, {
        expectedProjectId: projectId,
      });
      expect(opened.status, await opened.clone().text()).toBe(200);
      return (await readJson<{ data: { roomId: string } }>(opened)).data.roomId;
    };
    const roomId = await open(guest, 'markers', project.id);
    const otherRoomId = await open(other.guest, 'markers-b', other.project.id);
    const actorId = (
      await readJson<{ data: { actor: { id: string } } }>(
        await h.request('/api/projects/markers/room', guest()),
      )
    ).data.actor.id;
    const sent = await post(guest, '/api/projects/markers/room/messages', {
      expectedRoomId: roomId,
      expectedProjectId: project.id,
      expectedActorId: actorId,
      intentId: crypto.randomUUID(),
      text: 'Unread for now',
    });
    expect(sent.status, await sent.clone().text()).toBe(200);
    const target = (id: string, projectSlug = 'markers') => ({
      kind: 'project-room',
      projectSlug,
      roomId: id,
    });
    const summary = async (
      headers: (init?: RequestInit) => RequestInit,
      targets: unknown[],
    ) => {
      const response = await post(headers, '/api/read-markers/summary', {
        targets,
      });
      expect(response.status, await response.clone().text()).toBe(200);
      return (
        await readJson<{ data: { items: Record<string, unknown>[] } }>(response)
      ).data.items;
    };

    // A member reads and marks their own markers.
    expect(await summary(guest, [target(roomId)])).toEqual([
      expect.objectContaining({ latestVersion: 1, unread: true }),
    ]);
    const marked = await post(guest, '/api/read-markers/mark', {
      target: target(roomId),
      version: 1,
    });
    expect(marked.status, await marked.clone().text()).toBe(200);
    expect(await summary(guest, [target(roomId)])).toEqual([
      expect.objectContaining({ seenVersion: 1, unread: false }),
    ]);
    // The gate admits the leaf for every target kind; each target is still
    // re-read under the member's own authority, so what they cannot read
    // (an agent conversation, a Task) is unavailable, not a gate refusal.
    expect(
      await summary(guest, [
        { kind: 'agent-conversation', conversationId: 'not-this-member' },
        { kind: 'task-room', taskId: 'not-this-member' },
      ]),
    ).toEqual([
      expect.objectContaining({ unavailable: true }),
      expect.objectContaining({ unavailable: true }),
    ]);
    // An unknown id, and another Project's room under this slug, read as
    // unavailable and cannot be marked.
    expect(
      await summary(guest, [target(crypto.randomUUID()), target(otherRoomId)]),
    ).toEqual([
      expect.objectContaining({ unavailable: true }),
      expect.objectContaining({ unavailable: true }),
    ]);
    expect(
      (
        await post(guest, '/api/read-markers/mark', {
          target: target(otherRoomId),
          version: 1,
        })
      ).status,
    ).toBe(404);

    // A signed-in account that is not a member is refused.
    const outsider = h.pairAccountBound(
      'markers-outsider',
      GUEST_GRANT,
      PEER_SUBJECT,
    );
    const stranger = h.guestHeaders(
      outsider.credential,
      'fixture_account=peer',
    );
    expect(await summary(stranger, [target(roomId)])).toEqual([
      expect.objectContaining({ unavailable: true }),
    ]);
    expect(
      (
        await post(stranger, '/api/read-markers/mark', {
          target: target(roomId),
          version: 1,
        })
      ).status,
    ).toBe(404);

    // Revoked membership is refused on the next read and mark.
    const guestId = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      GUEST_SUBJECT,
      'Guest Person',
    ).id;
    const member = (
      await readJson<{
        data: { members: { principal: { id: string }; revision: number }[] };
      }>(await h.request('/api/projects/markers/access', h.ownerHeaders()))
    ).data.members.find((entry) => entry.principal.id === guestId)!;
    const removed = await post(
      h.ownerHeaders,
      '/api/projects/markers/access/members',
      {
        scope,
        principalId: guestId,
        revision: member.revision,
        role: 'viewer',
        status: 'revoked',
      },
    );
    expect(removed.status, await removed.clone().text()).toBe(200);
    expect(await summary(guest, [target(roomId)])).toEqual([
      expect.objectContaining({ unavailable: true }),
    ]);
    expect(
      (
        await post(guest, '/api/read-markers/mark', {
          target: target(roomId),
          version: 1,
        })
      ).status,
    ).toBe(404);
  });

  test('Project Room channels: a member creates, posts in and archives a channel through the production mount', async () => {
    const h = await setup();
    const { project, guest } = await h.shareWithGuestAdmin(
      'channel-project',
      'Channel Project',
    );
    const projectBase = '/api/projects/channel-project';
    const send = (method: string, value: unknown) =>
      guest({
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
      });
    const opened = await h.request(
      `${projectBase}/room/init`,
      send('POST', { expectedProjectId: project.id }),
    );
    expect(opened.status, await opened.clone().text()).toBe(200);
    const actorId = (
      await readJson<{ data: { actor: { id: string } } }>(
        await h.request(`${projectBase}/room`, guest()),
      )
    ).data.actor.id;
    const guards = { expectedProjectId: project.id, expectedActorId: actorId };
    const created = await h.request(
      `${projectBase}/channels`,
      send('POST', { ...guards, name: 'design' }),
    );
    expect(created.status, await created.clone().text()).toBe(200);
    const channelId = (await readJson<{ data: { channelId: string } }>(created))
      .data.channelId;
    const channel = `${projectBase}/channels/${channelId}`;
    const message = () =>
      h.request(
        `${channel}/messages`,
        send('POST', {
          ...guards,
          expectedRoomId: channelId,
          intentId: crypto.randomUUID(),
          text: 'Channel message',
        }),
      );
    const posted = await message();
    expect(posted.status, await posted.clone().text()).toBe(200);
    const archived = await h.request(
      channel,
      send('PATCH', { ...guards, archived: true }),
    );
    expect(archived.status, await archived.clone().text()).toBe(200);
    expect((await message()).status).toBe(409);
    const history = await h.request(`${channel}/messages`, guest());
    expect(history.status).toBe(200);
    expect(
      (await readJson<{ data: { messages: unknown[] } }>(history)).data
        .messages,
    ).toHaveLength(1);
    // Only the exact channel leaves are admitted past the Project read guard.
    for (const [method, path] of [
      ['POST', `${channel}/messages/extra`],
      ['POST', `${channel}/note`],
      ['PUT', `${projectBase}/channels`],
      ['DELETE', channel],
      ['PATCH', `${channel}/messages`],
    ])
      expect(
        (await h.request(path, send(method, guards))).status,
        `${method} ${path}`,
      ).toBe(403);
  });

  test('Project Room live: an account-bound member types, lists members and opens the live stream through the production mount (#4798, #4799)', async () => {
    const h = await setup();
    const { project, guest } = await h.shareWithGuestAdmin(
      'live-project',
      'Live Project',
    );
    const projectBase = '/api/projects/live-project';
    const send = (method: string, value: unknown) =>
      guest({
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
      });
    const opened = await h.request(
      `${projectBase}/room/init`,
      send('POST', { expectedProjectId: project.id }),
    );
    expect(opened.status, await opened.clone().text()).toBe(200);
    const view = (
      await readJson<{ data: { roomId: string; actor: { id: string } } }>(
        await h.request(`${projectBase}/room`, guest()),
      )
    ).data;
    const guards = {
      expectedRoomId: view.roomId,
      expectedProjectId: project.id,
      expectedActorId: view.actor.id,
    };
    // Typing is a room write past the Project read guard, at both addresses.
    for (const path of [
      `${projectBase}/room/typing`,
      `${projectBase}/channels/${view.roomId}/typing`,
    ]) {
      const typed = await h.request(
        path,
        send('POST', {
          ...guards,
          clientId: crypto.randomUUID(),
          typing: true,
        }),
      );
      expect(typed.status, `${path}: ${await typed.clone().text()}`).toBe(200);
    }
    const members = await h.request(`${projectBase}/room/members`, guest());
    expect(members.status, await members.clone().text()).toBe(200);
    const live = await h.request(
      `${projectBase}/rooms/live?channel=${view.roomId}&client=${crypto.randomUUID()}`,
      guest(),
    );
    expect(live.status).toBe(200);
    const first = new TextDecoder().decode(
      (await live.body!.getReader().read()).value,
    );
    expect(first).toContain('event: subscribed');
    await live.body?.cancel().catch(() => {});
    // Typing is not a wildcard: another leaf of that name is still refused.
    expect(
      (
        await h.request(
          `${projectBase}/room/typing/extra`,
          send('POST', guards),
        )
      ).status,
    ).toBe(403);
  });

  // An open room stream asks, before each frame, whether its member is
  // still who it opened as and still a member: the owner's next message
  // never reaches a member removed from the Project, a member whose phone
  // was removed, or a phone the record now names as somebody else's.
  test.each([
    'removed from the Project',
    'their phone removed',
    'their phone answered as someone else’s',
  ] as const)(
    'Project Room live: an open stream ends with revoked once its member is %s',
    async (change) => {
      const h = await setup();
      const { project, scope, credential, guest } = await h.shareWithGuestAdmin(
        'live-change',
        'Live Change',
      );
      const projectBase = '/api/projects/live-change';
      const post = (
        headers: (init?: RequestInit) => RequestInit,
        path: string,
        value: unknown,
      ) =>
        h.request(
          path,
          headers({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(value),
          }),
        );
      const opened = await post(guest, `${projectBase}/room/init`, {
        expectedProjectId: project.id,
      });
      expect(opened.status, await opened.clone().text()).toBe(200);
      const roomId = (await readJson<{ data: { roomId: string } }>(opened)).data
        .roomId;
      const ownerActor = (
        await readJson<{ data: { actor: { id: string } } }>(
          await h.request(`${projectBase}/room`, h.ownerHeaders()),
        )
      ).data.actor.id;
      const say = async (text: string) => {
        const sent = await post(
          h.ownerHeaders,
          `${projectBase}/room/messages`,
          {
            expectedRoomId: roomId,
            expectedProjectId: project.id,
            expectedActorId: ownerActor,
            intentId: crypto.randomUUID(),
            text,
          },
        );
        expect(sent.status, await sent.clone().text()).toBe(200);
      };
      const live = await h.request(
        `${projectBase}/rooms/live?channel=${roomId}&client=${crypto.randomUUID()}`,
        guest(),
      );
      expect(live.status).toBe(200);
      const reader = live.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const until = async (marker: string) => {
        const deadline = Date.now() + 8_000;
        while (!text.includes(marker)) {
          const chunk = await Promise.race([
            reader.read().catch(() => ({ done: true as const })),
            new Promise<'timeout'>((resolve) =>
              setTimeout(
                () => resolve('timeout'),
                Math.max(0, deadline - Date.now()),
              ),
            ),
          ]);
          if (chunk === 'timeout')
            throw new Error(
              `Missing ${marker}; received ${JSON.stringify(text.slice(-400))}`,
            );
          if (chunk.done) break;
          text += decoder.decode(chunk.value, { stream: true });
        }
        const seen = text;
        text = '';
        return seen;
      };
      const restore: Array<() => void> = [];
      try {
        await until('event: subscribed');
        await say('Before the change');
        expect(await until('Before the change'), 'control').toContain(
          'Before the change',
        );
        const pairing = h.security.devicePairing;
        const deviceId = pairing.identifyDevice(credential)!.id;
        if (change === 'removed from the Project') {
          const guestId = deploymentAccountPrincipal(
            PROVIDER_ISSUER,
            GUEST_SUBJECT,
            'Guest Person',
          ).id;
          const member = (
            await readJson<{
              data: {
                members: { principal: { id: string }; revision: number }[];
              };
            }>(await h.request(`${projectBase}/access`, h.ownerHeaders()))
          ).data.members.find((entry) => entry.principal.id === guestId)!;
          const removed = await post(
            h.ownerHeaders,
            `${projectBase}/access/members`,
            {
              scope,
              principalId: guestId,
              revision: member.revision,
              role: 'viewer',
              status: 'revoked',
            },
          );
          expect(removed.status, await removed.clone().text()).toBe(200);
        } else if (change === 'their phone removed') {
          pairing.revokeDevice(deviceId, 'operator-credential');
        } else {
          // No answer moves a member's phone to another person yet, so the
          // record says it directly: the phone is now another account's.
          const identify = pairing.identifyDevice.bind(pairing);
          const spy = vi
            .spyOn(pairing, 'identifyDevice')
            .mockImplementation((candidate) => {
              const device = identify(candidate);
              if (!device || device.id !== deviceId) return device;
              return {
                ...device,
                principalBinding: {
                  ...device.principalBinding!,
                  subject: 'someone-else',
                },
              } as typeof device;
            });
          restore.push(() => spy.mockRestore());
        }
        await say('After the change');
        const after = await until('event: revoked');
        expect(after, 'ended for the member').toContain('event: revoked');
        expect(after, 'the owner’s next message').not.toContain(
          'After the change',
        );
      } finally {
        for (const undo of restore) undo();
        await reader.cancel().catch(() => {});
      }
    },
  );

  // This fixture's sign-in provider cannot re-read a session live, so a
  // stream of its member asks it nothing per frame: it ends itself within
  // five minutes instead, announced, and the next connection asks afresh.
  // The operator's credential is asked per frame and is never bounded.
  test('a stream of a member whose sign-in cannot be re-read ends itself within five minutes, announced; the operator’s stays', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
      shouldAdvanceTime: true,
    });
    try {
      const h = await setup();
      const { guest } = await h.shareWithGuestAdmin('bounded', 'Bounded');
      const open = async (init: RequestInit) => {
        const response = await h.request('/events', init);
        expect(response.status).toBe(200);
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let text = '';
        const until = async (marker: string) => {
          while (!text.includes(marker)) {
            const chunk = await reader.read();
            if (chunk.done) return { ended: true, text };
            text += decoder.decode(chunk.value, { stream: true });
          }
          return { ended: false, text };
        };
        await until('data:');
        return { until, cancel: () => reader.cancel().catch(() => {}) };
      };
      const member = await open(guest());
      const operator = await open(h.operatorHeaders());
      try {
        await vi.advanceTimersByTimeAsync(PLANNED_STREAM_LIFETIME_MS);
        const ended = await member.until('never-sent');
        expect(ended.ended, 'the member’s stream ended').toBe(true);
        expect(ended.text).toContain(`event: ${SSE_PLANNED_RECONNECT_EVENT}`);
        h.eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, {
          source: 'config',
          marker: 'operator-still-here',
        });
        const still = await operator.until('operator-still-here');
        expect(still.ended, 'the operator’s stream stays').toBe(false);
        expect(still.text).not.toContain(SSE_PLANNED_RECONNECT_EVENT);
      } finally {
        await member.cancel();
        await operator.cancel();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  describe.each(['/rooms/live', '/room/events'] as const)(
    'Project Room stream %s, for somebody signed in with an account',
    (kind) => {
      const OWNER_SUBJECT = 'owner-person';
      /** One person watching the room, and another who can post in it. */
      async function watch(who: 'member' | 'owner') {
        const h = await setup();
        const { project, guest } = await h.shareWithGuestAdmin(
          'watched-project',
          'Watched Project',
        );
        const base = '/api/projects/watched-project';
        const json = (value: unknown) => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(value),
        });
        const opened = await h.request(
          `${base}/room/init`,
          guest(json({ expectedProjectId: project.id })),
        );
        expect(opened.status, await opened.clone().text()).toBe(200);
        const [watcher, poster] =
          who === 'member' ? [guest, h.ownerHeaders] : [h.ownerHeaders, guest];
        const poses = await h.request(`${base}/room`, poster());
        expect(poses.status, await poses.clone().text()).toBe(200);
        const view = (
          await readJson<{ data: { roomId: string; actor: { id: string } } }>(
            poses,
          )
        ).data;
        const connect = () =>
          h.request(
            kind === '/rooms/live'
              ? `${base}/rooms/live?channel=${view.roomId}&client=${crypto.randomUUID()}`
              : `${base}/room/events`,
            watcher(),
          );
        const response = await connect();
        expect(response.status).toBe(200);
        const reader = response.body!.getReader();
        const seen = { text: '', ended: false };
        const reading = (async () => {
          try {
            for (;;) {
              const next = await reader.read();
              if (next.done) break;
              seen.text += new TextDecoder().decode(next.value);
            }
          } catch {
            // A cut connection ends it too.
          }
          seen.ended = true;
        })();
        // The last of the frames a stream opens with, so none is on its way.
        await vi.waitFor(() =>
          expect(seen.text).toContain(
            kind === '/rooms/live' ? 'event: agents' : 'event: presence',
          ),
        );
        const flag = join(
          h.homeDir,
          `silent-${who === 'member' ? GUEST_SUBJECT : OWNER_SUBJECT}`,
        );
        return {
          h,
          seen,
          reading,
          connect,
          stop: () => reader.cancel().catch(() => {}),
          post: async (text: string) => {
            const posted = await h.request(
              `${base}/room/messages`,
              poster(
                json({
                  expectedRoomId: view.roomId,
                  expectedProjectId: project.id,
                  expectedActorId: view.actor.id,
                  intentId: crypto.randomUUID(),
                  text,
                }),
              ),
            );
            expect(posted.status, await posted.clone().text()).toBe(200);
          },
          /** The watcher's sign-in service stops, or starts, answering. */
          silence: (on: boolean) =>
            on ? writeFileSync(flag, '') : rmSync(flag, { force: true }),
        };
      }
      const news = kind === '/rooms/live' ? 'event: append' : '"lastSeq":1';

      test('goes on when the sign-in service of the member answers again in time', async () => {
        const w = await watch('member');
        w.silence(true);
        await w.post('written meanwhile');
        // real-time: a negative assertion inside the first pauses.
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(w.seen.ended).toBe(false);
        expect(w.seen.text).not.toContain(news);
        w.silence(false);
        await vi.waitFor(() => expect(w.seen.text).toContain(news), {
          timeout: 5_000,
        });
        expect(w.seen.text).not.toContain('revoked');
        expect(w.seen.ended).toBe(false);
        await w.stop();
      });

      test('closes without a word when the sign-in service of the member stays silent, and reconnecting is an outage', async () => {
        giveUpSoon();
        const w = await watch('member');
        w.silence(true);
        await w.post('written meanwhile');
        await w.reading;
        expect(w.seen.text).not.toContain('revoked');
        expect(w.seen.text).not.toContain(news);
        expect((await w.connect()).status).toBe(503);
      });

      test('the owner at the computer reads on while the sign-in service of their account is silent', async () => {
        giveUpSoon();
        const w = await watch('owner');
        w.silence(true);
        await w.post('written meanwhile');
        await vi.waitFor(() => expect(w.seen.text).toContain(news), {
          timeout: 5_000,
        });
        expect(w.seen.ended).toBe(false);
        expect((await w.connect()).status).toBe(200);
        await w.stop();
      });
    },
  );

  test('Project Room message actions: an account-bound member reacts, edits, deletes and shares a file through the production mount (#4796, #4797, #4812)', async () => {
    const h = await setup();
    const { project, guest } = await h.shareWithGuestAdmin(
      'activity-project',
      'Activity Project',
    );
    const room = '/api/projects/activity-project/room';
    const send = (method: string, value: unknown) =>
      guest({
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
      });
    const opened = await h.request(
      `${room}/init`,
      send('POST', { expectedProjectId: project.id }),
    );
    expect(opened.status, await opened.clone().text()).toBe(200);
    const view = (
      await readJson<{ data: { roomId: string; actor: { id: string } } }>(
        await h.request(room, guest()),
      )
    ).data;
    const guards = {
      expectedRoomId: view.roomId,
      expectedProjectId: project.id,
      expectedActorId: view.actor.id,
    };
    // A real PNG header, so the shared byte checks see matching bytes.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const uploaded = await h.request(
      `${room}/attachments`,
      send('POST', {
        ...guards,
        attachments: [
          {
            kind: 'image',
            name: 'shot.png',
            mimeType: 'image/png',
            size: png.length,
            dataUrl: `data:image/png;base64,${png.toString('base64')}`,
          },
        ],
      }),
    );
    expect(uploaded.status, await uploaded.clone().text()).toBe(200);
    const files = (await readJson<{ data: { id: string }[] }>(uploaded)).data;
    const posted = await h.request(
      `${room}/messages`,
      send('POST', {
        ...guards,
        intentId: crypto.randomUUID(),
        text: 'Draft copy',
        attachments: files,
      }),
    );
    expect(posted.status, await posted.clone().text()).toBe(200);
    const messageId = (await readJson<{ data: { messageId: string } }>(posted))
      .data.messageId;
    const file = await h.request(
      `${room}/attachments/${files[0]!.id}`,
      guest(),
    );
    expect(file.status, await file.clone().text()).toBe(200);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(png);
    for (const [leaf, body] of [
      ['reactions', { emoji: '👍', reacted: true }],
      ['edit', { intentId: crypto.randomUUID(), text: 'Final copy' }],
      ['delete', { intentId: crypto.randomUUID() }],
    ] as const) {
      const response = await h.request(
        `${room}/messages/${messageId}/${leaf}`,
        send('POST', { ...guards, ...body }),
      );
      expect(response.status, `${leaf}: ${await response.clone().text()}`).toBe(
        200,
      );
    }
    const history = await readJson<{
      data: { messages: { text: string; deletedAt?: string }[] };
    }>(await h.request(`${room}/messages`, guest()));
    expect(history.data.messages).toEqual([
      expect.objectContaining({ text: '', deletedAt: expect.any(String) }),
    ]);
    // The deleted message's file is withheld with it.
    expect(
      (await h.request(`${room}/attachments/${files[0]!.id}`, guest())).status,
    ).toBe(404);
    // Only the exact leaves are admitted past the Project read guard.
    for (const [method, path] of [
      ['POST', `${room}/messages/${messageId}/pin`],
      ['POST', `${room}/attachments/${files[0]!.id}`],
      ['PUT', `${room}/messages/${messageId}/edit`],
    ])
      expect(
        (await h.request(path, send(method, guards))).status,
        `${method} ${path}`,
      ).toBe(403);
  });

  test('Project Room production mount requires exact incarnation and independent transport and member actions', async () => {
    const h = await setup();
    const { project, scope, guest, credential } = await h.shareWithGuestAdmin(
      'room-project',
      'Room Project',
    );
    const base = '/api/projects/room-project/room';
    const post = (value: unknown) =>
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
      });
    expect((await h.request(base, guest())).status).toBe(404);
    expect(
      (
        await h.request(
          `${base}/init`,
          post({ expectedProjectId: 'wrong-incarnation' }),
        )
      ).status,
    ).toBe(409);
    expect((await h.request(base, guest())).status).toBe(404);
    const initialized = await h.request(
      `${base}/init`,
      post({ expectedProjectId: project.id }),
    );
    expect(initialized.status, await initialized.clone().text()).toBe(200);
    const identity = (
      await readJson<{
        data: { scope: ProjectMembershipScope; roomId: string };
      }>(initialized)
    ).data;
    expect(identity.scope).toEqual(scope);
    const retry = await h.request(
      `${base}/init`,
      post({ expectedProjectId: project.id }),
    );
    expect((await readJson<{ data: unknown }>(retry)).data).toEqual(identity);
    const discovered = await h.request(base, guest());
    expect(discovered.status).toBe(200);
    const view = (
      await readJson<{
        data: { actor: { id: string }; capabilities: { execute: boolean } };
      }>(discovered)
    ).data;
    expect(view.capabilities.execute).toBe(false);
    const guard = {
      expectedProjectId: project.id,
      expectedRoomId: identity.roomId,
      expectedActorId: view.actor.id,
    };
    const appended = await h.request(
      `${base}/messages`,
      post({
        ...guard,
        intentId: crypto.randomUUID(),
        text: 'Shared room message',
      }),
    );
    expect(appended.status, await appended.clone().text()).toBe(200);
    expect(
      (
        await h.request(
          `${base}/agents`,
          post({
            ...guard,
            intentId: crypto.randomUUID(),
            agentId: 'station',
            text: 'No compute grant',
          }),
        )
      ).status,
    ).toBe(403);
    for (const suffix of [
      '/init/extra',
      '/messages/extra',
      '/note/extra',
      '/agents/extra/reconcile/extra',
    ]) {
      expect(
        (
          await h.request(
            base + suffix,
            post({ expectedProjectId: project.id }),
          )
        ).status,
      ).toBe(403);
    }
    const anonymousMember = h.pairAccountBound('room-outsider', GUEST_GRANT);
    expect(
      (
        await h.request(
          base,
          h.guestHeaders(anonymousMember.credential, 'fixture_account=peer')(),
        )
      ).status,
    ).not.toBe(200);
    const rescope = await h.request(
      `/api/pairing/devices/${h.security.identifyDevice(credential)!.id}/scope`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: ['orchestration:read'] }),
      }),
    );
    expect(rescope.status, await rescope.clone().text()).toBe(200);
    expect((await h.request(base, guest())).status).toBe(200);
    expect(
      (
        await h.request(
          `${base}/messages`,
          post({
            ...guard,
            intentId: crypto.randomUUID(),
            text: 'Must not append',
          }),
        )
      ).status,
    ).toBe(403);
    const history = await h.request(`${base}/messages`, guest());
    expect(
      (await readJson<{ data: { messages: unknown[] } }>(history)).data
        .messages,
    ).toHaveLength(1);
  });

  // The owner at their own computer stays the owner with an account signed
  // in alongside (the operator credential is the operator, whatever account
  // cookie comes with it): they open a channel, write in it and ask an Agent.
  test('the owner with an account signed in opens a channel, writes in it and asks an Agent there', async () => {
    const h = await setup(true);
    const { project } = await h.shareWithGuestAdmin('owner-room', 'Owner Room');
    const root = join(h.homeDir, 'owner-room-workspace');
    mkdirSync(root);
    await h.projectService.updateProject('owner-room', {
      workingDirectory: root,
    });
    const base = '/api/projects/owner-room/room';
    const post = (value: unknown) =>
      h.ownerHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
      });
    const opened = await h.request(
      `${base}/init`,
      post({ expectedProjectId: project.id }),
    );
    expect(opened.status, await opened.clone().text()).toBe(200);
    const view = (
      await readJson<{
        data: {
          roomId: string;
          actor: { id: string };
          capabilities: { execute: boolean };
        };
      }>(await h.request(base, h.ownerHeaders()))
    ).data;
    expect(view.capabilities.execute).toBe(true);
    const guard = {
      expectedProjectId: project.id,
      expectedRoomId: view.roomId,
      expectedActorId: view.actor.id,
    };
    const written = await h.request(
      `${base}/messages`,
      post({ ...guard, intentId: crypto.randomUUID(), text: 'From the owner' }),
    );
    expect(written.status, await written.clone().text()).toBe(200);
    const asked = await h.request(
      `${base}/agents`,
      post({
        ...guard,
        intentId: crypto.randomUUID(),
        agentId: 'room-agent',
        text: 'The owner asks the room Agent',
      }),
    );
    expect(asked.status, await asked.clone().text()).toBe(200);
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  test('mounted Room Agent uses canonical orchestration, owner reads and selected answer publication without exposing private coordinates', async (testContext) => {
    const started = performance.now();
    const phases: Array<{ phase: string; ms: number }> = [];
    const phase = (name: string) => {
      if (phases.length === 24) phases.shift();
      phases.push({
        phase: name,
        ms: Math.round(performance.now() - started),
      });
    };
    testContext.onTestFinished(({ task }) => {
      if (task.result?.state === 'fail')
        console.warn(
          'Room Agent publication timeout phases',
          JSON.stringify(phases),
        );
    });
    phase('fixture:start');
    const h = await setup(true);
    phase('fixture:ready');
    const { project } = await h.shareWithGuestAdmin('agent-room', 'Agent Room');
    const shared = await h.graph.createTask({
      projectId: project.id,
      title: 'Explicit shared recap Task',
      description: 'PRIVATE DESCRIPTION',
    });
    await h.graph.createTask({
      projectId: project.id,
      title: 'PRIVATE RECAP TASK SENTINEL',
    });
    const portable = new ProjectManifestStore(h.homeDir, h.storage).readRecord(
      project.slug,
    )!;
    const taskShare = h.membership.sharedTasks.share({
      scope: {
        stationId: h.security.devicePairing.environmentId(),
        localProjectId: project.id,
        localProjectSlug: project.slug,
        portableProjectId: portable.id,
      },
      taskId: shared.id,
      taskCreatedAt: shared.createdAt,
      sharedBy: 'operator',
    });
    const root = join(h.homeDir, 'room-workspace');
    mkdirSync(root);
    await h.projectService.updateProject('agent-room', {
      workingDirectory: root,
    });
    // One of the owner's own devices, which may run commands here.
    const compute = h.pairOwnDevice(
      'room-compute',
      `${GUEST_GRANT} coding:exec`,
    );
    const device = h.ownDeviceHeaders(compute.credential);
    const base = '/api/projects/agent-room/room';
    const post = (value: unknown) =>
      device({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
      });
    expect(
      (await h.request(`${base}/init`, post({ expectedProjectId: project.id })))
        .status,
    ).toBe(200);
    const view = (
      await readJson<{
        data: {
          roomId: string;
          actor: { id: string };
          capabilities: { execute: boolean };
        };
      }>(await h.request(base, device()))
    ).data;
    expect(view.capabilities.execute).toBe(true);
    const guard = {
      expectedProjectId: project.id,
      expectedRoomId: view.roomId,
      expectedActorId: view.actor.id,
    };
    const input = {
      ...guard,
      intentId: crypto.randomUUID(),
      agentId: 'room-agent',
      text: 'Answer this room request',
    };
    const response = await h.request(`${base}/agents`, post(input));
    expect(response.status, await response.clone().text()).toBe(200);
    const handle = (
      await readJson<{ data: { requestId: string; state: string } }>(response)
    ).data;
    expect(handle.state, JSON.stringify(handle)).toBe('started');
    expect(handle).not.toHaveProperty('sessionId');
    expect(handle).not.toHaveProperty('executionCorrelationId');
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledTimes(1);
    const sessionId = h.start.mock.calls[0][0].threadId;
    expect(h.start.mock.calls[0][0].metadata?.userId).toBe(view.actor.id);
    expect(h.send.mock.calls[0][0].input).toContain('Answer this room request');
    const context = String(h.send.mock.calls[0][0].input);
    const taskEvidence = JSON.parse(context.split('\n')[0]!).tasks;
    expect(taskEvidence).toMatchObject({
      coverage: 'shared_subset',
      items: [
        {
          taskId: shared.id,
          taskCreatedAt: shared.createdAt,
          shareId: taskShare.shareId,
          title: shared.title,
          status: 'todo',
        },
      ],
    });
    expect(context).not.toMatch(/PRIVATE|childCount/);

    expect((await h.request(`${base}/agents`, post(input))).status).toBe(200);
    expect(h.start).toHaveBeenCalledTimes(1);
    const events = {
      provider: 'claude',
      threadId: sessionId,
      invocationId: h.send.mock.calls[0][0].invocationId,
      createdAt: new Date().toISOString(),
      turnId: 'turn-1',
    };
    // The answer is published by the Room's publication watcher once the
    // persisted turn.completed reaches the event bus, not by the explicit
    // reconcile below. Await the Room's own commit notification rather than
    // polling reconcile under vitest's 1 s waitFor default: one reconcile
    // request alone can outlast that on a loaded CI runner.
    const roomEvents = await h.request(`${base}/events`, device());
    h.adapter.events.push({
      ...events,
      eventId: crypto.randomUUID(),
      method: 'turn.started',
      prompt: 'Room prompt',
    });
    h.adapter.events.push({
      ...events,
      eventId: crypto.randomUUID(),
      method: 'content.text-delta',
      itemId: 'answer',
      delta: 'Selected shared answer',
    });
    h.adapter.events.push({
      ...events,
      eventId: crypto.randomUUID(),
      method: 'turn.completed',
      finishReason: 'stop',
      outputText: 'Selected shared answer',
    });
    phase('publication:wait');
    await readRoomChangedAtLeast(roomEvents, 1);
    const reconciled = await h.request(
      `${base}/agents/${handle.requestId}/reconcile`,
      post(guard),
    );
    expect(reconciled.status, await reconciled.clone().text()).toBe(200);
    expect(
      (await readJson<{ data: { state: string } }>(reconciled)).data.state,
    ).toBe('published');
    phase('publication:complete');
    const history = (
      await readJson<{ data: { messages: { text: string }[] } }>(
        await h.request(`${base}/messages`, device()),
      )
    ).data;
    expect(history.messages.map((m) => m.text)).toEqual([
      'Selected shared answer',
    ]);
    expect(JSON.stringify(history)).not.toContain(sessionId);
    const pending = await h.request(
      `${base}/agents`,
      post({ ...input, intentId: crypto.randomUUID() }),
    );
    expect(pending.status, await pending.clone().text()).toBe(200);
    const pendingHandle = (
      await readJson<{ data: { requestId: string } }>(pending)
    ).data;
    const pendingSession = h.start.mock.calls[1][0].threadId;
    const nextEvents = {
      ...events,
      threadId: pendingSession,
      invocationId: h.send.mock.calls[1][0].invocationId,
    };
    h.adapter.events.push({
      ...nextEvents,
      eventId: crypto.randomUUID(),
      method: 'turn.started',
      prompt: 'Room prompt',
    });
    h.adapter.events.push({
      ...nextEvents,
      eventId: crypto.randomUUID(),
      method: 'content.text-delta',
      itemId: 'answer',
      delta: 'Must stay private',
    });
    h.adapter.events.push({
      ...nextEvents,
      eventId: crypto.randomUUID(),
      method: 'turn.completed',
      finishReason: 'stop',
      outputText: 'Must stay private',
    });
    const readAnswer = h.sessions!.sessionQueries.readAssistantTurn.bind(
      h.sessions!.sessionQueries,
    );
    // The publication watcher reads the selected answer once turn.completed is
    // persisted; that read narrows the compute grant mid-publication. Await
    // that exact point instead of polling reconcile under a 1 s default.
    let markNarrowed!: () => void;
    const answerReadAndNarrowed = new Promise<void>((resolve) => {
      markNarrowed = resolve;
    });
    const selectedRead = vi
      .spyOn(h.sessions!.sessionQueries, 'readAssistantTurn')
      .mockImplementation(async (...args) => {
        const answer = await readAnswer(...args);
        if (answer.status === 'found') {
          const narrowed = await h.request(
            `/api/pairing/devices/${h.security.devicePairing.identifyDevice(compute.credential)!.id}/scope`,
            h.operatorHeaders({
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ scope: GUEST_GRANT.split(' ') }),
            }),
          );
          expect(narrowed.status).toBe(200);
          markNarrowed();
        }
        return answer;
      });
    phase('revocation:wait');
    await answerReadAndNarrowed;
    const denied = await h.request(
      `${base}/agents/${pendingHandle.requestId}/reconcile`,
      post(guard),
    );
    expect(denied.status, await denied.clone().text()).toBe(403);
    phase('revocation:complete');
    expect(selectedRead).toHaveBeenCalled();
    selectedRead.mockRestore();
    const repromoted = await h.request(
      `/api/pairing/devices/${h.security.devicePairing.identifyDevice(compute.credential)!.id}/scope`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: [...GUEST_GRANT.split(' '), 'coding:exec'],
        }),
      }),
    );
    expect(repromoted.status).toBe(200);
    h.beforeSessionResolve(async () => {
      const denied = await h.request(
        `/api/pairing/devices/${h.security.devicePairing.identifyDevice(compute.credential)!.id}/scope`,
        h.operatorHeaders({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: GUEST_GRANT.split(' ') }),
        }),
      );
      expect(denied.status).toBe(200);
    });
    const fenced = await h.request(
      `${base}/agents`,
      post({ ...input, intentId: crypto.randomUUID() }),
    );
    expect(fenced.status, await fenced.clone().text()).toBe(403);
    expect(h.start).toHaveBeenCalledTimes(2);
    expect(h.send).toHaveBeenCalledTimes(2);

    const afterRevocation = await h.request(`${base}/messages`, device());
    expect(
      (
        await readJson<{ data: { messages: { text: string }[] } }>(
          afterRevocation,
        )
      ).data.messages.map((m) => m.text),
    ).toEqual(['Selected shared answer']);
    const other = h.pairAccountBound(
      'other-room-account',
      `${GUEST_GRANT} coding:exec`,
    );
    expect(
      (
        await h.request(
          `${base}/agents/${handle.requestId}`,
          h.guestHeaders(other.credential, 'fixture_account=peer')(),
        )
      ).status,
    ).not.toBe(200);
  });

  test('a member never runs an Agent in a channel, whatever their role and device allow', async () => {
    const h = await setup(true);
    const { project } = await h.shareWithGuestAdmin('agent-room', 'Agent Room');
    const root = join(h.homeDir, 'room-workspace');
    mkdirSync(root);
    await h.projectService.updateProject('agent-room', {
      workingDirectory: root,
    });
    const compute = h.pairAccountBound('room-compute', GUEST_GRANT);
    const promoted = await h.request(
      `/api/pairing/devices/${h.security.devicePairing.identifyDevice(compute.credential)!.id}/scope`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: [...GUEST_GRANT.split(' '), 'coding:exec'],
        }),
      }),
    );
    expect(promoted.status, await promoted.clone().text()).toBe(200);
    const person = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      GUEST_SUBJECT,
      'Guest Person',
    );
    const group = await h.request(
      `/api/pairing/people/${encodeURIComponent(person.id)}/group`,
      h.operatorHeaders({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ group: 'admin' }),
      }),
    );
    expect(group.status, await group.clone().text()).toBe(200);
    expect(h.security.resolveGrantedScope(compute.credential)).toContain(
      'coding:exec',
    );
    const guest = h.guestHeaders(compute.credential);
    const base = '/api/projects/agent-room/room';
    const json = (value: unknown): RequestInit => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
    type View = {
      data: {
        roomId: string;
        actor: { id: string };
        capabilities: Record<string, boolean>;
      };
    };
    expect(
      (
        await h.request(
          `${base}/init`,
          guest(json({ expectedProjectId: project.id })),
        )
      ).status,
    ).toBe(200);
    const member = (await readJson<View>(await h.request(base, guest()))).data;
    expect(member.capabilities).toEqual({
      view: true,
      discuss: true,
      edit: true,
      execute: false,
    });
    const memberGuard = {
      expectedProjectId: project.id,
      expectedRoomId: member.roomId,
      expectedActorId: member.actor.id,
    };
    const ask = (guard: object) => ({
      ...guard,
      intentId: crypto.randomUUID(),
      agentId: 'room-agent',
      text: 'Answer this room request',
    });
    const refused = await h.request(
      `${base}/agents`,
      guest(json(ask(memberGuard))),
    );
    expect(refused.status, await refused.clone().text()).toBe(403);
    expect(h.start).not.toHaveBeenCalled();

    // What they write that names an Agent is a message like any other.
    const text = '@Room Agent which limit is right?';
    const said = await h.request(
      `${base}/messages`,
      guest(json({ ...memberGuard, intentId: crypto.randomUUID(), text })),
    );
    expect(said.status, await said.clone().text()).toBe(200);
    expect(h.start).not.toHaveBeenCalled();
    const seen = await readJson<{ data: { messages: { text: string }[] } }>(
      await h.request(`${base}/messages`, h.operatorHeaders()),
    );
    expect(seen.data.messages.map((message) => message.text)).toEqual([text]);

    // The owner notices nothing, and nobody else touches the owner's run.
    const owner = (
      await readJson<View>(await h.request(base, h.operatorHeaders()))
    ).data;
    expect(owner.capabilities.execute).toBe(true);
    const ran = await h.request(
      `${base}/agents`,
      h.operatorHeaders(
        json(ask({ ...memberGuard, expectedActorId: owner.actor.id })),
      ),
    );
    expect(ran.status, await ran.clone().text()).toBe(200);
    expect(h.start).toHaveBeenCalledTimes(1);
    const { requestId } = (await readJson<{ data: { requestId: string } }>(ran))
      .data;
    for (const operation of ['cancel', 'reconcile']) {
      const touched = await h.request(
        `${base}/agents/${requestId}/${operation}`,
        guest(json(memberGuard)),
      );
      expect(touched.status, operation).toBe(403);
    }
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  test('a member can’t go on with a conversation that their earlier channel run left behind', async () => {
    // Before only the owner ran Agents in channels, a member's request made a
    // conversation of their own: owned by them, on the owner's engine and folder.
    const h = await setup(true);
    await h.shareWithGuestAdmin('agent-room', 'Agent Room');
    const root = join(h.homeDir, 'room-workspace');
    mkdirSync(root);
    await h.projectService.updateProject('agent-room', {
      workingDirectory: root,
    });
    const compute = h.pairAccountBound('room-compute', GUEST_GRANT);
    const promoted = await h.request(
      `/api/pairing/devices/${h.security.devicePairing.identifyDevice(compute.credential)!.id}/scope`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: [...GUEST_GRANT.split(' '), 'coding:exec'],
        }),
      }),
    );
    expect(promoted.status, await promoted.clone().text()).toBe(200);
    const person = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      GUEST_SUBJECT,
      'Guest Person',
    );
    const group = await h.request(
      `/api/pairing/people/${encodeURIComponent(person.id)}/group`,
      h.operatorHeaders({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ group: 'admin' }),
      }),
    );
    expect(group.status, await group.clone().text()).toBe(200);
    expect(h.security.resolveGrantedScope(compute.credential)).toContain(
      'coding:exec',
    );
    const metadata = (userId: string) => ({
      userId,
      agentSlug: 'room-agent',
      executionAgentId: 'room-agent',
      connectionId: 'claude',
      projectSlug: 'agent-room',
    });
    // As such a run left it in the store: it can't be started like that now.
    const leftBehind = () => {
      const threadId = crypto.randomUUID();
      const at = '2026-01-01T00:00:00.000Z';
      h.agentEvents!.upsertSession({
        provider: 'claude',
        threadId,
        status: 'ready',
        cwd: root,
        createdAt: at,
        updatedAt: at,
      });
      h.agentEvents!.appendEvent({
        eventId: `${threadId}-start`,
        provider: 'claude',
        threadId,
        createdAt: at,
        method: 'session.started',
        sessionId: threadId,
        metadata: metadata(person.id),
      });
      return threadId;
    };
    const start = async (userId: string) => {
      const threadId = crypto.randomUUID();
      const outcome = await h.sessions!.startSessionInternal(
        {
          type: 'start-session',
          input: {
            threadId,
            provider: 'claude',
            cwd: root,
            persistSession: true,
            metadata: metadata(userId),
          },
        },
        { userId, clientOrigin: UNKNOWN_CLIENT_ORIGIN, fullAccessGrant: null },
        { commandId: crypto.randomUUID() },
      );
      return { threadId, outcome };
    };
    const json = (body: unknown): RequestInit => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const send = (threadId: string, userId: string) =>
      h
        .sessions!.dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: { threadId, input: 'And the next one?' },
          },
          { userId, clientOrigin: UNKNOWN_CLIENT_ORIGIN },
        )
        .then(
          () => 'sent',
          (error: { code?: string; message: string }) =>
            error.code ?? error.message,
        );

    // Nobody else starts one any more, and nothing reaches the engine.
    expect((await start(person.id)).outcome).toMatchObject({
      status: 'rejected',
      code: 'engine_owner_only',
    });
    const theirs = leftBehind();
    const refused = await h.request(
      `/api/orchestration/chat/${theirs}/continue`,
      h.guestHeaders(compute.credential)(
        json({
          message: 'And the next one?',
          clientTurnId: crypto.randomUUID(),
        }),
      ),
    );
    expect(
      [403, 404],
      `${refused.status} ${await refused.clone().text()}`,
    ).toContain(refused.status);
    // Whatever route it came by, the send itself is refused as well.
    expect(await send(theirs, person.id)).toBe('engine_owner_only');
    expect(h.start).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();

    // The same message goes through for the owner's own, so it was refused for
    // who asks and not for what it is.
    const own = await start('human:local:operator');
    expect(own.outcome.status, JSON.stringify(own.outcome)).toBe('accepted');
    expect(await send(own.threadId, 'human:local:operator')).toBe('sent');
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  // Only the Station's owner creates a Project: a person, a Project admin
  // included, reads their Project list and makes none.
  test('a Project admin lists their Projects but creates none; the owner creates one', async () => {
    const h = await setup();
    const { guest } = await h.shareWithGuestAdmin('demo', 'Demo');
    const before = (await h.projectService.listProjects()).length;
    const listed = await h.request('/api/projects', guest());
    expect(listed.status, await listed.clone().text()).toBe(200);
    const create = (name: string) => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const refused = await h.request(
      '/api/projects',
      guest(create('Made by a guest')),
    );
    // An account-bound device is refused by its own gate already.
    expect(refused.status).toBe(403);
    expect((await h.projectService.listProjects()).length).toBe(before);
    const made = await h.request(
      '/api/projects',
      h.ownerHeaders(create('Made by the owner')),
    );
    expect(made.status, await made.clone().text()).toBeLessThan(300);
    expect((await h.projectService.listProjects()).length).toBe(before + 1);
  });

  test('baseline: project read 200, then admin GET access 200 and the four exact POST leaves 200', async () => {
    const h = await setup();
    const { scope, guest } = await h.shareWithGuestAdmin('demo', 'Demo');

    // Prerequisite Project read through the real gate + real routes.
    const read = await h.request('/api/projects/demo', guest());
    expect(read.status, await read.clone().text()).toBe(200);

    const access = await h.request('/api/projects/demo/access', guest());
    expect(access.status, await access.clone().text()).toBe(200);
    const view = await readJson<{
      success: boolean;
      data: { members: unknown[] };
    }>(access);
    expect(view.success).toBe(true);
    expect(view.data.members.length).toBeGreaterThanOrEqual(2);

    const invited = await h.request(
      '/api/projects/demo/access/invitations',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          email: null,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      }),
    );
    expect(invited.status, await invited.clone().text()).toBe(200);
    const invitationId = (
      await readJson<{ data: { invitation: { id: string } } }>(invited)
    ).data.invitation.id;

    const revoked = await h.request(
      `/api/projects/demo/access/invitations/${invitationId}/revoke`,
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope }),
      }),
    );
    expect(revoked.status, await revoked.clone().text()).toBe(200);

    const changed = await h.request(
      '/api/projects/demo/access/members',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          principalId: deploymentAccountPrincipal(
            PROVIDER_ISSUER,
            GUEST_SUBJECT,
            'Guest Person',
          ).id,
          revision: 1,
          role: 'contributor',
          status: 'active',
        }),
      }),
    );
    // Self-demotion admin -> contributor still acknowledges.
    expect(changed.status, await changed.clone().text()).toBe(200);
  });

  test('somebody removed from a Project gets nothing of it on their approved browser and cannot return with an old link', async () => {
    const h = await setup();
    const left = await h.shareWithGuestAdmin('left', 'Left Project');
    const kept = await h.shareWithGuestAdmin('kept', 'Kept Project');
    // One browser, approved once, for both Projects.
    const guest = left.guest;
    const post = (
      headers: typeof guest | typeof h.ownerHeaders,
      path: string,
      value: unknown,
    ) =>
      h.request(
        path,
        headers({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(value),
        }),
      );
    const access = '/api/projects/left/access';
    const invite = async (
      headers: typeof guest | typeof h.ownerHeaders,
      role: string,
      email: string | null = null,
    ) => {
      const response = await post(headers, `${access}/invitations`, {
        scope: left.scope,
        email,
        role,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      return (
        await readJson<{
          data: { token: string; invitation: { id: string } };
        }>(response)
      ).data;
    };
    const accept = (token: string) =>
      post(guest, '/api/account-auth/accept-invitation', { token });
    const administration = async () =>
      (
        await readJson<{
          data: {
            members: {
              principal: { id: string };
              revision: number;
              role: string;
              status: string;
            }[];
            invitations: { id: string; status: string }[];
          };
        }>(await h.request(access, h.ownerHeaders()))
      ).data;
    const guestId = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      GUEST_SUBJECT,
      'Guest Person',
    ).id;
    const membership = async () =>
      (await administration()).members.find(
        ({ principal }) => principal.id === guestId,
      )!;
    const remove = async (extra: object = {}) =>
      post(h.ownerHeaders, `${access}/members`, {
        scope: left.scope,
        principalId: guestId,
        revision: (await membership()).revision,
        role: 'viewer',
        status: 'revoked',
        ...extra,
      });
    const opened = await post(guest, '/api/projects/left/room/init', {
      expectedProjectId: left.project.id,
    });
    expect(opened.status, await opened.clone().text()).toBe(200);
    const { roomId: room, actor } = (
      await readJson<{ data: { roomId: string; actor: { id: string } } }>(
        await h.request('/api/projects/left/room', guest()),
      )
    ).data;
    const say = (text: string) =>
      post(guest, '/api/projects/left/room/messages', {
        expectedRoomId: room,
        expectedProjectId: left.project.id,
        expectedActorId: actor.id,
        intentId: crypto.randomUUID(),
        text,
      });
    const said = await say('Before the removal');
    expect(said.status, await said.clone().text()).toBe(200);
    const reads = [
      '/api/projects/left',
      '/api/projects/left/access',
      '/api/projects/left/room',
      '/api/projects/left/room/members',
      `/api/projects/left/rooms/live?channel=${room}&client=${crypto.randomUUID()}`,
    ];
    const statuses = async () => {
      const seen: Record<string, number> = {};
      for (const path of reads) {
        const response = await h.request(path, guest());
        seen[path] = response.status;
        await response.body?.cancel();
      }
      return seen;
    };
    for (const [path, status] of Object.entries(await statuses()))
      expect(status, path).toBe(200);

    const old = await invite(h.ownerHeaders, 'admin');
    const sentByGuest = await invite(guest, 'viewer', 'friend@example.test');
    const somebodyElse = await invite(
      h.ownerHeaders,
      'viewer',
      'tom@example.test',
    );
    const removed = await remove();
    expect(removed.status, await removed.clone().text()).toBe(200);

    const refused = await accept(old.token);
    expect(refused.status).toBe(409);
    // The code of any used or expired link: it does not say why.
    expect(await readJson(refused)).toEqual({
      error: { code: 'project_access_invitation_invalid' },
    });
    expect((await membership()).status).toBe('revoked');
    for (const [path, status] of Object.entries(await statuses()))
      expect([403, 404], `${path}: ${status}`).toContain(status);
    expect([403, 404]).toContain((await say('After the removal')).status);
    const history = await h.request(
      '/api/projects/left/room/messages',
      h.ownerHeaders(),
    );
    expect(history.status, await history.clone().text()).toBe(200);
    const heard = await history.text();
    expect(heard).toContain('Before the removal');
    expect(heard).not.toContain('After the removal');

    // The same browser still opens the other Project, and only that one.
    const other = await h.request('/api/projects/kept', guest());
    expect(other.status, await other.clone().text()).toBe(200);
    const listed = await h.request('/api/projects', guest());
    expect(
      (await readJson<{ data: { slug: string }[] }>(listed)).data.map(
        ({ slug }) => slug,
      ),
    ).toEqual([kept.project.slug]);

    // A new invitation works again, with the role it names.
    const fresh = await invite(h.ownerHeaders, 'viewer');
    const back = await accept(fresh.token);
    expect(back.status, await back.clone().text()).toBe(200);
    expect(await membership()).toMatchObject({
      role: 'viewer',
      status: 'active',
    });

    // The owner may close what is still open in the same step.
    const onlyWithRemoval = await remove({
      status: 'active',
      cancelInvitations: true,
    });
    expect(onlyWithRemoval.status).toBe(409);
    const closed = await remove({ cancelInvitations: true });
    expect(closed.status, await closed.clone().text()).toBe(200);
    const { invitations } = await administration();
    const status = (id: string) =>
      invitations.find((invitation) => invitation.id === id)?.status;
    expect({
      old: status(old.invitation.id),
      sentByGuest: status(sentByGuest.invitation.id),
      somebodyElse: status(somebodyElse.invitation.id),
    }).toEqual({
      old: 'revoked',
      sentByGuest: 'revoked',
      somebodyElse: 'pending',
    });
  });

  // #3586: characterizes `accountMemberCaller` over the real composition.
  // An account session is held to membership on the Project read and the
  // catalogue alike; the operator keeps operator rules.
  test('member caller: a non-member account is refused the Project and the catalogue; a member reads its own; the operator reads all', async () => {
    const h = await setup();
    await h.shareWithGuestAdmin('demo', 'Demo');
    await h.projectService.createProject({ name: 'Private', slug: 'private' });
    const slugs = async (response: Response) => {
      expect(response.status, await response.clone().text()).toBe(200);
      const body = await readJson<{ data: { slug: string }[] }>(response);
      return body.data.map((project) => project.slug).sort();
    };
    const { credential: peerCredential } = h.pairAccountBound(
      'peer-kiosk',
      GUEST_GRANT,
      PEER_SUBJECT,
    );
    const peer = h.guestHeaders(peerCredential, 'fixture_account=peer');
    const peerRead = await h.request('/api/projects/demo', peer());
    expect(peerRead.status, await peerRead.clone().text()).toBe(404);
    expect(await slugs(await h.request('/api/projects', peer()))).toEqual([]);

    const { credential: guestCredential } = h.pairAccountBound(
      'guest-reader',
      GUEST_GRANT,
    );
    const guest = h.guestHeaders(guestCredential);
    const memberRead = await h.request('/api/projects/demo', guest());
    expect(memberRead.status, await memberRead.clone().text()).toBe(200);
    const unshared = await h.request('/api/projects/private', guest());
    expect(unshared.status, await unshared.clone().text()).toBe(404);
    expect(await slugs(await h.request('/api/projects', guest()))).toEqual([
      'demo',
    ]);

    const operatorRead = await h.request(
      '/api/projects/private',
      h.operatorHeaders(),
    );
    expect(operatorRead.status, await operatorRead.clone().text()).toBe(200);
    expect(
      await slugs(await h.request('/api/projects', h.operatorHeaders())),
    ).toEqual(['demo', 'private']);
  });

  test('passkey consent approves a member browser that can read its shared Project', async () => {
    const h = await setup(false, false, true);
    const shared = await h.shareWithGuestAdmin(
      'consent-project',
      'Consent Project',
    );
    const pairing = h.security.devicePairing;
    const operatorOffer = pairing.createOffer({
      endpoint: ORIGIN,
      scope: 'orchestration:read',
    });
    const operatorRequest = pairing.requestPairing({
      offerId: operatorOffer.offerId,
      proof: operatorOffer.challenge,
      deviceName: 'Owner browser',
      requesterPosition: 'unproven',
    });
    pairing.confirmRequest(
      operatorRequest.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: operatorRequest.matchNumber, mayDeny: true },
    );
    const owner = pairing.exchange({
      offerId: operatorOffer.offerId,
      proof: operatorOffer.challenge,
      requestId: operatorRequest.requestId,
    });
    const authenticator = new SoftwareAuthenticator();
    const enrollment = h.operatorPasskeys!;
    const opened = enrollment.createRequest({
      credential: owner.credential,
      deviceLabel: 'Owner browser',
      requester: {
        kind: 'paired-device',
        deviceId: owner.device.id,
        pairedAt: Date.now(),
        scope: owner.device.scope,
      },
    });
    enrollment.confirm(opened.code, owner.device.id);
    const registration = await enrollment.beginRegistration(
      opened.requestId,
      owner.credential,
    );
    await enrollment.finishRegistration(
      opened.requestId,
      owner.credential,
      authenticator.register(registration, {
        origin: 'https://station.example.test:8443',
      }),
      'Owner',
    );
    const sessions = h.operatorSessions!;
    const signIn = await sessions.options(
      sessions.renderNonce(owner.credential),
      owner.credential,
    );
    const signed = await sessions.complete(
      signIn.ceremonyId,
      owner.credential,
      authenticator.authenticate(signIn.options, {
        origin: 'https://station.example.test:8443',
      }),
    );
    const cookie = `__Host-station-device=${owner.credential}; __Host-station-operator=${signed.secret}`;
    const access = await h.request(
      '/.well-known/station/v1/pairing/access-request',
      {
        method: 'POST',
        headers: {
          cookie: 'fixture_account=guest',
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          deviceName: 'Member browser',
          showsMatchNumber: true,
          scope: 'orchestration:read orchestration:operate terminal:operate',
          requireAccountBinding: true,
        }),
      },
    );
    expect(access.status, await access.clone().text()).toBe(202);
    const pending = await readJson<DevicePairingAccessRequestResponse>(access);
    const requested = await h.request(
      `/api/pairing/requests/${pending.requestId}/account-consent`,
      {
        method: 'POST',
        headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: '{}',
      },
    );
    expect(requested.status, await requested.clone().text()).toBe(202);
    const { transaction } = await readJson<{ transaction: { id: string } }>(
      requested,
    );
    const consent = createConsentApp({
      channel: h.consentChannel,
      credentials: h.security,
      passkeys: h.operatorPasskeys,
      sessions,
    });
    const headers = {
      host: 'station.example.test:8443',
      origin: 'https://station.example.test:8443',
      cookie,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    };
    const page = await consent.request(`/consent/${transaction.id}`, {
      headers: {
        ...headers,
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('Read');
    expect(html).not.toContain('Terminal');
    expect(html).toContain('Station account');
    expect(html).toContain('<summary>Account details</summary>');
    expect(html).toContain('Account provider');
    expect(html).toContain('Account ID');
    const nonce = html.match(/name="nonce" value="([^"]+)"/)![1];
    const options = JSON.parse(
      html
        .match(/data-options="([^"]+)"/)![1]
        .replaceAll('&quot;', '"')
        .replaceAll('&amp;', '&'),
    );
    const decision = await consent.request(
      `/consent/${transaction.id}/decide`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          nonce,
          matchNumber: pending.matchNumber,
          response: authenticator.authenticate(options, {
            origin: 'https://station.example.test:8443',
            counter: 2,
          }),
        }),
      },
    );
    expect(decision.status, await decision.clone().text()).toBe(200);
    const exchange = await h.request(
      '/.well-known/station/v1/pairing/exchange',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          offerId: pending.offerId,
          proof: pending.proof,
          requestId: pending.requestId,
        }),
      },
    );
    expect(exchange.status, await exchange.clone().text()).toBe(200);
    const { credential } = await readJson<{ credential: string }>(exchange);
    const read = await h.request(
      '/api/projects/consent-project',
      h.guestHeaders(credential)(),
    );
    expect(read.status, await read.clone().text()).toBe(200);
    expect(pairing.identifyDevice(credential)?.scope).toBe(
      'orchestration:read',
    );
    expect(pairing.effectiveScope(credential)).toBe('orchestration:read');
    const guest = h.guestHeaders(credential);
    const invite = await h.request(
      '/api/projects/consent-project/access/invitations',
      guest({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          scope: shared.scope,
          email: null,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        }),
      }),
    );
    expect(invite.status).toBe(403);
    expect(await invite.json()).toMatchObject({
      error: { code: 'insufficient_scope' },
    });
    const terminal = await h.request(
      '/api/projects/consent-project/terminals/terminal-nope',
      guest({ method: 'DELETE' }),
    );
    expect(terminal.status).toBe(403);
    const execute = await h.request(
      '/api/orchestration/chat',
      guest({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    expect(execute.status).toBe(403);
  });

  test('browser-cookie exchange narrows an older account-bound offer independently', async () => {
    const h = await setup();
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: ORIGIN,
      scope: 'orchestration:read orchestration:operate terminal:operate',
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Legacy member browser',
      requesterPosition: 'unproven',
      accountCandidate: {
        issuer: PROVIDER_ISSUER,
        subject: GUEST_SUBJECT,
        displayName: 'Guest Person',
      },
      accountCandidateSessionId: `session-${GUEST_SUBJECT}`,
      requireAccountBinding: true,
    });
    const approved = await h.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          bindAccountIdentity: true,
          matchNumber: pending.matchNumber,
        }),
      }),
    );
    expect(approved.status, await approved.clone().text()).toBe(200);
    const exchange = await h.request(
      '/.well-known/station/v1/pairing/exchange',
      {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
          delivery: 'browser-cookie',
        }),
      },
    );
    expect(exchange.status, await exchange.clone().text()).toBe(200);
    expect(await exchange.json()).toMatchObject({
      device: { scope: 'orchestration:read' },
      delivery: 'browser-cookie',
    });
  });

  test('an app’s command is the owner’s; its route hides unreadable Projects and Tasks from people', async () => {
    const h = await setup();
    const { project } = await h.shareWithGuestAdmin('demo', 'Demo');
    const task = await h.graph.createTask({
      projectId: project.id,
      title: 'Private task',
    });
    const guest = h.signedInHeaders('guest');
    const peer = h.signedInHeaders('peer');
    const pluginDir = join(h.homeDir, 'plugins', 'demo');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'plugin.json'),
      JSON.stringify({
        name: 'demo',
        version: '1.0.0',
        commands: ['project', 'task'].map((requirement) => ({
          version: '1.0',
          id: `demo.${requirement}`,
          title: requirement,
          intent: { kind: 'navigate', surfaceId: 'plugins' },
          requires: [requirement],
        })),
      }),
    );
    const visibility = new PluginVisibilityService(h.homeDir);
    for (const subject of [GUEST_SUBJECT, PEER_SUBJECT]) {
      await visibility.grant(
        deploymentAccountPrincipal(PROVIDER_ISSUER, subject, 'Person').id,
        'demo',
      );
    }
    const artifact = capturePluginRuntimeArtifact(
      join(h.homeDir, 'plugins'),
      'demo',
    );
    if (!artifact) throw new Error('plugin artifact missing');
    let sequence = 0;
    const admit = async (
      caller: (extra?: RequestInit) => RequestInit,
      requirement: 'project' | 'task',
      context: Record<string, string>,
    ) => {
      const response = await h.request(
        '/api/plugins/demo/command-effects',
        caller({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            documentId: 'document-0001',
            documentKey: 'k'.repeat(43),
            requestId: `request-${String(++sequence).padStart(4, '0')}`,
            issuedAt: Date.now(),
            installationGeneration: pluginInstallationGeneration(artifact),
            commandId: `demo.${requirement}`,
            target: { kind: 'destination', destinationId: 'plugins' },
            context,
          }),
        }),
      );
      return { status: response.status, body: await response.json() };
    };
    // Running an app's command is the owner's: the gate answers everybody
    // else alike, whatever the Project or Task.
    for (const [caller, context] of [
      [guest, { taskId: task.id }],
      [peer, { taskId: task.id }],
      [peer, { taskId: 'unknown' }],
    ] as const)
      expect(await admit(caller, 'task', context)).toEqual({
        status: 403,
        body: STATION_OWNER_ONLY_SIGNED_IN,
      });
    // What the route behind the gate decides by itself.
    personGate.open = true;
    for (const [requirement, context, absent] of [
      ['project', { projectSlug: 'demo' }, { projectSlug: 'unknown' }],
      [
        'task',
        { taskId: task.id, projectSlug: 'demo' },
        { taskId: 'unknown', projectSlug: 'demo' },
      ],
      ['task', { taskId: task.id }, { taskId: 'unknown' }],
    ] as const) {
      const denied = await admit(peer, requirement, context);
      expect(denied.status, JSON.stringify(denied.body)).toBe(409);
      expect(denied.body).toEqual(
        (await admit(peer, requirement, absent)).body,
      );
      const allowed = await admit(guest, requirement, context);
      expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
    }
    personGate.open = false;
    for (const caller of [h.operatorHeaders, h.ownerAlongsideHeaders('peer')]) {
      const operator = await admit(caller, 'task', { taskId: task.id });
      expect(operator.status, JSON.stringify(operator.body)).toBe(200);
    }
  });

  test('account-bound pairing exchange refuses a provider session revoked after approval', async () => {
    const h = await setup();
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({ endpoint: ORIGIN });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'revoked-session-device',
      requesterPosition: 'unproven',
      accountCandidate: {
        issuer: PROVIDER_ISSUER,
        subject: GUEST_SUBJECT,
        displayName: 'Guest Person',
      },
      accountCandidateSessionId: `session-${GUEST_SUBJECT}`,
      requireAccountBinding: true,
    });
    const approved = await h.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bindAccountIdentity: true,
          matchNumber: pending.matchNumber,
        }),
      }),
    );
    expect(approved.status, await approved.clone().text()).toBe(200);

    await h.authentication.service.revokeSessionReference(
      `session-${GUEST_SUBJECT}`,
      new AbortController().signal,
    );
    const before = pairing.listDevices().length;
    const exchange = await h.request(
      '/.well-known/station/v1/pairing/exchange',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
        }),
      },
    );
    expect(exchange.status, await exchange.clone().text()).toBe(409);
    expect(await exchange.json()).toMatchObject({
      error: 'person_binding_unavailable',
    });
    expect(pairing.listDevices()).toHaveLength(before);
  });

  test('account-bound pairing exchange succeeds while the approved provider session remains current', async () => {
    const h = await setup();
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({ endpoint: ORIGIN });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'current-session-device',
      requesterPosition: 'unproven',
      accountCandidate: {
        issuer: PROVIDER_ISSUER,
        subject: GUEST_SUBJECT,
        displayName: 'Guest Person',
      },
      accountCandidateSessionId: `session-${GUEST_SUBJECT}`,
      requireAccountBinding: true,
    });
    const approved = await h.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bindAccountIdentity: true,
          matchNumber: pending.matchNumber,
        }),
      }),
    );
    expect(approved.status, await approved.clone().text()).toBe(200);

    const exchange = await h.request(
      '/.well-known/station/v1/pairing/exchange',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
        }),
      },
    );
    expect(exchange.status, await exchange.clone().text()).toBe(200);
    expect(await exchange.json()).toMatchObject({
      credential: expect.any(String),
      device: {
        principalBinding: {
          kind: 'account',
          issuer: PROVIDER_ISSUER,
          subject: GUEST_SUBJECT,
        },
      },
    });
  });

  test('ordinary Device approval does not inherit a request-only account candidate recheck', async () => {
    const h = await setup();
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({ endpoint: ORIGIN });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'device-only-approved-candidate',
      requesterPosition: 'unproven',
      accountCandidate: {
        issuer: PROVIDER_ISSUER,
        subject: GUEST_SUBJECT,
        displayName: 'Guest Person',
      },
      accountCandidateSessionId: `session-${GUEST_SUBJECT}`,
    });
    const approved = await h.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matchNumber: pending.matchNumber }),
      }),
    );
    expect(approved.status, await approved.clone().text()).toBe(200);

    // Account evidence can accompany a pairing-code request without the
    // operator choosing account binding. Its later revocation must not turn
    // the ordinary Device-only approval into an account-bound one.
    await h.authentication.service.revokeSessionReference(
      `session-${GUEST_SUBJECT}`,
      new AbortController().signal,
    );
    const exchange = await h.request(
      '/.well-known/station/v1/pairing/exchange',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
        }),
      },
    );
    expect(exchange.status, await exchange.clone().text()).toBe(200);
    const exchanged = await readJson<{
      credential: string;
      device: Record<string, unknown>;
    }>(exchange);
    expect(exchanged.credential).toEqual(expect.any(String));
    expect(exchanged.device).not.toHaveProperty('principalBinding');
  });

  test('account-bound exchange fails closed when its approval evidence is unavailable', async () => {
    const h = await setup();
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({ endpoint: ORIGIN });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'missing-account-evidence-device',
      requesterPosition: 'unproven',
      accountCandidate: {
        issuer: PROVIDER_ISSUER,
        subject: GUEST_SUBJECT,
        displayName: 'Guest Person',
      },
      accountCandidateSessionId: `session-${GUEST_SUBJECT}`,
      requireAccountBinding: true,
    });
    const approved = await h.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bindAccountIdentity: true,
          matchNumber: pending.matchNumber,
        }),
      }),
    );
    expect(approved.status, await approved.clone().text()).toBe(200);
    vi.spyOn(pairing, 'approvedAccountBindingForRequest').mockImplementation(
      () => {
        throw new DevicePairingError('invalid_request');
      },
    );

    const before = pairing.listDevices().length;
    const exchange = await h.request(
      '/.well-known/station/v1/pairing/exchange',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          offerId: offer.offerId,
          proof: offer.challenge,
          requestId: pending.requestId,
        }),
      },
    );
    expect(exchange.status, await exchange.clone().text()).toBe(400);
    expect(pairing.listDevices()).toHaveLength(before);
  });

  test('aborted account-bound exchange does not mint after an uncooperative provider finishes', async () => {
    const h = await setup();
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({ endpoint: ORIGIN });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'aborted-account-exchange-device',
      requesterPosition: 'unproven',
      accountCandidate: {
        issuer: PROVIDER_ISSUER,
        subject: GUEST_SUBJECT,
        displayName: 'Guest Person',
      },
      accountCandidateSessionId: `session-${GUEST_SUBJECT}`,
      requireAccountBinding: true,
    });
    const approved = await h.request(
      `/api/pairing/requests/${pending.requestId}/confirm`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bindAccountIdentity: true,
          matchNumber: pending.matchNumber,
        }),
      }),
    );
    expect(approved.status, await approved.clone().text()).toBe(200);

    const verified = await h.authentication.service.verifySessionReference(
      `session-${GUEST_SUBJECT}`,
      new AbortController().signal,
    );
    expect(verified.kind).toBe('authenticated');
    let providerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    let finishProvider!: (value: typeof verified) => void;
    const delayed = new Promise<typeof verified>((resolve) => {
      finishProvider = resolve;
    });
    vi.spyOn(
      h.authentication.service,
      'verifySessionReference',
    ).mockImplementation(async () => {
      providerStarted();
      // Deliberately ignore AbortSignal to model a slow provider adapter.
      return delayed;
    });

    const controller = new AbortController();
    const before = pairing.listDevices().length;
    const response = h.request('/.well-known/station/v1/pairing/exchange', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }),
    });
    await started;
    controller.abort();
    finishProvider(verified);

    let responseStatus: number | undefined;
    let rejection: unknown;
    try {
      responseStatus = (await response).status;
    } catch (error) {
      rejection = error;
    }
    if (responseStatus !== undefined) {
      expect(responseStatus).not.toBe(200);
    } else {
      // A canceled caller may stop receiving the response, but the rejection
      // must be the cancellation itself rather than a swallowed assertion.
      expect(rejection).toMatchObject({ name: 'AbortError' });
    }
    expect(pairing.listDevices()).toHaveLength(before);
  });

  test('layout management and personal subjects compose through real account credentials without sharing personal records', async () => {
    const h = await setup();
    const { scope, guest } = await h.shareWithGuestAdmin('lenses', 'Lenses');
    const send = (method: string, body: unknown) => ({
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const create = await h.request(
      '/api/projects/lenses/layouts',
      guest(send('POST', { slug: 'shared', name: 'Shared', config: {} })),
    );
    expect(create.status, await create.clone().text()).toBe(201);
    const cloned = await h.request(
      '/api/me/layouts/clone-project',
      guest(
        send('POST', {
          projectSlug: 'lenses',
          layoutSlug: 'shared',
          slug: 'mine',
        }),
      ),
    );
    expect(cloned.status, await cloned.clone().text()).toBe(201);
    expect((await h.request('/api/me/layouts/mine', guest())).status).toBe(200);
    expect(
      (
        await h.request(
          '/api/projects/lenses/layouts/shared',
          guest(send('PUT', { name: 'Renamed' })),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await h.request(
          '/api/projects/lenses/layout-policy',
          guest(send('PUT', { personalLayouts: 'off' })),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await h.request(
          '/api/projects/lenses/layout-policy',
          h.ownerHeaders(send('PUT', { personalLayouts: 'off' })),
        )
      ).status,
    ).toBe(200);
    expect((await h.request('/api/me/layouts/mine', guest())).status).toBe(404);
    expect(
      (
        await h.request(
          '/api/projects/lenses/layout-policy',
          h.ownerHeaders(send('PUT', { personalLayouts: 'project-panes' })),
        )
      ).status,
    ).toBe(200);
    expect((await h.request('/api/me/layouts/mine', guest())).status).toBe(200);

    const invited = await h.request(
      '/api/projects/lenses/access/invitations',
      h.ownerHeaders(
        send('POST', {
          scope,
          email: null,
          role: 'contributor',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      ),
    );
    expect(invited.status).toBe(200);
    const token = (await readJson<{ data: { token: string } }>(invited)).data
      .token;
    const peerDevice = h.pairAccountBound(
      'lens-peer',
      GUEST_GRANT,
      PEER_SUBJECT,
    );
    const peer = h.guestHeaders(peerDevice.credential, 'fixture_account=peer');
    expect(
      (
        await h.request(
          '/api/account-auth/accept-invitation',
          peer(send('POST', { token })),
        )
      ).status,
    ).toBe(200);
    expect((await h.request('/api/projects/lenses', peer())).status).toBe(200);
    expect(
      (
        await readJson<{ data: unknown[] }>(
          await h.request('/api/me/layouts', peer()),
        )
      ).data,
    ).toEqual([]);
    for (const [method, suffix, body] of [
      ['GET', '', undefined],
      ['PUT', '', { name: 'Stolen' }],
      ['DELETE', '', undefined],
      ['POST', '/clone', { slug: 'stolen' }],
    ] as const) {
      const init = body === undefined ? { method } : send(method, body);
      const exists = await h.request(
        `/api/me/layouts/mine${suffix}`,
        peer(init),
      );
      const missing = await h.request(
        `/api/me/layouts/absent${suffix}`,
        peer(init),
      );
      expect(exists.status).toBe(404);
      expect(await exists.text()).toBe(await missing.text());
    }
    expect(
      (
        await h.request(
          '/api/projects/lenses/layouts',
          peer(send('POST', { slug: 'denied', name: 'Denied' })),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await h.request(
          '/api/projects/lenses/layouts/shared',
          peer(send('PUT', { name: 'Denied' })),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await h.request(
          '/api/projects/lenses/layouts/shared',
          peer({ method: 'DELETE' }),
        )
      ).status,
    ).toBe(403);
    expect((await h.request('/api/me/layouts/mine', guest())).status).toBe(200);
    expect(
      (
        await h.request(
          '/api/projects/lenses/layouts/shared',
          guest({ method: 'DELETE' }),
        )
      ).status,
    ).toBe(200);
  });

  test('access refusal rechecks enable route scope once the request is under way', async () => {
    const h = await setup();
    const project = await h.projectService.createProject({
      name: 'Race',
      slug: 'race',
    });
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({ endpoint: ORIGIN, scope: GUEST_GRANT });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Home operator',
      requesterPosition: 'off-box',
    });
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const device = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
      locality: 'home-possession',
      mintKind: 'local-grant',
    });
    const headers = h.guestHeaders(device.credential, 'fixture_account=owner');
    const authenticate = h.authentication.service.authenticate.bind(
      h.authentication.service,
    );
    // Home possession is the owner's own proof, so the account signed in
    // alongside is asked about once, on arrival, and not again.
    let calls = 0;
    const spy = vi
      .spyOn(h.authentication.service, 'authenticate')
      .mockImplementation(async (request) => {
        const result = await authenticate(request);
        if (
          new URL(request.url).pathname === '/api/projects/race/access' &&
          ++calls === 1
        )
          pairing.setDeviceScope(
            device.device.id,
            ['orchestration:read'],
            operatorApproval,
          );
        return result;
      });
    let response: Response;
    try {
      response = await h.request('/api/projects/race/access', headers());
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(1);
    expect(response.status).toBe(403);
    expect((await readJson<{ details: unknown }>(response)).details).toEqual({
      sharing: 'undisclosed',
      canEnable: false,
    });
    expect(h.security.resolveGrantedScope(device.credential)).toBe(
      'orchestration:read',
    );
    const enable = await h.request(
      '/api/projects/race/access/enable',
      headers({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ localProjectId: project.id }),
      }),
    );
    expect(enable.status).toBe(403);
  });

  test('a refused access read says sharing is off only to a caller who can enable it (#4302)', async () => {
    const h = await setup();
    const fresh = await h.projectService.createProject({
      name: 'Fresh',
      slug: 'fresh',
    });
    await h.shareWithGuestAdmin('shared', 'Shared');
    const refusal = async (response: Response) => {
      expect(response.status, await response.clone().text()).toBe(403);
      const body = (await response.json()) as {
        error: { code: string };
        details?: unknown;
      };
      expect(body.error).toEqual({ code: 'project_access_forbidden' });
      return body.details;
    };

    // The Station's own computer (operator credential): sharing is off and
    // this caller can turn it on.
    expect(
      await refusal(
        await h.request('/api/projects/fresh/access', h.ownerHeaders()),
      ),
    ).toEqual({ sharing: 'off', canEnable: true });

    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: ORIGIN,
      scope: 'orchestration:read',
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Home read only',
      requesterPosition: 'off-box',
    });
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const paired = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
      locality: 'home-possession',
      mintKind: 'local-grant',
    });
    const readOnly = h.guestHeaders(paired.credential, 'fixture_account=owner');
    expect(
      await refusal(await h.request('/api/projects/fresh/access', readOnly())),
    ).toEqual({ sharing: 'undisclosed', canEnable: false });
    expect(
      (
        await h.request(
          '/api/projects/fresh/access/enable',
          readOnly({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ localProjectId: fresh.id }),
          }),
        )
      ).status,
    ).toBe(403);

    // The owner's own account on a paired phone without home possession:
    // told nothing about sharing, and told it cannot enable.
    const { credential: phoneCredential } = h.pairAccountBound(
      'owner-phone',
      GUEST_GRANT,
      'owner-person',
    );
    const phone = h.guestHeaders(phoneCredential, 'fixture_account=owner');
    expect(
      await refusal(await h.request('/api/projects/fresh/access', phone())),
    ).toEqual({ sharing: 'undisclosed', canEnable: false });
    // What the details promise holds: the same phone's enable is refused
    // and commits nothing.
    const enable = await h.request(
      '/api/projects/fresh/access/enable',
      phone({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ localProjectId: fresh.id }),
      }),
    );
    expect(enable.status).toBe(403);
    expect(
      await refusal(
        await h.request('/api/projects/fresh/access', h.ownerHeaders()),
      ),
    ).toEqual({ sharing: 'off', canEnable: true });

    // A non-member account gets the same answer for a shared Project as for
    // an unshared one, so the refusal doesn't reveal which is which.
    const { credential: peerCredential } = h.pairAccountBound(
      'peer-kiosk',
      GUEST_GRANT,
      PEER_SUBJECT,
    );
    const peer = h.guestHeaders(peerCredential, 'fixture_account=peer');
    for (const slug of ['fresh', 'shared', 'missing'])
      expect(
        await refusal(await h.request(`/api/projects/${slug}/access`, peer())),
      ).toEqual({ sharing: 'undisclosed', canEnable: false });

    // After the operator enables, the same read is the administration view.
    const enabled = await h.request(
      '/api/projects/fresh/access/enable',
      h.ownerHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ localProjectId: fresh.id }),
      }),
    );
    expect(enabled.status, await enabled.clone().text()).toBe(200);
    expect(
      (await h.request('/api/projects/fresh/access', h.ownerHeaders())).status,
    ).toBe(200);
  });

  test('enable-sharing stays operator-only and generic project mutation stays banned', async () => {
    const h = await setup();
    const { guest } = await h.shareWithGuestAdmin('locked', 'Locked');

    const enable = await h.request(
      '/api/projects/locked/access/enable',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ localProjectId: 'whatever' }),
      }),
    );
    expect(enable.status).toBe(403);

    const mutate = await h.request(
      '/api/projects/locked',
      guest({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed by guest' }),
      }),
    );
    expect(mutate.status).toBe(403);

    const nested = await h.request(
      '/api/projects/locked/access/nope',
      guest({ method: 'POST', body: '{}' }),
    );
    expect(nested.status).toBe(403);

    // A non-owner admin cannot transfer ownership either.
    const transfer = await h.request(
      '/api/projects/locked/access/transfer',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: (
            await readJson<{ data: { scope: unknown } }>(
              await h.request('/api/projects/locked/access', guest()),
            )
          ).data.scope,
          recipientId: 'human:deployment:does-not-matter',
        }),
      }),
    );
    expect(transfer.status).toBe(403);
  });

  test('a member’s own device may search, and reaches nothing beside it', async () => {
    const h = await setup();
    const { guest } = await h.shareWithGuestAdmin('bound-search', 'Search');
    const post = (path: string, body: unknown) =>
      h.request(
        path,
        guest({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    // The search itself answers (what it may show a member is proven in
    // runtime-routes-device-session-chat-principal.test.ts): this request is
    // refused by its own schema, not by a gate.
    expect((await post('/api/search', { query: 'release' })).status).toBe(400);
    for (const path of ['/api/search/read-message', '/api/search/anything']) {
      const beside = await post(path, { query: 'release' });
      expect(beside.status, path).toBe(403);
      expect(await beside.json(), path).toEqual({
        error: { code: 'account_bound_device_route_forbidden' },
      });
    }
  });

  test('an account member cannot cancel or retry repository acquisition', async () => {
    const h = await setup();
    await h.shareWithGuestAdmin('member-clone', 'Clone');
    for (const action of ['cancel', 'retry']) {
      const ask = (headers: (extra?: RequestInit) => RequestInit) =>
        h.request(
          '/api/projects/repository-acquisitions/22222222-2222-4222-8222-222222222222/' +
            action,
          headers({ method: 'POST' }),
        );
      const member = h.signedInHeaders('guest');
      await expectOwnerOnly(await ask(member), action);
      personGate.open = true;
      expect((await ask(member)).status, action).toBe(404);
      personGate.open = false;
      expect(
        (await ask(h.ownerAlongsideHeaders('guest'))).status,
        `${action} by the owner`,
      ).toBe(200);
    }
  });

  // Authoring a plugin writes to the owner's computer, so for now it is the
  // owner's: other people are stopped at the gate, on a device tied to their
  // account and signed in on one of the owner's. Behind the gate the rule of
  // Epic #2323 S2 stays proven: the Project guard bans member mutations except
  // this one exact leaf, into the Project's empty folder and nothing else.
  test('plugin scaffold: closed to everybody but the owner; its route lets a member scaffold an empty Project folder and nothing else', async () => {
    const h = await setup();
    const { guest } = await h.shareWithGuestAdmin('authoring', 'Authoring');
    const folder = h.projectService.getProject('authoring').workingDirectory!;
    expect(folder).toBeTruthy();
    const member = h.signedInHeaders('guest');
    const outsider = h.signedInHeaders('peer');
    const scaffold = (
      headers: (extra?: RequestInit) => RequestInit,
      name: string,
      path = '/api/projects/authoring/plugin-scaffold',
    ) =>
      h.request(
        path,
        headers({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
      );

    // Layer 1: the bound kiosk surface is unchanged.
    const byKiosk = await scaffold(guest, 'kiosk-plugin');
    expect(byKiosk.status).toBe(403);
    expect(await readJson(byKiosk)).toEqual({
      error: { code: 'account_bound_device_route_forbidden' },
    });

    for (const [name, person] of [
      ['member', member],
      ['outsider', outsider],
    ] as const) {
      await expectOwnerOnly(await scaffold(person, 'at-the-gate'), name);
      await expectOwnerOnly(
        await h.request('/api/projects/authoring/plugin-scaffold', person()),
        `${name}, eligibility`,
      );
    }
    expect(existsSync(join(folder, 'plugin.json'))).toBe(false);
    personGate.open = true;

    // A signed-in account that is not a member: the Project does not exist
    // for it, and nothing is written.
    const byOutsider = await scaffold(outsider, 'outsider-plugin');
    expect(byOutsider.status).toBe(404);
    // I4: the read twin is guarded the same way; a non-member learns
    // nothing about the folder, not even whether it is empty.
    const outsiderEligibility = await h.request(
      '/api/projects/authoring/plugin-scaffold',
      outsider(),
    );
    expect(outsiderEligibility.status).toBe(404);
    expect(await outsiderEligibility.text()).not.toContain('eligible');
    expect(existsSync(join(folder, 'plugin.json'))).toBe(false);

    // Layer 2: the guard lets a member through this exact leaf only.
    for (const path of [
      '/api/projects/authoring/plugin-scaffold/',
      '/api/projects/authoring/plugin-scaffold/extra',
      '/api/projects/authoring/plugin-scaffold%2Fextra',
    ]) {
      const sibling = await scaffold(member, 'sibling-plugin', path);
      expect(sibling.status, path).toBe(403);
      expect(await readJson(sibling), path).toEqual({
        success: false,
        error: 'Project mutation is forbidden',
      });
    }
    const rename = await h.request(
      '/api/projects/authoring',
      member({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed by member' }),
      }),
    );
    expect(rename.status).toBe(403);
    expect(existsSync(join(folder, 'plugin.json'))).toBe(false);

    // A member may read eligibility, then scaffold the empty folder.
    const eligible = await h.request(
      '/api/projects/authoring/plugin-scaffold',
      member(),
    );
    expect(eligible.status, await eligible.clone().text()).toBe(200);
    expect(
      (await readJson<{ data: { eligible: boolean } }>(eligible)).data,
    ).toEqual({ eligible: true });
    const byMember = await scaffold(member, 'member-plugin');
    expect(byMember.status, await byMember.clone().text()).toBe(201);
    expect(existsSync(join(folder, 'plugin.json'))).toBe(true);

    // The folder is no longer empty: a member cannot scaffold over it.
    // Put something of the operator's own in the folder too.
    writeFileSync(join(folder, 'operator-notes.md'), 'private');
    const again = await scaffold(member, 'another-plugin');
    expect(again.status).toBe(409);
    const refusal = await readJson<Record<string, unknown>>(again);
    expect(refusal.code).toBe('working-directory-not-empty');
    // D1: the refusal counts what is there and names none of it.
    expect(refusal.entryCount).toBeGreaterThan(1);
    expect(refusal).not.toHaveProperty('entries');
    expect(refusal).not.toHaveProperty('present');
    const text = JSON.stringify(refusal);
    for (const name of ['operator-notes.md', 'plugin.json', 'README.md', 'src'])
      expect(text, name).not.toContain(name);
    expect(
      JSON.parse(readFileSync(join(folder, 'plugin.json'), 'utf8')).name,
    ).toBe('member-plugin');
    personGate.open = false;

    // The owner authors a plugin, also with the member signed in alongside.
    const own = await h.projectService.createProject({
      name: 'Own',
      slug: 'own',
    });
    const byOwner = await scaffold(
      h.ownerAlongsideHeaders('guest'),
      'owner-plugin',
      '/api/projects/own/plugin-scaffold',
    );
    expect(byOwner.status, await byOwner.clone().text()).toBe(201);
    expect(existsSync(join(own.workingDirectory!, 'plugin.json'))).toBe(true);
  });

  test('the member scaffold exemption matches exactly one leaf', () => {
    expect(
      isProjectMemberPluginScaffold('POST', '/api/projects/a/plugin-scaffold'),
    ).toBe(true);
    for (const [method, path] of [
      ['GET', '/api/projects/a/plugin-scaffold'],
      ['PUT', '/api/projects/a/plugin-scaffold'],
      ['POST', '/api/projects/a/plugin-scaffold/'],
      ['POST', '/api/projects/a/plugin-scaffold/x'],
      ['POST', '/api/projects/a/b/plugin-scaffold'],
      ['POST', '/api/projects//plugin-scaffold'],
      ['POST', '/api/projects/a/plugin-scaffolds'],
      ['POST', '/api/projects/a/Plugin-Scaffold'],
      ['POST', '/prefix/api/projects/a/plugin-scaffold'],
      ['POST', '/api/projects/a/plugin-scaffold?x=/'],
      ['POST', '/api/projects/a'],
    ] as const) {
      expect(
        isProjectMemberPluginScaffold(method, path),
        `${method} ${path}`,
      ).toBe(false);
    }
  });

  test('plugin scaffold: a member cannot scaffold a Project they do not belong to', async () => {
    const h = await setup();
    await h.shareWithGuestAdmin('shared', 'Shared');
    const other = await h.projectService.createProject({
      name: 'Private',
      slug: 'private',
    });
    const folder = other.workingDirectory!;
    const member = h.signedInHeaders('guest');
    const scaffold = () =>
      h.request(
        '/api/projects/private/plugin-scaffold',
        member({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'intruder' }),
        }),
      );
    await expectOwnerOnly(await scaffold(), 'at the gate');
    personGate.open = true;
    expect((await scaffold()).status).toBe(404);
    expect(existsSync(join(folder, 'plugin.json'))).toBe(false);
    // I4: nor may they ask whether that Project's folder is empty.
    const eligibility = await h.request(
      '/api/projects/private/plugin-scaffold',
      member(),
    );
    expect(eligibility.status).toBe(404);
    expect(await eligibility.text()).not.toContain('eligible');
  });
  // A draft preview builds and runs code on the owner's computer, so for now
  // it is the owner's: other people are stopped at the gate. Behind the gate
  // the rule of Epic #2323 S3 stays proven: the Project read guard bans member
  // mutations and starting a draft lease is the one exact POST it lets a
  // member through. A non-member is refused before any draft handler runs, so
  // nothing is leased, watched, or built for them. A device tied to an account
  // (#488) is refused by its own list — asserted last.
  test('plugin draft preview: closed to everybody but the owner; its route lets a member lease and read, and starts nothing for a non-member', async () => {
    const h = await setup();
    const folder = join(directories[directories.length - 1], 'draft-folder');
    mkdirSync(folder);
    const { guest } = await h.shareWithGuestAdmin('drafts', 'Drafts', folder);
    const member = h.signedInHeaders('guest');
    const outsider = h.signedInHeaders('peer');

    for (const [method, path] of [
      ['POST', '/api/projects/drafts/plugin-draft/lease'],
      ['GET', '/api/projects/drafts/plugin-draft'],
      [
        'GET',
        `/api/projects/drafts/plugin-draft/generations/1/${'0'.repeat(32)}/bundle.js`,
      ],
    ] as const) {
      for (const person of [member, outsider])
        await expectOwnerOnly(
          await h.request(path, person({ method })),
          `${method} ${path}`,
        );
      personGate.open = true;
      const refused = await h.request(path, outsider({ method }));
      personGate.open = false;
      expect(refused.status, `${method} ${path}`).toBe(404);
      expect(await refused.text()).not.toContain('plugin-draft');
    }
    // Neither lease reached the draft service, and the owner reads it, also
    // with the member signed in alongside.
    personGate.open = true;
    for (const reader of [member, h.ownerAlongsideHeaders('guest')]) {
      const idle = await h.request(
        '/api/projects/drafts/plugin-draft',
        reader(),
      );
      expect(idle.status, await idle.clone().text()).toBe(200);
      expect((await readJson<{ state: string }>(idle)).state).toBe('idle');
    }

    const leased = await h.request(
      '/api/projects/drafts/plugin-draft/lease',
      member({ method: 'POST' }),
    );
    expect(leased.status, await leased.clone().text()).toBe(200);
    expect((await readJson<{ state: string }>(leased)).state).not.toBe('idle');

    // The exemption is that one leaf, not the draft family or the Project.
    const sibling = await h.request(
      '/api/projects/drafts/plugin-draft/lease/extra',
      member({ method: 'POST' }),
    );
    expect(sibling.status).toBe(403);
    const rename = await h.request(
      '/api/projects/drafts',
      member({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed by member' }),
      }),
    );
    expect(rename.status).toBe(403);
    personGate.open = false;

    // The restricted account-bound device surface is unchanged.
    const bound = await h.request('/api/projects/drafts/plugin-draft', guest());
    expect(bound.status).toBe(403);
  });

  // S3 verifier G9: the member exemption is exactly POST on the lease leaf.
  test('the member draft-lease exemption admits only POST on the exact leaf', () => {
    const lease = '/api/projects/drafts/plugin-draft/lease';
    expect(isProjectMemberDraftLease('POST', lease)).toBe(true);
    for (const method of ['DELETE', 'PUT', 'PATCH', 'GET'])
      expect(isProjectMemberDraftLease(method, lease), method).toBe(false);
    for (const path of [
      '/api/projects/drafts/plugin-draft',
      '/api/projects/drafts/plugin-draft/lease/extra',
      '/api/projects/drafts/x/plugin-draft/lease',
      '/api/projects//plugin-draft/lease',
    ])
      expect(isProjectMemberDraftLease('POST', path), path).toBe(false);
  });

  // S3 verifier G4: the production /events gate for plugin-draft revisions.
  // A subscriber that cannot read the Project never receives its revision
  // events; a member does. Malformed payloads and a membership read that
  // throws are denied, never relayed.
  test('combined stream applies Project membership to general events', async () => {
    const h = await setup(true);
    await h.shareWithGuestAdmin('combined-a', 'Combined A');
    const projectB = await h.projectService.createProject({
      name: 'Combined B',
      slug: 'combined-b',
    });
    const enabledB = await h.request(
      '/api/projects/combined-b/access/enable',
      h.ownerHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ localProjectId: projectB.id }),
      }),
    );
    expect(enabledB.status, await enabledB.clone().text()).toBe(200);
    const guestId = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      GUEST_SUBJECT,
      'Guest Person',
    ).id;
    for (const [threadId, userId] of [
      ['guest-thread', guestId],
      ['owner-thread', LOCAL_OPERATOR_PRINCIPAL_ID],
    ]) {
      h.agentEvents!.appendEvent({
        eventId: `${threadId}-start`,
        provider: 'claude',
        threadId,
        createdAt: '2026-01-01T00:00:00.000Z',
        method: 'session.started',
        sessionId: threadId,
        metadata: { userId },
      });
    }
    const member = await h.request(
      '/api/orchestration/events?includeGeneral=1',
      h.signedInHeaders('guest')(),
    );
    // The owner, with the same member signed in alongside.
    const owner = await h.request(
      '/api/orchestration/events?includeGeneral=1',
      h.ownerAlongsideHeaders('guest')(),
    );
    expect(member.status).toBe(200);
    expect(owner.status).toBe(200);
    expect(member.headers.get('X-Station-General-Stream')).toBe('1');
    const open = (response: Response) => {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let output = '';
      return {
        async until(marker: string) {
          while (!output.includes(marker)) {
            const part = await reader.read();
            if (part.done) throw new Error(`stream ended before ${marker}`);
            output += decoder.decode(part.value, { stream: true });
          }
          return output;
        },
        cancel: () => reader.cancel(),
      };
    };
    const a = open(member);
    const b = open(owner);
    try {
      await Promise.all([
        a.until('orchestration:caughtUp'),
        b.until('orchestration:caughtUp'),
      ]);
      for (const threadId of ['owner-thread', 'guest-thread']) {
        h.eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
          event: {
            eventId: `${threadId}-frame`,
            provider: 'claude',
            threadId,
            createdAt: '2026-01-01T00:00:01.000Z',
            method: 'content.text-delta',
            itemId: 'item',
            delta: `${threadId}-frame`,
          },
        });
      }
      h.eventBus.emit(SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT, {
        projectSlug: 'combined-a',
        draftId: 'allowed-a',
        generation: 1,
      });
      h.eventBus.emit(SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT, {
        projectSlug: 'combined-b',
        draftId: 'denied-b',
        generation: 1,
      });
      h.eventBus.emit(SERVER_EVENTS.INTERNAL_STOP_REDISPATCH_FAILED, {
        marker: 'denied-family',
      } as never);
      h.eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, {
        marker: 'combined-fence',
      });
      const [memberText, ownerText] = await Promise.all([
        a.until('combined-fence'),
        b.until('combined-fence'),
      ]);
      expect(memberText).toContain('allowed-a');
      expect(memberText).not.toContain('denied-b');
      expect(memberText).not.toContain('denied-family');
      expect(ownerText).toContain('allowed-a');
      expect(ownerText).toContain('denied-b');
      expect(ownerText).not.toContain('denied-family');
      expect(memberText).toContain('guest-thread-frame');
      expect(memberText).not.toContain('owner-thread-frame');
      expect(ownerText).toContain('owner-thread-frame');
    } finally {
      await Promise.all([a.cancel(), b.cancel()]);
    }
  });

  test('plugin draft revision events reach Project members only', async () => {
    const h = await setup();
    await h.shareWithGuestAdmin('drafts', 'Drafts');
    const subscribe = async (headers: (extra?: RequestInit) => RequestInit) => {
      const res = await h.request('/events', headers());
      // Never read an SSE body to its end here: it does not end.
      expect(res.status).toBe(200);
      return res;
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
    const read = (res: Response) =>
      readStreamUntil(res.body!, (text) => text.includes('"marker":"after"'));

    const member = await subscribe(h.signedInHeaders('guest'));
    const outsider = await subscribe(h.signedInHeaders('peer'));
    // The owner, with somebody signed in alongside who is no member.
    const owner = await subscribe(h.ownerAlongsideHeaders('peer'));
    await settle();
    h.eventBus.emit(SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT, {
      projectSlug: 'drafts',
      draftId: 'draft_member_probe',
      generation: 1,
    });
    h.eventBus.emit(SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT, {
      projectSlug: '',
      draftId: 'draft_empty_probe',
      generation: 1,
    });
    h.eventBus.emit(SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT, {
      draftId: 'draft_missing_probe',
      generation: 1,
    });
    await settle();
    h.eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, { marker: 'after' });
    const [memberStream, outsiderStream, ownerStream] = await Promise.all([
      read(member),
      read(outsider),
      read(owner),
    ]);
    expect(memberStream).toContain('draft_member_probe');
    expect(ownerStream).toContain('draft_member_probe');
    expect(outsiderStream).toContain('"marker":"after"');
    expect(outsiderStream).not.toContain('plugin-drafts:rebuilt');
    expect(outsiderStream).not.toContain('draft_member_probe');
    for (const stream of [memberStream, outsiderStream]) {
      expect(stream).not.toContain('draft_empty_probe');
      expect(stream).not.toContain('draft_missing_probe');
    }

    // A membership read that fails is a denial, not a relay.
    const failing = vi
      .spyOn(h.membership.service, 'requireProjectRead')
      .mockRejectedValue(new Error('membership store unreadable'));
    const second = await subscribe(h.signedInHeaders('guest'));
    await settle();
    h.eventBus.emit(SERVER_EVENTS.PLUGIN_DRAFTS_REBUILT, {
      projectSlug: 'drafts',
      draftId: 'draft_throw_probe',
      generation: 2,
    });
    await settle();
    h.eventBus.emit(SERVER_EVENTS.CONFIG_CHANGED, { marker: 'after' });
    const secondStream = await read(second);
    expect(failing).toHaveBeenCalled();
    expect(secondStream).not.toContain('draft_throw_probe');
    failing.mockRestore();
  });

  test('read-only rescope over the operator endpoint: GET yes, POST no; read+operate restores POST', async () => {
    const h = await setup();
    const { scope, credential, guest } = await h.shareWithGuestAdmin(
      'scoped',
      'Scoped',
    );
    const deviceId = h.security.devicePairing.identifyDevice(credential)?.id;
    expect(deviceId).toBeTruthy();

    const rescope = (scopeTokens: string[]) =>
      h.request(
        `/api/pairing/devices/${deviceId}/scope`,
        h.operatorHeaders({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: scopeTokens }),
        }),
      );

    // Baseline: the grant is exactly read+operate — no terminal, no
    // access:manage. Never the `standard` preset for guest management.
    expect(h.security.devicePairing.identifyDevice(credential)?.scope).toBe(
      GUEST_GRANT,
    );

    // Operator narrows to read-only through the existing HTTP endpoint.
    const narrowed = await rescope(['orchestration:read']);
    expect(narrowed.status, await narrowed.clone().text()).toBe(200);
    expect(
      (await h.request('/api/projects/scoped/access', guest())).status,
    ).toBe(200);
    expect(
      (
        await h.request(
          '/api/projects/scoped/access/invitations',
          guest({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              scope,
              email: null,
              role: 'viewer',
              expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            }),
          }),
        )
      ).status,
    ).toBe(403);

    // Operator restores the explicit read+operate grant: POST works again.
    const restored = await rescope(GUEST_GRANT.split(' '));
    expect(restored.status, await restored.clone().text()).toBe(200);
    expect(
      (
        await h.request(
          '/api/projects/scoped/access/invitations',
          guest({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              scope,
              email: null,
              role: 'viewer',
              expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            }),
          }),
        )
      ).status,
    ).toBe(200);
  });

  test('terminal, pairing-management, private, and nested-admin surfaces stay denied', async () => {
    const h = await setup();
    const { credential, guest } = await h.shareWithGuestAdmin('open', 'Open');
    const deviceId = h.security.devicePairing.identifyDevice(credential)?.id;
    expect(deviceId).toBeTruthy();
    // A project the guest was never admitted to stays invisible.
    await h.projectService.createProject({ name: 'Private', slug: 'other' });

    const terminal = await h.request(
      '/api/projects/open/terminals/terminal-nope',
      guest({ method: 'DELETE' }),
    );
    // `terminal:operate` is not in the guest grant: the pairing-scope
    // middleware refuses before any handler runs.
    expect(terminal.status).toBe(403);
    expect(await terminal.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });

    // Pairing/device management stays operator-only at the first boundary
    // (archive#1887). This live device is not admitted to `/api/pairing*`,
    // so runtime-http answers 403 `insufficient_scope` before the
    // pairing-scope middleware or handler is reached. The browser keeps the
    // live session instead of treating the denial as expired credentials.
    const pairingAdmin = await h.request(
      '/api/pairing/offers',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: ORIGIN }),
      }),
    );
    expect(pairingAdmin.status, await pairingAdmin.clone().text()).toBe(403);
    expect(await pairingAdmin.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });

    // The guest cannot escalate its own grant through the operator
    // rescope endpoint either.
    const selfEscalation = await h.request(
      `/api/pairing/devices/${deviceId}/scope`,
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: ['orchestration:read'] }),
      }),
    );
    expect(selfEscalation.status, await selfEscalation.clone().text()).toBe(
      403,
    );
    expect(await selfEscalation.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });

    // Operator accounts require `access:manage`: the pairing-scope
    // middleware refuses with 403 before the handler is reached.
    const operatorAccounts = await h.request('/api/operator/accounts', guest());
    expect(operatorAccounts.status, await operatorAccounts.clone().text()).toBe(
      403,
    );
    expect(await operatorAccounts.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });

    const privateRead = await h.request('/api/projects/other', guest());
    expect(privateRead.status).toBe(404);
  });

  test('viewer and contributor are denied administration despite operate scope; downgrade is immediate', async () => {
    const h = await setup();
    const { scope, guest } = await h.shareWithGuestAdmin('roles', 'Roles');
    const guestId = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      GUEST_SUBJECT,
      'Guest Person',
    ).id;
    const inviteBody = {
      scope,
      email: null,
      role: 'viewer',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    } as const;
    const invite = () =>
      h.request(
        '/api/projects/roles/access/invitations',
        guest({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(inviteBody),
        }),
      );

    for (const role of ['viewer', 'contributor'] as const) {
      const member = (
        await readJson<{
          data: { members: { principal: { id: string }; revision: number }[] };
        }>(await h.request('/api/projects/roles/access', h.ownerHeaders()))
      ).data.members.find((entry) => entry.principal.id === guestId)!;
      const demoted = await h.request(
        '/api/projects/roles/access/members',
        h.ownerHeaders({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scope,
            principalId: guestId,
            revision: member.revision,
            role,
            status: 'active',
          }),
        }),
      );
      expect(demoted.status, await demoted.clone().text()).toBe(200);
      // The very next request is refused: downgrade is immediate.
      expect((await invite()).status).toBe(403);
      expect(
        (await h.request('/api/projects/roles/access', guest())).status,
      ).toBe(403);
      // ...while the Project read itself still answers: both roles
      // retain `view`, only `manage-members` is gone.
      const read = await h.request('/api/projects/roles', guest());
      expect(read.status).toBe(200);
    }
  });

  test('stale revisions and wrong-project scopes conflict', async () => {
    const h = await setup();
    const { scope, guest } = await h.shareWithGuestAdmin('edgy', 'Edgy');
    const guestId = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      GUEST_SUBJECT,
      'Guest Person',
    ).id;

    const stale = await h.request(
      '/api/projects/edgy/access/members',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          principalId: guestId,
          revision: 9999,
          role: 'viewer',
          status: 'active',
        }),
      }),
    );
    expect(stale.status).toBe(409);

    const wrongProject = await h.request(
      '/api/projects/edgy/access/invitations',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: { ...(scope as object), localProjectSlug: 'elsewhere' },
          email: null,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      }),
    );
    expect(wrongProject.status).toBe(409);
  });

  test('member revocation is immediate; credential and account revocation fail closed independently', async () => {
    const h = await setup();
    const { scope, guest } = await h.shareWithGuestAdmin('revoke', 'Revoke');
    const guestId = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      GUEST_SUBJECT,
      'Guest Person',
    ).id;

    // Independent credential revocation fails closed first: the device
    // credential stops authenticating entirely.
    const second = h.pairAccountBound('revoke-spare', GUEST_GRANT);
    const spare = h.guestHeaders(second.credential);
    expect(
      (await h.request('/api/projects/revoke/access', spare())).status,
    ).toBe(200);
    h.security.devicePairing.revokeDevice(
      second.device.id,
      'operator-credential',
    );
    expect(
      (await h.request('/api/projects/revoke/access', spare())).status,
    ).toBe(401);

    // Member revocation: the next admin read and the next project read
    // both refuse, while the untouched first device still administers
    // until its own membership ends.
    const member = (
      await readJson<{
        data: { members: { principal: { id: string }; revision: number }[] };
      }>(await h.request('/api/projects/revoke/access', h.ownerHeaders()))
    ).data.members.find((entry) => entry.principal.id === guestId)!;
    const removed = await h.request(
      '/api/projects/revoke/access/members',
      h.ownerHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          principalId: guestId,
          revision: member.revision,
          role: 'viewer',
          status: 'revoked',
        }),
      }),
    );
    expect(removed.status, await removed.clone().text()).toBe(200);
    expect(
      (await h.request('/api/projects/revoke/access', guest())).status,
    ).toBe(403);
    expect((await h.request('/api/projects/revoke', guest())).status).toBe(404);

    // Independent account revocation (logout) fails the deployment
    // tier closed even for an otherwise valid device credential.
    const logout = await h.request(
      '/api/account-auth/logout',
      guest({ method: 'POST', headers: { Origin: ORIGIN } }),
    );
    expect(logout.status).toBe(200);
    expect(
      (await h.request('/api/projects/revoke/access', guest())).status,
    ).toBe(401);
  });

  test('revoked invitations cannot be accepted or previewed', async () => {
    const h = await setup();
    const { scope, guest } = await h.shareWithGuestAdmin('token', 'Token');
    const invited = await h.request(
      '/api/projects/token/access/invitations',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          email: null,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      }),
    );
    expect(invited.status).toBe(200);
    const { token, invitation } = (
      await readJson<{ data: { token: string; invitation: { id: string } } }>(
        invited,
      )
    ).data;
    const revoked = await h.request(
      `/api/projects/token/access/invitations/${invitation.id}/revoke`,
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope }),
      }),
    );
    expect(revoked.status).toBe(200);
    const preview = await h.request(
      '/api/account-auth/invitation-preview',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      }),
    );
    expect(preview.status).toBe(409);
    const accept = await h.request(
      '/api/account-auth/accept-invitation',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      }),
    );
    expect(accept.status).toBe(409);
  });

  test('delayed delivery across device rescope: read body still delivers, operate body denied', async () => {
    const h = await setup();
    const { scope, credential, guest } = await h.shareWithGuestAdmin(
      'rescope-delay',
      'Rescope Delay',
    );
    const deviceId = h.security.devicePairing.identifyDevice(credential)?.id;
    expect(deviceId).toBeTruthy();
    const inviteBody = JSON.stringify({
      scope,
      email: null,
      role: 'viewer',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    // Both responses are admitted while the explicit read+operate grant
    // holds; neither body is consumed or cloned yet (cloning would pull).
    const access = await h.request(
      '/api/projects/rescope-delay/access',
      guest(),
    );
    expect(access.status).toBe(200);
    const invited = await h.request(
      '/api/projects/rescope-delay/access/invitations',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: inviteBody,
      }),
    );
    expect(invited.status).toBe(200);

    // Operator narrows the SAME device to read-only via the existing
    // endpoint; the guest principal and account session are untouched.
    const narrowed = await h.request(
      `/api/pairing/devices/${deviceId}/scope`,
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: ['orchestration:read'] }),
      }),
    );
    expect(narrowed.status).toBe(200);

    // Fresh credential comparison after the final await: same device, same
    // principal, now read-only.
    expect(h.security.devicePairing.identifyDevice(credential)?.scope).toBe(
      'orchestration:read',
    );

    // Positive control, same person: the read-capability admin view still
    // delivers its member bytes — nothing about this principal changed.
    const view = (await access.json()) as {
      success: boolean;
      data: { members: unknown[] };
    };
    expect(view.success).toBe(true);
    expect(view.data.members.length).toBeGreaterThanOrEqual(2);

    // The operate-capability token body is denied: production `current()`
    // re-resolves `isRuntimeRequestPrincipalCurrent` per check, and the
    // read-only grant no longer includes the POST invitations scope.
    expectDeliveryDenied(await drainGuardedBody(invited));

    // Fresh requests agree: GET still 200, POST now middleware-403.
    expect(
      (await h.request('/api/projects/rescope-delay/access', guest())).status,
    ).toBe(200);
    expect(
      (
        await h.request(
          '/api/projects/rescope-delay/access/invitations',
          guest({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: inviteBody,
          }),
        )
      ).status,
    ).toBe(403);
  });

  test('delayed delivery across device revocation: admin-view and token bodies denied with zero bytes', async () => {
    const h = await setup();
    const { scope, credential, guest } = await h.shareWithGuestAdmin(
      'revoke-delay',
      'Revoke Delay',
    );
    const deviceId = h.security.devicePairing.identifyDevice(credential)?.id;
    expect(deviceId).toBeTruthy();

    const access = await h.request(
      '/api/projects/revoke-delay/access',
      guest(),
    );
    expect(access.status).toBe(200);
    const invited = await h.request(
      '/api/projects/revoke-delay/access/invitations',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          email: null,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      }),
    );
    expect(invited.status).toBe(200);

    // Independent device revocation lands before either body is read; the
    // membership record and the account session are untouched.
    h.security.devicePairing.revokeDevice(deviceId!, 'operator-credential');

    // Fresh credential comparison: the credential no longer identifies an
    // active device.
    expect(h.security.devicePairing.identifyDevice(credential)).toBeNull();

    // Both queued bodies deny with zero bytes — never a 500, never member
    // or token content.
    const deniedAccess = await drainGuardedBody(access);
    expectDeliveryDenied(deniedAccess);
    expect(deniedAccess.bytes.toString('utf8')).not.toContain('members');
    const deniedInvite = await drainGuardedBody(invited);
    expectDeliveryDenied(deniedInvite);
    expect(deniedInvite.bytes.toString('utf8')).not.toContain('token');

    // Fresh requests agree: the dead credential fails closed at 401.
    expect(
      (await h.request('/api/projects/revoke-delay/access', guest())).status,
    ).toBe(401);
  });

  test('delayed delivery across account logout: admin-view and token bodies denied with zero bytes', async () => {
    const h = await setup();
    const { scope, credential, guest } = await h.shareWithGuestAdmin(
      'logout-delay',
      'Logout Delay',
    );

    const access = await h.request(
      '/api/projects/logout-delay/access',
      guest(),
    );
    expect(access.status).toBe(200);
    const invited = await h.request(
      '/api/projects/logout-delay/access/invitations',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          email: null,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      }),
    );
    expect(invited.status).toBe(200);

    // Independent account revocation (logout) lands before either body is
    // read; the device credential and the membership record are untouched.
    const logout = await h.request(
      '/api/account-auth/logout',
      guest({ method: 'POST', headers: { Origin: ORIGIN } }),
    );
    expect(logout.status).toBe(200);

    // Fresh credential comparison: the device still identifies (revocation
    // was account-level, not device-level) with its grant intact.
    expect(h.security.devicePairing.identifyDevice(credential)?.scope).toBe(
      GUEST_GRANT,
    );

    // Both queued bodies deny with zero bytes: production `current()`
    // re-authenticates per check and the logged-out account is invalid.
    const deniedAccess = await drainGuardedBody(access);
    expectDeliveryDenied(deniedAccess);
    expect(deniedAccess.bytes.toString('utf8')).not.toContain('members');
    const deniedInvite = await drainGuardedBody(invited);
    expectDeliveryDenied(deniedInvite);
    expect(deniedInvite.bytes.toString('utf8')).not.toContain('token');

    // Fresh requests agree: the revoked account fails closed at 401 even
    // for an otherwise valid device credential.
    expect(
      (await h.request('/api/projects/logout-delay/access', guest())).status,
    ).toBe(401);
  });

  test('substituted account credentials cannot commit a stale page intent: exact denial, zero effects', async () => {
    // The concrete UI race: a page rendered as A has both HttpOnly cookies
    // replaced by B in another window between its authority read and its
    // POST. B is independently an admin of the same Project with its own
    // bound read+operate device — the substitution is validly authenticated
    // as B, so only the caller-captured expected actor can stop A's stale
    // intent from committing as B. No client authority key can observe
    // HttpOnly cookie replacement; the comparison below is server-enforced
    // against freshly authenticated authority, never authority granted by
    // the client claim.
    const h = await setup();
    const { scope, guest } = await h.shareWithGuestAdmin('actor', 'Actor');
    const guestId = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      GUEST_SUBJECT,
      'Guest Person',
    ).id;
    const peerId = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      PEER_SUBJECT,
      'Guest Person',
    ).id;

    // A second independent admin: owner invites the peer account, which
    // accepts over the real route and pairs its own bound device.
    const invitedPeer = await h.request(
      '/api/projects/actor/access/invitations',
      h.ownerHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          email: null,
          role: 'admin',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      }),
    );
    expect(invitedPeer.status, await invitedPeer.clone().text()).toBe(200);
    const peerToken = (await readJson<{ data: { token: string } }>(invitedPeer))
      .data.token;
    const peerPairing = h.pairAccountBound(
      'actor-peer',
      GUEST_GRANT,
      PEER_SUBJECT,
    );
    const peer = h.guestHeaders(peerPairing.credential, 'fixture_account=peer');
    const peerAccepted = await h.request(
      '/api/account-auth/accept-invitation',
      peer({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: peerToken }),
      }),
    );
    expect(peerAccepted.status, await peerAccepted.clone().text()).toBe(200);

    // A's captured page state: the exact scope and acting principal from a
    // successful administration read, plus the current member revisions.
    const readView = async () =>
      readJson<{
        data: {
          scope: unknown;
          actingPrincipal: { id: string };
          members: { principal: { id: string }; revision: number }[];
          invitations: unknown[];
        };
      }>(await h.request('/api/projects/actor/access', guest()));
    const before = (await readView()).data;
    expect(before.actingPrincipal.id).toBe(guestId);

    const inviteBody = (expectedActor: string) =>
      JSON.stringify({
        scope,
        email: null,
        role: 'viewer',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        expectedActor,
      });

    // B's credentials submit A's captured actor: exact denial, and the
    // denial body carries no token bytes.
    const substituted = await h.request(
      '/api/projects/actor/access/invitations',
      peer({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: inviteBody(guestId),
      }),
    );
    expect(substituted.status).toBe(403);
    expect(await substituted.clone().json()).toEqual({
      error: { code: 'project_access_forbidden' },
    });
    expect(await substituted.text()).not.toContain('token');

    // Zero committed effects: the invitation inventory and every member
    // revision read back unchanged through A's own authority.
    const afterInvite = (await readView()).data;
    expect(afterInvite.invitations).toEqual(before.invitations);
    expect(afterInvite.members).toEqual(before.members);

    // Same substitution against the member-mutation leaf: exact denial and
    // the target revision untouched.
    const substitutedChange = await h.request(
      '/api/projects/actor/access/members',
      peer({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          principalId: peerId,
          revision: 1,
          role: 'viewer',
          status: 'active',
          expectedActor: guestId,
        }),
      }),
    );
    expect(substitutedChange.status).toBe(403);
    expect(await substitutedChange.json()).toEqual({
      error: { code: 'project_access_forbidden' },
    });
    const afterChange = (await readView()).data;
    expect(afterChange.members).toEqual(before.members);

    // Positive control, same person: B's own captured actor commits, then
    // B revokes its own invitation — the precondition never blocks the
    // principal it was rendered for.
    const ownInvite = await h.request(
      '/api/projects/actor/access/invitations',
      peer({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: inviteBody(peerId),
      }),
    );
    expect(ownInvite.status, await ownInvite.clone().text()).toBe(200);
    const ownInvitation = (
      await readJson<{ data: { invitation: { id: string } } }>(ownInvite)
    ).data.invitation;
    const ownRevoke = await h.request(
      `/api/projects/actor/access/invitations/${ownInvitation.id}/revoke`,
      peer({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope, expectedActor: peerId }),
      }),
    );
    expect(ownRevoke.status, await ownRevoke.clone().text()).toBe(200);

    // Operator compatibility: existing callers that omit the precondition
    // keep working unchanged.
    const legacyInvite = await h.request(
      '/api/projects/actor/access/invitations',
      h.ownerHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          email: null,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      }),
    );
    expect(legacyInvite.status, await legacyInvite.clone().text()).toBe(200);
  });
  test('S3 source reads use Project membership while profile selection and attachment remain operator-only', async () => {
    vi.stubEnv('STATION_EXPERIMENTAL_S3_SOURCES', '1');
    try {
      const h = await setup();
      const { scope, guest } = await h.shareWithGuestAdmin(
        'archive',
        'Archive',
      );
      const privateProject = await h.projectService.createProject({
        name: 'Private archive',
        slug: 'private-archive',
      });
      const rootPath = '/api/knowledge/s3-sources/projects/archive';
      const input = {
        id: crypto.randomUUID(),
        expectedProjectId: scope.localProjectId,
        displayName: 'Archive fixture',
        accountId: '123456789012',
        region: 'us-west-2',
        bucket: 'fixture-archive',
        prefix: 'selected/',
        profile: 'fixture-only',
        shareWithProject: true,
      };
      const attach = (
        path: string,
        value: unknown,
        headers: typeof h.operatorHeaders,
      ) =>
        h.request(
          path,
          headers({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(value),
          }),
        );
      const created = await attach(rootPath, input, h.operatorHeaders);
      expect(created.status, await created.clone().text()).toBe(200);
      const source = (
        await readJson<{ data: { id: string; projectId: string } }>(created)
      ).data;
      const listing = await h.request(rootPath, guest());
      expect(listing.status, await listing.clone().text()).toBe(200);
      expect(await listing.text()).not.toContain('fixture-only');
      expect(
        (await h.request('/api/knowledge/s3-sources/profiles', guest())).status,
      ).toBe(403);
      expect(
        (await attach(rootPath, { ...input, id: crypto.randomUUID() }, guest))
          .status,
      ).toBe(403);
      expect(
        (
          await attach(
            '/api/knowledge/s3-sources/projects/private-archive',
            {
              ...input,
              id: crypto.randomUUID(),
              expectedProjectId: privateProject.id,
            },
            h.operatorHeaders,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await h.request(
            '/api/knowledge/s3-sources/projects/private-archive',
            guest(),
          )
        ).status,
      ).toBe(404);
      const send = vi
        .spyOn(S3Client.prototype, 'send')
        .mockImplementation(async () => ({
          Contents: [{ Key: 'selected/note.md', ETag: '"etag"', Size: 5 }],
          IsTruncated: false,
        }));
      const page = await h.request(`${rootPath}/${source.id}/objects`, guest());
      expect(page.status, await page.clone().text()).toBe(200);
      expect(send).toHaveBeenCalledTimes(1);
      expect(
        (
          await attach(
            `${rootPath}/${source.id}/disconnect`,
            { expectedSource: source },
            guest,
          )
        ).status,
      ).toBe(403);
      vi.stubEnv('STATION_EXPERIMENTAL_S3_SOURCES', '');
      expect(
        (await h.request(`${rootPath}/${source.id}/objects`, guest())).status,
      ).toBe(404);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  test('a Project member cannot list or read the operator private memory root or its proposals', async () => {
    const h = await setup();
    const { guest } = await h.shareWithGuestAdmin(
      'memory-private',
      'Memory private',
    );
    vi.stubEnv('STATION_HOME', h.homeDir);
    privateMemorySetting = true;
    const created = await h.request(
      '/api/knowledge/memory/root',
      h.operatorHeaders({ method: 'POST' }),
    );
    expect(created.status, await created.clone().text()).toBe(200);
    const root = (await readJson<{ data: { id: string } }>(created)).data;
    const proposal = {
      requestKey: 'member-boundary',
      candidate: {
        type: 'raw',
        title: 'Private',
        body: 'private pending text',
        category: 'memory',
        provenance: { agent: 'fixture' },
      },
      evidence: { agent: 'fixture', proposal: 'evidence' },
    };
    const proposed = await h.request(
      '/api/knowledge/memory/proposals',
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(proposal),
      }),
    );
    expect(proposed.status, await proposed.clone().text()).toBe(201);
    const roots = await h.request('/api/knowledge/roots', guest());
    expect(roots.status).toBe(200);
    expect(
      (await readJson<{ data: Array<{ id: string }> }>(roots)).data.some(
        (entry) => entry.id === root.id,
      ),
    ).toBe(false);
    expect(
      (
        await h.request(
          `/api/knowledge/roots/${encodeURIComponent(root.id)}/records?type=raw`,
          guest(),
        )
      ).status,
    ).toBe(403);
    expect(
      (await h.request('/api/knowledge/memory/proposals', guest())).status,
    ).not.toBe(200);
    expect(
      (await h.request('/api/knowledge/memory/root', guest({ method: 'POST' })))
        .status,
    ).toBe(403);
    expect((await h.request('/api/knowledge/memory/proposals')).status).toBe(
      401,
    );
    const rebuilt = await h.request(
      '/api/knowledge/index/rebuild',
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootId: root.id }),
      }),
    );
    expect(rebuilt.status, await rebuilt.clone().text()).toBe(200);
    const search = await h.request(
      '/api/knowledge/index/search',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'private pending text' }),
      }),
    );
    expect(search.status).toBe(403);
  });

  test('knowledge roots and records enforce the account Project membership through real ingress', async () => {
    const h = await setup();
    const { scope, guest } = await h.shareWithGuestAdmin(
      'knowledge',
      'Knowledge',
    );
    const allowed = await h.knowledgeStoreProvider.createRoot({
      scope: { kind: 'project', projectSlug: 'knowledge' },
      adapterId: 'kit-default-store',
      storeRoot: join(directories[directories.length - 1], 'shared-notes'),
      displayName: 'Shared notes',
      projectId: scope.localProjectId,
    });
    const unrelated = await h.knowledgeStoreProvider.createRoot({
      scope: { kind: 'project', projectSlug: 'unrelated' },
      adapterId: 'kit-default-store',
      storeRoot: join(directories[directories.length - 1], 'private-notes'),
      displayName: 'Private notes',
    });
    const authorPrivate = await h.knowledgeStoreProvider.createRoot({
      scope: { kind: 'project', projectSlug: 'knowledge' },
      projectId: scope.localProjectId,
      readPolicy: { kind: 'author-private', ownerId: 'human:private-author' },
      adapterId: 'kit-default-store',
      storeRoot: join(directories[directories.length - 1], 'author-private'),
      displayName: 'Author private',
    });
    const privateId = await (
      await h.knowledgeStoreProvider.adapterFor(authorPrivate.id)
    ).create({
      type: 'raw',
      title: 'Private record',
      body: 'Private content',
      category: 'test',
      provenance: { agent: 'fixture' },
    });
    const personal = await h.knowledgeStoreProvider.createRoot({
      scope: { kind: 'personal' },
      adapterId: 'kit-default-store',
      storeRoot: join(directories[directories.length - 1], 'personal-notes'),
      displayName: 'Personal notes',
    });
    const obsolete = await h.knowledgeStoreProvider.createRoot({
      scope: { kind: 'project', projectSlug: 'knowledge' },
      projectId: '11111111-1111-4111-8111-111111111111',
      adapterId: 'kit-default-store',
      storeRoot: join(
        directories[directories.length - 1],
        'former-project-notes',
      ),
      displayName: 'Former Project notes',
    });
    const unbound = await h.knowledgeStoreProvider.createRoot({
      scope: { kind: 'project', projectSlug: 'knowledge' },
      adapterId: 'kit-default-store',
      storeRoot: join(directories[directories.length - 1], 'unbound-notes'),
      displayName: 'Unbound notes',
    });
    const adapter = await h.knowledgeStoreProvider.adapterFor(allowed.id);
    const recordId = await adapter.create({
      type: 'raw',
      title: 'Selected source',
      body: 'Exact shared text',
      category: 'test',
      provenance: { agent: 'fixture' },
    });
    const capabilities = await h.request(
      '/api/knowledge/capabilities',
      guest(),
    );
    expect(capabilities.status).toBe(200);
    expect((await readJson<{ data: unknown }>(capabilities)).data).toEqual({
      canManageSources: false,
      canAttachLegacy: false,
      canCheckHostPaths: false,
    });
    const operatorCapabilities = await h.request(
      '/api/knowledge/capabilities',
      h.operatorHeaders(),
    );
    expect(operatorCapabilities.status).toBe(200);
    expect(
      (await readJson<{ data: unknown }>(operatorCapabilities)).data,
    ).toEqual({
      canManageSources: true,
      canAttachLegacy: true,
      canCheckHostPaths: true,
    });
    const list = await h.request('/api/knowledge/roots', guest());
    expect(list.status, await list.clone().text()).toBe(200);
    expect(await list.clone().text()).not.toContain(allowed.storeRoot);
    const body = await readJson<{ data: { id: string }[] }>(list);
    expect(body.data.map((root) => root.id)).toEqual([allowed.id]);
    expect(body.data[0]).not.toHaveProperty('storeRoot');
    const operatorList = await h.request(
      '/api/knowledge/roots',
      h.operatorHeaders(),
    );
    expect(operatorList.status).toBe(200);
    expect(
      (await readJson<{ data: unknown[] }>(operatorList)).data,
    ).toContainEqual(allowed);
    for (const path of [
      `/api/knowledge/roots/${encodeURIComponent(authorPrivate.id)}/records?type=raw`,
      `/api/knowledge/roots/${encodeURIComponent(authorPrivate.id)}/records/${privateId}`,
    ]) {
      expect((await h.request(path, guest())).status).toBe(403);
    }
    const importId = crypto.randomUUID();
    const originalText = '\ufeff\nExact shared original\r\n';
    const imported = await h.request(
      '/api/knowledge/document-imports',
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: importId,
          expectedRoot: allowed,
          documents: [
            {
              filename: 'shared.md',
              contentBase64: Buffer.from(originalText).toString('base64'),
            },
          ],
        }),
      }),
    );
    expect(imported.status, await imported.clone().text()).toBe(200);
    const importPath = `/api/knowledge/roots/${encodeURIComponent(allowed.id)}/document-imports/${importId}`;
    expect((await h.request(importPath, guest())).status).toBe(403);
    const original = await h.request(`${importPath}/originals/0`, guest());
    expect(original.status, await original.clone().text()).toBe(200);
    expect(Buffer.from(await original.arrayBuffer())).toEqual(
      Buffer.from(originalText),
    );
    expect(
      (
        await h.request(
          `/api/knowledge/roots/${encodeURIComponent(unrelated.id)}/document-imports/${importId}/originals/0`,
          guest(),
        )
      ).status,
    ).toBe(404);
    const read = await h.request(
      `/api/knowledge/roots/${encodeURIComponent(allowed.id)}/records/${recordId}`,
      guest(),
    );
    expect(read.status, await read.clone().text()).toBe(200);
    expect((await readJson<{ data: { body: string } }>(read)).data.body).toBe(
      'Exact shared text',
    );
    for (const root of [unrelated, personal, obsolete, unbound]) {
      expect(
        (
          await h.request(
            `/api/knowledge/roots/${encodeURIComponent(root.id)}/graph`,
            guest(),
          )
        ).status,
      ).toBe(403);
    }
    const arbitrary = await h.request(
      '/api/knowledge/roots',
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: { kind: 'project', projectSlug: 'knowledge' },
          adapterId: 'kit-default-store',
          storeRoot: '/private/host-path',
        }),
      }),
    );
    expect(arbitrary.status, await arbitrary.clone().text()).toBe(403);
    for (const [method, path, body] of [
      [
        'POST',
        '/api/knowledge/roots/validate',
        { adapterId: allowed.adapterId, storeRoot: allowed.storeRoot },
      ],
      [
        'POST',
        `/api/knowledge/roots/${encodeURIComponent(unbound.id)}/attach-project`,
        {
          projectId: scope.localProjectId,
          projectSlug: 'knowledge',
          expectedRoot: unbound,
        },
      ],
      [
        'DELETE',
        `/api/knowledge/roots/${encodeURIComponent(allowed.id)}`,
        { expectedRoot: allowed },
      ],
    ] as const) {
      const refused = await h.request(
        path,
        guest({
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      expect(refused.status).toBe(403);
    }
    const retained = await h.request(
      `/api/knowledge/roots/${encodeURIComponent(allowed.id)}/records/${recordId}`,
      guest(),
    );
    expect(retained.status).toBe(200);

    const operatorManaged = await h.request(
      '/api/knowledge/roots',
      h.operatorHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: { kind: 'project', projectSlug: 'knowledge' },
          expectedProjectId: scope.localProjectId,
          adapterId: 'kit-default-store',
        }),
      }),
    );
    expect(operatorManaged.status, await operatorManaged.clone().text()).toBe(
      201,
    );
    const bound = (
      await readJson<{ data: { projectId: string; storeRoot: string } }>(
        operatorManaged,
      )
    ).data;
    expect(bound.projectId).toBe(scope.localProjectId);
    expect(bound.storeRoot).toContain(
      join('knowledge', 'projects', scope.localProjectId, 'store'),
    );
    const createManaged = () =>
      h.request(
        '/api/knowledge/roots',
        guest({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scope: { kind: 'project', projectSlug: 'knowledge' },
            adapterId: 'kit-default-store',
          }),
        }),
      );
    const managed = await createManaged();
    expect(managed.status, await managed.clone().text()).toBe(403);
    const guestId = deploymentAccountPrincipal(
      PROVIDER_ISSUER,
      GUEST_SUBJECT,
      'Guest Person',
    ).id;
    const members = (
      await readJson<{
        data: { members: { principal: { id: string }; revision: number }[] };
      }>(await h.request('/api/projects/knowledge/access', h.ownerHeaders()))
    ).data.members;
    const member = members.find(
      (candidate) => candidate.principal.id === guestId,
    )!;
    const demoted = await h.request(
      '/api/projects/knowledge/access/members',
      h.ownerHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          principalId: guestId,
          revision: member.revision,
          role: 'viewer',
          status: 'active',
        }),
      }),
    );
    expect(demoted.status, await demoted.clone().text()).toBe(200);
    expect((await createManaged()).status).toBe(403);
    const deniedDisconnect = await h.request(
      `/api/knowledge/roots/${encodeURIComponent(allowed.id)}/disconnect`,
      guest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRoot: allowed }),
      }),
    );
    expect(deniedDisconnect.status).toBe(403);
    expect(await h.knowledgeStoreProvider.getRoot(allowed.id)).toEqual(allowed);
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const listRecords = adapter.listByType.bind(adapter);
    vi.spyOn(adapter, 'listByType').mockImplementationOnce(async (...args) => {
      entered();
      await held;
      return listRecords(...args);
    });
    const pendingGraph = h.request(
      `/api/knowledge/roots/${encodeURIComponent(allowed.id)}/graph`,
      guest(),
    );
    await started;
    const revoked = await h.request(
      '/api/projects/knowledge/access/members',
      h.ownerHeaders({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          principalId: guestId,
          revision: member.revision + 1,
          role: 'viewer',
          status: 'revoked',
        }),
      }),
    );
    release();
    expect(revoked.status, await revoked.clone().text()).toBe(200);
    const afterRevocation = await pendingGraph;
    expect(afterRevocation.status).toBe(404);
    expect(await afterRevocation.text()).not.toContain('Selected source');
  });
  test('#4305: only the Station operator reaches the Project sharing setting; a managing device is refused before anything is staged', async () => {
    const h = await setup();
    const path = '/api/operator/account-sharing';
    const stored = join(h.homeDir, 'config', 'account-sharing.json');
    const apply = (publicOrigin: string) => ({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, publicOrigin }),
    });

    // A Project guest's device lacks access:manage: the scope gate refuses.
    const { guest } = await h.shareWithGuestAdmin('sharing-setting', 'Sharing');
    const scoped = await h.request(path, guest());
    expect(scoped.status).toBe(403);
    expect(await scoped.json()).toEqual({
      error: { code: 'insufficient_scope' },
    });

    // An account-bound device with access:manage is refused by the
    // account-bound route gate before the handler.
    const accountBound = h.guestHeaders(
      h.pairAccountBound('access manager', 'orchestration:read access:manage')
        .credential,
    );
    const bound = await h.request(path, accountBound());
    expect(await bound.json()).toEqual({
      error: { code: 'account_bound_device_route_forbidden' },
    });
    // An ordinary paired device (a phone over the tailnet) that may manage
    // access reaches the handler, and is not the Station operator: the
    // real operator() check refuses it.
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: ORIGIN,
      scope: 'orchestration:read access:manage',
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Phone',
      requesterPosition: 'off-box',
      source: 'same-origin',
    });
    pairing.confirmRequest(
      pending.requestId,
      { ...operatorApproval },
      undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const { credential } = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    const phone = (extra?: RequestInit) => ({
      ...extra,
      headers: {
        ...(extra?.headers ?? {}),
        Authorization: `Bearer ${credential}`,
      },
    });
    for (const response of [
      await h.request(path, phone()),
      await h.request(path, phone(apply('http://localhost:4322'))),
    ]) {
      const body = await response.text();
      expect(response.status, body).toBe(403);
      expect(JSON.parse(body).code, body).toBe('operator_required');
    }
    expect(existsSync(stored)).toBe(false);

    // The operator reads the offered origins.
    const read = await h.request(path, h.operatorHeaders());
    expect(read.status, await read.clone().text()).toBe(200);
    const view = (await readJson<{ data: AccountSharingSettingView }>(read))
      .data;
    expect(view.source).toBe('setting');
    expect(view.origins).toContainEqual({
      origin: 'http://localhost:4322',
      sources: ['allowed-origin', 'station-loopback'],
    });
    // A hand-typed origin Station does not offer is refused.
    const typed = await h.request(
      path,
      h.operatorHeaders(apply('http://127.0.0.2:4321')),
    );
    expect(typed.status).toBe(400);
    expect((await readJson<{ code: string }>(typed)).code).toBe(
      'origin_not_offered',
    );
    // An offered one is valid, but this test process has no supervisor.
    const unsupervised = await h.request(
      path,
      h.operatorHeaders(apply('http://localhost:4322')),
    );
    expect(unsupervised.status).toBe(409);
    expect((await readJson<{ code: string }>(unsupervised)).code).toBe(
      'restart_unavailable',
    );
    expect(existsSync(stored)).toBe(false);
  });
  test('the UI ingress witness survives the initiating connection closing before consent', async () => {
    const h = await setup();
    const supervisor = await import('../../bootstrap/supervisor-link.js');
    vi.spyOn(supervisor, 'isSupervisedEnvironment').mockReturnValue(true);
    vi.spyOn(supervisor, 'requestSupervisorHandoff').mockResolvedValue({
      status: 'draining',
    });
    const socket: { remoteAddress?: string } = { remoteAddress: '127.0.0.1' };
    const response = await h.app.request(
      `${ORIGIN}/api/operator/account-sharing`,
      h.operatorHeaders({
        method: 'PUT',
        headers: {
          Host: '127.0.0.1:4321',
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          'x-station-internal-token': getInternalApiToken(),
          'x-station-proxy-caller': 'remote',
          'x-station-proxy-forwarded-host': 'station.example.test',
        },
        body: JSON.stringify({ enabled: true, publicOrigin: ORIGIN }),
      }),
      { incoming: { socket } },
    );
    expect(response.status, await response.clone().text()).toBe(202);
    const id = (
      await readJson<{ data: { confirmation: { id: string } } }>(response)
    ).data.confirmation.id;
    socket.remoteAddress = undefined;
    const review = h.consentChannel.store.renderReview(
      h.consentChannel.tenantId,
      id,
      'consent-session',
    );
    if (!review.ok) throw new Error(`Review failed: ${review.reason}`);
    const result = await h.consentChannel.store.decide(
      h.consentChannel.tenantId,
      id,
      'approved',
      review.nonce,
      'consent-session',
    );
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true,
      status: 'approved',
    });
    expect(
      JSON.parse(
        readFileSync(join(h.homeDir, 'config', 'account-sharing.json'), 'utf8'),
      ).pending.choice.publicOrigin,
    ).toBe(ORIGIN);
  });

  test('host browser scripts cannot apply without a separate consent decision', async () => {
    const h = await setup();
    const supervisor = await import('../../bootstrap/supervisor-link.js');
    vi.spyOn(supervisor, 'isSupervisedEnvironment').mockReturnValue(true);
    const handoff = vi
      .spyOn(supervisor, 'requestSupervisorHandoff')
      .mockResolvedValue({ status: 'draining' });
    const pairing = h.security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: ORIGIN,
      scope: 'orchestration:read access:manage',
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Host browser',
      requesterPosition: 'unproven',
      source: 'same-origin',
    });
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const issued = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
      locality: 'home-possession',
      mintKind: 'ui-bootstrap',
    });
    const response = await h.request('/api/operator/account-sharing', {
      method: 'PUT',
      headers: {
        Host: 'station.example.test',
        Origin: ORIGIN,
        Cookie: '__Host-station-device=' + issued.credential,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        enabled: true,
        publicOrigin: 'http://localhost:4322',
      }),
    });
    const file = join(h.homeDir, 'config', 'account-sharing.json');
    expect(response.status, await response.clone().text()).toBe(202);
    expect(existsSync(file)).toBe(false);
    expect(handoff).not.toHaveBeenCalled();
    const { confirmation } = (
      await readJson<{ data: { confirmation: { id: string } } }>(response)
    ).data;
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const consent = createConsentApp({
      channel: h.consentChannel,
      credentials: {
        verifyOperatorCredential: () => false,
        identifyDevice: () => null,
        resolveGrantedScope: () => undefined,
      },
    });
    const host = 'station.example.test:4444';
    const rendered = await consent.request('/consent/' + confirmation.id, {
      headers: {
        Host: host,
        Cookie: cookie,
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Dest': 'document',
      },
    });
    expect(rendered.status).toBe(200);
    const nonce = (await rendered.text()).match(
      /name="nonce" value="([^"]+)"/,
    )?.[1];
    expect(nonce).toBeTruthy();
    const form = new URLSearchParams({ nonce: nonce!, decision: 'approve' });
    const headers = {
      Host: host,
      Cookie: cookie,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-User': '?1',
    };
    const forged = await consent.request(
      '/consent/' + confirmation.id + '/decide',
      {
        method: 'POST',
        headers: { ...headers, Origin: ORIGIN },
        body: form.toString(),
      },
    );
    expect(forged.status).toBe(403);
    expect(existsSync(file)).toBe(false);
    const approved = await consent.request(
      '/consent/' + confirmation.id + '/decide',
      {
        method: 'POST',
        headers: { ...headers, Origin: 'http://' + host },
        body: form.toString(),
      },
    );
    expect(approved.status, await approved.clone().text()).toBe(200);
    expect(handoff).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(file, 'utf8')).pending).toMatchObject({
      choice: { enabled: true, publicOrigin: 'http://localhost:4322' },
      ready: true,
    });
  });

  // A person signed in on one of the owner's devices reads none of the
  // owner's chats, and saying the call is another Station's changes nothing:
  // a live chat of the owner's, the owner's own view as the control, then
  // the person's, with and without the header.
  test('a person signed in on the owner’s device sees none of the owner’s chats, with or without saying it is a Station', async () => {
    const h = await setup(true);
    await h.shareWithGuestAdmin('demo', 'Demo');
    const root = join(h.homeDir, 'owner-chat');
    mkdirSync(root);
    const threadId = crypto.randomUUID();
    const outcome = await h.sessions!.startSessionInternal(
      {
        type: 'start-session',
        input: {
          threadId,
          provider: 'claude',
          cwd: root,
          persistSession: true,
          metadata: {
            userId: LOCAL_OPERATOR_PRINCIPAL_ID,
            agentSlug: 'claude',
            connectionId: 'claude',
          },
        },
      },
      {
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        clientOrigin: UNKNOWN_CLIENT_ORIGIN,
        fullAccessGrant: null,
      },
      { commandId: crypto.randomUUID() },
    );
    expect(outcome.status, JSON.stringify(outcome)).toBe('accepted');
    const paths = [
      '/api/orchestration/sessions',
      '/api/orchestration/sessions/read-model',
      `/api/orchestration/sessions/${threadId}/event-window`,
    ];
    // The control: where the owner's own view shows the chat. Only there does
    // the person's answer say anything about its content.
    const shown: string[] = [];
    for (const path of paths) {
      const owner = await h.request(path, h.operatorHeaders());
      const text = await owner.text();
      if (owner.status === 200 && text.includes(threadId)) shown.push(path);
    }
    expect(shown, 'where the owner sees the chat').toContain(
      `/api/orchestration/sessions/${threadId}/event-window`,
    );
    const person = h.signedInHeaders('guest');
    for (const path of shown) {
      const plain = await h.request(path, person());
      const named = await h.request(
        path,
        person({ headers: { [STATION_CALLER_HEADER]: 'station' } }),
      );
      const [plainText, namedText] = [await plain.text(), await named.text()];
      expect(plainText, `person ${path}`).not.toContain(threadId);
      expect(namedText, `person with the header ${path}`).not.toContain(
        threadId,
      );
      expect(named.status, `${path} ${plain.status} -> ${named.status}`).toBe(
        plain.status,
      );
    }
  });

  // What is open to anybody without a sign-in is open to a person signed in
  // on a device too, with the same answer. The route table decides what is
  // public; this walks every public address in it.
  test('every public address answers a person signed in on a device as it answers anybody', async () => {
    const h = await setup();
    const person = h.signedInHeaders('peer');
    // Public, but deliberately not the same answer for a signed-in caller.
    const answersByCaller = (id: string): string | undefined =>
      id === 'public:account-auth-get' || id === 'public:account-auth-post'
        ? 'the account’s own pages answer for the signed-in account'
        : id.startsWith('native-enrollment:') ||
            id.startsWith('public:relay-enrollment-') ||
            id.startsWith('public:host-enrollment-')
          ? 'refuses every credential, the owner’s too'
          : id === 'public:pairing-request' ||
              id === 'public:pairing-access-request'
            ? 'offers the signed-in account for binding'
            : id === 'public:pairing-ui-bootstrap'
              ? 'the one-time link decides (the next test)'
              : undefined;
    const shape = async (response: Response) => {
      const text = await response.text();
      try {
        const parsed = JSON.parse(text) as unknown;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? Object.keys(parsed).sort()
          : typeof parsed;
      } catch {
        return response.headers.get('content-type');
      }
    };
    let walked = 0;
    for (const rule of EXTERNAL_SURFACE_CAPABILITY_TABLE) {
      if (rule.transport !== 'http' || rule.capability !== 'public') continue;
      if (answersByCaller(rule.id)) continue;
      const path = rule.prefix.replace(/:[A-Za-z]+/g, 'unknown');
      const init = (): RequestInit => ({
        method: rule.method,
        headers: {
          Origin: ORIGIN,
          ...(rule.method === 'POST'
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        ...(rule.method === 'POST' ? { body: '{}' } : {}),
      });
      const anybody = await h.request(path, init());
      const signedIn = await h.request(path, person(init()));
      const label = `${rule.method} ${path}`;
      expect(signedIn.status, label).toBe(anybody.status);
      expect(await shape(signedIn), label).toEqual(await shape(anybody));
      walked += 1;
    }
    // The greeting and liveness among them, with both their methods.
    expect(walked).toBeGreaterThanOrEqual(20);
    const greeting = await h.request(
      '/.well-known/station/v1',
      person({ headers: { Origin: ORIGIN } }),
    );
    expect(greeting.status).toBe(200);
    expect(await greeting.json()).toMatchObject({ schemaVersion: 1 });
  });

  // The one-time link is the proof (minted on the computer, single use): it
  // opens Station for whoever holds it, whatever account the browser has
  // signed in. Without a valid link a signed-in person is answered as
  // anybody, with no device record.
  describe('a start link with an account signed in in the browser', () => {
    const LINK = 'start-link-for-the-owner';
    const atTheComputer = {
      incoming: { socket: { remoteAddress: '127.0.0.1' } },
    } as never;
    const redeem = (
      h: Awaited<ReturnType<typeof setup>>,
      cookie: string,
      env?: never,
    ) =>
      h.app.request(
        `${ORIGIN}${PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH}`,
        {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            'Content-Type': 'application/json',
            Cookie: cookie,
          },
          body: JSON.stringify({ token: LINK }),
        },
        env,
      );
    const mintedCookie = (response: Response) => {
      const match =
        /((?:__Host-)?station-device(?:-[a-f0-9]{16})?)=([^;]+)/.exec(
          response.headers.get('set-cookie') ?? '',
        );
      if (!match) throw new Error('No device session was set.');
      return `${match[1]}=${match[2]}`;
    };
    /** An address only the owner reaches, asked with the account alongside. */
    const ownerOnly = (
      h: Awaited<ReturnType<typeof setup>>,
      deviceCookie: string,
    ) =>
      h.request('/api/skills', {
        headers: {
          Origin: ORIGIN,
          Cookie: `${deviceCookie}; fixture_account=peer`,
        },
      });
    const ambient = process.env.STATION_UI_BOOTSTRAP_TOKEN;
    beforeEach(() => {
      process.env.STATION_UI_BOOTSTRAP_TOKEN = LINK;
    });
    afterEach(() => {
      if (ambient === undefined) delete process.env.STATION_UI_BOOTSTRAP_TOKEN;
      else process.env.STATION_UI_BOOTSTRAP_TOKEN = ambient;
    });

    test('at the computer, with somebody else’s account signed in, it gives the owner’s session', async () => {
      const h = await setup();
      const opened = await redeem(h, 'fixture_account=peer', atTheComputer);
      expect(opened.status, await opened.clone().text()).toBe(200);
      expect((await ownerOnly(h, mintedCookie(opened))).status).not.toBe(403);
    });

    test('at the computer, with an expired device session and an account signed in, it gives the owner’s session', async () => {
      const h = await setup();
      const opened = await redeem(
        h,
        '__Host-station-device=no-longer-valid; fixture_account=peer',
        atTheComputer,
      );
      expect(opened.status, await opened.clone().text()).toBe(200);
      expect((await ownerOnly(h, mintedCookie(opened))).status).not.toBe(403);
    });

    test('on another machine with an account signed in, it opens a device that is that person’s, and a spent link answers them as anybody', async () => {
      const h = await setup();
      const opened = await redeem(h, 'fixture_account=peer');
      expect(opened.status, await opened.clone().text()).toBe(200);
      const device = mintedCookie(opened);
      await expectOwnerOnly(await ownerOnly(h, device), 'that person’s device');
      // The link is spent: with the account signed in, no device record.
      const spent = await redeem(h, `${device}; fixture_account=peer`);
      expect(spent.status).toBe(403);
      expect(await spent.json()).toEqual({ error: 'ui_bootstrap_forbidden' });
      // The device's own session without an account still gets its record.
      const own = await redeem(h, device);
      expect(own.status, await own.clone().text()).toBe(200);
      expect(await own.json()).toMatchObject({ device: expect.any(Object) });
    });
  });
});
