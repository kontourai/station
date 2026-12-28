/**
 * #2873: a station-control dispatch's folder is decided again where its
 * engine is spawned, in the PRODUCTION composition: `configureRuntimeRoutes`
 * with the real credential pipeline and guard, the real dispatch routes and
 * scope rule, the real `delegateTask` / `executeExecutionTargetMessage`, and
 * a real `OrchestrationService` over a real `EventStore`. Only the engine is
 * a double: an ACP adapter that records each start it was asked for, picks
 * its working directory the way `acp-adapter.ts` does, and publishes the
 * start metadata it was handed.
 *
 * Caller authentication (`op-caller-global`, `op-caller-a`) uses fixed
 * records backed by persisted start events; every other session is read
 * from the real service and store.
 *
 * The filesystem is changed between the route's check and the spawn from two
 * seams the dispatch itself crosses: the Agent read the executor makes after
 * the route admitted the request (before the service prepares the start),
 * and the service's Agent resolution (after it prepared the start, the last
 * await before the engine start).
 */

import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { STATION_DEFAULT_ORCHESTRATION_TOOLS } from '@kontourai/station-contracts/agent';
import { CLIENT_ORIGIN_HEADER } from '@kontourai/station-contracts/client-origin';
import {
  CHAT_OWNER_UNREADABLE_CODE,
  CHAT_OWNER_UNREADABLE_MESSAGE,
  OWNER_ANSWERS_FIRST_CODE,
  OWNER_ANSWERS_FIRST_MESSAGE,
} from '@kontourai/station-contracts/orchestration';
import {
  DELEGATION_PROVENANCE_METADATA_KEY,
  ENGINE_SIGN_IN_REQUIRED_CODE,
  READ_BY_OTHERS_METADATA_KEY,
  STATION_SESSION_TOOLS_METADATA_KEY,
  STATION_TOOLS_START_PARAMETER_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  type TenantExecutionContext,
  tenantExecutionContextFromSession,
} from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  keyedTurnRequest,
  keyedTurnToolArguments,
} from '../../../__test-utils__/turn-admission-fixture.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import {
  claim,
  seedConfirmedMemory,
} from '../../../knowledge-store/__tests__/memory-claim-fixtures.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { readMemoryPitfall } from '../../../knowledge-store/memory-pitfall.js';
import {
  type ProviderAdapterMetadata,
  type ProviderAdapterShape,
  type ProviderSendTurnInput,
  type ProviderSession,
  type ProviderSessionStartInput,
  SendTurnRefusedError,
  SessionStartRefusedError,
} from '../../../providers/adapter-shape.js';
import { acpConnectionDefaultCwd } from '../../../providers/adapters/acp-adapter.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { FeedbackService } from '../../../services/feedback/feedback-service.js';
import { mayGoByNumber } from '../../../services/identity/chat-of-number.js';
import { registerOperatorOwnerSource } from '../../../services/identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { FileDelegationAttemptClaimStore } from '../../../services/orchestration/delegation-attempt-claim-store.js';
import {
  DISPATCH_CANONICAL_CWD_METADATA_KEY,
  DispatchCwdRefusedError,
} from '../../../services/orchestration/dispatch-cwd-admission.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import {
  SESSION_CONFINEMENT_ROOT_METADATA_KEY,
  SESSION_LOCAL_PROJECT_ID_METADATA_KEY,
} from '../../../services/orchestration/session-project-identity.js';
import { SOMEBODY_ELSES_PART_COPY } from '../../../services/orchestration/somebody-elses-part.js';
import type { ScheduledConversationRunner } from '../../../services/scheduling/scheduled-conversation-runs.js';
import { createStationControlMcpServer } from '../../../tools/station-control-mcp-server.js';
import {
  STATION_CONTROL_CALLER_TOKEN_HEADER,
  stationControlCallerPrincipal,
  withStationControlCallerContext,
} from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_INGRESS_IDENTITY_HEADER,
  INTERNAL_ORCHESTRATION_THREAD_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
  INTERNAL_TENANT_HEADER,
} from '../../../utils/internal-api-token.js';
import { isHostedTenantExecutionRequired } from '../../bootstrap/hosted-tenant-mode.js';
import { builtinStationControlServerPath } from '../../bootstrap/station-control-runtime-env.js';
import {
  INTERNAL_TURN_CORRELATION_HEADER,
  issueAuthorizedTurnCorrelationHandoff,
} from '../../conversation/authorized-turn-correlation.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpHeaderAuth,
  mintStationControlMcpToken,
} from '../../mcp/station-control-mcp-token.js';
import { composeProjectCoordinationRuntime } from '../../project-coordination-runtime.js';
import type { IAgent } from '../../types.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

const CURRENT_API = 'http://station-dispatch-spawn.test';
const OPERATOR_CREDENTIAL = 'test-only-operator-credential-dispatch-spawn';
/** The owner's tablet, paired to read and operate only: without the owner's standing. */
const TABLET_CREDENTIAL = 'test-only-tablet-credential-dispatch-spawn';
const TABLET = { id: 'kitchen-tablet', name: 'Tablet', kind: 'device' };
/** Another Station, connected to hand work over to this one. */
const STATION_CREDENTIAL = 'test-only-station-credential-dispatch-spawn';
const CONNECTED_STATION = {
  id: 'office-station',
  name: 'Office',
  kind: 'delegation',
  scope: 'orchestration:read orchestration:operate',
  revokedAt: null,
};
const CREDENTIALS = [
  OPERATOR_CREDENTIAL,
  TABLET_CREDENTIAL,
  STATION_CREDENTIAL,
];
const deviceOf = (credential: string) =>
  credential === TABLET_CREDENTIAL
    ? TABLET
    : credential === STATION_CREDENTIAL
      ? CONNECTED_STATION
      : undefined;
const ASSURANCE = 'station_control_assurance_insufficient';
const ROLE = 'station_control_role_required';
// The spawn-side refusal crosses the dispatch as a code only, so it carries
// the code's general copy and no reason.
const OUT_OF_SCOPE = 'station_control_out_of_scope';
const CONNECTION = 'writer-connection';

const support = vi.hoisted(() => ({
  notificationService: undefined as unknown,
  /** The real service the routes dispatch into (replaced by a "restart"). */
  service: undefined as unknown,
  /** Projects with a working directory, for a folder's scope. */
  projectDirs: [] as { id: string; slug: string; workingDirectory: string }[],
  /** The ACP connection's configured `cwd`, as the operator set it. */
  connectionCwd: undefined as string | undefined,
  /** Runs when the executor reads the Agent: after admission, before prepare. */
  afterAdmission: undefined as (() => void) | undefined,
  /** Runs in the service's Agent resolution: after prepare, before the spawn. */
  beforeSpawn: undefined as (() => void) | undefined,
  /** A composition that never wired the connection's default directory. */
  withoutConnectionReader: false,
  /** The real routes' address, for a tool's request to this Station's API. */
  routeBase: undefined as string | undefined,
  conversationRuns: undefined as ScheduledConversationRunner | undefined,
  /**
   * Holds the engine's start events back this long, so their projection (the
   * conversation's recorded owner) lags the start call as it can under load.
   */
  startEventDelayMs: 0,
  /**
   * #6067: the Station-wide switch for the default orchestration tools, as
   * the runtime gives it to the service and the Agent resolver. `undefined`
   * wires neither, which is every other test in this file.
   */
  defaultTools: undefined as boolean | undefined,
  /** #6067: caller sessions whose start recorded Station's default tools. */
  defaultSetCallers: new Set<string>(),
  /** Agents the config loader knows: name, owning Project, own tool rules. */
  agents: new Map<
    string,
    { name: string; project?: string; tools?: Record<string, unknown> }
  >(),
  /** A Project's `agents` list (absent: every global Agent). */
  projectAgents: new Map<string, string[]>(),
  /** The Agent each caller session runs. */
  callerAgents: new Map<string, string>(),
  /** Others could read the calling chat when it started. */
  callerReadByOthers: false,
  /** What a Project's Sessions start from, as the runtime gives it. */
  projectSessionContext: undefined as unknown,
}));

vi.mock('../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: (
      _context: unknown,
      _flow: unknown,
      options: { conversationRuns?: ScheduledConversationRunner },
    ) => {
      support.conversationRuns = options.conversationRuns;
      return {
        schedulerService: stub,
        notificationService: support.notificationService,
        attentionProjection: stub,
        webPushService: stub,
        webPushEnabled: false,
      };
    },
    createRuntimeSystemRouteDeps: () => stub,
  };
});

/** Answers every unlisted member with an inert, non-thenable proxy. */
function inert(): unknown {
  const proxy: unknown = new Proxy(() => undefined, {
    get: (_target, property) => (property === 'then' ? undefined : proxy),
  });
  return proxy;
}

function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      return inert();
    },
  }) as T;
}

/**
 * `overrides` first, then the real object `real()` names now (its methods
 * bound to it), then an inert stub for anything neither has.
 */
function overReal<T extends object>(real: () => object, overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      const actual = real();
      if (property in actual) {
        const value = Reflect.get(actual, property);
        return typeof value === 'function' ? value.bind(actual) : value;
      }
      return inert();
    },
  }) as T;
}

/** Fixed caller authentication and scope, backed by seeded start events. */
const isCallerSession = (threadId: string) => threadId.startsWith('op-caller-');
const callerProject = (threadId: string) =>
  threadId.endsWith('-a') ? 'project-a' : undefined;

class RecordingAcpAdapter implements ProviderAdapterShape {
  readonly provider = 'acp' as const;
  readonly metadata: ProviderAdapterMetadata = {
    displayName: 'ACP Runtime',
    description: 'Recording ACP adapter (#2873)',
    capabilities: ['agent-runtime'],
    builtin: true,
    privateMemoryFirstTurn: true,
    modelLaunch: {
      defaultAtStart: 'engine-selected',
      omissionAtResume: 'engine-selected',
      omissionPerTurn: 'engine-selected',
      overrideAtStart: false,
      overrideAtResume: false,
      overridePerTurn: false,
    },
  };
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  /** Every start this engine was asked for, with the directory it ran in. */
  readonly starts: { input: ProviderSessionStartInput; cwd?: string }[] = [];
  readonly turns: ProviderSendTurnInput[] = [];
  /** Leave a turn running, so the next one is refused as every engine does. */
  holdTurns = false;
  /** Refuse the next Session start, or the next turn, with this. */
  refuseNextStart?: Error;
  refuseNextTurn?: Error;
  constructor(private readonly recordedOwner?: string) {}
  private readonly sessions = new Map<string, ProviderSession>();
  private readonly running = new Set<string>();

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    // acp-adapter.ts's chain: the session's cwd, else the connection's.
    const cwd =
      input.cwd ||
      acpConnectionDefaultCwd({
        ...(support.connectionCwd ? { cwd: support.connectionCwd } : {}),
      });
    this.starts.push({ input, ...(cwd ? { cwd } : {}) });
    const refused = this.refuseNextStart;
    this.refuseNextStart = undefined;
    if (refused) throw refused;
    const now = new Date().toISOString();
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      ...(cwd ? { cwd } : {}),
    };
    this.sessions.set(input.threadId, session);
    const publish = (event: CanonicalRuntimeEvent) =>
      support.startEventDelayMs > 0
        ? setTimeout(() => this.events.push(event), support.startEventDelayMs)
        : this.events.push(event);
    for (const method of ['session.started', 'session.configured'] as const)
      publish({
        eventId: randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: now,
        method,
        sessionId: input.threadId,
        ...(method === 'session.started' ? { initialState: 'created' } : {}),
        metadata: {
          ...input.metadata,
          ...(this.recordedOwner ? { userId: this.recordedOwner } : {}),
          cwd,
          connectionId: CONNECTION,
        },
      } as unknown as CanonicalRuntimeEvent);
    return session;
  }

  async sendTurn(input: ProviderSendTurnInput) {
    const refused = this.refuseNextTurn;
    this.refuseNextTurn = undefined;
    if (refused) throw refused;
    if (this.running.has(input.threadId))
      throw new SendTurnRefusedError(
        'This session already has an active turn.',
        'busy',
      );
    this.turns.push(input);
    // Unique across a restart: a repeated turn id reads as a duplicate.
    const turnId = `acp-turn-${randomUUID()}`;
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      createdAt: new Date().toISOString(),
      method: 'turn.started',
      turnId,
      ...(input.invocationId ? { invocationId: input.invocationId } : {}),
      prompt: input.displayInput ?? input.input,
    });
    if (this.holdTurns) {
      this.running.add(input.threadId);
      return { threadId: input.threadId, turnId };
    }
    // The turn ends at once, so a later follow-up finds no turn in flight.
    queueMicrotask(() =>
      this.events.push({
        eventId: randomUUID(),
        provider: this.provider,
        threadId: input.threadId,
        createdAt: new Date().toISOString(),
        method: 'turn.completed',
        turnId,
        ...(input.invocationId ? { invocationId: input.invocationId } : {}),
      } as unknown as CanonicalRuntimeEvent),
    );
    return { threadId: input.threadId, turnId };
  }

  /** The engine process ends: the session is over, its conversation is not. */
  exit(threadId: string): void {
    this.sessions.delete(threadId);
    this.running.delete(threadId);
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      method: 'session.exited',
      sessionId: threadId,
      exitCode: 0,
    } as unknown as CanonicalRuntimeEvent);
  }

  async interruptTurn() {
    return { outcome: 'no-active-turn' as const };
  }

  async respondToRequest(): Promise<void> {}

  async stopSession(threadId: string): Promise<void> {
    this.sessions.delete(threadId);
  }

  async listSessions(): Promise<ProviderSession[]> {
    return [...this.sessions.values()];
  }

  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }

  async stopAll(): Promise<void> {
    this.sessions.clear();
  }

  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }
}

/** Polls a persisted fact; the bound sits inside the suite's test timeout. */
async function waitFor<T>(
  read: () => T,
  matches: (value: T) => boolean,
  timeoutMs = 20_000,
  diagnostics: () => string = () => '',
): Promise<T> {
  const startedAt = Date.now();
  let observed: T | undefined;
  while (Date.now() - startedAt < timeoutMs) {
    const value = read();
    observed = value;
    if (matches(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `Timed out waiting for test condition; observed=${JSON.stringify(observed)}; ${diagnostics()}`,
  );
}

describe('configureRuntimeRoutes: a station-control dispatch folder is decided again at the spawn (#2873)', () => {
  const makeTempDir = trackTempDirs();
  const closers: Array<() => Promise<void> | void> = [];
  const realFetch = globalThis.fetch;
  const previousApiBase = process.env.STATION_API_BASE;

  afterEach(async () => {
    __resetStationControlMcpTokensForTests();
    support.projectDirs = [];
    support.connectionCwd = undefined;
    support.afterAdmission = undefined;
    support.beforeSpawn = undefined;
    support.withoutConnectionReader = false;
    support.routeBase = undefined;
    support.conversationRuns = undefined;
    support.startEventDelayMs = 0;
    support.defaultTools = undefined;
    support.defaultSetCallers.clear();
    support.agents.clear();
    support.projectAgents.clear();
    support.callerAgents.clear();
    support.callerReadByOthers = false;
    support.projectSessionContext = undefined;
    for (const close of closers.splice(0)) await close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (previousApiBase === undefined) delete process.env.STATION_API_BASE;
    else process.env.STATION_API_BASE = previousApiBase;
  });

  function json(data: unknown): Response {
    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  function createService(
    homeDir: string,
    eventStore: EventStore,
    eventBus: EventBus,
    recordedOwner?: string,
  ) {
    const adapter = new RecordingAcpAdapter(recordedOwner);
    const logger = { debug: vi.fn(), warn: vi.fn() };
    const adapters: ProviderAdapterShape[] = [adapter];
    const defaultToolsEnabled =
      support.defaultTools === undefined
        ? undefined
        : () => support.defaultTools === true;
    const resolveAgent = createSessionAgentResolver({
      ...(defaultToolsEnabled
        ? { stationDefaultToolsEnabled: defaultToolsEnabled }
        : {}),
      loadAgentSpec: async (slug) =>
        slug === 'writer' ? { name: 'Writer', prompt: '' } : null,
      resolveToolServer: async (id) =>
        defaultToolsEnabled && id === 'station-control'
          ? ({
              id,
              kind: 'mcp',
              transport: 'stdio',
              command: 'node',
              args: [builtinStationControlServerPath()],
            } as never)
          : null,
      resolveSkillDir: async () => null,
    });
    const service = new OrchestrationService({
      // As `runtime-initialize.ts` wires it, over this home's chat files.
      chatOfNumber: (conversationId: string, personId: string) =>
        mayGoByNumber(
          new FileMemoryAdapter({ projectHomeDir: homeDir }),
          conversationId,
          personId,
        ),
      ...(defaultToolsEnabled
        ? { stationDefaultToolsEnabled: defaultToolsEnabled }
        : {}),
      adapterRegistry: {
        register() {},
        get: (provider: string) =>
          adapters.find((candidate) => candidate.provider === provider),
        list: () => adapters,
      },
      eventBus,
      eventStore,
      adoptionLedger: eventStore.createAdoptionLedger(),
      listProjects: () => support.projectDirs,
      ...(support.projectSessionContext
        ? { projectSessionContext: support.projectSessionContext }
        : {}),
      // Hosted or not, as `runtime-initialize.ts` asks it.
      requireTenantExecutionContext: isHostedTenantExecutionRequired,
      validateRecoveredTenantExecutionContext: (
        context: TenantExecutionContext | undefined,
      ) => context && tenantExecutionContextFromSession(context),
      // What `runtime-initialize.ts` wires: the connection's own default.
      ...(support.withoutConnectionReader
        ? {}
        : {
            resolveConnectionDefaultCwd: async (provider: string) =>
              provider === 'acp'
                ? acpConnectionDefaultCwd({
                    ...(support.connectionCwd
                      ? { cwd: support.connectionCwd }
                      : {}),
                  })
                : undefined,
          }),
      resolveSessionAgent: async (input: ProviderSessionStartInput) => {
        const hook = support.beforeSpawn;
        support.beforeSpawn = undefined;
        hook?.();
        return resolveAgent(input);
      },
      logger,
    } as never);
    return { service, adapter, logger };
  }

  async function setup(
    options: {
      privateMemories?: readonly ReturnType<typeof claim>[];
      recordedOwner?: string;
      memoryOwner?: string;
      runtimeAgent?: IAgent;
      hosted?: boolean;
    } = {},
  ) {
    const homeDir = makeTempDir('station-dispatch-spawn-home-');
    const storage = new FileStorageAdapter(homeDir);
    const featurePreviews = new FeaturePreviewRegistry(homeDir, {
      debug() {},
      info() {},
      warn() {},
      error() {},
    } as never);
    if (options.privateMemories) {
      vi.stubEnv('STATION_HOME', homeDir);
      // The route binds its own provider to this same persisted private root.
      await seedConfirmedMemory(
        homeDir,
        options.privateMemories,
        options.memoryOwner ?? LOCAL_OPERATOR_PRINCIPAL_ID,
        (slug) =>
          support.projectDirs.find((project) => project.slug === slug)?.id,
      );
    }
    if (options.hosted) {
      const tenants = join(homeDir, 'tenants.json');
      writeFileSync(
        tenants,
        JSON.stringify({
          schemaVersion: 1,
          tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
        }),
      );
      vi.stubEnv('STATION_HOSTED_TENANT_REGISTRY_FILE', tenants);
    }
    const eventBus = new EventBus();
    const notifications = new NotificationService(eventBus, homeDir, 999_999);
    closers.push(() => notifications.shutdown());
    support.notificationService = notifications;
    __resetStationServerSelfAttestationForTests();

    const eventStore = new EventStore(join(homeDir, 'orchestration.sqlite'));
    const services: OrchestrationService[] = [];
    closers.push(async () => {
      for (const service of services) await service.shutdown();
      await expect.poll(() => eventStore.close().kind).toBe('closed');
    });
    for (const threadId of ['op-caller-global', 'op-caller-a']) {
      const project = callerProject(threadId);
      eventStore.appendEvent({
        eventId: `${threadId}:start`,
        threadId,
        sessionId: threadId,
        provider: 'claude',
        method: 'session.started',
        createdAt: '2026-10-01T00:00:00.000Z',
        metadata: {
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          adoptedFromThreadId: 'attached',
          ...(support.callerReadByOthers
            ? { [READ_BY_OTHERS_METADATA_KEY]: true }
            : {}),
          ...(project
            ? { [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]: project }
            : {}),
        },
      });
    }
    const first = createService(
      homeDir,
      eventStore,
      eventBus,
      options.recordedOwner,
    );
    services.push(first.service);
    support.service = first.service;

    // The executor reads this Station's own API for the Agent and its
    // connection; everything else is a real request.
    process.env.STATION_API_BASE = CURRENT_API;
    vi.stubGlobal('fetch', (async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith(CURRENT_API)) return realFetch(input, init);
      // A station-control tool's dispatch reaches the real routes.
      const path = url.slice(CURRENT_API.length);
      if (support.routeBase && path.startsWith('/api/orchestration/'))
        return realFetch(`${support.routeBase}${path}`, init);
      if (url === `${CURRENT_API}/.well-known/station/v1`)
        return json({ environmentId: 'environment-current' });
      if (url === `${CURRENT_API}/api/agents/writer`) {
        const hook = support.afterAdmission;
        support.afterAdmission = undefined;
        hook?.();
        return json({
          success: true,
          data: {
            slug: 'writer',
            name: 'Writer',
            available: true,
            execution: { agentConnectionId: CONNECTION },
          },
        });
      }
      if (url === `${CURRENT_API}/api/connections/${CONNECTION}`)
        return json({
          success: true,
          data: {
            id: CONNECTION,
            kind: 'agent',
            type: 'acp',
            enabled: true,
            status: 'ready',
            capabilities: ['agent-runtime'],
            config: { provider: 'acp' },
          },
        });
      // The executor reads a Project workspace's record from this Station.
      const projectRead = url.match(/\/api\/projects\/([^/?]+)$/);
      const project =
        projectRead &&
        support.projectDirs.find(
          (entry) => entry.slug === decodeURIComponent(projectRead[1]!),
        );
      if (project) return json({ success: true, data: project });
      throw new Error(`Unexpected Station API read in test: ${url}`);
    }) as typeof fetch);

    const app = new Hono();
    const context = deepStub({
      delegationAttemptClaims: new FileDelegationAttemptClaimStore(homeDir),
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      projectMembership: undefined,
      app,
      port: 4321,
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: () => ({}),
        getLaunchabilityRevision: () => 0,
        // As `ConfigLoader.loadAgent` does: an unknown Agent throws.
        loadAgent: async (slug: string) => {
          const agent = support.agents.get(slug);
          if (!agent) throw new Error(`Agent '${slug}' not found`);
          return agent;
        },
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      ...(options.privateMemories
        ? {
            featurePreviews,
            knowledgeStoreProvider: new KnowledgeStoreProvider(storage),
          }
        : {}),
      activeAgents: new Map(
        options.runtimeAgent
          ? [[options.runtimeAgent.id, options.runtimeAgent]]
          : [],
      ),
      ...(options.runtimeAgent
        ? {
            agentHooksMap: new Map(),
            agentSpecs: new Map(),
            toolNameMapping: new Map(),
            feedbackService: new FeedbackService(homeDir),
            providerService: deepStub({
              getLaunchabilityRevision: () => 0,
              listProviderConnections: () => [],
            }),
            getAgentConfigurationRevision: () => 0,
            commitAgentConfigurationRead: async (
              _revision: number,
              run: () => unknown,
            ) => run(),
          }
        : {}),
      agentService: {
        listAgents: () => [],
        // The calling session's own Agent, as the delegation lineage reads it.
        getAgent: async (slug: string) => {
          const agent = support.agents.get(slug);
          if (!agent) throw new Error(`Agent '${slug}' not found`);
          return agent;
        },
      },
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map(),
      metricsLog: [],
      monitoringEvents: [],
      eventBus,
      orchestrationEventStore: eventStore,
      orchestrationService: overReal(() => support.service as object, {
        resolveSessionActingPrincipal: (threadId: string) =>
          isCallerSession(threadId)
            ? {
                id: LOCAL_OPERATOR_PRINCIPAL_ID,
                source: 'session-owner' as const,
              }
            : (
                support.service as OrchestrationService
              ).resolveSessionActingPrincipal(threadId),
        sessionRecordedOwnerId: (threadId: string) =>
          isCallerSession(threadId)
            ? LOCAL_OPERATOR_PRINCIPAL_ID
            : (support.service as OrchestrationService).sessionRecordedOwnerId(
                threadId,
              ),
        hasSessionStartRecord: (threadId: string) =>
          isCallerSession(threadId) ||
          (support.service as OrchestrationService).hasSessionStartRecord(
            threadId,
          ),
        firstStartedMetadataOfThread: (threadId: string) => {
          if (!isCallerSession(threadId))
            return (
              support.service as OrchestrationService
            ).firstStartedMetadataOfThread(threadId);
          // An adopted session: its delegation lineage is named by its
          // engine, with no Agent spec to read.
          const identity = {
            adoptedFromThreadId: 'attached',
            // #6067: the reserved record a person's own chat start wrote.
            ...(support.defaultSetCallers.has(threadId)
              ? {
                  [STATION_SESSION_TOOLS_METADATA_KEY]: {
                    version: 1,
                    tools: 'orchestration',
                  },
                }
              : {}),
            ...(support.callerAgents.has(threadId)
              ? { agentSlug: support.callerAgents.get(threadId) }
              : {}),
          };
          const project = callerProject(threadId);
          return project
            ? { ...identity, [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]: project }
            : identity;
        },
        firstStartedEngineOfThread: () => 'claude',
      }),
      storageAdapter: overReal(() => storage, {
        getProject: (slug: string) => {
          const project = support.projectDirs.find(
            (entry) => entry.slug === slug,
          );
          if (!project) throw new Error('no project');
          const agents = support.projectAgents.get(slug);
          return {
            id: project.id,
            name: project.slug,
            ...(agents ? { agents } : {}),
          };
        },
      }),
      taskGraphService: routeTaskGraphStub(),
      projectService: {
        listProjects: () => support.projectDirs,
        getProject: (slug: string) => ({ slug }),
      },
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) =>
          CREDENTIALS.includes(credential),
        authorizeCredential: (credential: string) =>
          CREDENTIALS.includes(credential),
        verifyOperatorCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        resolveGrantedScope: (credential: string) =>
          CREDENTIALS.includes(credential)
            ? 'orchestration:read orchestration:operate'
            : undefined,
        identifyDevice: deviceOf,
        credentialHasOwnerStanding: () => false,
        devicePairing: deepStub({
          identifyDevice: deviceOf,
        }),
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    const result = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    closers.push(() => result.projectRoomRuntime.close());
    await result.kitLifecycleReady;
    if (options.privateMemories && !options.hosted)
      await featurePreviews.setEnabled('private-memory', true);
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
    return {
      base,
      homeDir,
      eventStore,
      featurePreviews,
      adapter: first.adapter,
      logger: first.logger,
      /** A new process over the same store: no engine holds any session. */
      restart: () => {
        const next = createService(homeDir, eventStore, eventBus);
        services.push(next.service);
        support.service = next.service;
        return next.adapter;
      },
    };
  }

  test('a dedicated automation passes its reserved conversation to the real foreground start', async () => {
    const { adapter, eventStore } = await setup();
    support.startEventDelayMs = 50;
    const runner = support.conversationRuns;
    if (!runner)
      throw new Error('runtime did not wire the conversation runner');
    const conversationId = `conversation:${randomUUID()}`;
    const controller = new AbortController();
    const startedIds: string[] = [];
    const result = await runner.run({
      jobId: randomUUID(),
      jobName: 'dedicated-probe',
      jobLabel: 'Dedicated probe',
      runId: randomUUID(),
      prompt: 'Check the workspace',
      target: { kind: 'dedicated', agent: 'writer' },
      createdBy: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      lastSuccessAt: undefined,
      reserveDedicatedConversation: () => conversationId,
      onConversationStarted: (id) => {
        startedIds.push(id);
        throw new Error('simulated lost save');
      },
      onHandedOff: () => controller.abort(),
      signal: controller.signal,
    });
    expect(adapter.starts.map((start) => start.input.threadId)).toEqual([
      conversationId,
    ]);
    expect(startedIds).toEqual([conversationId]);
    expect(eventStore.conversationSessions(conversationId)).toHaveLength(1);
    expect(['completed', 'indeterminate']).toContain(result.kind);
    expect(result).toMatchObject({ conversationId });
    // The next run is queued to the conversation as its creator, which the
    // inbox decides from the recorded owner: the projected start event, which
    // can land after the start call returned. A later scheduled run finds it
    // recorded; this one waits for it rather than racing the projection.
    const service = support.service as OrchestrationService;
    await waitFor(
      () =>
        service.sessionRecordedOwnerId(
          service.currentConversationSessionId(conversationId),
        ),
      (owner) => owner === LOCAL_OPERATOR_PRINCIPAL_ID,
    );
    const next = new AbortController();
    const recovered = await runner.run({
      jobId: randomUUID(),
      jobName: 'dedicated-probe',
      jobLabel: 'Dedicated probe',
      runId: randomUUID(),
      prompt: 'Check the workspace again',
      target: { kind: 'dedicated', agent: 'writer' },
      createdBy: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      lastSuccessAt: undefined,
      reserveDedicatedConversation: () => conversationId,
      onConversationStarted: (id) => startedIds.push(id),
      onHandedOff: () => next.abort(),
      signal: next.signal,
    });
    expect(['completed', 'indeterminate']).toContain(recovered.kind);
    expect(recovered).toMatchObject({ conversationId });
    expect(startedIds).toEqual([conversationId, conversationId]);
    expect(adapter.starts.map((start) => start.input.threadId)).toEqual([
      conversationId,
    ]);
    expect(eventStore.conversationSessions(conversationId)).toHaveLength(1);
  });

  const internal = (extra: Record<string, string> = {}) => ({
    'content-type': 'application/json',
    [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
    [INTERNAL_PROXY_CALLER_HEADER]: 'local',
    ...extra,
  });
  const operatorUi = {
    'content-type': 'application/json',
    authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
  };
  /** A fresh caller credential per request: a new mint replaces the last. */
  const as = (
    channel: 'bound' | 'delegated-custody' | 'bearer-exposed',
    sessionId: string,
  ) =>
    internal({
      [STATION_CONTROL_CALLER_TOKEN_HEADER]:
        channel === 'bound'
          ? mintStationControlMcpToken(sessionId, 'sdk-in-process').token
          : channel === 'bearer-exposed'
            ? mintStationControlMcpToken(sessionId, 'url-token').token
            : mintStationControlMcpHeaderAuth(4321, sessionId).token,
    });

  /**
   * `detail` carries what a non-2xx answer said (its `error` text, else the
   * raw body), for the assertion message only: an untyped failure answers 400
   * with no `code`, and its text is the only trace of what threw.
   */
  async function post(
    base: string,
    path: string,
    headers: Record<string, string>,
    body: unknown,
  ): Promise<{
    status: number;
    code?: string;
    data?: Record<string, unknown>;
    detail?: string;
  }> {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(
        path.includes('/chat') || path.includes('/delegations')
          ? keyedTurnRequest(body)
          : body,
      ),
    });
    const text = await response.text();
    let parsed: {
      code?: string;
      error?: unknown;
      data?: Record<string, unknown>;
    } = {};
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      parsed = {};
    }
    return {
      status: response.status,
      ...(parsed.code ? { code: parsed.code } : {}),
      ...(parsed.data ? { data: parsed.data } : {}),
      ...(response.ok
        ? {}
        : {
            detail: `HTTP ${response.status}: ${
              typeof parsed.error === 'string'
                ? parsed.error
                : text.slice(0, 2_000)
            }`,
          }),
    };
  }

  const DISPATCH = {
    'POST /delegations': (workspace?: Record<string, unknown>) => ({
      path: '/api/orchestration/delegations',
      body: {
        prompt: 'go',
        target: {
          environment: { kind: 'current' },
          agent: 'writer',
          ...(workspace ? { workspace } : {}),
        },
      },
    }),
    'POST /chat': (workspace?: Record<string, unknown>) => ({
      path: '/api/orchestration/chat',
      body: {
        clientTurnId: randomUUID(),
        message: 'go',
        target: {
          environment: { kind: 'current' },
          agent: 'writer',
          ...(workspace ? { workspace } : {}),
        },
      },
    }),
  } as const;
  const ROUTES = Object.keys(DISPATCH) as (keyof typeof DISPATCH)[];

  const privateVisibility = (ownerId = LOCAL_OPERATOR_PRINCIPAL_ID) => ({
    kind: 'restricted' as const,
    audiences: [ownerId],
  });
  const memoryValue = 'release-candidate-only';
  const privateNote = (ownerId = LOCAL_OPERATOR_PRINCIPAL_ID) =>
    claim({
      subject: 'Fixture release',
      property: 'channel',
      value: memoryValue,
      excerpt: `Use ${memoryValue}.`,
      visibility: privateVisibility(ownerId),
    });
  const composer = {
    ...operatorUi,
    [CLIENT_ORIGIN_HEADER]: '1;web;9.9.9+abcdef0',
  };

  describe('a chat kept in files, which no Session is known of', () => {
    const MAYA = 'human:tailscale-serve:maya@example.test';
    const BOB = 'human:tailscale-serve:bob@example.test';
    const connectedStation = {
      ...operatorUi,
      authorization: `Bearer ${STATION_CREDENTIAL}`,
    };
    const callers = {
      'a connected Station': connectedStation,
      'the owner': operatorUi,
      'the owner on a tablet with limited access': {
        ...operatorUi,
        authorization: `Bearer ${TABLET_CREDENTIAL}`,
      },
    };
    /** As the released version leaves one, without a Session. */
    async function storedChat(homeDir: string, userId: string) {
      const files = new FileMemoryAdapter({ projectHomeDir: homeDir });
      await files.createConversation({
        id: 'stored-chat',
        resourceId: 'writer',
        userId,
        title: 'The plan',
        metadata: {},
      });
      await files.addMessage(
        {
          id: 'm1',
          role: 'user',
          parts: [{ type: 'text', text: 'Kingfisher' }],
        },
        userId,
        'stored-chat',
      );
      const paths = readdirSync(join(homeDir, 'agents'), {
        recursive: true,
        withFileTypes: true,
      })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name));
      const read = () => paths.map((path) => readFileSync(path, 'utf8'));
      const before = read();
      return () => expect(read()).toEqual(before);
    }
    const chat = (
      base: string,
      headers: Record<string, string>,
      conversationId: string,
    ) =>
      post(base, '/api/orchestration/chat', headers, {
        ...DISPATCH['POST /chat']().body,
        conversationId,
      });

    test.each([
      ['a connected Station', LOCAL_OPERATOR_PRINCIPAL_ID],
      ['a connected Station', 'host-account'],
      ['a connected Station', MAYA],
      ['the owner', MAYA],
      ['the owner on a tablet with limited access', MAYA],
    ] as const)(
      '%s starts nothing under the number of one stored for %s',
      async (who, storedFor) => {
        const { base, homeDir, adapter, eventStore } = await setup();
        const unchanged = await storedChat(homeDir, storedFor);
        const refused = await chat(base, callers[who], 'stored-chat');
        expect(refused).toEqual({
          status: 400,
          detail: 'HTTP 400: The requested conversation is unavailable.',
        });
        unchanged();
        expect(adapter.starts).toEqual([]);
        expect(eventStore.conversationSessions('stored-chat')).toEqual([]);
        expect(
          eventStore.findSessionOwnerUserId('stored-chat'),
        ).toBeUndefined();
        // The number was why: the same request with a free one starts.
        const started = await chat(base, callers[who], 'free-number');
        expect(started.status, started.detail).toBe(200);
        expect(adapter.starts.map(({ input }) => input.threadId)).toEqual([
          'free-number',
        ]);
      },
    );

    test.each(
      (
        ['the owner', 'the owner on a tablet with limited access'] as const
      ).flatMap((who) =>
        // As stored now, and as before there were people.
        [LOCAL_OPERATOR_PRINCIPAL_ID, 'host-account', 'agent:writer'].map(
          (storedFor) => [who, storedFor] as const,
        ),
      ),
    )('%s goes on in one stored for %s', async (who, storedFor) => {
      const { base, homeDir, adapter } = await setup();
      await storedChat(homeDir, storedFor);
      const started = await chat(base, callers[who], 'stored-chat');
      expect(started.status, started.detail).toBe(200);
      expect(adapter.starts.map(({ input }) => input.threadId)).toEqual([
        'stored-chat',
      ]);
    });

    test.each(['a connected Station', 'the owner'] as const)(
      '%s starts no engine under the number of another person’s Session, and gets the same answer',
      async (who) => {
        const { base, adapter, eventStore } = await setup();
        eventStore.appendEvent({
          eventId: 'mayas-session:start',
          threadId: 'mayas-session',
          sessionId: 'mayas-session',
          provider: 'acp',
          method: 'session.started',
          createdAt: '2026-10-01T00:00:00.000Z',
          metadata: { userId: MAYA },
        });
        expect(await chat(base, callers[who], 'mayas-session')).toEqual({
          status: 400,
          detail: 'HTTP 400: The requested conversation is unavailable.',
        });
        expect(adapter.starts).toEqual([]);
        expect(eventStore.findSessionOwnerUserId('mayas-session')).toBe(MAYA);
      },
    );

    test.each([
      [
        'a phone nobody has answered for yet',
        'open',
        OWNER_ANSWERS_FIRST_MESSAGE,
      ],
      [
        'a phone they said is somebody else’s',
        'anothers',
        SOMEBODY_ELSES_PART_COPY,
      ],
      ['a phone they said is theirs', 'mine', undefined],
    ] as const)(
      'the owner writes under the number of a Session of %s',
      async (_, answer, refusal) => {
        const PHONE = 'human:device:kitchen-phone';
        const { base, adapter, eventStore } = await setup();
        registerOperatorOwnerSource({
          isOperatorOwned: (id) => answer === 'mine' && id === PHONE,
          isOpen: (id) => answer === 'open' && id === PHONE,
          isAnothers: (id) => answer === 'anothers' && id === PHONE,
          operatorOwnedIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID],
        });
        closers.push(() => registerOperatorOwnerSource(undefined));
        eventStore.appendEvent({
          eventId: 'phones-session:start',
          threadId: 'phones-session',
          sessionId: 'phones-session',
          provider: 'acp',
          method: 'session.started',
          createdAt: '2026-10-01T00:00:00.000Z',
          metadata: { userId: PHONE },
        });
        const answered = await chat(base, operatorUi, 'phones-session');
        if (refusal === undefined) {
          expect(answered.detail ?? '').not.toMatch(/unavailable|Needs you/);
          return;
        }
        expect(answered.detail).toBe(`HTTP 400: ${refusal}`);
        expect(adapter.starts).toEqual([]);
        if (answer === 'open')
          expect(answered.code).toBe(OWNER_ANSWERS_FIRST_CODE);
        // Their Agent isn't told that there is something to answer.
        const agents = await chat(
          base,
          as('bound', 'op-caller-global'),
          'phones-session',
        );
        expect(agents.status).toBe(400);
        expect(agents.detail).not.toContain('Needs you');
        expect(adapter.starts).toEqual([]);
      },
    );

    test('only the owner is told that whose it is can’t be read, and which file says so', async () => {
      const { base, homeDir, adapter } = await setup();
      await storedChat(homeDir, MAYA);
      const file = join(
        'agents',
        'writer',
        'memory',
        'conversations',
        'stored-chat.json',
      );
      const record = readFileSync(join(homeDir, file), 'utf8');
      writeFileSync(join(homeDir, file), record.slice(0, -9));
      expect(await chat(base, operatorUi, 'stored-chat')).toEqual({
        status: 400,
        code: CHAT_OWNER_UNREADABLE_CODE,
        detail: `HTTP 400: Not sent. ${CHAT_OWNER_UNREADABLE_MESSAGE} The file: ${file}`,
      });
      // Nor the owner's own Agent, which asks in their name.
      for (const other of [connectedStation, as('bound', 'op-caller-global')])
        expect(await chat(base, other, 'stored-chat')).toEqual({
          status: 400,
          detail: 'HTTP 400: The requested conversation is unavailable.',
        });
      expect(adapter.starts).toEqual([]);
    });

    test('a connected Station goes on in a chat it started here, also after a restart', async () => {
      const { base, homeDir, adapter, restart, eventStore } = await setup();
      const first = await chat(base, connectedStation, 'started-from-there');
      expect(first.status, first.detail).toBe(200);
      const again = await chat(base, connectedStation, 'started-from-there');
      expect(again.status, again.detail).toBe(200);
      expect(adapter.turns).toHaveLength(2);
      const owner = eventStore.findSessionOwnerUserId('started-from-there');
      expect(owner).toBe('station:office-station');
      const next = restart();
      const later = await chat(base, connectedStation, 'started-from-there');
      expect(later.status, later.detail).toBe(200);
      expect(next.turns).toHaveLength(1);
      // And in one only kept in files, as the released version records it.
      await storedChat(homeDir, owner!);
      const stored = await chat(base, connectedStation, 'stored-chat');
      expect(stored.status, stored.detail).toBe(200);
    });

    test.each([MAYA, BOB])(
      'an automation of the owner starts nothing under the number of one stored for %s',
      async (storedFor) => {
        const { homeDir, adapter, eventStore } = await setup();
        const unchanged = await storedChat(homeDir, storedFor);
        const run = async (conversationId: string) => {
          const controller = new AbortController();
          return support.conversationRuns!.run({
            jobId: randomUUID(),
            jobName: 'probe',
            jobLabel: 'Probe',
            runId: randomUUID(),
            prompt: 'Go on',
            target: { kind: 'dedicated', agent: 'writer' },
            createdBy: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
            lastSuccessAt: undefined,
            reserveDedicatedConversation: () => conversationId,
            onConversationStarted: () => undefined,
            onHandedOff: () => controller.abort(),
            signal: controller.signal,
          });
        };
        const refused = await run('stored-chat').catch((error) => error);
        expect(refused.kind).not.toBe('completed');
        unchanged();
        expect(adapter.starts).toEqual([]);
        expect(eventStore.conversationSessions('stored-chat')).toEqual([]);
        await run('free-number');
        expect(adapter.starts.map(({ input }) => input.threadId)).toEqual([
          'free-number',
        ]);
      },
    );
  });

  test('an owner’s composer turn delivers confirmed private memory to the external engine', async () => {
    const { base, adapter, eventStore } = await setup({
      privateMemories: [privateNote()],
    });
    const request = DISPATCH['POST /chat']();
    const response = await post(base, request.path, composer, request.body);
    expect(response.status, response.detail).toBe(200);
    expect(adapter.turns).toHaveLength(1);
    expect(adapter.turns[0]?.input).toContain(memoryValue);
    const turn = adapter.turns[0]!;
    expect(turn.displayInput).toBe(request.body.message);
    await expect
      .poll(() => eventStore.latestOwnTurnStarted(turn.threadId)?.payload)
      .toMatchObject({ method: 'turn.started', authoredBy: 'person' });
    const started = eventStore.latestOwnTurnStarted(turn.threadId)!.payload;
    expect(started).toMatchObject({ prompt: request.body.message });
    expect(JSON.stringify(started)).not.toContain(memoryValue);
  });

  test.each(['unknown-surface', 'delegation', 'different-owner'] as const)(
    'external dispatch leaves private memory out for %s',
    async (origin) => {
      const { base, adapter } = await setup({
        privateMemories: [privateNote()],
        ...(origin === 'different-owner'
          ? { recordedOwner: 'human:another-owner' }
          : {}),
      });
      const request =
        DISPATCH[
          origin === 'delegation' ? 'POST /delegations' : 'POST /chat'
        ]();
      const response = await post(
        base,
        request.path,
        origin === 'unknown-surface' ? operatorUi : composer,
        request.body,
      );
      if (origin === 'different-owner') {
        expect(response.status, response.detail).toBe(400);
        expect(response.detail).toContain('Session not found');
        expect(adapter.turns).toHaveLength(0);
        return;
      }
      expect(response.status, response.detail).toBe(200);
      expect(adapter.turns).toHaveLength(1);
      expect(adapter.turns[0]?.input).not.toContain(memoryValue);
    },
  );

  test('a hosted composer dispatch cannot deliver the verified owner’s private root', async () => {
    const login = 'owner@example.test';
    const ownerId = `human:tailscale-serve:${login}`;
    const { base, adapter, featurePreviews, eventStore } = await setup({
      privateMemories: [privateNote(ownerId)],
      memoryOwner: ownerId,
      hosted: true,
    });
    expect(
      featurePreviews.list().some(({ id }) => id === 'private-memory'),
    ).toBe(false);
    const request = DISPATCH['POST /chat']();
    const response = await post(
      base,
      request.path,
      internal({
        ...composer,
        [INTERNAL_PROXY_CALLER_HEADER]: 'remote',
        [INTERNAL_TENANT_HEADER]: 'alpha',
        [INTERNAL_INGRESS_IDENTITY_HEADER]: Buffer.from(
          JSON.stringify({ provider: 'tailscale-serve', login }),
        ).toString('base64url'),
      }),
      request.body,
    );
    expect(response.status, response.detail).toBe(200);
    expect(adapter.turns).toHaveLength(1);
    expect(adapter.turns[0]?.input).not.toContain(memoryValue);
    await expect
      .poll(
        () =>
          eventStore.latestOwnTurnStarted(adapter.turns[0]!.threadId)?.payload,
      )
      .toMatchObject({ method: 'turn.started', authoredBy: 'person' });
  });

  test('Station chat briefs and warns only the verified owner Session in the confirmed Project', async () => {
    const action = { toolName: 'fixture_tool' };
    const model = new Map<string, string>();
    for (const slug of ['fixture-project', 'another-project'])
      support.projectDirs.push({
        slug,
        id: `${slug}-id`,
        workingDirectory: makeTempDir('station-pitfall-project-'),
      });
    const observed = new Map<string, boolean>();
    let sessionId = '';
    let observation = '';
    const runtimeAgent: IAgent = {
      id: 'pitfall-agent',
      name: 'Pitfall agent',
      getMemory: () => null,
      generateText: async () => ({ text: '' }),
      streamText: async (input, options) => {
        model.set(observation, options.composeModelInput(input));
        observed.set(observation, await readMemoryPitfall(sessionId, action));
        return {
          fullStream: (async function* () {
            yield { type: 'finish', finishReason: 'stop' };
          })(),
          text: Promise.resolve(''),
          finishReason: Promise.resolve('stop'),
        };
      },
    };
    const { base, eventStore, featurePreviews } = await setup({
      runtimeAgent,
      privateMemories: [
        claim({
          subject: 'Fixture tool',
          property: 'review',
          claimType: 'pitfall',
          qualifiers: { projectSlug: 'fixture-project' },
          value: 'Check the inputs before using `tool:fixture_tool`.',
          excerpt: 'Check the inputs.',
          visibility: privateVisibility(),
        }),
      ],
    });
    const seedSession = (
      id: string,
      userId: string,
      projectSlug: string,
      delegated = false,
      projectId: string | null = `${projectSlug}-id`,
    ) => {
      const now = new Date().toISOString();
      eventStore.upsertSession({
        threadId: id,
        provider: 'station-agent',
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      });
      eventStore.appendEvent({
        eventId: `${id}:start`,
        threadId: id,
        sessionId: id,
        provider: 'station-agent',
        method: 'session.started',
        createdAt: now,
        metadata: {
          userId,
          ...(projectSlug ? { projectSlug } : {}),
          ...(projectId
            ? { [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]: projectId }
            : {}),
          ...(delegated
            ? { [DELEGATION_PROVENANCE_METADATA_KEY]: 'caller-derived' }
            : {}),
        },
      });
    };
    seedSession(
      'pitfall-owner',
      LOCAL_OPERATOR_PRINCIPAL_ID,
      'fixture-project',
    );
    seedSession('pitfall-stranger', 'human:another-owner', 'fixture-project');
    seedSession(
      'pitfall-other-project',
      LOCAL_OPERATOR_PRINCIPAL_ID,
      'another-project',
    );
    seedSession(
      'pitfall-delegated',
      LOCAL_OPERATOR_PRINCIPAL_ID,
      'fixture-project',
      true,
    );
    seedSession(
      'pitfall-personal',
      LOCAL_OPERATOR_PRINCIPAL_ID,
      '',
      false,
      null,
    );
    seedSession(
      'pitfall-legacy',
      LOCAL_OPERATOR_PRINCIPAL_ID,
      'fixture-project',
      false,
      null,
    );
    seedSession(
      'pitfall-reused',
      LOCAL_OPERATOR_PRINCIPAL_ID,
      'fixture-project',
      false,
      'replacement-id',
    );
    const chat = async (id: string, label: string) => {
      sessionId = id;
      observation = label;
      const handoff = issueAuthorizedTurnCorrelationHandoff({
        accountId: LOCAL_OPERATOR_PRINCIPAL_ID,
        sessionId: id,
        turnId: randomUUID(),
        correlationId: randomUUID(),
      });
      const result = await fetch(`${base}/api/agents/${runtimeAgent.id}/chat`, {
        method: 'POST',
        headers: internal({
          ...operatorUi,
          [INTERNAL_ORCHESTRATION_THREAD_HEADER]: id,
          [INTERNAL_TURN_CORRELATION_HEADER]: handoff,
        }),
        body: JSON.stringify({
          input: 'Check the fixture work.',
          options: {
            conversationId: id,
            userId: LOCAL_OPERATOR_PRINCIPAL_ID,
            clientTurnId: randomUUID(),
          },
        }),
      });
      const body = await result.text();
      expect(result.status, body).toBe(200);
      expect(observed.has(label), body).toBe(true);
    };
    await featurePreviews.setEnabled('private-memory', false);
    await chat('pitfall-owner', 'preview-off');
    await featurePreviews.setEnabled('private-memory', true);
    await chat('pitfall-owner', 'first-match');
    await chat('pitfall-owner', 'repeat');
    await chat('pitfall-stranger', 'other-owner');
    await chat('pitfall-other-project', 'other-project');
    await chat('pitfall-delegated', 'delegated');
    await chat('pitfall-personal', 'personal');
    await chat('pitfall-legacy', 'legacy');
    support.projectDirs[0]!.id = 'replacement-id';
    await chat('pitfall-reused', 'reused');
    for (const label of observed.keys()) {
      const input = model.get(label);
      expect(input, label).toContain('Check the fixture work.');
      expect(input?.includes('tool:fixture_tool'), label).toBe(
        label === 'first-match',
      );
    }
    expect(Object.fromEntries(observed)).toEqual({
      'preview-off': false,
      'first-match': true,
      repeat: false,
      'other-owner': false,
      'other-project': false,
      delegated: false,
      personal: false,
      legacy: false,
      reused: false,
    });
  });

  /**
   * A global workspace the agent can write, a Project beside it, and a
   * second folder in the global space:
   *   ws/x/sub      the folder the agent dispatches into
   *   ws/other/sub  another global folder
   *   proj/sub      a folder inside Project a
   */
  function layout() {
    const root = realpathSync(makeTempDir('station-dispatch-spawn-'));
    for (const path of ['ws/x/sub', 'ws/other/sub', 'proj/sub'])
      mkdirSync(join(root, path), { recursive: true });
    support.projectDirs = [
      {
        id: 'project-a',
        slug: 'project-a-slug',
        workingDirectory: join(root, 'proj'),
      },
    ];
    return {
      root,
      folder: join(root, 'ws', 'x', 'sub'),
      /** Replace the directory component `ws/x` with a link to `to`. */
      swapParent: (to: string) => {
        renameSync(join(root, 'ws', 'x'), join(root, 'ws', 'x-was'));
        symlinkSync(join(root, to), join(root, 'ws', 'x'));
      },
    };
  }

  test.each(ROUTES)(
    '%s: an in-scope folder spawns in the canonical path and records it',
    async (route) => {
      const { base, adapter, eventStore } = await setup();
      const { folder } = layout();
      const request = DISPATCH[route]({ kind: 'directory', cwd: folder });
      const response = await post(
        base,
        request.path,
        as('delegated-custody', 'op-caller-global'),
        request.body,
      );
      expect([response.status, response.code], response.detail).toEqual([
        200,
        undefined,
      ]);
      expect(adapter.starts.map((start) => start.cwd)).toEqual([folder]);
      expect(
        adapter.starts[0]!.input.metadata?.[
          DISPATCH_CANONICAL_CWD_METADATA_KEY
        ],
      ).toBe(folder);
      // The record is the session's own start record, read back by a respawn.
      const threadId = adapter.starts[0]!.input.threadId;
      await waitFor(
        () =>
          (
            eventStore.latestEventByMethod(threadId, 'session.started')
              ?.payload as { metadata?: Record<string, unknown> } | undefined
          )?.metadata?.[DISPATCH_CANONICAL_CWD_METADATA_KEY],
        (recorded) => recorded === folder,
      );
    },
  );

  describe('what a delegated session starts from', () => {
    const NOTE = 'Hiring plan for the spring';
    const BRIEF = 'Run npm test before saying done.';
    /** A Project with a brief everybody may have and a note of its owner's. */
    async function project(readByOthers: boolean) {
      support.callerReadByOthers = readByOthers;
      const composed = await setup();
      layout();
      const [dir] = support.projectDirs;
      const home = makeTempDir('delegated-session-memory-');
      const previews = new FeaturePreviewRegistry(home, {
        debug() {},
        info() {},
        warn() {},
        error() {},
      } as never);
      const { memory, sessionContext } = composeProjectCoordinationRuntime({
        knowledge: deepStub({}) as never,
        preview: previews.bind({
          id: 'project-coordination',
          label: 'Project memory',
          description: 'Project memory notes',
        }),
        projectHomeDir: home,
        getProject: () =>
          ({ ...dir, name: 'Project A', instructions: BRIEF }) as never,
      });
      await previews.setEnabled('project-coordination', true);
      await memory.createNote(
        dir!.slug,
        { title: NOTE, body: '' },
        { kind: 'person', label: 'Project owner' },
      );
      support.projectSessionContext = sessionContext;
      return { ...composed, adapter: composed.restart() };
    }
    /** Through the tool's own request; answers what the session starts from. */
    async function delegate(
      f: { base: string; adapter: RecordingAcpAdapter },
      from: string,
      route: keyof typeof DISPATCH = 'POST /delegations',
    ) {
      const { path, body } = DISPATCH[route]();
      const before = f.adapter.starts.length;
      const response = await post(
        f.base,
        path,
        as('bearer-exposed', from),
        body,
      );
      expect(response.status, response.detail).toBe(200);
      const start = f.adapter.starts[before]!.input;
      const turn = await waitFor(
        () => f.adapter.turns.find((item) => item.threadId === start.threadId),
        (found) => found !== undefined,
      );
      const said = `${turn!.input}\n${turn!.ambientContext ?? ''}`;
      expect(said).toContain(BRIEF);
      return { id: start.threadId, metadata: start.metadata, said };
    }

    test.each(ROUTES)(
      '%s: a chat others read delegates without the owner’s own notes, however far down',
      async (route) => {
        const f = await project(true);
        const first = await delegate(f, 'op-caller-a', route);
        expect(first.said).not.toContain(NOTE);
        expect(first.metadata?.[READ_BY_OTHERS_METADATA_KEY]).toBe(true);
      },
    );

    test.each(ROUTES)(
      '%s: the owner’s own chat delegates with their notes, as before',
      async (route) => {
        const f = await project(false);
        const first = await delegate(f, 'op-caller-a', route);
        expect(first.said).toContain(NOTE);
        expect(first.metadata).not.toHaveProperty(READ_BY_OTHERS_METADATA_KEY);
      },
    );

    test('a delegated session keeps to it when its engine is started again', async () => {
      const f = await project(true);
      const { id } = await delegate(f, 'op-caller-a');
      await waitFor(
        () => f.eventStore.listEvents(id).map(({ payload }) => payload.method),
        (methods) => methods.includes('turn.completed'),
      );
      const again = f.restart();
      const response = await post(
        f.base,
        `/api/orchestration/delegations/${encodeURIComponent(id)}/continue`,
        operatorUi,
        { message: 'and then' },
      );
      expect(response.status, response.detail).toBe(200);
      expect(
        again.starts[0]!.input.metadata?.[READ_BY_OTHERS_METADATA_KEY],
      ).toBe(true);
      expect(JSON.stringify(again.turns)).not.toContain(NOTE);
    });
  });

  // Owner decision 2026-10-13: an agent in a Project that starts a session
  // and names no workspace starts it in its own Project. Started for real:
  // the session runs in the Project's working directory and its start
  // stamps the Project, so it is a Project session everywhere else too.
  test.each(ROUTES)(
    '%s: a Project agent’s session with no workspace starts in its own Project',
    async (route) => {
      const { base, adapter, eventStore } = await setup();
      const { root } = layout();
      const request = DISPATCH[route]();
      const response = await post(
        base,
        request.path,
        as('bearer-exposed', 'op-caller-a'),
        request.body,
      );
      expect([response.status, response.code], response.detail).toEqual([
        200,
        undefined,
      ]);
      expect(adapter.starts.map((start) => start.cwd)).toEqual([
        join(root, 'proj'),
      ]);
      const threadId = adapter.starts[0]!.input.threadId;
      const started = await waitFor(
        () =>
          (
            eventStore.latestEventByMethod(threadId, 'session.started')
              ?.payload as { metadata?: Record<string, unknown> } | undefined
          )?.metadata,
        (metadata) => metadata !== undefined,
      );
      expect([
        started?.[SESSION_LOCAL_PROJECT_ID_METADATA_KEY],
        started?.projectSlug,
      ]).toEqual(['project-a', 'project-a-slug']);
    },
  );

  // A tool's refusal carries the route's code AND reason to the agent, so
  // an agent can tell "outside your Project" from a credential problem.
  test.each([
    ['send_message', { agent: 'writer', message: 'go' }],
    ['delegate_task', { agent: 'writer', prompt: 'go' }],
  ] as const)(
    '%s: a scope refusal reaches the agent with its code and reason',
    async (name, args) => {
      const { base, adapter } = await setup();
      const { root } = layout();
      mkdirSync(join(root, 'other'));
      support.projectDirs = [
        ...support.projectDirs,
        {
          id: 'project-b',
          slug: 'project-b-slug',
          workingDirectory: join(root, 'other'),
        },
      ];
      support.routeBase = base;
      const mcp = createStationControlMcpServer();
      const sent: { id?: number; result?: unknown }[] = [];
      const transport = {
        start: async () => {},
        close: async () => {},
        send: async (message: { id?: number; result?: unknown }) => {
          sent.push(message);
        },
        onmessage: undefined as undefined | ((message: unknown) => void),
      };
      await mcp.connect(transport as never);
      closers.unshift(() => mcp.close());
      let nextId = 0;
      const rpc = async (method: string, params: object) => {
        nextId += 1;
        const id = nextId;
        setImmediate(() =>
          transport.onmessage?.({ jsonrpc: '2.0', id, method, params }),
        );
        for (let i = 0; i < 2_000; i += 1) {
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
      const { token } = mintStationControlMcpToken('op-caller-a', 'url-token');
      const response = (await withStationControlCallerContext(
        {
          token,
          resolve: () => ({
            sessionId: 'op-caller-a',
            assurance: 'bearer-exposed',
            principal: stationControlCallerPrincipal(
              LOCAL_OPERATOR_PRINCIPAL_ID,
              'session-owner',
            ),
          }),
        },
        () =>
          rpc('tools/call', {
            name,
            arguments: keyedTurnToolArguments(name, {
              ...args,
              projectSlug: 'project-b-slug',
            }),
          }),
      )) as {
        result?: { isError?: boolean; content?: { text?: string }[] };
      };
      const body = JSON.parse(response.result?.content?.[0]?.text ?? '{}') as {
        code?: string;
        reason?: string;
        error?: string;
      };
      expect([response.result?.isError, body.code, body.reason]).toEqual([
        true,
        'station_control_out_of_scope',
        'other-project',
      ]);
      expect(body.error).toContain('omit projectSlug and projectPath');
      expect(adapter.starts).toEqual([]);
    },
  );

  // #3800 (round 5 of the #3962 review): an agent's send_message to a plain
  // folder inside its Project, naming no Project, still records the
  // Project's directory as the folder the session was authorized for, so a
  // repository the agent planted at that folder cannot anchor its own
  // `.codex` (`findUnaccountedCodexConfig` refuses below the root).
  test('send_message to a plain folder inside the Project records the Project directory as its confinement root', async () => {
    const { base, adapter } = await setup();
    const { root } = layout();
    const planted = join(root, 'proj', 'sub', 'D');
    mkdirSync(planted, { recursive: true });
    support.routeBase = base;
    const mcp = createStationControlMcpServer();
    const sent: { id?: number; result?: unknown }[] = [];
    const transport = {
      start: async () => {},
      close: async () => {},
      send: async (message: { id?: number; result?: unknown }) => {
        sent.push(message);
      },
      onmessage: undefined as undefined | ((message: unknown) => void),
    };
    await mcp.connect(transport as never);
    closers.unshift(() => mcp.close());
    let nextId = 0;
    const rpc = async (method: string, params: object) => {
      nextId += 1;
      const id = nextId;
      setImmediate(() =>
        transport.onmessage?.({ jsonrpc: '2.0', id, method, params }),
      );
      for (let i = 0; i < 2_000; i += 1) {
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
    const { token } = mintStationControlMcpToken('op-caller-a', 'url-token');
    const response = (await withStationControlCallerContext(
      {
        token,
        resolve: () => ({
          sessionId: 'op-caller-a',
          assurance: 'bearer-exposed',
          principal: stationControlCallerPrincipal(
            LOCAL_OPERATOR_PRINCIPAL_ID,
            'session-owner',
          ),
        }),
      },
      () =>
        rpc('tools/call', {
          name: 'send_message',
          arguments: keyedTurnToolArguments('send_message', {
            agent: 'writer',
            message: 'go',
            projectPath: planted,
          }),
        }),
    )) as { result?: { isError?: boolean } };
    expect(response.result?.isError).not.toBe(true);
    await waitFor(
      () => adapter.starts[0],
      (start) => start !== undefined,
    );
    expect(adapter.starts.map((start) => start.cwd)).toEqual([planted]);
    expect(
      adapter.starts[0]!.input.metadata?.[
        SESSION_CONFINEMENT_ROOT_METADATA_KEY
      ],
    ).toBe(join(root, 'proj'));
  });

  test.each(ROUTES)(
    '%s: a dispatch to a folder outside every Project trusts no engine configuration there',
    async (route) => {
      const { base, adapter } = await setup();
      const { folder } = layout();
      const request = DISPATCH[route]({ kind: 'directory', cwd: folder });
      const response = await post(
        base,
        request.path,
        as('delegated-custody', 'op-caller-global'),
        request.body,
      );
      expect([response.status, response.code], response.detail).toEqual([
        200,
        undefined,
      ]);
      expect(
        adapter.starts[0]!.input.metadata?.[
          SESSION_CONFINEMENT_ROOT_METADATA_KEY
        ],
      ).toBe('');
    },
  );

  test.each(ROUTES)(
    '%s: the operator UI is not a station-control caller: nothing is decided or recorded for it',
    async (route) => {
      const { base, adapter } = await setup();
      const { folder } = layout();
      const request = DISPATCH[route]({ kind: 'directory', cwd: folder });
      const response = await post(base, request.path, operatorUi, request.body);
      expect([response.status, response.code], response.detail).toEqual([
        200,
        undefined,
      ]);
      expect(adapter.starts.map((start) => start.cwd)).toEqual([folder]);
      expect(
        adapter.starts[0]!.input.metadata &&
          DISPATCH_CANONICAL_CWD_METADATA_KEY in
            adapter.starts[0]!.input.metadata,
      ).toBe(false);
    },
  );

  test.each(ROUTES)(
    '%s: a parent swapped for a link into a Project after admission is refused before the start is prepared',
    async (route) => {
      const { base, adapter } = await setup();
      const { folder, swapParent } = layout();
      let swapped = false;
      support.afterAdmission = () => {
        swapParent('proj');
        swapped = true;
      };
      const request = DISPATCH[route]({ kind: 'directory', cwd: folder });
      const response = await post(
        base,
        request.path,
        as('delegated-custody', 'op-caller-global'),
        request.body,
      );
      // The swap happened after the route admitted the request.
      expect(swapped).toBe(true);
      expect([response.status, response.code], response.detail).toEqual([
        403,
        OUT_OF_SCOPE,
      ]);
      expect(adapter.starts).toEqual([]);
    },
  );

  test.each(ROUTES)(
    '%s: the same swap after the start was prepared is refused at the spawn',
    async (route) => {
      const { base, adapter } = await setup();
      const { folder, swapParent } = layout();
      let swapped = false;
      support.beforeSpawn = () => {
        swapParent('proj');
        swapped = true;
      };
      const request = DISPATCH[route]({ kind: 'directory', cwd: folder });
      const response = await post(
        base,
        request.path,
        as('delegated-custody', 'op-caller-global'),
        request.body,
      );
      expect(swapped).toBe(true);
      expect([response.status, response.code], response.detail).toEqual([
        403,
        OUT_OF_SCOPE,
      ]);
      expect(adapter.starts).toEqual([]);
    },
  );

  // The link's target is in the caller's own scope, so the scope rule alone
  // would admit it: only the comparison with the admitted canonical path
  // refuses. Before the start is prepared, that comparison is the route
  // decision's; after it, the recorded path's.
  test.each([
    ['before the start is prepared', 'afterAdmission'],
    ['after the start was prepared', 'beforeSpawn'],
  ] as const)(
    'a parent swapped for a link to another folder in the SAME scope %s is still refused: the path is not the one admitted',
    async (_when, seam) => {
      const { base, adapter } = await setup();
      const { folder, swapParent } = layout();
      let swapped = false;
      support[seam] = () => {
        swapParent('ws/other');
        swapped = true;
      };
      const request = DISPATCH['POST /delegations']({
        kind: 'directory',
        cwd: folder,
      });
      const response = await post(
        base,
        request.path,
        as('delegated-custody', 'op-caller-global'),
        request.body,
      );
      expect(swapped).toBe(true);
      expect([response.status, response.code], response.detail).toEqual([
        403,
        OUT_OF_SCOPE,
      ]);
      expect(adapter.starts).toEqual([]);
    },
  );

  test('a folder that leaves the caller’s scope without moving (a Project now contains it) is refused at the spawn', async () => {
    const { base, adapter } = await setup();
    const { root, folder } = layout();
    support.beforeSpawn = () => {
      support.projectDirs = [
        ...support.projectDirs,
        {
          id: 'project-b',
          slug: 'project-b-slug',
          workingDirectory: join(root, 'ws'),
        },
      ];
    };
    const request = DISPATCH['POST /delegations']({
      kind: 'directory',
      cwd: folder,
    });
    const response = await post(
      base,
      request.path,
      as('delegated-custody', 'op-caller-global'),
      request.body,
    );
    expect([response.status, response.code], response.detail).toEqual([
      403,
      OUT_OF_SCOPE,
    ]);
    expect(adapter.starts).toEqual([]);
  });

  test('a folder removed after admission is refused, not started somewhere else', async () => {
    const { base, adapter } = await setup();
    const { folder } = layout();
    support.beforeSpawn = () => rmSync(folder, { recursive: true });
    const request = DISPATCH['POST /delegations']({
      kind: 'directory',
      cwd: folder,
    });
    const response = await post(
      base,
      request.path,
      as('delegated-custody', 'op-caller-global'),
      request.body,
    );
    expect([response.status, response.code], response.detail).toEqual([
      403,
      OUT_OF_SCOPE,
    ]);
    expect(adapter.starts).toEqual([]);
  });

  test('a bound operator caller keeps the operator’s reach: the same swap is not decided for it', async () => {
    const { base, adapter } = await setup();
    const { root, folder, swapParent } = layout();
    support.beforeSpawn = () => swapParent('proj');
    const request = DISPATCH['POST /delegations']({
      kind: 'directory',
      cwd: folder,
    });
    const response = await post(
      base,
      request.path,
      as('bound', 'op-caller-global'),
      request.body,
    );
    expect([response.status, response.code], response.detail).toEqual([
      200,
      undefined,
    ]);
    expect(adapter.starts.map((start) => start.cwd)).toEqual([folder]);
    expect(realpathSync(folder)).toBe(join(root, 'proj', 'sub'));
  });

  // RD-1 through the caller records this composition builds itself: a turn
  // from a device without the owner's standing runs without the owner's powers,
  // and so does what it starts. `narrowed-turn-standing.test.ts` holds the rule
  // over records it wires on its own.
  test.each([
    ['the computer', OPERATOR_CREDENTIAL, false],
    ['a tablet with limited access', TABLET_CREDENTIAL, true],
  ])(
    'an agent’s tool call after a message from %s has that device’s powers',
    async (_sender, credential, narrowed) => {
      support.withoutConnectionReader = true;
      const { base, adapter } = await setup();
      const service = support.service as OrchestrationService;
      const { folder } = layout();
      support.agents.set('writer', { name: 'Writer' });
      const message = DISPATCH['POST /chat']();
      const sent = await post(
        base,
        message.path,
        {
          'content-type': 'application/json',
          authorization: `Bearer ${credential}`,
        },
        message.body,
      );
      expect([sent.status, sent.code], sent.detail).toEqual([200, undefined]);
      const chat = adapter.turns[0]!.threadId;
      // The owner's chat either way; only the powers differ.
      await waitFor(
        () => service.sessionRecordedOwnerId(chat),
        (owner) => owner === LOCAL_OPERATOR_PRINCIPAL_ID,
      );
      expect(adapter.starts).toHaveLength(1);

      // Its agent starts a task in a folder any of the owner's agents may use:
      // the task has the powers of the turn that started it.
      const task = DISPATCH['POST /delegations']({
        kind: 'directory',
        cwd: folder,
      });
      const started = await post(base, task.path, as('bound', chat), task.body);
      expect([started.status, started.code], started.detail).toEqual([
        200,
        undefined,
      ]);
      expect(adapter.starts).toHaveLength(2);
      expect(service.isTurnNarrowed(adapter.starts[1]!.input.threadId)).toBe(
        narrowed,
      );

      // Where Station cannot tell which folder a task would run in, only the
      // owner's own powers may start it.
      const elsewhere = DISPATCH['POST /delegations']();
      const answer = await post(
        base,
        elsewhere.path,
        as('bound', chat),
        elsewhere.body,
      );
      expect([answer.status, answer.code], answer.detail).toEqual(
        narrowed ? [403, ROLE] : [200, undefined],
      );
      expect(adapter.starts).toHaveLength(narrowed ? 2 : 3);
    },
  );

  // #6067 second review, findings 4 and 5: what a chat's default tools were
  // admitted to start is decided again where the engine is spawned, on
  // either credential: the folder (as for any constrained caller), the start
  // decision and the target Agent's availability. Any change refuses the
  // start. The same caller without the record is not decided, as before.
  describe("a chat's default tools are decided again where the engine is spawned", () => {
    const inOwnProject = () =>
      DISPATCH['POST /delegations']({
        kind: 'project',
        projectSlug: 'project-a-slug',
      });
    const arrange = () => {
      const paths = layout();
      support.agents.set('writer', { name: 'Writer' });
      support.agents.set('claude-code', { name: 'Claude Code' });
      support.callerAgents.set('op-caller-a', 'claude-code');
      return paths;
    };
    const CHANNELS = ['bound', 'delegated-custody'] as const;
    // Each change, made at the two seams the dispatch crosses after the
    // route admitted it.
    const CHANGES: Array<[string, () => void]> = [
      [
        'the Project’s Agent list now leaves the Agent out',
        () => support.projectAgents.set('project-a-slug', ['someone-else']),
      ],
      [
        'another Project now owns the Agent',
        () =>
          support.agents.set('writer', {
            name: 'Writer',
            project: 'project-b-slug',
          }),
      ],
      [
        'Station can no longer read the Agent',
        () => {
          support.agents.delete('writer');
        },
      ],
      [
        'the chat’s own Agent now asks first',
        () =>
          support.agents.set('claude-code', {
            name: 'Claude Code',
            tools: {
              askBeforeUse: ['mcp/station-orchestration/delegate_task'],
            },
          }),
      ],
    ];

    test.each(CHANNELS)(
      '%s: with nothing changed the task starts in its own Project',
      async (channel) => {
        const { base, adapter } = await setup();
        const { root } = arrange();
        support.defaultSetCallers.add('op-caller-a');
        const request = inOwnProject();
        const response = await post(
          base,
          request.path,
          as(channel, 'op-caller-a'),
          request.body,
        );
        expect([response.status, response.code], response.detail).toEqual([
          200,
          undefined,
        ]);
        expect(adapter.starts.map((start) => start.cwd)).toEqual([
          join(root, 'proj'),
        ]);
      },
    );

    describe.each(CHANNELS)('%s', (channel) => {
      test.each(CHANGES)(
        'after the route admitted it, %s: refused at the spawn, nothing starts',
        async (_label, change) => {
          for (const seam of ['afterAdmission', 'beforeSpawn'] as const) {
            const { base, adapter } = await setup();
            arrange();
            support.defaultSetCallers.add('op-caller-a');
            support[seam] = change;
            const request = inOwnProject();
            const response = await post(
              base,
              request.path,
              as(channel, 'op-caller-a'),
              request.body,
            );
            expect(
              [seam, response.status, response.code],
              response.detail,
            ).toEqual([seam, 403, OUT_OF_SCOPE]);
            expect(adapter.starts).toEqual([]);
            // Each seam runs against its own Station.
            for (const close of closers.splice(0)) await close();
            support.projectAgents.clear();
            support.agents.clear();
          }
        },
      );
    });

    test('bound: the folder is held at the spawn too. A folder swapped after admission is refused', async () => {
      const { base, adapter } = await setup();
      const { root } = arrange();
      support.defaultSetCallers.add('op-caller-a');
      support.beforeSpawn = () => {
        renameSync(join(root, 'proj', 'sub'), join(root, 'proj', 'sub-was'));
        symlinkSync(
          join(root, 'ws', 'other', 'sub'),
          join(root, 'proj', 'sub'),
        );
      };
      const request = DISPATCH['POST /delegations']({
        kind: 'project',
        projectSlug: 'project-a-slug',
        cwd: join(root, 'proj', 'sub'),
      });
      const response = await post(
        base,
        request.path,
        as('bound', 'op-caller-a'),
        request.body,
      );
      expect([response.status, response.code], response.detail).toEqual([
        403,
        OUT_OF_SCOPE,
      ]);
      expect(adapter.starts).toEqual([]);
    });

    test.each(CHANGES)(
      'the same caller without the record is not decided: %s, and the task still starts',
      async (_label, change) => {
        const { base, adapter } = await setup();
        arrange();
        support.beforeSpawn = change;
        const request = inOwnProject();
        const response = await post(
          base,
          request.path,
          as('bound', 'op-caller-a'),
          request.body,
        );
        expect([response.status, response.code], response.detail).toEqual([
          200,
          undefined,
        ]);
        expect(adapter.starts).toHaveLength(1);
      },
    );
  });

  // #6067 (review missing test 7): from the HTTP `/chat` route to what the
  // engine adapter is handed. The route's own derivation of "a person's own
  // chat" and its `stationTools` body field are what is under test, so the
  // service and the Agent resolver are the real ones.
  describe('the /chat route decides who starts with the default Station tools', () => {
    const CORE = [...STATION_DEFAULT_ORCHESTRATION_TOOLS];
    const chat = (extra: Record<string, unknown> = {}) => {
      const request = DISPATCH['POST /chat']();
      return { path: request.path, body: { ...request.body, ...extra } };
    };
    const handed = (adapter: {
      starts: { input: ProviderSessionStartInput }[];
    }) => {
      expect(adapter.starts).toHaveLength(1);
      const input = adapter.starts[0]!.input;
      return {
        record: input.metadata?.[STATION_SESSION_TOOLS_METADATA_KEY],
        parameter:
          input.metadata &&
          STATION_TOOLS_START_PARAMETER_METADATA_KEY in input.metadata,
        tools: input.agent?.toolServers?.find(
          (server) => server.id === 'station-control',
        )?.allowedTools,
      };
    };

    test("a person's own chat (an operator credential) hands the engine the record and the eleven tools", async () => {
      support.defaultTools = true;
      const { base, adapter } = await setup();
      const request = chat();
      const response = await post(base, request.path, composer, request.body);
      expect(response.status, response.detail).toBe(200);
      expect(handed(adapter)).toEqual({
        record: { version: 1, tools: 'orchestration' },
        parameter: false,
        tools: CORE,
      });
    });

    test('the stationTools body field starts it with none, recorded as none', async () => {
      support.defaultTools = true;
      const { base, adapter } = await setup();
      const request = chat({ stationTools: 'none' });
      const response = await post(base, request.path, composer, request.body);
      expect(response.status, response.detail).toBe(200);
      expect(handed(adapter)).toEqual({
        record: { version: 1, tools: 'none' },
        parameter: false,
        tools: undefined,
      });
    });

    test('a start an agent caused through the same route (a Station Control caller) gets none', async () => {
      support.defaultTools = true;
      const { base, adapter } = await setup();
      const request = chat();
      const response = await post(
        base,
        request.path,
        as('bound', 'op-caller-a'),
        request.body,
      );
      expect(response.status, response.detail).toBe(200);
      expect(handed(adapter)).toEqual({
        record: undefined,
        parameter: false,
        tools: undefined,
      });
    });

    test('a delegation is not a chat: the task it starts gets none', async () => {
      support.defaultTools = true;
      const { base, adapter } = await setup();
      const request = DISPATCH['POST /delegations']();
      const response = await post(base, request.path, composer, request.body);
      expect(response.status, response.detail).toBe(200);
      expect(handed(adapter)).toEqual({
        record: undefined,
        parameter: false,
        tools: undefined,
      });
    });

    // Review finding 6: with the switch off the same requests store what
    // they stored before the record and the body field existed. The base
    // commit's `/chat` schema had no `stationTools` field and stripped it, so
    // its start metadata carried neither key, whatever the body said.
    test.each([undefined, 'none'] as const)(
      'with the switch off (stationTools: %s) the start carries neither the record nor the parameter, and no Station tools',
      async (stationTools) => {
        support.defaultTools = false;
        const { base, adapter } = await setup();
        const request = chat(stationTools ? { stationTools } : {});
        const response = await post(base, request.path, composer, request.body);
        expect(response.status, response.detail).toBe(200);
        expect(handed(adapter)).toEqual({
          record: undefined,
          parameter: false,
          tools: undefined,
        });
      },
    );
  });

  test('a record supplied on a public start command is removed: only an admitted dispatch writes one', async () => {
    const { adapter } = await setup();
    const { folder } = layout();
    const started = await (
      support.service as OrchestrationService
    ).sessionCommands.execute(
      {
        type: 'start-session',
        input: {
          threadId: 'forged-record',
          provider: 'acp',
          cwd: folder,
          metadata: {
            agentSlug: 'writer',
            connectionId: CONNECTION,
            // Naming another path here would otherwise refuse every later
            // start; naming this one would claim an admission never made.
            [DISPATCH_CANONICAL_CWD_METADATA_KEY]: folder,
          },
        },
      },
      { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
    );
    expect(started.status).toBe('accepted');
    expect(adapter.starts.map((start) => start.cwd)).toEqual([folder]);
    expect(
      adapter.starts[0]!.input.metadata &&
        DISPATCH_CANONICAL_CWD_METADATA_KEY in
          adapter.starts[0]!.input.metadata,
    ).toBe(false);
  });

  describe('a later engine start for the dispatched session', () => {
    async function dispatched() {
      const composed = await setup();
      const paths = layout();
      const request = DISPATCH['POST /delegations']({
        kind: 'directory',
        cwd: paths.folder,
      });
      const response = await post(
        composed.base,
        request.path,
        as('delegated-custody', 'op-caller-global'),
        request.body,
      );
      expect([response.status, response.code], response.detail).toEqual([
        200,
        undefined,
      ]);
      const taskId = String(response.data?.taskId);
      await waitFor(
        () =>
          composed.eventStore
            .listEvents(taskId)
            .map((event) => event.payload.method),
        (methods) =>
          methods.includes('session.configured') &&
          methods.includes('turn.completed'),
      );
      return { ...composed, ...paths, taskId };
    }

    const followUp = (base: string, taskId: string) =>
      post(
        base,
        `/api/orchestration/delegations/${encodeURIComponent(taskId)}/continue`,
        operatorUi,
        { message: 'and then' },
      );

    test('the operator’s follow-up respawns it in the recorded folder', async () => {
      const { base, folder, taskId, restart } = await dispatched();
      const respawned = restart();
      const response = await followUp(base, taskId);
      expect([response.status, response.code], response.detail).toEqual([
        200,
        undefined,
      ]);
      // The same session, started again: the restored row had no engine.
      expect(respawned.starts.map((start) => start.input.threadId)).toEqual([
        taskId,
      ]);
      expect(respawned.starts.map((start) => start.cwd)).toEqual([folder]);
      // The respawn's own start carries the record forward.
      expect(
        respawned.starts[0]!.input.metadata?.[
          DISPATCH_CANONICAL_CWD_METADATA_KEY
        ],
      ).toBe(folder);
    });

    /** The engine exited: the next follow-up starts a child session. */
    async function dispatchedAndExited() {
      const composed = await dispatched();
      composed.adapter.exit(composed.taskId);
      await waitFor(
        () =>
          composed.eventStore
            .listEvents(composed.taskId)
            .map((event) => event.payload.method),
        (methods) => methods.includes('session.exited'),
        20_000,
        () =>
          `event-consumer warnings=${JSON.stringify(composed.logger.warn.mock.calls)}`,
      );
      composed.adapter.starts.length = 0;
      return composed;
    }

    test('a child session that continues it in the same folder carries the record', async () => {
      const { base, folder, taskId, adapter } = await dispatchedAndExited();
      const response = await followUp(base, taskId);
      expect([response.status, response.code], response.detail).toEqual([
        200,
        undefined,
      ]);
      expect(
        adapter.starts.map((start) => [
          start.input.threadId === taskId,
          start.cwd,
          start.input.metadata?.[DISPATCH_CANONICAL_CWD_METADATA_KEY],
        ]),
      ).toEqual([[false, folder, folder]]);
    });

    test('after the swap, no child session starts there either', async () => {
      const { base, taskId, adapter, swapParent } = await dispatchedAndExited();
      swapParent('proj');
      const response = await followUp(base, taskId);
      expect(response.status).not.toBe(200);
      expect(adapter.starts).toEqual([]);
    });

    test('after the parent is swapped for a link into a Project, no one’s follow-up respawns it there', async () => {
      const { base, taskId, restart, swapParent, eventStore } =
        await dispatched();
      const respawned = restart();
      swapParent('proj');
      const response = await followUp(base, taskId);
      expect(response.status).not.toBe(200);
      expect(respawned.starts).toEqual([]);
      // The refusal is on the thread, where the operator reads it.
      const errors = eventStore
        .listEvents(taskId)
        .map((event) => event.payload)
        .filter((payload) => payload.method === 'runtime.error');
      expect(
        errors.some((payload) =>
          String((payload as { message?: string }).message).includes(
            'Station will not start this session',
          ),
        ),
      ).toBe(true);
    });
  });

  describe('a parent whose follow-up its delegated task refuses is told in the answer', () => {
    async function delegated(hold: boolean) {
      const composed = await setup();
      const { folder } = layout();
      composed.adapter.holdTurns = hold;
      const request = DISPATCH['POST /delegations']({
        kind: 'directory',
        cwd: folder,
      });
      const response = await post(
        composed.base,
        request.path,
        as('delegated-custody', 'op-caller-global'),
        request.body,
      );
      expect(response.status, response.detail).toBe(200);
      const taskId = String(response.data?.taskId);
      await waitFor(
        () =>
          composed.eventStore
            .listEvents(taskId)
            .map((event) => event.payload.method),
        (methods) =>
          methods.includes('session.configured') &&
          methods.includes(hold ? 'turn.started' : 'turn.completed'),
      );
      return { ...composed, taskId };
    }
    const waiting = (eventStore: EventStore, taskId: string) =>
      eventStore.threadInboxStore().list(taskId);

    const parentTools = [
      [
        'continue_task',
        (taskId: string) => ({
          path: `/api/orchestration/delegations/${encodeURIComponent(taskId)}/continue`,
          body: { message: 'and then' },
        }),
      ],
      [
        'send_to_session',
        (taskId: string) => ({
          path: '/api/orchestration/session-control/send',
          body: {
            sessionId: taskId,
            requestKey: 'follow-up-1',
            mode: 'start',
            text: 'and then',
          },
        }),
      ],
    ] as const;

    const ask = (
      base: string,
      { path, body }: { path: string; body: Record<string, unknown> },
    ) => post(base, path, as('delegated-custody', 'op-caller-global'), body);

    test.each(parentTools)(
      '%s to a task still working',
      async (_tool, request) => {
        const { base, adapter, eventStore, taskId } = await delegated(true);
        const response = await ask(base, request(taskId));
        expect(response.status, response.detail).not.toBe(200);
        expect(response.detail).toMatch(/active turn|running a turn/);
        expect(adapter.turns).toHaveLength(1);
        expect(waiting(eventStore, taskId)).toEqual([]);
      },
    );

    test.each(parentTools)(
      '%s to a task whose engine refuses the turn',
      async (_tool, request) => {
        const { base, adapter, eventStore, taskId } = await delegated(false);
        adapter.refuseNextTurn = new SendTurnRefusedError(
          'The engine is signed out.',
          'provider_error',
        );
        const response = await ask(base, request(taskId));
        expect(response.status, response.detail).not.toBe(200);
        expect(response.detail).toContain('The engine is signed out.');
        expect(adapter.turns).toHaveLength(1);
        expect(waiting(eventStore, taskId)).toEqual([]);
      },
    );

    test.each(parentTools)(
      '%s to a task whose engine stopped and refuses to start again',
      async (_tool, request) => {
        const { base, adapter, eventStore, taskId } = await delegated(false);
        adapter.exit(taskId);
        await waitFor(
          () =>
            eventStore.listEvents(taskId).map((event) => event.payload.method),
          (methods) => methods.includes('session.exited'),
        );
        adapter.refuseNextStart = new SessionStartRefusedError(
          'The engine is signed out.',
          ENGINE_SIGN_IN_REQUIRED_CODE,
        );
        const response = await ask(base, request(taskId));
        expect(response.status, response.detail).not.toBe(200);
        expect(response.detail).toContain('signed out');
        expect(adapter.turns).toHaveLength(1);
        expect(waiting(eventStore, taskId)).toEqual([]);
      },
    );
  });

  describe('a dispatch with no workspace on an ACP connection that sets a working directory', () => {
    test.each(ROUTES)(
      '%s: the connection’s directory inside a Project is that Project’s, not the global space',
      async (route) => {
        const { base, adapter } = await setup();
        const { root } = layout();
        support.connectionCwd = join(root, 'proj', 'sub');
        const request = DISPATCH[route]();
        const globalCaller = await post(
          base,
          request.path,
          as('delegated-custody', 'op-caller-global'),
          request.body,
        );
        expect(
          [globalCaller.status, globalCaller.code],
          globalCaller.detail,
        ).toEqual([403, OUT_OF_SCOPE]);
        expect(adapter.starts).toEqual([]);
        // The in-scope control is the global-space connection below. A
        // Project's own agent with no workspace starts in its Project's
        // workspace instead (owner decision 2026-10-13), never the
        // connection's directory.
      },
    );

    test('a composition that cannot read the connection’s directory refuses the dispatch', async () => {
      support.withoutConnectionReader = true;
      const { base, adapter } = await setup();
      layout();
      const request = DISPATCH['POST /delegations']();
      const response = await post(
        base,
        request.path,
        as('delegated-custody', 'op-caller-global'),
        request.body,
      );
      expect([response.status, response.code], response.detail).toEqual([
        403,
        ROLE,
      ]);
      expect(adapter.starts).toEqual([]);
      // The operator's own request is not decided, so it still starts.
      const ui = await post(base, request.path, operatorUi, request.body);
      expect([ui.status, ui.code], ui.detail).toEqual([200, undefined]);
      expect(adapter.starts).toHaveLength(1);
    });

    // The routes refuse an empty `cwd`, but the start command does not, and
    // the ACP adapter reads `input.cwd || connection cwd`: an empty string
    // runs in the connection's directory, so it must be decided as one.
    test('an empty session cwd is decided on the connection’s directory, as the adapter runs it', async () => {
      const { adapter } = await setup();
      const { root } = layout();
      support.connectionCwd = join(root, 'proj', 'sub');
      const decided: [string | undefined, string][] = [];
      const started = await (
        support.service as OrchestrationService
      ).sessionCommands.execute(
        {
          type: 'start-session',
          input: {
            threadId: 'empty-cwd',
            provider: 'acp',
            cwd: '',
            metadata: { agentSlug: 'writer', connectionId: CONNECTION },
          },
        },
        {
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          dispatchCwdAdmission: {
            recheck(directory, origin) {
              decided.push([directory, origin]);
              if (origin === 'connection' && directory?.startsWith(root))
                throw new DispatchCwdRefusedError(
                  'outside the caller scope',
                  ASSURANCE,
                );
              return undefined;
            },
          },
        },
      );
      expect(decided).toEqual([[join(root, 'proj', 'sub'), 'connection']]);
      expect([started.status, 'code' in started && started.code]).toEqual([
        'rejected',
        ASSURANCE,
      ]);
      expect(adapter.starts).toEqual([]);
    });

    test('a link into a Project is resolved before it is scoped', async () => {
      const { base, adapter } = await setup();
      const { root } = layout();
      symlinkSync(join(root, 'proj'), join(root, 'ws', 'elsewhere'));
      support.connectionCwd = join(root, 'ws', 'elsewhere', 'sub');
      const request = DISPATCH['POST /delegations']();
      const response = await post(
        base,
        request.path,
        as('delegated-custody', 'op-caller-global'),
        request.body,
      );
      expect([response.status, response.code], response.detail).toEqual([
        403,
        OUT_OF_SCOPE,
      ]);
      expect(adapter.starts).toEqual([]);
    });

    test.each(ROUTES)(
      '%s: a connection directory in the global space, or none, starts for a global agent',
      async (route) => {
        const { base, adapter } = await setup();
        const { root } = layout();
        const request = DISPATCH[route]();
        support.connectionCwd = join(root, 'ws', 'other');
        const inGlobal = await post(
          base,
          request.path,
          as('delegated-custody', 'op-caller-global'),
          request.body,
        );
        expect([inGlobal.status, inGlobal.code], inGlobal.detail).toEqual([
          200,
          undefined,
        ]);
        support.connectionCwd = undefined;
        const none = await post(
          base,
          request.path,
          as('delegated-custody', 'op-caller-global'),
          DISPATCH[route]().body,
        );
        expect([none.status, none.code], none.detail).toEqual([200, undefined]);
        expect(adapter.starts.map((start) => start.cwd)).toEqual([
          join(root, 'ws', 'other'),
          undefined,
        ]);
      },
    );
  });
});
