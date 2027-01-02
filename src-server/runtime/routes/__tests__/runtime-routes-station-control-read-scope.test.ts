/**
 * #2377 slice B (decision 2) through the PRODUCTION composition:
 * `configureRuntimeRoutes` with the real runtime auth boundary, the real
 * station-control authority guard, the real caller re-derivation over REAL
 * session records (a real `EventStore` + `OrchestrationService`: each
 * session's owner is its `session.started` record), and the real read routes
 * and stores behind them — the memory store's conversations, the board, the
 * Project membership store, the server log store and the monitoring event
 * log. Requests are made the way a station-control tool makes them (`api()`
 * inside the tool's caller context, carrying a really minted per-session
 * token), so the principal stamp is the one the auth boundary really binds.
 *
 * Principals:
 *  - A: the Station operator (`human:local:operator`);
 *  - B: another person, a deployment account (its own requests are admitted
 *    to Projects by membership), owner of `b-project`;
 *  - C: another person who is not an account (a tailnet identity), a member
 *    of no Project. RD-7: every person is held to Project roles, so C's own
 *    requests and its agent's see no Project.
 *
 * Callers: bound (in-process), delegated-custody (ACP header token) and
 * bearer-exposed (Codex URL token) callers for B's session; a bound operator;
 * a delegated-custody operator; a caller whose session records no owner; the
 * raw internal token (what a pooled child reaches REST with: no caller). The
 * operator's own UI (an operator credential, never `kind:'internal'`) is the
 * control that must not move.
 */
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { realpath } from 'node:fs/promises';
import { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import {
  AGENT_AUDIENCE_VERSION,
  MEMBER_AGENT_VIEW_VERSION,
} from '@kontourai/station-contracts/agent';
import { DELEGATION_PROVENANCE_METADATA_KEY } from '@kontourai/station-contracts/provider';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { terminalScopeAllows } from '@kontourai/station-contracts/terminal-transport';
import { MCPLocalConnectionCustody } from '@kontourai/station-shared/mcp';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { z } from 'zod/v3';
import { readJson } from '../../../__test-utils__/read-json.js';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { NodePtyAdapter } from '../../../adapters/node-pty-adapter.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { AutomaticIndex } from '../../../knowledge-index/automatic-index.js';
import { SqliteVecIndexProvider } from '../../../knowledge-index/sqlite-vec-index-provider.js';
import { CONVERSATION_ROOT_ID } from '../../../knowledge-store/adapters/conversation-store.js';
import { registerRuntimeConversationKnowledgeRoot } from '../../../knowledge-store/conversation-root-bootstrap.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { STATION_CONTROL_MCP_PATH } from '../../../routes/mcp/station-control-mcp-route.js';
import { UI_NAVIGATE_AUDIENCE_FIELD } from '../../../routes/projects/ui-commands.js';
import { refusedOnWebSocket } from '../../../security/pairing-route-scopes.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { deploymentAccountPrincipal } from '../../../services/identity/deployment-authentication-service.js';
import { registerOperatorOwnerSource } from '../../../services/identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { StandingAgentsService } from '../../../services/orchestration/standing-agents-service.js';
import { PluginVisibilityService } from '../../../services/plugins/plugin-visibility-service.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { createProjectMembershipRuntime } from '../../../services/projects/project-membership-runtime.js';
import { createProjectRoomRuntime } from '../../../services/projects/project-room-store.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { promoteTaskLearning } from '../../../services/projects/task-learning.js';
import { terminalGatewayFor } from '../../../services/terminal/terminal-gateway.js';
import {
  __resetStationControlStdioEntryForTests,
  api,
  STATION_CONTROL_CALLER_TOKEN_HEADER,
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
  withStationControlCallerContext,
} from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { shutdownRuntimeServices } from '../../bootstrap/runtime-shutdown.js';
import { stationKnowledgeRuntimeIdentity } from '../../bootstrap/station-control-runtime-env.js';
import { runWithAuthorizedTurnCorrelation } from '../../conversation/authorized-turn-correlation.js';
import { RuntimeEventLog } from '../../conversation/runtime-event-log.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
  type StationControlMcpTokenChannel,
} from '../../mcp/station-control-mcp-token.js';
import {
  beginNativeKnowledgeTurn,
  createNativeStationKnowledgeTools,
  startNativeKnowledgeSession,
  stopNativeKnowledgeSession,
} from '../../mcp/station-knowledge-native-tools.js';
import { runAsStationKnowledgeIndexer } from '../../request-read-authority-context.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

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
afterEach(() => {
  stationGate.open = false;
});

vi.mock(
  '@kontourai/station-contracts/terminal-transport',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-contracts/terminal-transport')
      >();
    return {
      ...actual,
      terminalScopeAllows: vi.fn(actual.terminalScopeAllows),
    };
  },
);

const companionProbe = vi.hoisted(() =>
  vi.fn(async () => ({
    kind: 'unavailable',
    checkedAt: '2026-10-23T00:00:00.000Z',
    reason: 'container-daemon-unavailable',
  })),
);
const companionInstall = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error('fixture installation unavailable');
  }),
);
vi.mock(
  '../../../services/telemetry-companion-install.js',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../../services/telemetry-companion-install.js')
    >()),
    installTelemetryCompanion: companionInstall,
  }),
);
vi.mock('../../../services/telemetry-companion.js', () => ({
  readTelemetryCompanionPrerequisites: companionProbe,
}));
const companionPrepare = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error('fixture preparation unavailable');
  }),
);
vi.mock(
  '../../../services/telemetry-companion-archive.js',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../../services/telemetry-companion-archive.js')
    >()),
    prepareTelemetryCompanionArchive: companionPrepare,
  }),
);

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

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-read-scope';
const TELEMETRY_OPERATOR_CREDENTIAL = 'test-only-telemetry-operator-credential';
/** The operator credential with the scope that answers a server log request. */
const ACCESS_MANAGER_CREDENTIAL = 'test-only-access-manager-credential';
const OPERATOR_CREDENTIALS = new Set([
  OPERATOR_CREDENTIAL,
  TELEMETRY_OPERATOR_CREDENTIAL,
  ACCESS_MANAGER_CREDENTIAL,
]);
const A = LOCAL_OPERATOR_PRINCIPAL_ID;
const B_REF = deploymentAccountPrincipal(
  'https://id.example.test',
  'bob',
  'Bob',
);
const B = B_REF.id;
const C = 'human:tailscale-serve:carol';
const LOG_SECRET = 'sk-live-abcdefghijklmnopqrstuvwxyz01';
const NOW = new Date().toISOString();
const TODAY = NOW.slice(0, 10);

describe('configureRuntimeRoutes: station-control reads for the owner of the calling session', () => {
  const makeTempDir = trackTempDirs();
  const closers: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    __resetStationControlMcpTokensForTests();
    __resetStationControlStdioEntryForTests();
    delete process.env.STATION_API_BASE;
    for (const close of closers.splice(0)) await close();
    vi.mocked(terminalScopeAllows).mockReset();
    vi.restoreAllMocks();
  });

  async function setup(
    terminalProof = false,
    /** Runs before the routes are built (a record a restart would find). */
    beforeRoutes?: (fixture: {
      home: string;
      terminalA: string;
      aProjectId: string;
      bProjectId: string;
    }) => Promise<void>,
    observeAgentRead?: (request: Request) => void,
    withoutEmbeddings = false,
    /** The production config store, so Settings writes reach the routes. */
    realAppConfig = false,
    pastChats = false,
  ) {
    __resetStationServerSelfAttestationForTests();
    const home = makeTempDir('station-control-read-scope-');
    const terminalA = join(home, 'terminal-a'),
      terminalB = join(home, 'terminal-b'),
      chatDirectory = join(terminalA, 'chat-folder');
    if (terminalProof) {
      mkdirSync(terminalA);
      mkdirSync(terminalB);
      mkdirSync(chatDirectory);
    }

    // Real session records: each session's owner is its start record.
    const store = new EventStore(join(home, 'orchestration.sqlite'));
    for (const [threadId, userId] of [
      ['a-agent', A],
      ['a-chat', A],
      ['b-agent', B],
      ['b-chat', B],
      ['c-agent', C],
    ] as const) {
      store.appendEvent({
        eventId: `${threadId}:start`,
        threadId,
        sessionId: threadId,
        provider: 'claude',
        method: 'session.started',
        createdAt: NOW,
        metadata: {
          userId,
          ...(terminalProof &&
            threadId === 'a-chat' && { projectSlug: 'a-project' }),
        },
      });
    }
    // One answered turn in each person's chat, so a Basis read has a real
    // answer to find.
    for (const threadId of ['a-chat', 'b-chat']) {
      store.upsertSession({
        threadId,
        provider: 'claude',
        status: 'closed',
        createdAt: NOW,
        updatedAt: NOW,
        ...(terminalProof && threadId === 'a-chat' && { cwd: chatDirectory }),
      });
      store.appendEvent({
        eventId: `${threadId}:turn-start`,
        threadId,
        turnId: `${threadId}-turn`,
        provider: 'claude',
        method: 'turn.started',
        createdAt: NOW,
        prompt: 'question',
      });
      store.appendEvent({
        eventId: `${threadId}:turn-done`,
        threadId,
        turnId: `${threadId}-turn`,
        provider: 'claude',
        method: 'turn.completed',
        createdAt: NOW,
        finishReason: 'stop',
        outputText: 'An exact public answer.',
      });
    }
    const orchestration = new OrchestrationService({
      eventStore: store,
      adoptionLedger: store.createAdoptionLedger(),
      eventBus: new EventBus(),
      adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
      logger: { debug() {}, warn() {} },
    });
    orchestration.initialize();
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    let shutdown: Promise<void> | undefined;
    const stopRuntime = () =>
      (shutdown ??= shutdownRuntimeServices({
        logger,
        timers: [],
        orchestrationService: orchestration,
        mcpConfigs: new Map(),
        activeAgents: new Map(),
        acpBridge: { shutdown: async () => {} },
        feedbackService: { stop() {} },
        voiceService: { stop: async () => {} },
      }));
    closers.push(async () => {
      await stopRuntime();
      await expect.poll(() => store.close().kind).toBe('closed');
    });
    await awaitSessionAttachmentSettled(orchestration);

    // Projects: A's private Project, and B's shared one (B owns it).
    const storage = new FileStorageAdapter(home);
    const projects = new ProjectService(
      storage,
      new ProjectManifestStore(home, storage),
    );
    const aProject = await projects.createProject({
      name: 'A private',
      slug: 'a-project',
      ...(terminalProof && { workingDirectory: terminalA }),
    });
    const bProject = await projects.createProject({
      name: 'B shared',
      slug: 'b-project',
      ...(terminalProof && { workingDirectory: terminalB }),
    });
    const membership = createProjectMembershipRuntime(
      home,
      'environment-local',
      storage,
    );
    closers.push(() => membership.close());
    await membership.service.enable('b-project', bProject.id, {
      current: async () => ({ principal: B_REF, verifiedEmails: [] }),
      operator: async () => {},
    });
    const taskGraph = new TaskGraphService(home, {
      projectService: {
        getProject: (slug: string) =>
          slug === bProject.slug || slug === bProject.id ? bProject : aProject,
      },
    });
    const aTask = await taskGraph.createTask({
      projectId: aProject.id,
      title: 'A task',
    });
    const bTask = await taskGraph.createTask({
      projectId: bProject.id,
      title: 'B task',
    });

    // The memory store's conversations, one per person.
    const memory = new FileMemoryAdapter({ projectHomeDir: home });
    for (const [id, userId, text] of [
      ['a-conv', A, 'A-PRIVATE-TRANSCRIPT'],
      ['b-conv', B, 'B-OWN-TRANSCRIPT'],
    ] as const) {
      await memory.createConversation({
        id,
        resourceId: 'default',
        userId,
        title: `${id} title`,
        metadata: {},
      });
      await memory.addMessage(
        { id: `${id}-m1`, role: 'user', parts: [{ type: 'text', text }] },
        'agent:default',
        id,
      );
    }

    // The server log store, with a secret-named field.
    const logs = join(home, 'logs', 'server');
    mkdirSync(logs, { recursive: true });
    writeFileSync(
      join(logs, `server-${TODAY}.ndjson`),
      `${JSON.stringify({
        level: 'info',
        timestamp: NOW,
        msg: 'config loaded',
        pid: 1,
        config: { apiKey: LOG_SECRET },
      })}\n`,
    );

    // The monitoring event log: one row per person.
    const eventLogPath = join(home, 'monitoring');
    mkdirSync(eventLogPath, { recursive: true });
    writeFileSync(
      join(eventLogPath, `events-${TODAY}.ndjson`),
      `${[A, B]
        .map((userId) =>
          JSON.stringify({
            timestamp: NOW,
            'timestamp.ms': Date.parse(NOW),
            'span.kind': 'log',
            userId,
          }),
        )
        .join('\n')}\n`,
    );
    const eventLog = new RuntimeEventLog(eventLogPath, {
      debug() {},
      info() {},
      warn() {},
      error() {},
    } as never);

    // Installed plugins: B has been granted sight of one of them.
    for (const name of ['alpha-plugin', 'beta-plugin']) {
      const dir = join(home, 'plugins', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'plugin.json'),
        JSON.stringify({ name, version: '1.0.0', displayName: name }),
      );
    }
    await new PluginVisibilityService(home).grant(B, 'beta-plugin');

    // Knowledge roots: A's Project, B's Project and the personal store, each
    // with one record, all in the one Station-wide index.
    const knowledge = new KnowledgeStoreProvider(new FileStorageAdapter(home));
    for (const [scope, marker] of [
      [{ kind: 'project', projectSlug: 'a-project' }, 'A-PROJECT-NOTE'],
      [{ kind: 'project', projectSlug: 'b-project' }, 'B-PROJECT-NOTE'],
      [{ kind: 'personal' }, 'OPERATOR-PERSONAL-NOTE'],
    ] as const) {
      const storeRoot = join(home, 'knowledge', marker);
      mkdirSync(storeRoot, { recursive: true });
      const root = await knowledge.createRoot({
        scope,
        ...(scope.kind === 'project'
          ? {
              projectId:
                scope.projectSlug === aProject.slug ? aProject.id : bProject.id,
            }
          : {}),
        adapterId: 'kit-default-store',
        storeRoot,
        displayName: marker,
      });
      await (await knowledge.adapterFor(root.id)).create({
        type: 'raw',
        title: marker,
        body: `${marker} knowledge body`,
        category: 'reference',
        provenance: { agent: 'read-scope-test' },
      });
    }

    if (pastChats) {
      await registerRuntimeConversationKnowledgeRoot({
        provider: knowledge,
        persistence: new FileStorageAdapter(home),
        sessions: orchestration,
        fileStores: new Map([['default', memory]]),
        fileMemoryUserId: () => A,
        canReadFileOwner: (reader, owner) => reader === owner,
        projectHomeDir: home,
      });
    }
    const eventBus = new EventBus();
    const monitoringEvents = new EventEmitter();
    const app = new Hono();
    app.get('/.well-known/station/v1', (c) =>
      c.json({ environmentId: 'read-scope-test' }),
    );
    const catalog = observeAgentRead
      ? new ConfigLoader({ projectHomeDir: home })
      : undefined;
    if (catalog) {
      closers.push(() => catalog.dispose());
      await catalog.createAgent({
        name: 'Control Proof',
        prompt: 'Generated fixture Agent.',
        project: bProject.slug,
        audience: {
          version: AGENT_AUDIENCE_VERSION,
          kind: 'project-permission',
          permission: 'view',
        },
      });
      await catalog.createAgent({
        name: 'Operator Only',
        prompt: 'Generated private fixture.',
        project: bProject.slug,
      });
      expect(
        (await catalog.listAgents()).map(({ slug }) => slug).sort(),
      ).toEqual(['control-proof', 'operator-only']);
      app.use('/agents', async (c, next) => {
        if (c.req.method === 'GET') observeAgentRead?.(c.req.raw);
        await next();
      });
    }
    const scopedTerminals: Parameters<
      typeof configureRuntimeRoutes
    >[0]['scopedTerminals'] = {};
    closers.push(() => scopedTerminals.sessions?.dispose());
    const featurePreviews = new FeaturePreviewRegistry(
      home,
      createLogger({ name: 'scoped-recall-test' }),
    );
    const appConfig = realAppConfig
      ? new ConfigLoader({ projectHomeDir: home })
      : undefined;
    if (appConfig) closers.push(() => appConfig.dispose());
    const embed = vi.fn(async (texts: string[]) =>
      texts.map(() => [1, 0, 0, 0]),
    );
    const context = deepStub({
      featurePreviews,
      ptyAdapter: new NodePtyAdapter(),
      scopedTerminals,
      projectMembership: membership.service,
      projectSharedTasks: membership.sharedTasks,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port: 4321,
      appConfig: {},
      eventBus,
      // A Settings write then commits directly, with no activation runner.
      ...(appConfig ? { applyAgentConfigurationMutation: undefined } : {}),
      configLoader: appConfig ?? {
        getProjectHomeDir: () => home,
        loadAppConfig: () =>
          terminalProof ? { terminalShell: '/bin/sh' } : {},
      },
      logger,
      activeAgents: new Map(),
      ...(catalog
        ? {
            agentService: new AgentService(
              catalog,
              storage,
              new Map(),
              new Map(),
              new Map(),
              logger,
            ),
          }
        : { agentService: { listAgents: () => [] } }),
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map([['default', memory]]),
      knowledgeStoreProvider: knowledge,
      automaticKnowledgeIndex: pastChats,
      ...(pastChats
        ? {
            knowledgeService: deepStub({
              listDocuments: async () => [{ chunkCount: 1, createdAt: NOW }],
              searchDocuments: async (slug: string) => [{ text: slug }],
            }),
            providerService: deepStub({
              listProviderConnections: () => [],
              onLaunchabilityChange: () => () => {},
            }),
          }
        : {}),
      resolveEmbeddingProvider: () =>
        withoutEmbeddings
          ? null
          : {
              id: 'stub-embedder',
              displayName: 'Stub embedder',
              dimensions: () => 4,
              embed,
            },
      metricsLog: [],
      monitoringEvents,
      queryEventsFromDisk: (start: number, end: number, userId: string) =>
        eventLog.queryEvents(start, end, userId),
      orchestrationEventStore: store,
      orchestrationService: orchestration,
      storageAdapter: storage,
      taskGraphService: taskGraph,
      projectService: projects,
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) =>
          OPERATOR_CREDENTIALS.has(credential),
        authorizeCredential: (credential: string) =>
          OPERATOR_CREDENTIALS.has(credential),
        verifyOperatorCredential: (credential: string) =>
          OPERATOR_CREDENTIALS.has(credential),
        resolveGrantedScope: (credential: string) =>
          credential === TELEMETRY_OPERATOR_CREDENTIAL
            ? 'orchestration:read orchestration:operate telemetry:manage'
            : credential === ACCESS_MANAGER_CREDENTIAL
              ? 'orchestration:read orchestration:operate access:manage'
              : credential === OPERATOR_CREDENTIAL
                ? `orchestration:read orchestration:operate${terminalProof ? ' terminal:operate' : ''}`
                : undefined,
        identifyDevice: ():
          | {
              id?: string;
              kind?: 'device';
              principalBinding?: { kind: 'account' };
              credentialKind?: 'personal-token';
            }
          | undefined => undefined,
        canSharePersonalConversation: () => false,
        personalConversationOwnerIds: (id: string) => [id],
        credentialLocality: () => undefined,
        devicePairing: deepStub({
          identifyDevice: (_credential: string): { id: string } | undefined =>
            undefined,
        }),
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    let resolvePort!: (port: number) => void;
    const listening = new Promise<number>((resolve) => {
      resolvePort = resolve;
    });
    const server = serve(
      { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
      (info) => resolvePort((info as AddressInfo).port),
    );
    closers.unshift(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const base = `http://127.0.0.1:${await listening}`;
    process.env.STATION_API_BASE = base;
    Reflect.set(context, 'port', Number(new URL(base).port));
    await beforeRoutes?.({
      home,
      terminalA,
      aProjectId: aProject.id,
      bProjectId: bProject.id,
    });
    // Exercise the real permission observer without leaving a timer in this fixture.
    let worker: AutomaticIndex | undefined;
    const startup = pastChats
      ? vi
          .spyOn(AutomaticIndex.prototype, 'start')
          .mockImplementationOnce(function (this: AutomaticIndex) {
            worker = this;
            void this.refresh();
          })
      : undefined;
    const result = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    closers.unshift(async () => {
      result.serverUpdate.stop();
      await result.projectRoomRuntime.close();
      const taskRoomClose = await result.projectTaskRoomRuntime?.close();
      if (taskRoomClose && taskRoomClose.kind !== 'closed')
        throw new Error(
          `Project/Task room runtime did not close: ${taskRoomClose.kind}`,
        );
    });
    startup?.mockRestore();
    if (pastChats) {
      if (!worker) throw new Error('Automatic chat search did not start');
      await worker.idle();
      const index = new SqliteVecIndexProvider({
        dbPath: join(home, 'knowledge-index', 'index.db'),
      });
      const embedder = context.resolveEmbeddingProvider();
      if (!embedder) throw new Error('Missing fixture search model');
      try {
        await runAsStationKnowledgeIndexer(() =>
          index.rebuildRoot(CONVERSATION_ROOT_ID, {
            store: knowledge,
            embedder,
          }),
        );
        expect(index.indexedIds(CONVERSATION_ROOT_ID)).toContain('a-conv');
      } finally {
        index.close();
      }
    }
    await result.kitLifecycleReady;
    if (terminalProof) {
      const gateway = terminalGatewayFor(app);
      if (!gateway)
        throw new Error('Production terminal gateway was not registered');
      if (!(server instanceof Server))
        throw new Error('Fixture requires its HTTP/1 listener');
      gateway.mount(server, { upgraded: () => undefined });
      closers.unshift(() => gateway.stop());
    }

    return {
      app,
      embed,
      stopRuntime,
      setSearchModel: (enabled: boolean) => {
        withoutEmbeddings = !enabled;
      },
      security: context.environmentSecurityService,
      base,
      terminalA,
      terminalB,
      eventBus,
      monitoringEvents,
      knowledge,
      featurePreviews,
      store,
      orchestration,
      home,
      memory,
      aProject,
      bProject,
      aTask,
      bTask,
    };
  }

  /** The production ticket mint, through the real HTTP admission. */
  async function mintTicket(base: string, credential: string) {
    const response = await fetch(`${base}/api/terminal/tickets`, {
      method: 'POST',
      headers: { authorization: `Bearer ${credential}`, origin: base },
    });
    const body = response.ok
      ? ((await response.json()) as { data: { ticket: string } })
      : undefined;
    return { status: response.status, ticket: body?.data.ticket };
  }
  async function socket(base: string, credential: string, origin = base) {
    const minted = await mintTicket(base, credential);
    if (!minted.ticket) throw new Error(`ticket ${minted.status}`);
    const ws = new WebSocket(
      `${base.replace('http:', 'ws:')}/api/terminal/socket`,
      ['station.terminal.v1', `station.terminal.ticket.${minted.ticket}`],
      { origin },
    );
    closers.unshift(() => ws.terminate());
    const frames: Array<{ type: string; requestId?: string; code?: string }> =
      [];
    ws.on('message', (raw, binary) => {
      if (!binary)
        frames.push(
          z
            .object({
              type: z.string(),
              requestId: z.string().optional(),
              code: z.string().optional(),
            })
            .parse(JSON.parse(raw.toString())),
        );
    });
    await once(ws, 'open');
    return { ws, frames };
  }

  test.skipIf(process.platform === 'win32')(
    'production terminal gateway admits only a ticket minted through HTTP admission',
    async () => {
      const { base, security } = await setup(true);
      // No ticket: refused before any socket exists, even on loopback.
      const bare = new WebSocket(
        `${base.replace('http:', 'ws:')}/api/terminal/socket`,
        ['station.terminal.v1'],
      );
      bare.on('error', () => undefined);
      closers.unshift(() => bare.terminate());
      const [, refused] = (await once(bare, 'unexpected-response')) as [
        unknown,
        { statusCode: number; resume(): void },
      ];
      refused.resume();
      expect(refused.statusCode).toBe(401);
      // The ticket carries the HTTP decision, so a WebView or tailnet Origin
      // the allowlist does not know is admitted by the same rule.
      const valid = await socket(
        base,
        OPERATOR_CREDENTIAL,
        'capacitor://localhost',
      );
      await expect
        .poll(
          () => valid.frames.some((frame) => frame.type === 'authenticated'),
          { timeout: 10000 },
        )
        .toBe(true);
      expect(valid.ws.protocol).toBe('station.terminal.v1');
      const authorization = vi
        .spyOn(security, 'authorizeCredential')
        .mockReturnValue(false);
      expect((await mintTicket(base, OPERATOR_CREDENTIAL)).ticket).toBe(
        undefined,
      );
      authorization.mockRestore();
      expect((await mintTicket(base, 'wrong-operator-credential')).status).toBe(
        401,
      );
    },
  );

  test.skipIf(process.platform === 'win32')(
    'production terminal gateway consumes the per-operation scope decision',
    async () => {
      const { base, aProject } = await setup(true);
      const client = await socket(base, OPERATOR_CREDENTIAL);
      await expect
        .poll(
          () => client.frames.some((frame) => frame.type === 'authenticated'),
          { timeout: 10000 },
        )
        .toBe(true);
      // The shared policy is tested independently. This isolates the production
      // caller's obligation to consume its current decision after authentication.
      vi.mocked(terminalScopeAllows).mockReturnValue(false);
      client.ws.send(
        JSON.stringify({
          type: 'list',
          requestId: 'scoped-list',
          projectId: aProject.id,
          bindingKey: 'project',
        }),
      );
      await expect
        .poll(
          () =>
            client.frames.find((frame) => frame.requestId === 'scoped-list'),
          { timeout: 10000 },
        )
        .toEqual({
          type: 'error',
          requestId: 'scoped-list',
          code: 'terminal-refused',
        });
    },
  );

  test('a terminal socket ticket can open a shell in its chat folder', async () => {
    const processEvents = new EventEmitter();
    vi.spyOn(NodePtyAdapter.prototype, 'spawn').mockResolvedValue({
      pid: 1,
      write() {},
      resize() {},
      kill() {
        processEvents.emit('exit', { exitCode: 0, signal: null });
      },
      onData: () => () => {},
      onExit(callback) {
        processEvents.on('exit', callback);
        return () => {
          processEvents.off('exit', callback);
        };
      },
    });
    const { base, aProject, terminalA } = await setup(true);
    const client = await socket(base, OPERATOR_CREDENTIAL);
    client.ws.send(
      JSON.stringify({
        type: 'open',
        requestId: 'open-chat-shell',
        channel: 1,
        projectId: aProject.id,
        bindingKey: 'thread:a-chat',
        cols: 80,
        rows: 24,
      }),
    );
    await expect
      .poll(
        () =>
          client.frames.find(
            ({ requestId }) => requestId === 'open-chat-shell',
          ),
        { timeout: 10000 },
      )
      .toMatchObject({ type: 'attached' });
    const response = await fetch(
      `${base}/api/projects/a-project/terminal-sessions?bindingKey=thread:a-chat`,
      { headers: { authorization: `Bearer ${OPERATOR_CREDENTIAL}` } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: [
        {
          cwd: await realpath(join(terminalA, 'chat-folder')),
          status: 'running',
        },
      ],
    });

    // The conversation has shells of its own, in the same folder, opened over
    // HTTP the way a docked Terminal opens its first one.
    const call = (
      path: string,
      body?: unknown,
      authorization: string | null = `Bearer ${OPERATOR_CREDENTIAL}`,
    ) =>
      fetch(`${base}/api/projects/${path}`, {
        ...(body === undefined
          ? {}
          : { method: 'POST', body: JSON.stringify(body) }),
        headers: {
          ...(authorization ? { authorization } : {}),
          'content-type': 'application/json',
        },
      });
    const shell = { cols: 80, rows: 24, bindingKey: 'conversation:a-chat' };
    const opened = await call('a-project/terminal-sessions', shell);
    expect(opened.status, await opened.clone().text()).toBe(200);
    expect(await opened.json()).toMatchObject({
      data: { cwd: await realpath(join(terminalA, 'chat-folder')) },
    });
    const scripts = 'terminal-scripts?bindingKey=conversation:a-chat';
    expect((await call(`a-project/${scripts}`)).status).toBe(200);
    // Another Project's page cannot reach it.
    expect((await call('b-project/terminal-sessions', shell)).status).toBe(403);
    expect((await call(`b-project/${scripts}`)).status).toBe(403);
    // It takes what the Project's own terminal takes, and no less.
    for (const bindingKey of ['project', 'conversation:a-chat'])
      for (const nobody of [null, 'Bearer not-a-credential'])
        expect(
          (
            await call(
              'a-project/terminal-sessions',
              { ...shell, bindingKey },
              nobody,
            )
          ).status,
          `${bindingKey} ${nobody}`,
        ).toBeGreaterThanOrEqual(401);
  });

  // #492: the production restore resolves each binding as it is NOW. Project
  // B's shell was recorded in terminal-a; B now lives in terminal-b, so a
  // restart must not reopen it there. Project A still lives in terminal-a.
  test('production restore refuses a shell whose Project moved, with the reason', async () => {
    const ids = { moved: crypto.randomUUID(), kept: crypto.randomUUID() };
    const { base } = await setup(true, async (fixture) => {
      const cwd = await realpath(fixture.terminalA);
      const shell = (terminalId: string, projectId: string) => ({
        projectId,
        bindingKey: 'project',
        terminalId,
        cwd,
        cols: 80,
        rows: 24,
        status: 'running',
        createdAt: Date.parse(NOW),
        ordinal: 1,
      });
      writeFileSync(
        join(fixture.home, 'terminal-sessions.json'),
        JSON.stringify([
          shell(ids.moved, fixture.bProjectId),
          shell(ids.kept, fixture.aProjectId),
        ]),
      );
    });
    const list = async (slug: string) => {
      const response = await fetch(
        `${base}/api/projects/${slug}/terminal-sessions?bindingKey=project`,
        {
          headers: {
            authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
            origin: base,
          },
        },
      );
      expect(response.status).toBe(200);
      return (
        (await response.json()) as {
          data: {
            terminalId: string;
            status: string;
            restoreRefused?: { reason: string };
          }[];
        }
      ).data;
    };
    const [moved] = await list('b-project');
    expect(moved).toMatchObject({
      terminalId: ids.moved,
      status: 'exited',
      restoreRefused: {
        reason: 'its directory is no longer inside its Project or chat',
      },
    });
    // The control: its binding still resolves where it was, so it is not
    // refused (it reopens; on a host without /bin/sh its spawn fails).
    const [kept] = await list('a-project');
    expect(kept?.terminalId).toBe(ids.kept);
    expect(kept?.restoreRefused).toBeUndefined();
  });

  // #3994 owner decision: the operator's own paired device (tied to no
  // person) is the operator; the same device tied to a member is not.
  test.each([
    ["the operator's own", undefined, 200],
    ["a member's", { kind: 'account' }, 'refused'],
  ] as const)(
    'production terminal ticket mint for %s paired device',
    async (_name, principalBinding, status) => {
      const { base, security } = await setup(true);
      vi.spyOn(security, 'verifyOperatorCredential').mockReturnValue(false);
      vi.spyOn(security, 'resolveGrantedScope').mockReturnValue(
        'orchestration:read orchestration:operate terminal:operate',
      );
      const device = {
        id: 'remote-device',
        kind: 'device',
        revokedAt: null,
        ...(principalBinding && { principalBinding }),
      };
      vi.spyOn(security, 'identifyDevice').mockReturnValue(device as never);
      vi.spyOn(security.devicePairing, 'identifyDevice').mockReturnValue({
        id: 'remote-device',
      } as never);
      const minted = await mintTicket(base, OPERATOR_CREDENTIAL);
      if (status === 200) expect(minted.status).toBe(200);
      else {
        // Refused at HTTP admission (account-bound) or by the operator gate.
        expect([401, 403]).toContain(minted.status);
        expect(minted.ticket).toBeUndefined();
      }
    },
  );

  test.each([
    // A person's binding as pairing stores it: a Tailscale login.
    [
      'member-bound',
      {
        principalBinding: {
          provider: 'tailscale-serve',
          subject: 'carol',
          approvedAt: 0,
          approvalId: 'approval-carol',
          approvedBy: A,
        },
      },
    ],
    ['delegated', { kind: 'delegation' }],
  ] as const)(
    'production terminal ticket mint refuses a current %s device with terminal scope',
    async (name, difference) => {
      stationGate.open = true;
      const { base, security } = await setup(true);
      vi.spyOn(security, 'verifyOperatorCredential').mockReturnValue(false);
      vi.spyOn(security, 'resolveGrantedScope').mockReturnValue(
        'orchestration:read orchestration:operate terminal:operate',
      );
      const own = { id: 'remote-device', kind: 'device', revokedAt: null };
      const identify = vi.spyOn(security, 'identifyDevice');
      const paired = vi.spyOn(security.devicePairing, 'identifyDevice');
      const present = (device: object) => {
        identify.mockReturnValue(device as never);
        paired.mockReturnValue(device as never);
      };
      // Control: the same request from the operator's own device is admitted.
      present(own);
      expect((await mintTicket(base, OPERATOR_CREDENTIAL)).status).toBe(200);
      const device = { ...own, ...difference };
      // A Station opens no socket at all; the route refuses it a ticket too.
      expect(refusedOnWebSocket(device as never)).toBe(name === 'delegated');
      present(device);
      const response = await fetch(`${base}/api/terminal/tickets`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
          origin: base,
        },
      });
      // A refusal, not an earlier HTTP admission failure: a person's device
      // stops at the gate for other people, which keeps the terminal for the
      // Station's owner; a Station's connection reaches the route's own.
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(
        name === 'delegated'
          ? { success: false, error: 'Terminal access refused' }
          : {
              success: false,
              code: 'station_owner_only',
              error: "This is for this Station's owner.",
            },
      );
    },
  );

  test.each(['account', 'personal-token'] as const)(
    'production terminal ticket mint refuses %s credentials',
    async (kind) => {
      const { base, security } = await setup(true);
      vi.spyOn(security, 'identifyDevice').mockReturnValue(
        kind === 'account'
          ? { principalBinding: { kind: 'account' } }
          : { credentialKind: 'personal-token' },
      );
      const minted = await mintTicket(base, OPERATOR_CREDENTIAL);
      expect(minted.ticket).toBeUndefined();
      expect([401, 403]).toContain(minted.status);
    },
  );

  type Caller =
    | { session: string; channel: StationControlMcpTokenChannel }
    | 'raw-token';

  /** A request exactly as a station-control tool makes it. */
  async function asTool(
    caller: Caller,
    path: string,
    init?: RequestInit,
  ): Promise<any> {
    if (caller === 'raw-token') return api(path, init);
    const token = mintStationControlMcpToken(
      caller.session,
      caller.channel,
    ).token;
    return withStationControlCallerContext({ token, resolve: () => null }, () =>
      api(path, init),
    );
  }

  const B_CALLERS: Record<string, Caller> = {
    'bound B': { session: 'b-agent', channel: 'sdk-in-process' },
    'delegated-custody B': { session: 'b-agent', channel: 'http-header-token' },
    'bearer-exposed B': { session: 'b-agent', channel: 'url-token' },
  };
  const BOUND_OPERATOR: Caller = {
    session: 'a-agent',
    channel: 'sdk-in-process',
  };
  const DELEGATED_OPERATOR: Caller = {
    session: 'a-agent',
    channel: 'http-header-token',
  };
  const NO_OWNER: Caller = { session: 'no-record', channel: 'sdk-in-process' };
  const C_BEARER: Caller = { session: 'c-agent', channel: 'url-token' };

  async function asOperatorUi(base: string, path: string): Promise<any> {
    const response = await fetch(`${base}${path}`, {
      headers: { authorization: `Bearer ${OPERATOR_CREDENTIAL}` },
    });
    return response.json();
  }

  test('only the owner controls chat memory and new proposals honor the chat setting', async () => {
    const { base, featurePreviews, home } = await setup();
    vi.stubEnv('STATION_HOME', home);
    closers.push(() => {
      vi.unstubAllEnvs();
    });
    const path = '/api/knowledge/memory';
    const headers = {
      authorization: 'Bearer ' + OPERATOR_CREDENTIAL,
      'content-type': 'application/json',
    };
    const chat = (id: string, mode?: string) =>
      fetch(base + path + '/chats/' + id, {
        headers,
        ...(mode ? { method: 'PUT', body: JSON.stringify({ mode }) } : {}),
      });
    expect((await chat('a-chat')).status).toBe(404);
    expect((await fetch(base + path + '/chat-modes', { headers })).status).toBe(
      404,
    );
    await featurePreviews.setEnabled('private-memory', true);
    expect(await asOperatorUi(base, path + '/chat-modes')).toMatchObject({
      data: { modes: ['normal', 'read-only', 'temporary'] },
    });
    expect(await (await chat('a-chat')).json()).toEqual({
      success: true,
      data: { mode: 'normal' },
    });
    expect((await chat('unknown', 'temporary')).status).toBe(403);
    expect((await chat('b-chat', 'temporary')).status).toBe(403);
    expect((await chat('a-chat', 'bogus')).status).toBe(400);
    expect(
      (await fetch(base + path + '/root', { headers, method: 'POST' })).status,
    ).toBe(200);
    const propose = () =>
      fetch(base + path + '/proposals', {
        headers,
        method: 'POST',
        body: JSON.stringify({
          requestKey: 'chat-setting-case',
          candidate: {
            type: 'raw',
            title: 'Example',
            body: 'A chat note',
            category: 'memory',
            provenance: { agent: 'test', session_id: 'a-chat' },
          },
          evidence: { agent: 'test', proposal: 'A chat note' },
        }),
      });
    for (const mode of ['read-only', 'temporary']) {
      expect(await (await chat('a-chat', mode)).json()).toEqual({
        success: true,
        data: { mode },
      });
      expect((await propose()).status).toBe(403);
      expect(await (await chat('a-agent')).json()).toMatchObject({
        data: { mode: 'normal' },
      });
    }
    expect(
      (
        await asTool(BOUND_OPERATOR, '/knowledge/memory/chats/a-chat', {
          method: 'PUT',
          body: JSON.stringify({ mode: 'normal' }),
        })
      ).success,
    ).not.toBe(true);
    await featurePreviews.setEnabled('private-memory', false);
    expect((await chat('a-chat', 'normal')).status).toBe(404);
    await featurePreviews.setEnabled('private-memory', true);
    expect(await (await chat('a-chat')).json()).toMatchObject({
      data: { mode: 'temporary' },
    });
    expect((await chat('a-chat', 'normal')).status).toBe(200);
    expect((await propose()).status).toBe(201);
  });

  /**
   * Chat memory settings, asked by the owner, with one chat an old device of
   * theirs started (recorded under that device's id).
   */
  async function oldDeviceChatMemory(
    check: (
      chat: (id: string) => Promise<{ status: number; body: unknown }>,
    ) => Promise<void>,
  ) {
    const OLD_PHONE = 'human:device:old-phone';
    const { base, featurePreviews, home, store } = await setup();
    vi.stubEnv('STATION_HOME', home);
    closers.push(() => {
      vi.unstubAllEnvs();
    });
    registerOperatorOwnerSource({
      isOperatorOwned: (id) => id === OLD_PHONE,
      operatorOwnedIds: () => [A, OLD_PHONE],
    });
    try {
      store.appendEvent({
        eventId: 'old-phone-chat:start',
        threadId: 'old-phone-chat',
        sessionId: 'old-phone-chat',
        provider: 'claude',
        method: 'session.started',
        createdAt: NOW,
        metadata: { userId: OLD_PHONE },
      });
      await featurePreviews.setEnabled('private-memory', true);
      await check(async (id) => {
        const response = await fetch(
          `${base}/api/knowledge/memory/chats/${id}`,
          { headers: { authorization: `Bearer ${OPERATOR_CREDENTIAL}` } },
        );
        return { status: response.status, body: await response.json() };
      });
    } finally {
      registerOperatorOwnerSource(undefined);
    }
  }

  test('the owner’s chat memory setting reaches a chat an old device of theirs started', async () => {
    await oldDeviceChatMemory(async (chat) => {
      expect(await chat('old-phone-chat')).toEqual({
        status: 200,
        body: { success: true, data: { mode: 'normal' } },
      });
    });
  });

  test('another person’s chat memory setting stays refused to the owner, as a chat that does not exist', async () => {
    await oldDeviceChatMemory(async (chat) => {
      // The owner's own chat is theirs.
      expect((await chat('a-chat')).status).toBe(200);
      const missing = await chat('missing-chat');
      expect(missing.status).toBe(403);
      expect(await chat('b-chat')).toEqual(missing);
    });
  });

  test('the public MCP client reads a cataloged Agent and reports a missing slug under its caller credential', async () => {
    const { token } = mintStationControlMcpToken(
      'b-agent',
      'http-header-token',
      undefined,
      undefined,
      ['get_agent'],
    );
    const forwarded: boolean[] = [];
    const { base } = await setup(false, undefined, (request) => {
      forwarded.push(
        request.headers.get(STATION_CONTROL_CALLER_TOKEN_HEADER) === token,
      );
    });
    const client = new Client({
      name: 'station-control-agent-read-proof',
      version: '1',
    });
    const transport = new StreamableHTTPClientTransport(
      new URL(STATION_CONTROL_MCP_PATH, base),
      {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      },
    );
    try {
      await client.connect(transport);
      const found = await client.callTool({
        name: 'get_agent',
        arguments: { slug: 'control-proof' },
      });
      expect(forwarded).toEqual([true]);
      const foundContent = found.content[0];
      if (foundContent?.type !== 'text')
        throw new Error('Expected text in the Agent tool result');
      expect(found.isError, foundContent.text).not.toBe(true);
      expect(JSON.parse(foundContent.text)).toEqual({
        success: true,
        data: {
          version: MEMBER_AGENT_VIEW_VERSION,
          kind: 'member-agent',
          slug: 'control-proof',
          name: 'Control Proof',
          project: 'b-project',
        },
      });

      for (const slug of ['absent-agent', 'operator-only']) {
        const unavailable = await client.callTool({
          name: 'get_agent',
          arguments: { slug },
        });
        expect(unavailable.isError).toBe(true);
        const content = unavailable.content[0];
        if (content?.type !== 'text')
          throw new Error('Expected text in the unavailable Agent result');
        expect(JSON.parse(content.text)).toEqual({
          success: false,
          error: `Agent '${slug}' not found`,
        });
      }
      expect(forwarded).toEqual([true, true, true]);
    } finally {
      await client.close();
    }
  });

  test('companion host prerequisites require the operator in person through the production auth boundary', async () => {
    const { base } = await setup();
    companionProbe.mockClear();
    const path = '/api/operator/telemetry-companion/prerequisites';
    expect(await asOperatorUi(base, path)).toEqual({
      data: {
        kind: 'unavailable',
        checkedAt: '2026-10-23T00:00:00.000Z',
        reason: 'container-daemon-unavailable',
      },
    });
    expect(companionProbe).toHaveBeenCalledTimes(1);
    expect(companionProbe).toHaveBeenLastCalledWith(undefined);
    await asOperatorUi(base, `${path}?artifactEvidence=1`);
    expect(companionProbe).toHaveBeenCalledTimes(2);
    expect(companionProbe).toHaveBeenLastCalledWith(
      expect.objectContaining({ installKind: expect.any(String) }),
    );
    const agentMarked = await fetch(`${base}${path}`, {
      headers: {
        authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
        [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
      },
    });
    expect(agentMarked.status).toBe(403);
    for (const caller of [
      BOUND_OPERATOR,
      DELEGATED_OPERATOR,
      ...Object.values(B_CALLERS),
      'raw-token' as const,
    ]) {
      const response = await asTool(caller, path);
      expect(response.data).toBeUndefined();
      expect(response.code ?? response.error?.code).toBeTruthy();
    }
    expect(companionProbe).toHaveBeenCalledTimes(2);
  });

  test('archive preparation accepts operator identity or management authority while refusing agent calls', async () => {
    const { base } = await setup();
    companionPrepare.mockClear();
    const path = '/api/operator/telemetry-companion/archive-preparations';
    const post = (credential: string, agent = false) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credential}`,
          'content-type': 'application/json',
          ...(agent
            ? {
                [STATION_CONTROL_ORIGIN_HEADER]:
                  STATION_CONTROL_ORIGIN_AGENT_TOOL,
              }
            : {}),
        },
        body: JSON.stringify({
          operationId: '01234567-89ab-4cde-8fab-0123456789ab',
        }),
      });
    expect((await post(OPERATOR_CREDENTIAL)).status).toBe(503);
    expect(companionPrepare).toHaveBeenCalledTimes(1);
    expect((await post(TELEMETRY_OPERATOR_CREDENTIAL, true)).status).toBe(403);
    expect(companionPrepare).toHaveBeenCalledTimes(1);
    const allowed = await post(TELEMETRY_OPERATOR_CREDENTIAL);
    expect(allowed.status).toBe(503);
    expect(await allowed.json()).toEqual({
      error: { code: 'companion_preparation_unavailable' },
    });
    expect(companionPrepare).toHaveBeenCalledTimes(2);
  });

  test('installation admission retains operator identity and management scope while refusing agent calls', async () => {
    const { base } = await setup();
    companionInstall.mockClear();
    const post = (credential: string, agent = false) =>
      fetch(`${base}/api/operator/telemetry-companion/installations`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credential}`,
          'content-type': 'application/json',
          ...(agent
            ? {
                [STATION_CONTROL_ORIGIN_HEADER]:
                  STATION_CONTROL_ORIGIN_AGENT_TOOL,
              }
            : {}),
        },
        body: JSON.stringify({
          installationId: '01234567-89ab-4cde-8fab-0123456789ab',
          preparationId: '11234567-89ab-4cde-8fab-0123456789ab',
          host: 'selected-station',
          storage: 'managed-docker-volumes',
        }),
      });
    expect((await post(OPERATOR_CREDENTIAL)).status).toBe(503);
    expect(companionInstall).toHaveBeenCalledTimes(1);
    expect((await post(TELEMETRY_OPERATOR_CREDENTIAL, true)).status).toBe(403);
    expect(companionInstall).toHaveBeenCalledTimes(1);
    expect((await post(TELEMETRY_OPERATOR_CREDENTIAL)).status).toBe(503);
    expect(companionInstall).toHaveBeenCalledTimes(2);
  });

  const conversationIds = (body: any): string[] =>
    ((body?.data?.items ?? []) as { id: string }[]).map((item) => item.id);
  const transcript = (body: any): string => JSON.stringify(body?.data ?? null);

  test.skipIf(process.platform === 'win32')(
    'personal-operator terminal authority is wired through production routes with Project and binding isolation',
    async () => {
      const { base, aProject, bProject, terminalA, terminalB } =
        await setup(true);
      const session = z.object({
        success: z.literal(true),
        data: z.object({
          terminalId: z.string().uuid(),
          projectId: z.string(),
          cwd: z.string(),
          status: z.string(),
        }),
      });
      const journal = z.object({
        success: z.literal(true),
        data: z.object({
          journal: z.object({
            records: z.array(z.object({ data: z.string() })),
          }),
        }),
      });
      const call = (path: string, method = 'GET', body?: unknown) =>
        fetch(`${base}/api/projects/${path}`, {
          method,
          headers: {
            authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
            'content-type': 'application/json',
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        });
      const openedA = await call('a-project/terminal-sessions', 'POST', {
        cols: 80,
        rows: 24,
      });
      expect(openedA.status).toBe(200);
      const a = session.parse(await openedA.json()).data;
      expect(a.projectId).toBe(aProject.id);
      expect(a.cwd).toBe(await realpath(terminalA));
      const openedB = await call('b-project/terminal-sessions', 'POST', {
        cols: 80,
        rows: 24,
      });
      expect(openedB.status).toBe(200);
      const b = session.parse(await openedB.json()).data;
      expect(b.projectId).toBe(bProject.id);
      expect(b.cwd).toBe(await realpath(terminalB));
      expect(
        (await call(`b-project/terminal-sessions/${a.terminalId}`)).status,
      ).toBe(403);
      expect(
        (
          await call(
            `a-project/terminal-sessions/${a.terminalId}?bindingKey=thread:a-agent`,
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await call(
            `b-project/terminal-sessions/${a.terminalId}/input`,
            'POST',
            { data: 'wrong Project\r' },
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await call(
            `a-project/terminal-sessions/${a.terminalId}/input`,
            'POST',
            { data: "pwd; printf '%s%s\\n' 'production:' 'terminal'\r" },
          )
        ).status,
      ).toBe(200);
      await expect
        .poll(
          async () =>
            journal
              .parse(
                await (
                  await call(`a-project/terminal-sessions/${a.terminalId}`)
                ).json(),
              )
              .data.journal.records.map((row) => row.data)
              .join(''),
          { timeout: 10000 },
        )
        .toContain('production:terminal');
      const text = journal
        .parse(
          await (
            await call(`a-project/terminal-sessions/${a.terminalId}`)
          ).json(),
        )
        .data.journal.records.map((row) => row.data)
        .join('');
      expect(text).toContain(await realpath(terminalA));
      expect(text).not.toContain('wrong Project');
      expect(
        (await call(`a-project/terminal-sessions/${a.terminalId}`, 'DELETE'))
          .status,
      ).toBe(200);
      expect(
        (await call(`b-project/terminal-sessions/${b.terminalId}`, 'DELETE'))
          .status,
      ).toBe(200);
    },
  );

  test('conversations: B’s callers see B’s, never A’s; a bound operator sees A’s; the raw token none', async () => {
    const { base } = await setup();
    // The route list_conversations reads: the owner-scoped chat discovery.
    const discovery = '/api/conversations?view=discovery&agent=station';
    for (const [label, caller] of Object.entries(B_CALLERS)) {
      expect([label, conversationIds(await asTool(caller, discovery))]).toEqual(
        [label, ['b-conv']],
      );
      expect([
        label,
        transcript(
          await asTool(caller, '/agents/station/conversations/b-conv/messages'),
        ).includes('B-OWN-TRANSCRIPT'),
        transcript(
          await asTool(caller, '/agents/station/conversations/a-conv/messages'),
        ).includes('A-PRIVATE-TRANSCRIPT'),
      ]).toEqual([label, true, false]);
    }
    expect(conversationIds(await asTool(BOUND_OPERATOR, discovery))).toEqual([
      'a-conv',
    ]);
    expect((await asTool('raw-token', discovery)).code).toBe(
      'station_control_caller_required',
    );
    expect((await asTool(NO_OWNER, discovery)).code).toBe(
      'station_control_role_required',
    );
    // No tool reads the per-agent list any more, so it is closed to agents.
    expect(
      (await asTool(BOUND_OPERATOR, '/agents/station/conversations')).code,
    ).toBe('station_control_route_unmapped');
    // The operator's own UI is unchanged: its own conversations.
    expect(
      conversationIds(
        await asOperatorUi(base, '/agents/station/conversations'),
      ),
    ).toEqual(['a-conv']);
  });

  test('delete_conversation: B’s agent cannot delete A’s conversation; its own it can', async () => {
    const { memory } = await setup();
    const refused = await asTool(
      B_CALLERS['bearer-exposed B']!,
      '/agents/station/conversations/a-conv',
      { method: 'DELETE' },
    );
    expect(refused).toMatchObject({
      success: false,
      error: 'Conversation not found',
    });
    expect(await memory.getConversation('a-conv')).not.toBeNull();
    const own = await asTool(
      B_CALLERS['bearer-exposed B']!,
      '/agents/station/conversations/b-conv',
      { method: 'DELETE' },
    );
    expect(own).toMatchObject({ success: true });
    expect(await memory.getConversation('b-conv')).toBeNull();
  });

  test('the board: a session face is the owner’s; an account owner’s Task faces follow its Project membership', async () => {
    const { aProject, bProject, aTask, bTask } = await setup();
    const board = (caller: Caller, query: string) =>
      asTool(caller, `/api/board?${query}`);
    for (const [label, caller] of Object.entries(B_CALLERS)) {
      expect([
        label,
        (await board(caller, 'kind=session&id=b-chat')).success,
        (await board(caller, 'kind=session&id=a-chat')).code,
        (
          await board(
            caller,
            `kind=task&id=${bTask.id}&projectId=${bProject.id}`,
          )
        ).success,
        (
          await board(
            caller,
            `kind=task&id=${aTask.id}&projectId=${aProject.id}`,
          )
        ).code,
      ]).toEqual([
        label,
        true,
        'board_reference_unresolvable',
        true,
        'board_reference_unresolvable',
      ]);
    }
    // Changing A's session face is refused like reading it; B's own face
    // reaches the store (which then reports there is no such widget).
    const unpin = (id: string) =>
      asTool(B_CALLERS['bound B']!, '/api/board/unpin', {
        method: 'POST',
        body: JSON.stringify({
          reference: { kind: 'session', id },
          name: 'no-such-widget',
        }),
      });
    expect((await unpin('a-chat')).code).toBe('board_reference_unresolvable');
    expect((await unpin('b-chat')).code).not.toBe(
      'board_reference_unresolvable',
    );
    // RD-7 (inverted): C is not an account but is still a person held to
    // Project roles. A member of no Project, its agent reaches no Task face.
    expect(
      (
        await board(
          C_BEARER,
          `kind=task&id=${aTask.id}&projectId=${aProject.id}`,
        )
      ).code,
    ).toBe('board_reference_unresolvable');
    expect(
      (await board(BOUND_OPERATOR, 'kind=session&id=a-chat')).success,
    ).toBe(true);
    expect((await board(BOUND_OPERATOR, 'kind=session&id=b-chat')).code).toBe(
      'board_reference_unresolvable',
    );
  });

  test('Projects: an account owner’s agent sees exactly its member Projects; the operator sees them all and a non-account owner none', async () => {
    const { base } = await setup();
    const slugs = (body: any) =>
      ((body?.data ?? []) as { slug: string }[]).map((p) => p.slug).sort();
    for (const [label, caller] of Object.entries(B_CALLERS)) {
      expect([label, slugs(await asTool(caller, '/api/projects'))]).toEqual([
        label,
        ['b-project'],
      ]);
      expect([
        label,
        (await asTool(caller, '/api/projects/b-project')).success,
        (await asTool(caller, '/api/projects/a-project')).success,
        (await asTool(caller, '/api/projects/a-project/layouts')).success,
      ]).toEqual([label, true, false, false]);
    }
    expect(slugs(await asTool(BOUND_OPERATOR, '/api/projects'))).toEqual([
      'a-project',
      'b-project',
    ]);
    expect(slugs(await asTool(DELEGATED_OPERATOR, '/api/projects'))).toEqual([
      'a-project',
      'b-project',
    ]);
    // RD-7 (inverted): C is a person who is a member of no Project.
    expect(slugs(await asTool(C_BEARER, '/api/projects'))).toEqual([]);
    expect((await asTool('raw-token', '/api/projects')).code).toBe(
      'station_control_caller_required',
    );
    expect(slugs(await asOperatorUi(base, '/api/projects'))).toEqual([
      'a-project',
      'b-project',
    ]);
  });

  test('the operator can read global Knowledge, but Station Control cannot call the UI routes', async () => {
    const { base } = await setup(
      false,
      undefined,
      undefined,
      false,
      true,
      true,
    );
    const status = '/api/knowledge/status';
    const search = '/api/knowledge/search';
    const init = {
      method: 'POST',
      body: JSON.stringify({ query: 'fixture' }),
    };
    expect((await asOperatorUi(base, status)).data.stats.projectCount).toBe(2);
    const response = await fetch(base + search, {
      ...init,
      headers: {
        authorization: 'Bearer ' + OPERATOR_CREDENTIAL,
        'content-type': 'application/json',
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: expect.arrayContaining([
        { projectSlug: 'a-project', results: [{ text: 'a-project' }] },
        { projectSlug: 'b-project', results: [{ text: 'b-project' }] },
      ]),
    });
    // The agent tool searches /index/search. Neither global UI address
    // is mapped to a Station Control tool, even for the owner's agent.
    for (const caller of [
      ...Object.values(B_CALLERS),
      C_BEARER,
      BOUND_OPERATOR,
    ]) {
      for (const result of [
        await asTool(caller, status),
        await asTool(caller, search, init),
      ]) {
        expect(result).toMatchObject({
          success: false,
          code: 'station_control_route_unmapped',
        });
        expect(result).not.toHaveProperty('data');
      }
    }
  });

  test('run locations (#3391): no station-control caller reaches them; the operator UI gets every Project’s, and boot carries none', async () => {
    const { base } = await setup();
    for (const caller of [
      ...Object.values(B_CALLERS),
      BOUND_OPERATOR,
      DELEGATED_OPERATOR,
      C_BEARER,
    ]) {
      const body = await asTool(caller, '/api/projects/run-locations');
      expect(body).toMatchObject({
        success: false,
        code: 'station_control_route_unmapped',
      });
    }
    const ui = await asOperatorUi(base, '/api/projects/run-locations');
    expect(ui.success).toBe(true);
    expect(Object.keys(ui.data).sort()).toEqual(['a-project', 'b-project']);
    const boot = await asOperatorUi(base, '/api/boot');
    const projects = boot.sections.projects.data.data as Record<
      string,
      unknown
    >[];
    expect(projects.map(({ slug }) => slug).sort()).toEqual([
      'a-project',
      'b-project',
    ]);
    expect(projects.filter((project) => 'runsAt' in project)).toEqual([]);
  });

  test('read_logs: agent callers need a grant; the operator UI remains redacted', async () => {
    const { base } = await setup();
    const apiKeys = (body: any) =>
      ((body?.entries ?? []) as { config?: { apiKey?: string } }[]).map(
        (entry) => entry.config?.apiKey,
      );
    for (const [label, caller] of Object.entries({
      ...B_CALLERS,
      'delegated-custody operator': DELEGATED_OPERATOR,
      'bound operator agent': BOUND_OPERATOR,
    })) {
      expect([label, await asTool(caller, '/api/diagnostics/logs')]).toEqual([
        label,
        expect.objectContaining({
          error: 'Diagnostics log access is not granted',
        }),
      ]);
    }
    // Slice D: the raw token never reaches the route at all.
    expect(await asTool('raw-token', '/api/diagnostics/logs')).toMatchObject({
      success: false,
      code: 'station_control_caller_required',
    });
    // The operator credential carries no home-possession: redacted, as before.
    expect(apiKeys(await asOperatorUi(base, '/api/diagnostics/logs'))).toEqual([
      '[REDACTED]',
    ]);
  });

  test('chatServerLogApproval: only the operator changes it, only the owner grants a read, and turning it off revokes grants and open cards', async () => {
    const { base, store, home } = await setup(
      false,
      undefined,
      undefined,
      false,
      true,
    );
    // The operator's Agent session, now running a turn that may ask.
    const threadId = 'a-agent';
    store.upsertSession({
      threadId,
      provider: 'claude',
      status: 'running',
      createdAt: NOW,
      updatedAt: NOW,
    });
    store.appendEvent({
      eventId: `${threadId}:log-turn`,
      threadId,
      turnId: `${threadId}-log-turn`,
      provider: 'claude',
      method: 'turn.started',
      createdAt: NOW,
      prompt: 'check the server logs',
    });
    const payloads = () =>
      store.listEvents(threadId).map(({ payload }) => payload);
    const approvals = () =>
      payloads().filter((event) => event.method === 'request.opened');
    const resolution = (requestId: string) =>
      payloads().find(
        (event) =>
          event.method === 'request.resolved' && event.requestId === requestId,
      );
    const card = async (index: number) => {
      await expect.poll(() => approvals().length).toBeGreaterThan(index);
      const opened = approvals()[index];
      if (opened?.method !== 'request.opened')
        throw new Error('Expected a log approval card');
      expect(opened).toMatchObject({ approvalOrigin: 'server-log' });
      return opened;
    };
    const command = (
      opened: { requestId: string; eventId: string },
      decision: 'accept' | 'acceptForSession' | 'decline',
    ) =>
      JSON.stringify({
        type: 'respondToRequest',
        threadId,
        requestId: opened.requestId,
        expectedRequestEventId: opened.eventId,
        decision,
      });
    const answer = async (
      credential: string,
      opened: { requestId: string; eventId: string },
      decision: 'accept' | 'acceptForSession' | 'decline',
    ) =>
      (
        await fetch(`${base}/api/orchestration/commands`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${credential}`,
            'content-type': 'application/json',
          },
          body: command(opened, decision),
        })
      ).status;
    // One token for the whole session: minting another retires this one.
    const { token } = mintStationControlMcpToken(threadId, 'sdk-in-process');
    const asAgent = (path: string, init?: RequestInit) =>
      withStationControlCallerContext({ token, resolve: () => null }, () =>
        api(path, init),
      );
    const read = () => asAgent('/api/diagnostics/logs');
    const refused = { error: 'Diagnostics log access is not granted' };
    const entries = (body: any) =>
      ((body?.entries ?? []) as { config?: { apiKey?: string } }[]).map(
        (entry) => entry.config?.apiKey,
      );
    // The setting is changed the way Settings changes it.
    const saveSetting = async (enabled: boolean) => {
      const response = await fetch(`${base}/config/app`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ chatServerLogApproval: enabled }),
      });
      expect(response.status, await response.text()).toBe(200);
    };
    const saved = async () => {
      const path = join(home, 'config', 'app.json');
      return existsSync(path)
        ? JSON.parse(readFileSync(path, 'utf-8')).chatServerLogApproval
        : undefined;
    };

    // Off by default: no card opens and nothing is read.
    expect(await saved()).toBeUndefined();
    expect(await read()).toEqual(refused);
    expect(approvals()).toEqual([]);

    // The asking Agent cannot turn it on for itself.
    const agentWrite = await asAgent('/config/app', {
      method: 'PUT',
      body: JSON.stringify({ chatServerLogApproval: true }),
    });
    expect(agentWrite?.success).not.toBe(true);
    expect(await saved()).toBeUndefined();
    expect(await read()).toEqual(refused);
    expect(approvals()).toEqual([]);

    await saveSetting(true);
    expect(await saved()).toBe(true);
    // One query: neither the asking Agent nor an operator without
    // access:manage can answer it; the owner's answer admits exactly one
    // redacted read.
    const first = read();
    const single = await card(0);
    const agentAnswer = await asAgent('/api/orchestration/commands', {
      method: 'POST',
      body: command(single, 'acceptForSession'),
    });
    expect(agentAnswer?.success).not.toBe(true);
    expect(
      await answer(OPERATOR_CREDENTIAL, single, 'acceptForSession'),
    ).not.toBe(200);
    expect(resolution(single.requestId)).toBeUndefined();
    expect(await answer(ACCESS_MANAGER_CREDENTIAL, single, 'accept')).toBe(200);
    const firstBody = await first;
    expect(entries(firstBody)).toEqual(['[REDACTED]']);
    expect(JSON.stringify(firstBody)).not.toContain(LOG_SECRET);

    // The next query asks again; a session answer covers the ones after it.
    const second = read();
    const session = await card(1);
    expect(
      await answer(ACCESS_MANAGER_CREDENTIAL, session, 'acceptForSession'),
    ).toBe(200);
    expect(entries(await second)).toEqual(['[REDACTED]']);
    expect(entries(await read())).toEqual(['[REDACTED]']);
    expect(approvals()).toHaveLength(2);

    // Off mid-session: the next read is refused without a card, and turning
    // the setting back on needs the owner's consent again.
    await saveSetting(false);
    expect(await read()).toEqual(refused);
    expect(approvals()).toHaveLength(2);
    await saveSetting(true);
    const renewed = read();
    const again = await card(2);
    expect(await answer(ACCESS_MANAGER_CREDENTIAL, again, 'decline')).toBe(200);
    expect(await renewed).toEqual(refused);

    // An open card is cancelled when the setting turns off, and a late
    // answer cannot admit the read.
    const pending = read();
    const open = await card(3);
    await saveSetting(false);
    await expect
      .poll(() => resolution(open.requestId))
      .toMatchObject({ status: 'cancelled' });
    expect(await answer(ACCESS_MANAGER_CREDENTIAL, open, 'accept')).not.toBe(
      200,
    );
    expect(await pending).toEqual(refused);

    // An answer to a card opened before an off-and-on change admits
    // nothing, even though the setting is on again when the owner answers.
    await saveSetting(true);
    const stale = read();
    const before = await card(4);
    await saveSetting(false);
    await saveSetting(true);
    await expect
      .poll(() => resolution(before.requestId))
      .toMatchObject({ status: 'cancelled' });
    expect(await answer(ACCESS_MANAGER_CREDENTIAL, before, 'accept')).not.toBe(
      200,
    );
    expect(await stale).toEqual(refused);
    await saveSetting(false);
    expect(approvals()).toHaveLength(5);
  });

  test('chatServerLogApproval turned off outside Station: an answer given afterwards admits nothing, and the session asks again', async () => {
    const { base, store, home } = await setup(
      false,
      undefined,
      undefined,
      false,
      true,
    );
    const threadId = 'a-agent';
    store.upsertSession({
      threadId,
      provider: 'claude',
      status: 'running',
      createdAt: NOW,
      updatedAt: NOW,
    });
    store.appendEvent({
      eventId: `${threadId}:log-turn`,
      threadId,
      turnId: `${threadId}-log-turn`,
      provider: 'claude',
      method: 'turn.started',
      createdAt: NOW,
      prompt: 'check the server logs',
    });
    const approvals = () =>
      store
        .listEvents(threadId)
        .map(({ payload }) => payload)
        .filter((event) => event.method === 'request.opened');
    const card = async (index: number) => {
      await expect.poll(() => approvals().length).toBeGreaterThan(index);
      const opened = approvals()[index];
      if (opened?.method !== 'request.opened')
        throw new Error('Expected a log approval card');
      return opened;
    };
    const { token } = mintStationControlMcpToken(threadId, 'sdk-in-process');
    const read = () =>
      withStationControlCallerContext({ token, resolve: () => null }, () =>
        api('/api/diagnostics/logs'),
      );
    const saved = await fetch(`${base}/config/app`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ chatServerLogApproval: true }),
    });
    expect(saved.status, await saved.text()).toBe(200);
    // A hand edit of app.json, which no Settings write reports.
    const editOutsideStation = (enabled: boolean) => {
      const path = join(home, 'config', 'app.json');
      writeFileSync(
        path,
        JSON.stringify({
          ...JSON.parse(readFileSync(path, 'utf-8')),
          chatServerLogApproval: enabled,
        }),
      );
    };

    const pending = read();
    const open = await card(0);
    editOutsideStation(false);
    const answer = (
      opened: { requestId: string; eventId: string },
      decision: 'acceptForSession' | 'decline',
    ) =>
      fetch(`${base}/api/orchestration/commands`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ACCESS_MANAGER_CREDENTIAL}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          type: 'respondToRequest',
          threadId,
          requestId: opened.requestId,
          expectedRequestEventId: opened.eventId,
          decision,
        }),
      });
    const answered = await answer(open, 'acceptForSession');
    expect(answered.status).toBe(200);
    expect(await pending).toEqual({
      error: 'Diagnostics log access is not granted',
    });

    // The session answer did not survive: back on, the next read asks.
    editOutsideStation(true);
    const asked = read();
    const again = await card(1);
    expect(again.requestId).not.toBe(open.requestId);
    expect((await answer(again, 'decline')).status).toBe(200);
    expect(await asked).toEqual({
      error: 'Diagnostics log access is not granted',
    });
  });

  test('chatServerLogApproval off leaves a standing diagnostics grant in force and refuses only the chat card', async () => {
    const { base, store } = await setup(
      false,
      undefined,
      undefined,
      false,
      true,
    );
    // Two of the operator's own sessions; only one has the standing grant.
    const granted = 'a-agent';
    const ungranted = 'a-chat';
    for (const threadId of [granted, ungranted]) {
      store.upsertSession({
        threadId,
        provider: 'claude',
        status: 'running',
        createdAt: NOW,
        updatedAt: NOW,
      });
      store.appendEvent({
        eventId: `${threadId}:log-turn`,
        threadId,
        turnId: `${threadId}-log-turn`,
        provider: 'claude',
        method: 'turn.started',
        createdAt: NOW,
        prompt: 'check the server logs',
      });
    }
    const readAs = (threadId: string) => {
      const { token } = mintStationControlMcpToken(threadId, 'sdk-in-process');
      return withStationControlCallerContext(
        { token, resolve: () => null },
        () => api('/api/diagnostics/logs'),
      );
    };
    const cards = (threadId: string) =>
      store
        .listEvents(threadId)
        .filter(({ payload }) => payload.method === 'request.opened');
    // The owner gives one session standing log access themselves.
    const grant = await fetch(`${base}/api/agents/unattended-grants`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ACCESS_MANAGER_CREDENTIAL}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        principalKey: JSON.stringify({
          kind: 'diagnostics-session',
          sessionId: granted,
        }),
        toolName: 'station-control:read_logs',
      }),
    });
    expect(grant.status, await grant.text()).toBe(200);
    // Turned off explicitly, as Settings saves it.
    const off = await fetch(`${base}/config/app`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ chatServerLogApproval: false }),
    });
    expect(off.status, await off.text()).toBe(200);

    const allowed = await readAs(granted);
    expect(allowed?.entries).toHaveLength(1);
    expect(cards(granted)).toEqual([]);
    expect(await readAs(ungranted)).toEqual({
      error: 'Diagnostics log access is not granted',
    });
    expect(cards(ungranted)).toEqual([]);
  });

  test('monitoring: an agent reads its owner’s rows, whoever it names; only the operator in person names another person', async () => {
    const { base } = await setup();
    const owners = (body: any) =>
      ((body?.data ?? []) as { userId?: string }[]).map((row) => row.userId);
    // A named owner counts only for the operator in person: every agent,
    // the operator's own included, reads its Session owner's rows.
    for (const [label, caller] of Object.entries(B_CALLERS)) {
      expect([
        label,
        owners(await asTool(caller, '/monitoring/events?start=0')),
        owners(await asTool(caller, `/monitoring/events?start=0&userId=${A}`)),
      ]).toEqual([label, [B], [B]]);
    }
    for (const [label, caller] of [
      ['delegated operator', DELEGATED_OPERATOR],
      ['bound operator', BOUND_OPERATOR],
    ] as const)
      expect([
        label,
        owners(
          await asTool(
            caller,
            `/monitoring/events?start=0&userId=${encodeURIComponent(B)}`,
          ),
        ),
      ]).toEqual([label, [A]]);
    expect((await asTool('raw-token', '/monitoring/events?start=0')).code).toBe(
      'station_control_caller_required',
    );
    // The operator's UI still names the user it reads.
    expect(
      owners(
        await asOperatorUi(
          base,
          `/monitoring/events?start=0&userId=${encodeURIComponent(B)}`,
        ),
      ),
    ).toEqual([B]);
  });

  test('navigate_to moves only the owner’s Station clients', async () => {
    const { base, eventBus } = await setup();
    const navigations: Record<string, unknown>[] = [];
    const unsubscribe = eventBus.subscribe(({ event, data }) => {
      if (event === SERVER_EVENTS.UI_NAVIGATE) navigations.push(data ?? {});
    });
    closers.push(unsubscribe);
    const navigate = {
      method: 'POST',
      body: JSON.stringify({
        command: 'navigate',
        payload: { path: '/agents' },
      }),
    };
    expect(
      (await asTool(B_CALLERS['bearer-exposed B']!, '/api/ui', navigate))
        .success,
    ).toBe(true);
    expect((await asTool('raw-token', '/api/ui', navigate)).code).toBe(
      'station_control_caller_required',
    );
    await fetch(`${base}/api/ui`, {
      ...navigate,
      headers: {
        authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
        'content-type': 'application/json',
      },
    });
    expect(navigations).toEqual([
      { path: '/agents', [UI_NAVIGATE_AUDIENCE_FIELD]: B },
      { path: '/agents' },
    ]);
  });

  test('operator-wide reads (achievements, SSH environments) need a bound operator caller', async () => {
    await setup();
    for (const path of [
      '/api/analytics/achievements',
      '/api/environments/ssh/env-1',
    ]) {
      expect([
        path,
        (await asTool(B_CALLERS['bound B']!, path)).code,
        (await asTool(DELEGATED_OPERATOR, path)).code,
        (await asTool('raw-token', path)).code,
      ]).toEqual([
        path,
        'station_control_role_required',
        'station_control_assurance_insufficient',
        'station_control_caller_required',
      ]);
      expect([
        path,
        String((await asTool(BOUND_OPERATOR, path))?.code ?? ''),
      ]).not.toEqual([path, expect.stringMatching(/^station_control_/)]);
    }
  });

  // ── slice B review: every owner-scoped read, EXECUTED ─────────────────

  test('get_basis: B’s callers find the answer basis of B’s turn, never of A’s', async () => {
    await setup();
    const basis = (caller: Caller, chat: string) =>
      asTool(
        caller,
        `/api/orchestration/sessions/${chat}/turns/${chat}-turn/basis`,
      );
    for (const [label, caller] of Object.entries(B_CALLERS)) {
      const own = await basis(caller, 'b-chat');
      const other = await basis(caller, 'a-chat');
      expect([label, own.success, other.success, other.error]).toEqual([
        label,
        true,
        false,
        'Basis not found',
      ]);
    }
    expect((await basis(BOUND_OPERATOR, 'a-chat')).success).toBe(true);
  });

  function nativeKnowledgeCaller(
    base: string,
    sessionId: string,
    accountId: string,
  ) {
    const port = Number(new URL(base).port);
    const custody = new MCPLocalConnectionCustody();
    closers.unshift(async () => {
      await stopNativeKnowledgeSession(sessionId);
      await custody.shutdown();
    });
    const definition = {
      id: 'station-knowledge',
      kind: 'mcp' as const,
      transport: 'stdio' as const,
      ...stationKnowledgeRuntimeIdentity(port),
    };
    const native = createNativeStationKnowledgeTools(
      definition,
      port,
      custody.acquire('station-knowledge', 'managed'),
      custody,
    );
    startNativeKnowledgeSession(sessionId);
    beginNativeKnowledgeTurn(
      sessionId,
      'native-turn',
      new AbortController().signal,
    );
    const call = (name: string, input: Record<string, unknown>) =>
      runWithAuthorizedTurnCorrelation(
        {
          accountId,
          sessionId,
          turnId: 'native-turn',
          correlationId: 'native-correlation',
        },
        async () => {
          const result = await native.tools
            .find((tool) => tool.name === name)!
            .execute(input);
          const text = result.content.find((item) => item.type === 'text');
          if (text?.type !== 'text') throw new Error('Missing tool response');
          return JSON.parse(text.text);
        },
      );
    return call;
  }

  test('an agent reads a live Project folder only while the preview, registration and audience still match', async () => {
    const { base, store, featurePreviews, aProject } = await setup(
      false,
      undefined,
      undefined,
      true,
    );
    const sessionId = 'folder-project';
    store.appendEvent({
      eventId: `${sessionId}:start`,
      threadId: sessionId,
      sessionId,
      provider: 'claude',
      method: 'session.started',
      createdAt: NOW,
      metadata: {
        userId: A,
        projectSlug: aProject.slug,
        localProjectId: aProject.id,
      },
    });
    const parent = makeTempDir('live-folder-');
    const path = join(parent, 'Handbook');
    mkdirSync(path);
    const file = join(path, 'Handbook.md');
    writeFileSync(file, 'Policy STATION-338: blue');
    const post = (suffix: string, body: unknown) =>
      fetch(base + '/api/knowledge/roots' + suffix, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + OPERATOR_CREDENTIAL,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    const check = async () => {
      const response = await post('/validate', {
        adapterId: 'markdown-folder',
        storeRoot: path,
      });
      const { data } = await readJson<{
        data: { ok: boolean; folderIdentity: string };
      }>(response);
      expect(data.ok).toBe(true);
      return data.folderIdentity;
    };
    const register = (expectedFolderIdentity?: string) =>
      post('', {
        expectedFolderIdentity,
        scope: { kind: 'project', projectSlug: aProject.slug },
        expectedProjectId: aProject.id,
        adapterId: 'markdown-folder',
        storeRoot: path,
      });
    const adapters = async () =>
      (await asOperatorUi(base, '/api/knowledge/adapters')).data.map(
        (item: { id: string }) => item.id,
      );
    expect(await adapters()).not.toContain('markdown-folder');
    expect((await register()).status).toBe(400);
    await featurePreviews.setEnabled('scoped-recall', true);
    expect(await adapters()).toContain('markdown-folder');
    const checked = await check();
    expect((await register()).status).toBe(409);
    renameSync(path, join(parent, 'original'));
    mkdirSync(path);
    writeFileSync(file, 'Policy STATION-338: blue');
    expect((await register(checked)).status).toBe(409);
    const registered = await register(await check());
    expect(registered.status, await registered.clone().text()).toBe(201);
    const { data: root } = await readJson<{
      data: { id: string; registrationId: string };
    }>(registered);
    expect(root.registrationId).toBeTruthy();
    const call = nativeKnowledgeCaller(base, sessionId, A);
    const query = { query: 'STATION-338' };
    const hits = await call('search_knowledge', query);
    expect(hits).toMatchObject({
      success: true,
      data: [
        {
          rootId: root.id,
          title: 'Handbook.md',
          excerpt: 'Policy STATION-338: blue',
        },
      ],
    });
    const ref = { rootId: root.id, id: hits.data[0].recordId };
    writeFileSync(file, 'Policy STATION-338: green');
    expect(await call('get_knowledge_record', ref)).toMatchObject({
      success: true,
      data: { body: 'Policy STATION-338: green' },
    });
    expect(
      await call('add_knowledge_record', {
        rootId: root.id,
        title: 'Attempt',
        body: 'change',
      }),
    ).toMatchObject({ success: false });
    const other = nativeKnowledgeCaller(base, 'b-agent', B);
    expect(await other('search_knowledge', query)).toMatchObject({
      success: true,
      data: [],
    });
    expect((await other('get_knowledge_record', ref)).success).toBe(false);
    const personal = nativeKnowledgeCaller(base, 'a-agent', A);
    expect(await personal('search_knowledge', query)).toMatchObject({
      success: true,
      data: [],
    });
    expect((await personal('get_knowledge_record', ref)).success).toBe(false);
    await featurePreviews.setEnabled('scoped-recall', false);
    expect((await call('get_knowledge_record', ref)).success).toBe(false);
    await featurePreviews.setEnabled('scoped-recall', true);
    expect(
      (
        await post('/' + encodeURIComponent(root.id) + '/disconnect', {
          expectedRoot: root,
        })
      ).status,
    ).toBe(200);
    expect((await call('get_knowledge_record', ref)).success).toBe(false);
    expect(await call('search_knowledge', query)).toMatchObject({
      success: true,
      data: [],
    });
  });

  async function channelBinding(
    home: string,
    conversationId: string,
    projectId: string | null,
  ) {
    const channel = { kind: 'discord', id: 'guild/reviews' };
    const person = {
      userId: A,
      operator: () => true,
      recheck() {},
      mayMutate: (id: string) => id === conversationId,
    };
    const agents = new StandingAgentsService({
      homeDir: home,
      enabled: () => true,
      peers: () => [],
      scheduler: () => undefined,
      homeProject: () => projectId,
      chatHasFullAccess: () => false,
      channels: () => [{ ...channel, label: 'Reviews', state: 'available' }],
      async start() {
        throw new Error('Expected an existing home');
      },
    });
    const agent = await agents.create(person, {
      name: 'Review',
      agentSlug: 'station',
      host: { kind: 'local' },
      instructions: '',
      conversationId,
    });
    return (bind: boolean) =>
      agents.changeChannel(person, agent.id, channel, bind);
  }

  test('binding a personal home during a Knowledge read withholds the record until unbound', async () => {
    const { base, home, knowledge, featurePreviews } = await setup(
      false,
      undefined,
      undefined,
      true,
    );
    await featurePreviews.setEnabled('private-memory', true);
    const id = 'a-agent';
    const bind = await channelBinding(home, id, null);
    const call = nativeKnowledgeCaller(base, id, A);
    const personal = (await knowledge.listRoots()).find(
      (root) => root.scope.kind === 'personal',
    )!;
    const adapter = await knowledge.adapterFor(personal.id);
    const [note] = await adapter.listByType('raw');
    const read = () =>
      call('get_knowledge_record', { rootId: personal.id, id: note.id });
    expect((await read()).data.body).toBe(note.body);
    const get = adapter.get.bind(adapter);
    const inFlight = vi
      .spyOn(adapter, 'get')
      .mockImplementationOnce(async (key) => {
        const result = await get(key);
        await bind(true);
        return result;
      });
    const withheld = await read();
    expect(inFlight).toHaveBeenCalledOnce();
    expect(withheld.success).toBe(false);
    expect(JSON.stringify(withheld)).not.toContain(note.body);
    expect(await call('list_knowledge_roots', {})).toMatchObject({
      success: true,
      data: [],
    });
    await bind(false);
    expect((await read()).data.body).toBe(note.body);
  });

  test.each(['Task room', 'Project room', 'channel-bound Standing Agent'])(
    'a %s only sees its recorded Project, even before Scoped recall is enabled',
    async (kind) => {
      const {
        base,
        store,
        aProject,
        aTask,
        featurePreviews,
        home,
        setSearchModel,
      } = await setup(false, undefined, undefined, false, true, true);
      vi.stubEnv('STATION_HOME', home);
      closers.push(() => {
        vi.unstubAllEnvs();
      });
      const sessionId = randomUUID();
      if (kind === 'channel-bound Standing Agent') {
        const bind = await channelBinding(home, sessionId, aProject.id);
        await bind(true);
      } else if (kind === 'Task room') {
        expect(
          await store.bindProjectTaskRoomExecution({
            sessionId,
            projectId: aProject.id,
            taskId: aTask.id,
          }),
        ).toEqual({ kind: 'bound' });
      } else {
        const rooms = createProjectRoomRuntime(home);
        try {
          const scope = {
            stationId: 'station',
            localProjectId: aProject.id,
            localProjectSlug: aProject.slug,
            portableProjectId: 'portable',
          };
          const current = () => {};
          rooms.store.ensureRoom(scope, current);
          const { channelId } = rooms.store.createChannel(
            scope,
            { name: 'reviews' },
            current,
          );
          const { requestId } = rooms.store.reserveRequest(
            scope,
            { kind: 'person', id: A, displayName: 'Owner' },
            {
              intentId: randomUUID(),
              agentId: 'reviewer',
              text: 'Review the release',
            },
            current,
            channelId,
          );
          rooms.store.markStarted(scope, requestId, current, channelId);
          rooms.store.bindSession(
            scope,
            requestId,
            sessionId,
            current,
            channelId,
          );
        } finally {
          rooms.close();
        }
      }
      store.appendEvent({
        eventId: sessionId + ':start',
        threadId: sessionId,
        sessionId,
        provider: 'claude',
        method: 'session.started',
        createdAt: NOW,
        metadata: {
          userId: A,
          projectSlug: aProject.slug,
          localProjectId: aProject.id,
        },
      });
      const room = nativeKnowledgeCaller(base, sessionId, A);
      const direct = nativeKnowledgeCaller(base, 'a-agent', A);
      await featurePreviews.setEnabled('private-memory', true);
      expect((await direct('list_knowledge_roots', {})).data).toContainEqual(
        expect.objectContaining({ displayName: 'OPERATOR-PERSONAL-NOTE' }),
      );
      for (const enabled of [false, true]) {
        await featurePreviews.setEnabled('scoped-recall', enabled);
        const ref = { rootId: CONVERSATION_ROOT_ID, id: 'a-conv' };
        setSearchModel(false);
        expect(
          (
            await direct('search_knowledge', {
              query: 'OPERATOR-PERSONAL-NOTE',
            })
          ).data,
        ).toContainEqual(
          expect.objectContaining({ title: 'OPERATOR-PERSONAL-NOTE' }),
        );
        for (const withModel of [false, true]) {
          setSearchModel(withModel);
          for (const rootIds of [undefined, [CONVERSATION_ROOT_ID]]) {
            const query = { query: 'A-PRIVATE-TRANSCRIPT', rootIds };
            const control = await direct('search_knowledge', query);
            expect(control.success).toBe(true);
            expect(control.data).toContainEqual(
              expect.objectContaining({ rootId: ref.rootId, recordId: ref.id }),
            );
            const restricted = await room('search_knowledge', query);
            expect(restricted.success).toBe(true);
            expect(
              restricted.data.some(
                (hit: { rootId: string }) => hit.rootId === ref.rootId,
              ),
            ).toBe(false);
            expect(JSON.stringify(restricted)).not.toContain(
              'A-PRIVATE-TRANSCRIPT',
            );
          }
          expect(
            (await direct('get_knowledge_record', ref)).data.body,
          ).toContain('A-PRIVATE-TRANSCRIPT');
          expect((await room('get_knowledge_record', ref)).success).toBe(false);
        }
        expect(await room('list_knowledge_roots', {})).toMatchObject({
          success: true,
          data: [{ displayName: 'A-PROJECT-NOTE' }],
        });
      }
      const headers = {
        authorization: 'Bearer ' + OPERATOR_CREDENTIAL,
        'content-type': 'application/json',
      };
      expect(
        (
          await fetch(base + '/api/knowledge/memory/root', {
            method: 'POST',
            headers,
          })
        ).status,
      ).toBe(200);
      const response = await fetch(base + '/api/knowledge/memory/proposals', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          requestKey: 'room-capture',
          candidate: {
            type: 'raw',
            title: 'Room note',
            body: 'Room evidence',
            category: 'memory',
            provenance: { agent: 'fixture', session_id: sessionId },
          },
          evidence: { agent: 'fixture', proposal: 'Room evidence' },
        }),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: 'This chat does not allow new private memories.',
      });
    },
  );

  test('delegated Knowledge uses the child’s verified Project and withholds results after disconnect', async () => {
    const {
      base,
      store,
      aProject,
      featurePreviews,
      knowledge,
      home,
      eventBus,
      orchestration,
    } = await setup(false, undefined, undefined, true);
    await featurePreviews.setEnabled('scoped-recall', true);
    const roots = await knowledge.listRoots();
    const personal = roots.find((root) => root.scope.kind === 'personal')!;
    const project = roots.find((root) => root.projectId === aProject.id)!;
    const [note] = await (await knowledge.adapterFor(personal.id)).listByType(
      'raw',
    );
    const parent = 'knowledge-parent';
    const child = 'task:knowledge-child';
    const projectScope = {
      projectSlug: aProject.slug,
      localProjectId: aProject.id,
    };
    for (const id of [parent, child, 'unscoped-child']) {
      store.upsertSession({
        threadId: id,
        provider: 'claude',
        status: 'ready',
        createdAt: NOW,
        updatedAt: NOW,
      });
      store.appendEvent({
        eventId: id + ':start',
        threadId: id,
        sessionId: id,
        provider: 'claude',
        method: 'session.started',
        createdAt: NOW,
        metadata: {
          userId: A,
          ...(id !== 'unscoped-child' && projectScope),
          ...(id !== parent && {
            [DELEGATION_PROVENANCE_METADATA_KEY]: 'caller-derived',
            taskId: id,
            environmentId: 'read-scope-test',
            targetKind: 'agent',
            targetId: 'researcher',
            delegation: {
              mode: 'isolated-child',
              parentConversationId: parent,
              parentSessionId: parent,
            },
          }),
        },
      });
    }
    const read = (id: string) => nativeKnowledgeCaller(base, id, A);
    const privateHit = await read('a-agent')('get_knowledge_record', {
      rootId: personal.id,
      id: note.id,
    });
    expect(privateHit.data.body).toBe(note.body);
    const restricted = read('unscoped-child');
    expect(
      await restricted('search_knowledge', { query: 'knowledge body' }),
    ).toMatchObject({ success: true, data: [] });
    expect(
      (
        await restricted('get_knowledge_record', {
          rootId: personal.id,
          id: note.id,
        })
      ).success,
    ).toBe(false);
    const call = read(child);
    const result = await call('search_knowledge', { query: 'knowledge body' });
    expect(result).toMatchObject({
      success: true,
      data: [{ rootId: project.id, excerpt: 'A-PROJECT-NOTE knowledge body' }],
    });
    const delivery = store.delegationResultStore();
    expect(delivery.knowledgeReads(child)).toEqual([
      expect.stringMatching(/^[a-f0-9]{64}$/),
    ]);
    expect(
      delivery.arm({
        childConversationId: child,
        taskId: child,
        parentConversationId: parent,
        actor: { userId: A, attribution: 'verified-bound' },
      }),
    ).toBe('armed');
    const inspect = (suffix: string) =>
      asTool(
        { session: parent, channel: 'sdk-in-process' },
        '/api/orchestration/delegations/knowledge-child' + suffix,
      );
    for (const suffix of ['', '/events']) {
      expect(await inspect(suffix)).toMatchObject({
        success: true,
        data: { currentSessionId: child },
      });
    }
    const unrelated = await asTool(
      BOUND_OPERATOR,
      '/api/orchestration/delegations/knowledge-child/events',
    );
    expect(unrelated).toEqual({
      success: false,
      error: 'Delegated result is unavailable.',
    });
    await featurePreviews.setEnabled('scoped-recall', false);
    expect((await inspect('/events')).success).toBe(false);
    expect((await call('list_knowledge_roots', {})).data).toEqual([]);
    await featurePreviews.setEnabled('scoped-recall', true);
    const dispatch = vi.spyOn(orchestration, 'dispatchWithReceipt');
    await knowledge.removeRoot(project.id, project);
    const replacement = await knowledge.createRoot({
      scope: project.scope,
      projectId: project.projectId,
      adapterId: project.adapterId,
      displayName: project.displayName,
      storeRoot: project.storeRoot,
    });
    expect(replacement.id).toBe(project.id);
    expect(replacement.registrationId).not.toBe(project.registrationId);
    const turn = {
      threadId: child,
      turnId: 'private-turn',
      provider: 'claude' as const,
      createdAt: NOW,
    };
    const started = {
      ...turn,
      eventId: child + ':start-turn',
      method: 'turn.started' as const,
      prompt: 'Read the note',
    };
    const completed = {
      ...turn,
      eventId: child + ':done',
      method: 'turn.completed' as const,
      outputText: result.data[0].excerpt,
      finishReason: 'stop' as const,
    };
    for (const event of [started, completed]) {
      store.appendEvent(event);
      eventBus.emit('orchestration:event', { event });
    }
    await vi.waitFor(() =>
      expect(delivery.listForChild(child)[0]?.state).toBe('refused'),
    );
    expect(dispatch).not.toHaveBeenCalled();
    for (const suffix of ['', '/events']) {
      expect(await inspect(suffix)).toEqual({
        success: false,
        error: 'Delegated result is unavailable.',
      });
    }
    const storage = new FileStorageAdapter(home);
    await storage.deleteProject(aProject.slug);
    await storage.createProject({ ...aProject, id: 'replacement' });
    expect(
      await call('search_knowledge', { query: 'knowledge body' }),
    ).toMatchObject({ success: true, data: [] });
  });

  test('native Knowledge can retrieve the current Project through MCP without exposing matching personal or sibling records', async () => {
    const { base, store, aProject, aTask, featurePreviews, knowledge } =
      await setup(false, undefined, undefined, true);
    await featurePreviews.setEnabled('scoped-recall', true);
    const sessionId = 'project-recall';
    store.appendEvent({
      eventId: `${sessionId}:start`,
      threadId: sessionId,
      sessionId,
      provider: 'claude',
      method: 'session.started',
      createdAt: NOW,
      metadata: {
        userId: A,
        projectSlug: aProject.slug,
        localProjectId: aProject.id,
      },
    });
    const call = nativeKnowledgeCaller(base, sessionId, A);
    const root = (await knowledge.listRoots()).find(
      (root) => root.projectId === aProject.id,
    )!;
    const [note] = await (await knowledge.adapterFor(root.id)).listByType(
      'raw',
    );
    const result = await call('search_knowledge', { query: 'knowledge body' });
    expect(result).toMatchObject({
      success: true,
      index: { mode: 'local' },
      data: [{ rootId: root.id, recordId: note.id, excerpt: note.body }],
    });

    // Use the real decision store and publication service. The authenticated
    // room routes and completion transition have their own runtime suite.
    const memory = store.taskMemoryStore();
    expect(
      memory.writeRecord({
        taskId: aTask.id,
        taskCreatedAt: aTask.createdAt,
        projectId: aProject.id,
        author: { kind: 'session', sessionId: 'a-agent' },
        write: {
          kind: 'decision',
          key: 'storage',
          text: 'Draft decision SQLITE-527',
        },
      }),
    ).toMatchObject({ kind: 'recorded' });
    const query = { query: 'SQLITE-527' };
    expect(await call('search_knowledge', query)).toMatchObject({
      success: true,
      data: [],
    });
    const publish = () =>
      promoteTaskLearning(
        knowledge,
        {
          memory,
          task: { ...aTask, status: 'done' },
          projectId: aProject.id,
          projectSlug: aProject.slug,
          principalId: A,
          isCurrent: () => true,
        },
        {
          kind: 'decision',
          key: 'storage',
          version: 1,
          rootId: root.id,
          title: 'Storage',
          text: 'Reviewed decision SQLITE-527',
        },
      );
    const lesson = await publish();
    if (lesson.kind !== 'promoted')
      throw new Error(`Promotion failed: ${lesson.kind}`);
    expect((await publish()).kind).toBe('already-promoted');
    expect(await call('search_knowledge', query)).toMatchObject({
      success: true,
      data: [
        {
          rootId: root.id,
          recordId: lesson.record.id,
          excerpt: 'Reviewed decision SQLITE-527',
        },
      ],
    });
  });

  test('native Knowledge reads its owner’s store through the real MCP route and refuses capture on member ingress', async () => {
    const { base, knowledge } = await setup();
    const call = nativeKnowledgeCaller(base, 'b-agent', B);
    const roots = await call('list_knowledge_roots', {});
    expect(roots.success).toBe(true);
    expect(roots.data).toEqual([
      expect.objectContaining({ displayName: 'B-PROJECT-NOTE' }),
    ]);
    expect(roots.data[0]).not.toHaveProperty('storeRoot');
    const added = await call('add_knowledge_record', {
      rootId: roots.data[0].id,
      title: 'Native capture',
      body: 'Stored content',
    });
    expect(added).toMatchObject({
      success: false,
      error: 'Knowledge store access denied.',
    });
    expect(
      (
        await (await knowledge.adapterFor(roots.data[0].id)).listByType('raw')
      ).map((record) => record.title),
    ).toEqual(['B-PROJECT-NOTE']);
    const privateRoot = (await knowledge.listRoots()).find(
      (root) => root.displayName === 'A-PROJECT-NOTE',
    )!;
    const refused = await call('add_knowledge_record', {
      rootId: privateRoot.id,
      title: 'Refused capture',
      body: 'Must not persist',
    });
    expect(refused.success).toBe(false);
    expect(
      (
        await (await knowledge.adapterFor(privateRoot.id)).listByType('raw')
      ).map((record) => record.title),
    ).toEqual(['A-PROJECT-NOTE']);
  });

  test('private knowledge refuses an agent with only a pending start owner', async () => {
    const { knowledge, orchestration, home } = await setup();
    const root = await knowledge.createRoot({
      scope: { kind: 'personal' },
      readPolicy: { kind: 'author-private', ownerId: B },
      adapterId: 'kit-default-store',
      storeRoot: join(home, 'knowledge', 'b-private'),
      displayName: 'B private',
    });
    const adapter = await knowledge.adapterFor(root.id);
    const recordId = await adapter.create({
      type: 'raw',
      title: 'B private record',
      body: 'B private body',
      category: 'reference',
      provenance: { agent: 'fixture' },
    });
    const pending = orchestration as unknown as {
      sessionAuthz: { bindStartOwner(threadId: string, ownerId: string): void };
    };
    pending.sessionAuthz.bindStartOwner('b-pending-agent', B);
    const caller: Caller = {
      session: 'b-pending-agent',
      channel: 'sdk-in-process',
    };
    const roots = await asTool(caller, '/api/knowledge/roots');
    expect(roots).toMatchObject({ code: 'station_control_role_required' });
    const path = `/api/knowledge/roots/${encodeURIComponent(root.id)}/records`;
    expect((await asTool(caller, `${path}?type=raw`)).code).toBe(
      'station_control_role_required',
    );
    expect(
      (await asTool(caller, `${path}/${encodeURIComponent(recordId)}`)).code,
    ).toBe('station_control_role_required');
    expect(
      (
        await asTool(caller, path, {
          method: 'POST',
          body: JSON.stringify({
            type: 'raw',
            title: 'Attempt',
            body: 'Attempt',
            category: 'reference',
            provenance: { agent: 'fixture' },
          }),
        })
      ).code,
    ).toBe('station_control_role_required');
    expect(await adapter.listByType('raw')).toHaveLength(1);
    const durable = await asTool(
      B_CALLERS['bound B'],
      `${path}/${encodeURIComponent(recordId)}`,
    );
    expect(durable.data.body).toBe('B private body');
  });

  test('Knowledge member ingress reads its owner’s store and refuses all record writes', async () => {
    const { knowledge } = await setup();
    const allRoots = await knowledge.listRoots();
    const own = allRoots.find((root) => root.displayName === 'B-PROJECT-NOTE')!;
    const other = allRoots.find(
      (root) => root.displayName === 'A-PROJECT-NOTE',
    )!;
    const personal = allRoots.find((root) => root.scope.kind === 'personal')!;
    for (const caller of Object.values(B_CALLERS)) {
      const visible = await asTool(caller, '/api/knowledge/roots');
      expect(visible.data.map((root: { id: string }) => root.id)).toEqual([
        own.id,
      ]);
      const listed = await asTool(
        caller,
        `/api/knowledge/roots/${encodeURIComponent(own.id)}/records?type=raw`,
      );
      expect(listed.success).toBe(true);
      expect(
        listed.data.map((record: { title: string }) => record.title),
      ).toEqual(['B-PROJECT-NOTE']);
      const input = {
        type: 'raw',
        title: 'Captured note',
        body: 'Owner content',
        category: 'notes',
        provenance: { agent: 'caller' },
      };
      for (const root of [other, personal]) {
        const refused = await asTool(
          caller,
          `/api/knowledge/roots/${encodeURIComponent(root.id)}/records`,
          { method: 'POST', body: JSON.stringify(input) },
        );
        expect(refused).toMatchObject({
          success: false,
          error: 'Knowledge store access denied.',
        });
        expect(
          (await (await knowledge.adapterFor(root.id)).listByType('raw'))
            .length,
        ).toBe(1);
      }
      const added = await asTool(
        caller,
        `/api/knowledge/roots/${encodeURIComponent(own.id)}/records`,
        { method: 'POST', body: JSON.stringify(input) },
      );
      expect(added).toMatchObject({
        success: false,
        error: 'Knowledge store access denied.',
      });
      const read = await asTool(
        caller,
        `/api/knowledge/roots/${encodeURIComponent(own.id)}/records/${encodeURIComponent(listed.data[0].id)}`,
      );
      expect(read.data.body).toBe('B-PROJECT-NOTE knowledge body');
      expect(
        (await (await knowledge.adapterFor(own.id)).listByType('raw')).map(
          (record) => record.title,
        ),
      ).toEqual(['B-PROJECT-NOTE']);
    }
    expect((await asTool('raw-token', '/api/knowledge/roots')).code).toBe(
      'station_control_caller_required',
    );
  });

  test('local recall finds a fresh capture through mounted agent routes without an embedder or rebuild', async () => {
    const { featurePreviews, home, knowledge } = await setup(
      false,
      undefined,
      undefined,
      true,
    );
    const search = () =>
      asTool(BOUND_OPERATOR, '/api/knowledge/index/search', {
        method: 'POST',
        body: JSON.stringify({ query: 'RELEASE-887' }),
      });
    expect((await search()).success).toBe(false);
    await featurePreviews.setEnabled('scoped-recall', true);
    const personal = (await knowledge.listRoots()).find(
      (root) => root.scope.kind === 'personal',
    )!;
    const created = await asTool(
      BOUND_OPERATOR,
      `/api/knowledge/roots/${encodeURIComponent(personal.id)}/records`,
      {
        method: 'POST',
        body: JSON.stringify({
          type: 'raw',
          title: 'Release',
          body: 'See release-887 for details.',
          category: 'notes',
          provenance: { agent: 'fixture' },
        }),
      },
    );
    expect(created.success).toBe(true);
    const result = await search();
    expect(result).toMatchObject({
      success: true,
      index: { mode: 'local', skippedRoots: [], scanLimitReached: false },
      data: [
        {
          recordId: created.data.id,
          rootId: personal.id,
          excerpt: 'See release-887 for details.',
        },
      ],
    });
    const reopened = new KnowledgeStoreProvider(new FileStorageAdapter(home));
    expect(
      await (await reopened.adapterFor(personal.id)).get(created.data.id),
    ).toMatchObject({ body: result.data[0].excerpt });
  });

  test('scoped recall confines all three operator agent channels to the recorded Project, including explicit reads and writes', async () => {
    const { featurePreviews, store, knowledge, aProject, base } = await setup();
    const roots = await knowledge.listRoots();
    const own = roots.find((root) => root.projectId === aProject.id)!;
    const other = roots.find(
      (root) => root.scope.kind === 'project' && root.id !== own.id,
    )!;
    const otherRecords = await (
      await knowledge.adapterFor(other.id)
    ).listByType('raw');
    for (const session of ['a-scoped', 'a-legacy']) {
      store.appendEvent({
        eventId: `${session}:start`,
        threadId: session,
        sessionId: session,
        provider: 'claude',
        method: 'session.started',
        createdAt: NOW,
        metadata: {
          userId: A,
          projectSlug: aProject.slug,
          ...(session === 'a-scoped' && { localProjectId: aProject.id }),
        },
      });
    }
    const list = '/api/knowledge/roots';
    const path = `${list}/${encodeURIComponent(other.id)}/records`;
    const scoped = { session: 'a-scoped', channel: 'sdk-in-process' } as const;
    expect((await asTool(scoped, list)).data).toHaveLength(3);
    await featurePreviews.setEnabled('scoped-recall', true);
    expect((await asOperatorUi(base, list)).data).toHaveLength(3);
    expect(
      (await asTool({ ...scoped, session: 'a-legacy' }, list)).data,
    ).toEqual([]);
    expect((await asTool(BOUND_OPERATOR, list)).data).toEqual([
      expect.objectContaining({ scope: { kind: 'personal' } }),
    ]);
    for (const channel of [
      'sdk-in-process',
      'http-header-token',
      'url-token',
    ] as const) {
      const caller = { session: scoped.session, channel };
      expect((await asTool(caller, list)).data).toEqual([
        expect.objectContaining({ id: own.id }),
      ]);
      expect(
        (await asTool(caller, `${path}/${otherRecords[0].id}`)).success,
      ).toBe(false);
      expect(
        (
          await asTool(caller, path, {
            method: 'POST',
            body: JSON.stringify({
              type: 'raw',
              title: 'Wrong Project',
              body: 'text',
              category: 'notes',
              provenance: { agent: 'fixture' },
            }),
          })
        ).success,
      ).toBe(false);
      expect(
        (
          await asTool(caller, '/api/knowledge/index/search', {
            method: 'POST',
            body: JSON.stringify({ query: 'knowledge', rootIds: [other.id] }),
          })
        ).data,
      ).toEqual([]);
    }
    expect(
      await (await knowledge.adapterFor(other.id)).listByType('raw'),
    ).toEqual(otherRecords);
    await featurePreviews.setEnabled('scoped-recall', false);
    expect((await asTool(scoped, list)).data).toHaveLength(3);
  });

  test('shutdown stops a manual rebuild before a late model reply can replace the completed index', async () => {
    const { base, home, knowledge, embed, stopRuntime } = await setup();
    const root = (await knowledge.listRoots()).find(
      (item) => item.displayName === 'A-PROJECT-NOTE',
    )!;
    const rebuild = () =>
      fetch(base + '/api/knowledge/index/rebuild', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + OPERATOR_CREDENTIAL,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ rootId: root.id }),
      });
    const readIndex = async () => {
      const index = new SqliteVecIndexProvider({
        dbPath: join(home, 'knowledge-index', 'index.db'),
      });
      try {
        return {
          ids: index.indexedIds(root.id),
          stats: await index.stats(root.id),
        };
      } finally {
        index.close();
      }
    };
    const first = await rebuild();
    expect(first.status, await first.text()).toBe(200);
    const completed = await readIndex();
    expect(completed.ids).toHaveLength(1);
    expect(completed.stats.lastRebuiltAt).toBeTruthy();
    await (await knowledge.adapterFor(root.id)).create({
      type: 'raw',
      title: 'An addition',
      body: 'This second record is still being embedded.',
      category: 'reference',
      provenance: { agent: 'read-scope-test' },
    });
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    embed.mockClear().mockImplementationOnce(async (texts) => {
      await waiting;
      return texts.map(() => [1, 0, 0, 0]);
    });
    const second = rebuild();
    try {
      await expect.poll(() => embed.mock.calls.length).toBe(1);
      expect(embed.mock.calls[0][0]).toHaveLength(2);
      await stopRuntime();
      const interrupted = await second;
      expect(interrupted.status).toBe(500);
      expect(await interrupted.text()).toContain('Search index stopped.');
    } finally {
      release();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(await readIndex()).toEqual(completed);
  });

  test('search_knowledge: B’s agent finds only roots B may read; the personal store is the operator’s', async () => {
    const { base } = await setup();
    // Station's indexer builds the one shared index from every root.
    const rebuilt = await fetch(`${base}/api/knowledge/index/rebuild`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect(rebuilt.status, await rebuilt.clone().text()).toBe(200);
    const titles = async (caller: Caller) => {
      const body = await asTool(caller, '/api/knowledge/index/search', {
        method: 'POST',
        body: JSON.stringify({ query: 'knowledge body', topK: 20 }),
      });
      expect(body.success, JSON.stringify(body)).toBe(true);
      return ((body.data ?? []) as { title: string }[])
        .map((hit) => hit.title)
        .sort();
    };
    for (const [label, caller] of Object.entries(B_CALLERS))
      expect([label, await titles(caller)]).toEqual([
        label,
        ['B-PROJECT-NOTE'],
      ]);
    // RD-7 (inverted): C is a person held to Project roles and a member of
    // none, so it finds no Project root and never the operator's personal
    // store.
    expect(await titles(C_BEARER)).toEqual([]);
    const everything = [
      'A-PROJECT-NOTE',
      'B-PROJECT-NOTE',
      'OPERATOR-PERSONAL-NOTE',
    ];
    expect(await titles(DELEGATED_OPERATOR)).toEqual(everything);
    expect(await titles(BOUND_OPERATOR)).toEqual(everything);
  });

  test('list_plugins: B’s callers see the plugins B was granted, never the rest', async () => {
    await setup();
    for (const [label, caller] of Object.entries(B_CALLERS)) {
      const listed = JSON.stringify(await asTool(caller, '/api/plugins'));
      expect([
        label,
        listed.includes('beta-plugin'),
        listed.includes('alpha-plugin'),
      ]).toEqual([label, true, false]);
    }
    const operatorList = JSON.stringify(
      await asTool(BOUND_OPERATOR, '/api/plugins'),
    );
    expect(operatorList).toContain('alpha-plugin');
  });

  test('update_plugin / remove_plugin: B’s agent can name only a plugin B can see', async () => {
    await setup();
    const propose = (pluginName: string) =>
      asTool(B_CALLERS['bearer-exposed B']!, '/api/plugin-proposals', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'update',
          pluginName,
          rationale: 'a newer version is out',
        }),
      });
    expect(await propose('alpha-plugin')).toMatchObject({
      success: false,
      code: 'plugin-not-installed',
    });
    expect(await propose('beta-plugin')).toMatchObject({ success: true });
  });

  test('review reads: B’s callers read reviews only in Projects B may view', async () => {
    await setup();
    for (const [label, caller] of Object.entries(B_CALLERS)) {
      const other = await asTool(caller, '/api/projects/a-project/reviews');
      const own = await asTool(caller, '/api/projects/b-project/reviews');
      expect([label, own, other]).toEqual([
        label,
        { success: true, data: [] },
        { success: false, error: 'Project not found' },
      ]);
    }
  });

  test('L2: an owner-less session on a dispatch read gets a typed refusal, not an internal error', async () => {
    await setup();
    expect(
      await asTool(NO_OWNER, '/api/orchestration/sessions/read-model'),
    ).toMatchObject({ success: false, code: 'station_control_role_required' });
  });

  test('get_usage, check_plugin_updates and the SSH environment list are operator-wide reads', async () => {
    await setup();
    for (const path of ['/api/analytics/usage', '/api/plugins/check-updates']) {
      expect([
        path,
        (await asTool(B_CALLERS['bound B']!, path)).code,
        (await asTool(DELEGATED_OPERATOR, path)).code,
        (await asTool('raw-token', path)).code,
      ]).toEqual([
        path,
        'station_control_role_required',
        'station_control_assurance_insufficient',
        'station_control_caller_required',
      ]);
    }
    // M2: the list leaf is shared with dispatch (slice C), which reaches it
    // with any verified caller; only a caller-less request is refused there.
    expect((await asTool('raw-token', '/api/environments/ssh')).code).toBe(
      'station_control_caller_required',
    );
  });

  test('monitoring live stream: an agent’s stream carries only rows naming its owner', async () => {
    const { base, monitoringEvents } = await setup();
    const token = mintStationControlMcpToken('b-agent', 'url-token').token;
    const controller = new AbortController();
    const response = await fetch(`${base}/monitoring/events`, {
      signal: controller.signal,
      headers: {
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_PROXY_CALLER_HEADER]: 'local',
        [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
        [STATION_CONTROL_CALLER_TOKEN_HEADER]: token,
      },
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (marker: string) => {
      while (!text.includes(marker)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    };
    await readUntil('connected');
    // A row with no owner at all, a row naming A only through the
    // `station.user.id` attribute, A's own row, then B's row as the marker.
    monitoringEvents.emit('event', { timestamp: NOW, marker: 'NO-OWNER-ROW' });
    monitoringEvents.emit('event', {
      timestamp: NOW,
      'station.user.id': A,
      marker: 'A-ATTRIBUTE-ROW',
    });
    monitoringEvents.emit('event', {
      timestamp: NOW,
      userId: A,
      marker: 'A-USER-ROW',
    });
    monitoringEvents.emit('event', {
      timestamp: NOW,
      userId: B,
      marker: 'B-OWN-ROW',
    });
    await readUntil('B-OWN-ROW');
    controller.abort();
    expect(text).toContain('B-OWN-ROW');
    expect(text).not.toContain('NO-OWNER-ROW');
    expect(text).not.toContain('A-ATTRIBUTE-ROW');
    expect(text).not.toContain('A-USER-ROW');
  });

  test('the Task-scoped session inventory leaf is mapped: the guard lets B’s caller through to the route', async () => {
    const { bTask } = await setup();
    const answer = await asTool(
      B_CALLERS['bound B']!,
      `/api/tasks/${bTask.id}/sessions/b-chat/inventory/app-read`,
      {
        method: 'POST',
        body: JSON.stringify({
          version: 'station.session-inventory-mcp/v2',
          operation: 'open',
          scope: {
            kind: 'kept-in-task',
            taskId: bTask.id,
            sessionId: 'b-chat',
          },
        }),
      },
    );
    // The route's own answer (this fixture has no kept rows), never the
    // guard's unmapped-route refusal.
    expect(String(answer?.code ?? '')).not.toMatch(/^station_control_/);
    expect(answer).toMatchObject({ success: false });
  });

  test('slice D: a caller-less request reads nothing, not even what belongs to no person', async () => {
    await setup();
    for (const path of ['/agents', '/config/app'])
      expect([path, (await asTool('raw-token', path)).code]).toEqual([
        path,
        'station_control_caller_required',
      ]);
    // The control: a verified caller still reads them.
    for (const path of ['/agents', '/config/app'])
      expect([path, (await asTool(C_BEARER, path)).code]).toEqual([
        path,
        undefined,
      ]);
  });
});
