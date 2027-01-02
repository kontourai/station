/**
 * #2377 slice C2a: dispatch scope at the dispatch ROUTES, in the PRODUCTION
 * composition — `configureRuntimeRoutes` with the real credential pipeline,
 * the real guard, the real caller and target derivation
 * (`createStationControlDispatchScope` over the production record
 * resolver), and real token mints. Only the services behind the routes are
 * stubs: the dispatch executors record that they were reached.
 *
 * Sessions are named for their records:
 * - owner: `op-*` the operator, `person-*` another person, `acct-*` an
 *   account member (`ACCOUNT`), anything else none;
 * - Project: `*-a` project-a, `*-b` project-b, `*-acct` project-acct,
 *   `*-global` no Project (the global space), `*-slug` a pre-stamp slug
 *   only (unreadable); anything else project-a;
 * - `new-*` has no session yet; `support.hostThreads` run unconfined.
 */
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { STATION_DEFAULT_ORCHESTRATION_TOOLS } from '@kontourai/station-contracts/agent';
import {
  PROVIDER_MODEL_OPTION_SUPPORT,
  STATION_SESSION_TOOLS_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { z } from 'zod/v3';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { keyedTurnRequest } from '../../../__test-utils__/turn-admission-fixture.js';
import { POSTURE_OPTION_KEYS } from '../../../routes/orchestration/dispatch-scope.js';
import {
  continueDelegatedTaskBodySchema,
  continueForegroundMessageSchema,
  conversationHandoffSchema,
  delegateTaskSchema,
  foregroundMessageObjectSchema,
} from '../../../routes/orchestration/orchestration.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { FileDelegationAttemptClaimStore } from '../../../services/orchestration/delegation-attempt-claim-store.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { SESSION_LOCAL_PROJECT_ID_METADATA_KEY } from '../../../services/orchestration/session-project-identity.js';
import { STATION_CONTROL_CALLER_TOKEN_HEADER } from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { shutdownRuntimeServices } from '../../bootstrap/runtime-shutdown.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpHeaderAuth,
  mintStationControlMcpToken,
} from '../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

const ACCOUNT = 'human:deployment:issuer:member';

const support = vi.hoisted(() => ({
  notificationService: undefined as unknown,
  /** Every dispatch executor the real routes reached. */
  dispatched: [] as string[],
  hostThreads: new Set<string>(),
  /** #6067: sessions whose start recorded Station's default tools. */
  defaultSet: new Set<string>(),
  slugOnly: new Map<string, string>(),
  /** The account member's actions in project-acct. */
  accountActions: ['view', 'discuss', 'edit', 'execute'] as string[],
  /** Projects with a working directory, for a folder's scope. */
  projectDirs: [] as { id: string; slug: string; workingDirectory?: string }[],
  /** The working directory each session recorded. */
  cwds: new Map<string, string>(),
  /** Each conversation's lineage, oldest first (reserved sessions too). */
  lineage: new Map<string, string[]>(),
  /** The `cwd` each reached executor was handed (new sessions). */
  dispatchedCwds: [] as (string | undefined)[],
  /** The execution target each reached executor was handed. */
  dispatchedTargets: [] as unknown[],
  /** Whom each reached executor's start acts for (`ownerAttribution`). */
  dispatchedAttributions: [] as unknown[],
  /** #6067: every question Station put to the person, and its answer. */
  asks: [] as {
    threadId: string;
    title: string;
    key: string;
    tool: string;
    description?: string;
  }[],
  /** Runs while the person is being asked: what changes during the wait. */
  duringAsk: undefined as (() => void) | undefined,
  confirmOutcome: 'waiting' as
    | 'approved'
    | 'declined'
    | 'waiting'
    | 'unavailable',
  /** Agents the config loader knows: name, owning Project, own tool rules. */
  agents: new Map<
    string,
    { name: string; project?: string; tools?: Record<string, unknown> }
  >(),
  /** A Project's `agents` list (absent: every global Agent). */
  projectAgents: new Map<string, string[]>(),
  /** The Agent each calling session runs. */
  callerAgents: new Map<string, string>(),
  /** What `list_delegation_targets` discovery returns, when set. */
  optionTargets: undefined as { id: string }[] | undefined,
  /** Conversations designated as a coordinator (the preview is on with any). */
  coordinators: new Set<string>(),
  /** Slugs the config loader cannot read (it throws for them). */
  unreadableAgents: new Set<string>(),
  /** Project slugs storage cannot read (it throws for them). */
  unreadableProjects: new Set<string>(),
}));

vi.mock('../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: stub,
      notificationService: support.notificationService,
      attentionProjection: stub,
      webPushService: stub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => stub,
  };
});

// The dispatch executors the routes hand off to: reaching one is the proof
// the route's scope check let the request through.
vi.mock('../../../tools/station-control-delegation.js', async (original) => {
  const actual =
    await original<
      typeof import('../../../tools/station-control-delegation.js')
    >();
  const record =
    (name: string, answer: (input: Record<string, unknown>) => unknown) =>
    async (input: Record<string, unknown>) => {
      support.dispatched.push(
        `${name} ${String(input.conversationId ?? input.taskId ?? 'new')}`,
      );
      const target = input.target as
        | { workspace?: { cwd?: string } }
        | undefined;
      support.dispatchedCwds.push(target?.workspace?.cwd);
      support.dispatchedTargets.push(input.target);
      support.dispatchedAttributions.push(input.ownerAttribution);
      return answer(input);
    };
  const handle = (input: Record<string, unknown>) => ({
    conversationId: input.conversationId ?? 'c',
    sessionId: input.conversationId ?? 's',
    resolution: {},
    providerTurnId: 't',
    target: { kind: 'agent', id: 'writer' },
  });
  return {
    ...actual,
    executeExecutionTargetMessage: record('chat', handle),
    handoffExecutionTargetMessage: record('handoff', handle),
    continueExecutionTargetMessage: record('continue', handle),
    delegateTask: record('delegate', () => ({ taskId: 'task:x' })),
    discoverDelegationOptions: async (
      ...args: Parameters<typeof actual.discoverDelegationOptions>
    ) =>
      support.optionTargets
        ? {
            environment: {
              id: 'current',
              name: 'This Station',
              kind: 'current',
            },
            targets: support.optionTargets,
          }
        : actual.discoverDelegationOptions(...args),
    continueDelegatedTask: record('task-continue', () => ({})),
    respondToDelegatedTaskRequest: record('respond', () => ({})),
    interruptDelegatedTask: record('task-interrupt', () => ({
      interruptRequested: true,
    })),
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

function ownerOf(threadId: string): string | undefined {
  if (threadId.startsWith('op-')) return LOCAL_OPERATOR_PRINCIPAL_ID;
  if (threadId.startsWith('person-')) return 'human:local:someone-else';
  if (threadId.startsWith('acct-')) return ACCOUNT;
  return undefined;
}

function projectOf(threadId: string): string | undefined {
  if (threadId.endsWith('-global')) return undefined;
  if (threadId.endsWith('-n')) return 'project-n';
  if (threadId.endsWith('-b')) return 'project-b';
  if (threadId.endsWith('-acct')) return 'project-acct';
  return 'project-a';
}

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-dispatch-scope';
const makeTempDir = trackTempDirs();

describe('configureRuntimeRoutes: station-control dispatch stays in scope (slice C2a)', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    __resetStationControlMcpTokensForTests();
    support.dispatched.length = 0;
    support.hostThreads.clear();
    support.defaultSet.clear();
    support.slugOnly.clear();
    support.accountActions = ['view', 'discuss', 'edit', 'execute'];
    support.projectDirs = [];
    support.cwds.clear();
    support.lineage.clear();
    support.dispatchedCwds.length = 0;
    support.dispatchedTargets.length = 0;
    support.dispatchedAttributions.length = 0;
    support.asks.length = 0;
    support.duringAsk = undefined;
    support.confirmOutcome = 'waiting';
    support.agents.clear();
    support.projectAgents.clear();
    support.callerAgents.clear();
    support.optionTargets = undefined;
    support.coordinators.clear();
    support.unreadableAgents.clear();
    support.unreadableProjects.clear();
    for (const close of closers.splice(0)) await close();
  });

  async function setup() {
    const homeDir = makeTempDir('station-control-authority-');
    const inboxEventStore = new EventStore(join(homeDir, 'inbox.sqlite'));
    closers.push(async () => {
      inboxEventStore.close();
    });
    const service = new NotificationService(new EventBus(), homeDir, 999_999);
    closers.push(() => service.shutdown());
    support.notificationService = service;
    __resetStationServerSelfAttestationForTests();
    const app = new Hono();
    const logger = createLogger({
      name: 'dispatch-scope-test',
      level: 'error',
    });
    const context = deepStub({
      delegationAttemptClaims: new FileDelegationAttemptClaimStore(homeDir),
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port: 4321,
      appConfig: {},
      featurePreviews: new FeaturePreviewRegistry(homeDir, logger),
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: () => ({}),
        // As `ConfigLoader.loadAgent` does: an unknown Agent throws.
        loadAgent: async (slug: string) => {
          const agent = support.agents.get(slug);
          if (!agent || support.unreadableAgents.has(slug))
            throw new Error(`Agent '${slug}' not found`);
          return agent;
        },
      },
      // The `coordinator-session` preview, on once a conversation is
      // designated, so a coordinator's own credential is honoured.
      coordinatorSessionPreview: {
        select: <T>(branch: { enabled: () => T; disabled: () => T }) =>
          support.coordinators.size > 0 ? branch.enabled() : branch.disabled(),
      },
      eventBus: new EventBus(),
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentService: {
        // `writer` as the store lists it: Project-owned, no audience, so it
        // is operator-only (#3276).
        listAgents: () => [
          {
            slug: 'writer',
            name: 'Writer',
            project: 'account-slug',
            updatedAt: '2026-09-01T00:00:00.000Z',
          },
        ],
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
      orchestrationEventStore: deepStub({
        threadInboxStore: () => inboxEventStore.threadInboxStore(),
        peerDelegationAttemptStore: () =>
          inboxEventStore.peerDelegationAttemptStore(),
        sessionTurnBoundaryAuthority: () => ({
          reconcile: () => ({ kind: 'available', interrupted: [] }),
        }),
        conversationForSession: (threadId: string) => {
          for (const [conversationId, threads] of support.lineage)
            if (threads.includes(threadId)) return { conversationId };
          return undefined;
        },
        conversationSessions: (conversationId: string) =>
          (support.lineage.get(conversationId) ?? []).map((sessionId) => ({
            sessionId,
          })),
        readSessionByThread: (threadId: string) => {
          const cwd = support.cwds.get(threadId);
          return cwd ? { threadId, cwd } : undefined;
        },
        coordinatorStore: () => ({
          designationForConversation: (conversationId: string) =>
            support.coordinators.has(conversationId)
              ? { actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID } }
              : undefined,
        }),
      }),
      orchestrationService: deepStub({
        shutdown: async () => {},
        readPendingConversationSubmission: () => undefined,
        inspectTurnDelivery: () => ({ outcome: 'not-received' as const }),
        // The production caller derivation reads the session's owner here.
        resolveSessionActingPrincipal: (threadId: string) => {
          const id = ownerOf(threadId);
          return id ? { id, source: 'session-owner' as const } : undefined;
        },
        sessionRecordedOwnerId: (threadId: string) => ownerOf(threadId),
        hasSessionStartRecord: (threadId: string) =>
          !threadId.startsWith('new-'),
        ownerWritesInSomebodyElses: () => false,
        currentConversationSessionId: (conversationId: string) =>
          conversationId,
        canUserReadSession: () => true,
        firstStartedMetadataOfThread: (threadId: string) => {
          if (threadId.startsWith('new-')) return undefined;
          // An adopted session: its delegation lineage is named by its
          // engine, with no Agent spec to read.
          const identity = {
            adoptedFromThreadId: 'attached',
            // #6067: the reserved record a person's own chat start wrote.
            ...(support.defaultSet.has(threadId)
              ? {
                  [STATION_SESSION_TOOLS_METADATA_KEY]: {
                    version: 1,
                    tools: 'orchestration',
                  },
                }
              : {}),
          };
          const callerAgent = support.callerAgents.get(threadId);
          if (callerAgent) Object.assign(identity, { agentSlug: callerAgent });
          const slug = support.slugOnly.get(threadId);
          if (slug) return { ...identity, projectSlug: slug };
          const project = projectOf(threadId);
          return project
            ? { ...identity, [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]: project }
            : identity;
        },
        firstStartedEngineOfThread: () => 'claude',
        sessionRunsHost: (threadId: string) =>
          support.hostThreads.has(threadId),
        // An input reply's own check, after the scope: never open here.
        inspectInputReplyContext: () => ({ state: 'changed' }),
        // #6067: the question Station puts to the person. The real one is
        // driven in `default-tools-target-approval.test.ts`; here the answer
        // is the fixture's, and every question asked is recorded.
        requestDefaultToolsTargetApproval: async (
          threadId: string,
          ask: {
            title: string;
            key: string;
            toolName: string;
            description?: string;
          },
        ) => {
          support.asks.push({
            threadId,
            title: ask.title,
            key: ask.key,
            tool: ask.toolName,
            ...(ask.description ? { description: ask.description } : {}),
          });
          const hook = support.duringAsk;
          support.duringAsk = undefined;
          hook?.();
          return support.confirmOutcome;
        },
      }),
      storageAdapter: deepStub({
        getProject: (slug: string) => {
          if (support.unreadableProjects.has(slug))
            throw new Error('project unreadable');
          const agents = support.projectAgents.get(slug);
          const named = (id: string, name: string) => ({
            id,
            name,
            ...(agents ? { agents } : {}),
          });
          if (slug === 'project-a-slug') return named('project-a', 'Atlas');
          if (slug === 'project-b-slug') return named('project-b', 'Borealis');
          if (slug === 'account-slug') return named('project-acct', 'Accounts');
          throw new Error('no project');
        },
      }),
      // One account member: `contributor` (execute) in project-acct only.
      projectMembership: deepStub({
        // The shutdown calls what this returns.
        subscribeJoined: () => () => undefined,
        // RD-7: every person is held to Project roles. `person-*` sessions'
        // owner stands where main put a person who is not an account: a
        // member of every Project, with every action but approve.
        admissionsForResolvedPrincipal: (principalId: string) =>
          principalId === 'human:local:someone-else'
            ? ['project-a', 'project-b', 'project-n', 'project-acct'].map(
                (localProjectId) => ({
                  scope: { localProjectId, localProjectSlug: localProjectId },
                  member: {
                    status: 'active',
                    actions: [
                      'view',
                      'discuss',
                      'edit',
                      'execute',
                      'manage-members',
                      'manage-extensions',
                      'manage-layouts',
                      'manage-compute',
                    ],
                  },
                }),
              )
            : principalId === ACCOUNT
              ? [
                  {
                    scope: {
                      localProjectId: 'project-acct',
                      localProjectSlug: 'account-slug',
                    },
                    member: {
                      status: 'active',
                      actions: support.accountActions,
                    },
                  },
                ]
              : [],
      }),
      taskGraphService: routeTaskGraphStub(),
      // No Project names a default Environment: a Project dispatch stays on
      // this Station unless the body names one.
      projectService: {
        listProjects: () => support.projectDirs,
        // As `ProjectService.getProject` does: a slug with no Project throws.
        getProject: (slug: string) => {
          if (
            !['project-a-slug', 'project-b-slug', 'account-slug'].includes(
              slug,
            ) &&
            !support.projectDirs.some((project) => project.slug === slug)
          )
            throw new Error(`Project '${slug}' not found`);
          return { slug };
        },
      },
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
        devicePairing: deepStub({}),
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    const result = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    closers.unshift(async () => {
      await result.projectRoomRuntime.close();
      await shutdownRuntimeServices({
        logger,
        timers: [],
        orchestrationService: context.orchestrationService,
        mcpConfigs: new Map(),
        activeAgents: new Map(),
        acpBridge: { shutdown: async () => {} },
        feedbackService: { stop: () => {} },
        voiceService: { stop: async () => {} },
        configLoader: { dispose: async () => {} },
      });
    });
    await result.kitLifecycleReady;
    // A real loopback listener, so the runtime boundary sees a real peer.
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
    return { service, base };
  }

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

  type Channel = 'bound' | 'delegated-custody' | 'bearer-exposed';
  /** A fresh caller credential per request: a new mint replaces the last. */
  const as = (channel: Channel, sessionId: string) => () =>
    internal({
      [STATION_CONTROL_CALLER_TOKEN_HEADER]:
        channel === 'bound'
          ? mintStationControlMcpToken(sessionId, 'sdk-in-process').token
          : channel === 'bearer-exposed'
            ? mintStationControlMcpToken(sessionId, 'url-token').token
            : mintStationControlMcpHeaderAuth(4321, sessionId).token,
    });

  /**
   * A coordinator's own credential: the designation's purpose
   * (`coordinator-control`), in process, for a designated conversation.
   */
  const asCoordinator = (sessionId: string) => () => {
    support.coordinators.add(sessionId);
    return internal({
      [STATION_CONTROL_CALLER_TOKEN_HEADER]: mintStationControlMcpToken(
        sessionId,
        'sdk-in-process',
        undefined,
        undefined,
        undefined,
        'coordinator-control',
        undefined,
        () => true,
      ).token,
    });
  };

  async function send(
    base: string,
    path: string,
    headers: Record<string, string>,
    body: unknown,
  ): Promise<{ status: number; code?: string }> {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(
        path.includes('/chat') ||
          path.includes('/delegations') ||
          path.includes('/commands')
          ? keyedTurnRequest(body)
          : body,
      ),
    });
    const text = await response.text();
    let parsed: { code?: string; reason?: string; error?: string } = {};
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      parsed = {};
    }
    // A scope refusal names its reason beside the code: `code:reason`.
    const code = parsed.reason
      ? `${parsed.code}:${parsed.reason}`
      : parsed.code;
    return { status: response.status, ...(code ? { code } : {}) };
  }

  /**
   * The outcome a request reached: the typed refusal, or `reached` when the
   * route handed it to its dispatch executor.
   */
  async function outcome(
    base: string,
    path: string,
    headers: Record<string, string>,
    body: unknown,
  ): Promise<string> {
    const before = support.dispatched.length;
    const response = await send(base, path, headers, body);
    if (
      response.status === 403 &&
      response.code?.startsWith('station_control_')
    )
      return response.code;
    return support.dispatched.length > before
      ? 'reached'
      : `not reached (${response.status} ${response.code ?? ''})`;
  }

  // ── the routes, one request shape each ─────────────────────────────────
  type Aim =
    | { kind: 'new'; workspace?: Record<string, unknown>; remote?: boolean }
    | { kind: 'thread'; threadId: string; remote?: boolean };
  const target = (aim: Aim) => ({
    agent: 'writer',
    ...(aim.kind === 'new' && aim.workspace
      ? { workspace: aim.workspace }
      : {}),
    ...(aim.remote ? { environment: { kind: 'saved', id: 'env-peer' } } : {}),
  });
  const ROUTES: Record<
    string,
    (aim: Aim) => { path: string; body: unknown } | undefined
  > = {
    'POST /chat': (aim) => ({
      path: '/api/orchestration/chat',
      body: {
        message: 'go',
        target: target(aim),
        ...(aim.kind === 'thread' ? { conversationId: aim.threadId } : {}),
      },
    }),
    'POST /delegations': (aim) =>
      aim.kind === 'new'
        ? {
            path: '/api/orchestration/delegations',
            body: { prompt: 'go', target: target(aim) },
          }
        : undefined,
    'POST /chat/:conversationId/continue': (aim) =>
      aim.kind === 'thread'
        ? {
            path: `/api/orchestration/chat/${aim.threadId}/continue`,
            body: {
              message: 'go',
              ...(aim.remote
                ? { environment: { kind: 'saved', id: 'env-peer' } }
                : {}),
            },
          }
        : undefined,
    'POST /delegations/:taskId/continue': (aim) =>
      aim.kind === 'thread'
        ? {
            path: `/api/orchestration/delegations/${aim.threadId}/continue`,
            body: {
              message: 'go',
              ...(aim.remote ? { environmentId: 'env-peer' } : {}),
            },
          }
        : undefined,
    // #2377 slice C3: stopping a task's turn is held like a follow-up to it.
    'POST /delegations/:taskId/interrupt': (aim) =>
      aim.kind === 'thread'
        ? {
            path: `/api/orchestration/delegations/${aim.threadId}/interrupt`,
            body: aim.remote ? { environmentId: 'env-peer' } : {},
          }
        : undefined,
  };

  const P = { kind: 'project', projectSlug: 'project-a-slug' };
  const Q = { kind: 'project', projectSlug: 'project-b-slug' };
  const UNREADABLE = { kind: 'project', projectSlug: 'no-such-slug' };
  // A folder that exists and lies in no Project: the global space.
  const FOLDER = { kind: 'directory', cwd: tmpdir() };
  const ASSURANCE = 'station_control_assurance_insufficient';
  const ROLE = 'station_control_role_required';
  const OUT = (reason: string) => `station_control_out_of_scope:${reason}`;

  /**
   * [label, caller session, aim, outcome for a caller that is not bound].
   * A bound caller acting for the operator reaches every row (it keeps the
   * operator's reach), except where the target cannot be read at all.
   */
  const MATRIX: ReadonlyArray<[string, string, Aim, string]> = [
    [
      'Project → same Project (new)',
      'op-caller-a',
      { kind: 'new', workspace: P },
      'reached',
    ],
    [
      'Project → other Project (new)',
      'op-caller-a',
      { kind: 'new', workspace: Q },
      OUT('other-project'),
    ],
    [
      'Project → global folder (new)',
      'op-caller-a',
      { kind: 'new', workspace: FOLDER },
      OUT('global-space'),
    ],
    [
      // The caller's Project has no working directory here, so a new
      // session with no workspace gets no default and runs in the default
      // session directory: the global space.
      'Project without a folder → no workspace (new)',
      'op-caller-a',
      { kind: 'new' },
      OUT('global-space'),
    ],
    [
      'global → global folder (new)',
      'op-caller-global',
      { kind: 'new', workspace: FOLDER },
      'reached',
    ],
    [
      'global → Project (new)',
      'op-caller-global',
      { kind: 'new', workspace: P },
      OUT('project-from-global'),
    ],
    [
      'Project → unreadable Project (new)',
      'op-caller-a',
      { kind: 'new', workspace: UNREADABLE },
      OUT('target-unavailable'),
    ],
    [
      'Project → remote (new)',
      'op-caller-a',
      { kind: 'new', workspace: P, remote: true },
      OUT('remote'),
    ],
    [
      'Project → same-Project thread',
      'op-caller-a',
      { kind: 'thread', threadId: 'op-thread-a' },
      'reached',
    ],
    [
      'Project → other-Project thread',
      'op-caller-a',
      { kind: 'thread', threadId: 'op-thread-b' },
      OUT('other-project'),
    ],
    [
      'Project → global thread',
      'op-caller-a',
      { kind: 'thread', threadId: 'op-thread-global' },
      OUT('global-space'),
    ],
    [
      'global → global thread',
      'op-caller-global',
      { kind: 'thread', threadId: 'op-thread-global' },
      'reached',
    ],
    [
      'global → Project thread',
      'op-caller-global',
      { kind: 'thread', threadId: 'op-thread-a' },
      OUT('project-from-global'),
    ],
    [
      'Project → host thread',
      'op-caller-a',
      { kind: 'thread', threadId: 'op-host-a' },
      OUT('host'),
    ],
    [
      'Project → remote thread',
      'op-caller-a',
      { kind: 'thread', threadId: 'op-thread-a', remote: true },
      OUT('remote'),
    ],
    [
      'Project → unreadable-Project thread',
      'op-caller-a',
      { kind: 'thread', threadId: 'op-thread-slug' },
      OUT('target-unavailable'),
    ],
    [
      'unreadable caller → Project thread',
      'op-caller-slug',
      { kind: 'thread', threadId: 'op-thread-a' },
      OUT('unreadable-caller'),
    ],
    [
      'another owner’s thread',
      'op-caller-a',
      { kind: 'thread', threadId: 'person-thread-a' },
      ASSURANCE,
    ],
  ];

  test.each(Object.keys(ROUTES))(
    '%s: the caller class × scope matrix',
    async (route) => {
      const { base } = await setup();
      support.hostThreads.add('op-host-a');
      support.slugOnly.set('op-thread-slug', 'project-a-slug');
      support.slugOnly.set('op-caller-slug', 'project-a-slug');
      const rows: string[][] = [];
      for (const [label, caller, aim, nonBound] of MATRIX) {
        const request = ROUTES[route]!(aim);
        if (!request) continue;
        for (const channel of [
          'delegated-custody',
          'bearer-exposed',
        ] as const) {
          rows.push([
            label,
            channel,
            await outcome(
              base,
              request.path,
              as(channel, caller)(),
              request.body,
            ),
            nonBound,
          ]);
        }
        rows.push([
          label,
          'bound (operator)',
          await outcome(
            base,
            request.path,
            as('bound', caller)(),
            request.body,
          ),
          // The bound operator passes the rule; `/chat` then reads the named
          // Project's default Environment, and a Project that does not exist
          // fails there, as it does for the operator's own request.
          route === 'POST /chat' &&
          aim.kind === 'new' &&
          aim.workspace === UNREADABLE
            ? 'not reached (400 )'
            : 'reached',
        ]);
      }
      for (const [label, channel, actual, expected] of rows)
        expect([label, channel, actual]).toEqual([label, channel, expected]);
    },
  );

  // #6067: the four dispatch tools of the default orchestration set
  // (`delegate_task`, `get_task`, `list_delegated_tasks`,
  // `list_delegation_targets`), as the routes they call see a header
  // credential that is held to that set. The tool list bounds which tools
  // the engine has; these routes bound where each may act.
  test('a header credential held to the default orchestration set is scoped on each dispatch route its tools call', async () => {
    const { base } = await setup();
    const held = (sessionId: string) =>
      internal({
        [STATION_CONTROL_CALLER_TOKEN_HEADER]: mintStationControlMcpHeaderAuth(
          4321,
          sessionId,
          undefined,
          'station-control',
          false,
          undefined,
          [...STATION_DEFAULT_ORCHESTRATION_TOOLS],
        ).token,
      });
    const verdict = async (
      method: 'GET' | 'POST',
      path: string,
      headers: Record<string, string>,
      body?: unknown,
    ) => {
      const response = await fetch(`${base}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        code?: string;
        reason?: string;
      };
      return response.status === 403 &&
        payload.code?.startsWith('station_control_')
        ? payload.reason
          ? `${payload.code}:${payload.reason}`
          : payload.code
        : 'passed';
    };

    // delegate_task: POST /delegations.
    const delegate = (aim: Aim) => ROUTES['POST /delegations']!(aim)!;
    const delegations: Array<[string, Aim, string]> = [
      ['its own Project', { kind: 'new', workspace: P }, 'reached'],
      ['another Project', { kind: 'new', workspace: Q }, OUT('other-project')],
      [
        'the global space',
        { kind: 'new', workspace: FOLDER },
        OUT('global-space'),
      ],
      [
        'another Station',
        { kind: 'new', workspace: P, remote: true },
        OUT('remote'),
      ],
    ];
    for (const [label, aim, expected] of delegations) {
      const request = delegate(aim);
      expect([
        `delegate_task → ${label}`,
        await outcome(base, request.path, held('op-caller-a'), request.body),
      ]).toEqual([`delegate_task → ${label}`, expected]);
    }
    // A session with no recorded owner (never given the set) starts nothing.
    const ownerless = delegate({ kind: 'new', workspace: P });
    expect(
      await outcome(base, ownerless.path, held('caller-a'), ownerless.body),
    ).not.toBe('reached');

    // get_task, list_delegated_tasks and list_delegation_targets: this
    // Station's own answer, never another Station's.
    const reads: Array<['GET' | 'POST', string, unknown, string]> = [
      [
        'GET',
        '/api/orchestration/delegations/op-thread-a',
        undefined,
        'get_task',
      ],
      [
        'GET',
        '/api/orchestration/delegations',
        undefined,
        'list_delegated_tasks',
      ],
      [
        'POST',
        '/api/orchestration/delegations/options',
        { projectSlug: 'project-a-slug' },
        'list_delegation_targets',
      ],
    ];
    for (const [method, path, body, tool] of reads) {
      expect([
        `${tool} here`,
        await verdict(method, path, held('op-caller-a'), body),
      ]).toEqual([`${tool} here`, 'passed']);
      expect([
        `${tool} on another Station`,
        method === 'GET'
          ? await verdict(
              method,
              `${path}?environmentId=env-peer`,
              held('op-caller-a'),
            )
          : await verdict(method, path, held('op-caller-a'), {
              ...(body as object),
              environmentId: 'env-peer',
            }),
      ]).toEqual([`${tool} on another Station`, OUT('remote')]);
    }
    // list_delegation_targets names a Project: only the caller's own.
    expect(
      await verdict(
        'POST',
        '/api/orchestration/delegations/options',
        held('op-caller-a'),
        { projectSlug: 'project-b-slug' },
      ),
    ).toBe(OUT('other-project'));
  });

  // #6067 review, as revised by the maintainer: ACCESS decides where a chat
  // that holds the default tools may act, so a bound operator's chat keeps
  // the operator's reach. CONFIRMATION decides what happens without the
  // person: outside its own Project and folder, Station asks them on the
  // chat first. The question itself (who may answer it, what one approval
  // covers) is driven against a real service in
  // `default-tools-target-approval.test.ts`; here its answer is the
  // fixture's, so each outcome is the route's own.
  describe('a chat that holds the default tools (its start recorded them)', () => {
    const WAITING = OUT('default-tools-needs-approval');
    const delegate = (aim: Aim) => ROUTES['POST /delegations']!(aim)!;
    const rows: Array<[string, Aim, string]> = [
      ['another Project', { kind: 'new', workspace: Q }, 'in Borealis?'],
      ['a plain folder', { kind: 'new', workspace: FOLDER }, 'in the folder '],
      [
        'a saved Environment',
        { kind: 'new', workspace: P, remote: true },
        'on another Station?',
      ],
    ];
    const boundOperator = () => as('bound', 'op-caller-a')();
    // The Agents these chats name exist: a chat's default tools are refused
    // an Agent Station cannot read (the availability tests below).
    beforeEach(() => {
      support.agents.set('writer', { name: 'Writer' });
      support.agents.set('other', { name: 'Other' });
    });

    test('Claude (bound, the operator): its own Project starts unasked; an outside target raises a question that names the Agent and the target, and nothing starts while it waits', async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-a');
      support.agents.set('writer', { name: 'Writer' });
      const own = delegate({ kind: 'new', workspace: P });
      expect(await outcome(base, own.path, boundOperator(), own.body)).toBe(
        'reached',
      );
      expect(support.asks).toEqual([]);
      for (const [label, aim, where] of rows) {
        const request = delegate(aim);
        support.asks.length = 0;
        expect([
          label,
          await outcome(base, request.path, boundOperator(), request.body),
        ]).toEqual([label, WAITING]);
        // One question, on the calling chat, in the person's nouns.
        expect(support.asks.map((ask) => [ask.threadId, ask.tool])).toEqual([
          ['op-caller-a', 'delegate_task'],
        ]);
        const title = support.asks[0]!.title;
        expect(title.startsWith('Start work with Writer ')).toBe(true);
        expect(title).toContain(where);
        expect(title.length).toBeLessThanOrEqual(100);
      }
      // Only the task in its own Project started, and it acts for no one,
      // though the caller is bound and its owner is the operator.
      expect(support.dispatched).toEqual(['delegate new']);
      expect(support.dispatchedAttributions).toEqual(['unattributed-agent']);
    });

    test('approved: the same call starts the task, which still acts for no one; declined: refused with a reason, nothing starts', async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-a');
      for (const [label, aim] of rows) {
        const request = delegate(aim);
        support.confirmOutcome = 'declined';
        expect([
          label,
          await outcome(base, request.path, boundOperator(), request.body),
        ]).toEqual([label, OUT('default-tools-declined')]);
        expect(support.dispatched).toEqual([]);
        support.confirmOutcome = 'approved';
        expect([
          label,
          await outcome(base, request.path, boundOperator(), request.body),
        ]).toEqual([label, 'reached']);
        expect(support.dispatchedAttributions).toEqual(['unattributed-agent']);
        support.dispatched.length = 0;
        support.dispatchedAttributions.length = 0;
      }
    });

    test('each Agent and each target is its own approval: the key differs by Agent, by target and by tool', async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-a');
      const to = (agent: string, workspace: Record<string, unknown>) => ({
        prompt: 'go',
        target: { agent, workspace },
      });
      for (const body of [to('writer', Q), to('writer', Q), to('other', Q)])
        await outcome(
          base,
          '/api/orchestration/delegations',
          boundOperator(),
          body,
        );
      await outcome(
        base,
        '/api/orchestration/delegations',
        boundOperator(),
        to('writer', FOLDER),
      );
      const [first, again, otherAgent, otherTarget] = support.asks.map(
        (ask) => ask.key,
      );
      expect(again).toBe(first);
      expect(otherAgent).not.toBe(first);
      expect(otherTarget).not.toBe(first);
    });

    test('a target the owner may not use is refused outright and nothing is asked', async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-a');
      support.defaultSet.add('acct-caller-acct');
      support.confirmOutcome = 'approved';
      // A Project Station cannot read, for the operator.
      const missing = delegate({ kind: 'new', workspace: UNREADABLE });
      expect(
        await outcome(base, missing.path, boundOperator(), missing.body),
      ).toBe(OUT('target-unavailable'));
      // A Project the chat's owner holds no action in, for an account member
      // whose chat is bound. The Agent audience gate answers first here (the
      // member is admitted to no Agent of that Project), so this row proves
      // only that nothing is asked and nothing starts.
      const elsewhere = delegate({ kind: 'new', workspace: P });
      const refused = await outcome(
        base,
        elsewhere.path,
        as('bound', 'acct-caller-acct')(),
        elsewhere.body,
      );
      expect(refused).toBe('not reached (404 )');
      expect(support.asks).toEqual([]);
      expect(support.dispatched).toEqual([]);
    });

    test('the approval mode does not answer the question: a chat that runs unconfined (full access) is still asked', async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-a');
      support.hostThreads.add('op-caller-a');
      const request = delegate({ kind: 'new', workspace: Q });
      expect(
        await outcome(base, request.path, boundOperator(), request.body),
      ).toBe(WAITING);
      expect(support.asks).toHaveLength(1);
      expect(support.dispatched).toEqual([]);
    });

    test('Station could not put the question on the chat: refused, and nothing starts', async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-a');
      support.confirmOutcome = 'unavailable';
      const request = delegate({ kind: 'new', workspace: Q });
      expect(
        await outcome(base, request.path, boundOperator(), request.body),
      ).toBe(OUT('default-tools-approval-unavailable'));
      expect(support.dispatched).toEqual([]);
    });

    test('the same bound operator session without the record reaches all three unasked (the control: only the record changes the answer)', async () => {
      const { base } = await setup();
      for (const [label, aim] of rows) {
        const request = delegate(aim);
        expect([
          label,
          await outcome(base, request.path, boundOperator(), request.body),
        ]).toEqual([label, 'reached']);
      }
      expect(support.asks).toEqual([]);
      // And its tasks act for the operator, as a bound caller's do.
      expect(support.dispatchedAttributions).toEqual([
        'verified-bound',
        'verified-bound',
        'verified-bound',
      ]);
    });

    test('a header credential (Codex, ACP, OpenCode) stays in its own Project: the same three are refused with a reason that says so, approved or not, and nothing is asked', async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-a');
      support.confirmOutcome = 'approved';
      const outcomes: Record<string, string> = {};
      for (const [label, aim] of rows) {
        const request = delegate(aim);
        outcomes[label] = await outcome(
          base,
          request.path,
          as('delegated-custody', 'op-caller-a')(),
          request.body,
        );
      }
      const OWN = OUT('default-tools-own-project');
      expect(outcomes).toEqual({
        'another Project': OWN,
        'a plain folder': OWN,
        'a saved Environment': OWN,
      });
      expect(support.asks).toEqual([]);
      expect(support.dispatched).toEqual([]);
    });

    test('a chat with no Project starts work unasked only in the folder it runs in', async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-global');
      const own = realpathSync(makeTempDir('default-tools-own-'));
      const other = realpathSync(makeTempDir('default-tools-other-'));
      support.cwds.set('op-caller-global', own);
      const elsewhere = delegate({
        kind: 'new',
        workspace: { kind: 'directory', cwd: other },
      });
      const here = delegate({
        kind: 'new',
        workspace: { kind: 'directory', cwd: own },
      });
      // Bound: another folder is the person's to approve.
      expect(
        await outcome(
          base,
          elsewhere.path,
          as('bound', 'op-caller-global')(),
          elsewhere.body,
        ),
      ).toBe(WAITING);
      expect(support.asks).toHaveLength(1);
      // A header credential: its own folder only, and nothing more is asked.
      expect(
        await outcome(
          base,
          elsewhere.path,
          as('delegated-custody', 'op-caller-global')(),
          elsewhere.body,
        ),
      ).toBe(OUT('default-tools-own-project'));
      expect(support.asks).toHaveLength(1);
      for (const channel of ['bound', 'delegated-custody'] as const)
        expect([
          channel,
          await outcome(
            base,
            here.path,
            as(channel, 'op-caller-global')(),
            here.body,
          ),
        ]).toEqual([channel, 'reached']);
      expect(support.asks).toHaveLength(1);
      // No workspace named: the task starts in the chat's own folder, not in
      // the default session directory.
      support.dispatchedCwds.length = 0;
      const unnamed = delegate({ kind: 'new' });
      expect(
        await outcome(
          base,
          unnamed.path,
          as('bound', 'op-caller-global')(),
          unnamed.body,
        ),
      ).toBe('reached');
      expect(support.dispatchedCwds).toEqual([own]);
      // A chat whose folder Station did not record has no folder of its own.
      support.cwds.delete('op-caller-global');
      expect(
        await outcome(
          base,
          unnamed.path,
          as('bound', 'op-caller-global')(),
          unnamed.body,
        ),
      ).toBe(OUT('default-tools-no-folder'));
    });

    // Review finding 3: inside its own Project a chat's default tools follow
    // an ordinary setting, the Agent's own approval for the Station tools
    // server. Absent, nothing is asked; set to ask, the person is asked there
    // too, on every engine.
    test("inside its own Project the chat's Agent decides: no setting starts unasked; set to ask, the person is asked first on either channel", async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-a');
      support.callerAgents.set('op-caller-a', 'claude-code');
      support.agents.set('claude-code', { name: 'Claude Code' });
      const own = delegate({ kind: 'new', workspace: P });
      for (const channel of ['bound', 'delegated-custody'] as const)
        expect(
          await outcome(base, own.path, as(channel, 'op-caller-a')(), own.body),
        ).toBe('reached');
      expect(support.asks).toEqual([]);
      support.agents.set('claude-code', {
        name: 'Claude Code',
        tools: { askBeforeUse: ['mcp/station-orchestration/delegate_task'] },
      });
      support.agents.set('writer', { name: 'Writer' });
      for (const channel of ['bound', 'delegated-custody'] as const)
        expect([
          channel,
          await outcome(base, own.path, as(channel, 'op-caller-a')(), own.body),
        ]).toEqual([channel, WAITING]);
      expect(support.asks.map((ask) => ask.title)).toEqual([
        'Start work with Writer in Atlas?',
        'Start work with Writer in Atlas?',
      ]);
      support.confirmOutcome = 'approved';
      expect(await outcome(base, own.path, boundOperator(), own.body)).toBe(
        'reached',
      );
    });

    // Second review, finding 2: one approval is for one call. The key names
    // the exact text the Agent is handed, so a later call with another
    // prompt is another question; and the card says what is being asked.
    test('the prompt is part of what one approval covers, and its start is shown beside the question', async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-a');
      const to = (prompt: string) => ({
        prompt,
        target: { agent: 'writer', workspace: Q },
      });
      for (const prompt of [
        'Summarise the release notes.',
        'Summarise the release notes.',
        'Delete the release branch.',
      ])
        await outcome(
          base,
          '/api/orchestration/delegations',
          boundOperator(),
          to(prompt),
        );
      const [first, again, other] = support.asks;
      expect(again!.key).toBe(first!.key);
      expect(other!.key).not.toBe(first!.key);
      expect(first!.description).toBe('Summarise the release notes.');
      expect(other!.description).toBe('Delete the release branch.');
      // A long prompt is quoted from its start, on one line.
      await outcome(
        base,
        '/api/orchestration/delegations',
        boundOperator(),
        to(`First line.\n${'x'.repeat(400)}`),
      );
      const long = support.asks.at(-1)!.description!;
      expect(long.startsWith('First line. xxx')).toBe(true);
      expect(long.length).toBe(280);
      expect(long.endsWith('…')).toBe(true);
    });

    test('a folder is named by its full path, cut in the middle only when the question would pass 100 characters', async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-a');
      const short = realpathSync(makeTempDir('dt-'));
      const deep = join(short, 'a'.repeat(40), 'b'.repeat(40), 'the-folder');
      mkdirSync(deep, { recursive: true });
      for (const cwd of [short, deep])
        await outcome(base, '/api/orchestration/delegations', boundOperator(), {
          prompt: 'go',
          target: { agent: 'writer', workspace: { kind: 'directory', cwd } },
        });
      const [whole, cut] = support.asks.map((ask) => ask.title);
      if (`Start work with Writer in the folder ${short}?`.length <= 100)
        expect(whole).toBe(`Start work with Writer in the folder ${short}?`);
      expect(cut!.length).toBeLessThanOrEqual(100);
      expect(cut).toContain('…');
      // Both ends of the path survive: where it is, and the folder itself.
      expect(
        cut!.startsWith(
          `Start work with Writer in the folder ${deep.slice(0, 3)}`,
        ),
      ).toBe(true);
      expect(cut!.endsWith('the-folder?')).toBe(true);
    });

    // Second review, finding 4: nothing was decided again after the wait.
    describe('what was decided is decided again after the person answered', () => {
      const outside = () => delegate({ kind: 'new', workspace: Q });
      const CHANGED = OUT('default-tools-changed');

      test.each([
        [
          'the owner lost access to the target Project',
          () => support.unreadableProjects.add('project-b-slug'),
          OUT('target-unavailable'),
        ],
        [
          'the target Project’s Agent list now leaves the Agent out',
          () => support.projectAgents.set('project-b-slug', ['someone-else']),
          OUT('agent-unavailable'),
        ],
        [
          'another Project now owns the Agent',
          () =>
            support.agents.set('writer', {
              name: 'Writer',
              project: 'project-a-slug',
            }),
          OUT('agent-unavailable'),
        ],
        [
          'Station can no longer read the Agent',
          () => support.unreadableAgents.add('writer'),
          OUT('agent-unavailable'),
        ],
      ] as Array<[string, () => void, string]>)(
        'approved while %s: refused, nothing starts',
        async (_label, change, expected) => {
          const { base } = await setup();
          support.defaultSet.add('op-caller-a');
          support.confirmOutcome = 'approved';
          // The control: with nothing changed the approved call starts.
          const request = outside();
          expect(
            await outcome(base, request.path, boundOperator(), request.body),
          ).toBe('reached');
          support.dispatched.length = 0;
          support.duringAsk = change;
          expect(
            await outcome(base, request.path, boundOperator(), request.body),
          ).toBe(expected);
          expect(support.dispatched).toEqual([]);
        },
      );

      test('approved for one question while the call became another: refused as changed', async () => {
        const { base } = await setup();
        support.defaultSet.add('op-caller-a');
        support.callerAgents.set('op-caller-a', 'claude-code');
        support.agents.set('claude-code', {
          name: 'Claude Code',
          tools: { askBeforeUse: ['mcp/station-orchestration/delegate_task'] },
        });
        support.confirmOutcome = 'approved';
        // Asked only because the chat's Agent asks first. While the person
        // answers, the Agent stops asking: the call is no longer the one
        // the answer was for.
        const own = delegate({ kind: 'new', workspace: P });
        support.duringAsk = () =>
          support.agents.set('claude-code', { name: 'Claude Code' });
        expect(await outcome(base, own.path, boundOperator(), own.body)).toBe(
          CHANGED,
        );
        expect(support.dispatched).toEqual([]);
      });
    });

    // Second review, finding 3: a chat's default tools read nothing on
    // another Station. A bound operator's own reach is not theirs.
    describe('reads on a saved Environment', () => {
      const reads = async (base: string, headers: Record<string, string>) => {
        const verdict = async (
          method: 'GET' | 'POST',
          path: string,
          body?: unknown,
        ) => {
          const response = await fetch(`${base}${path}`, {
            method,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          const payload = (await response.json().catch(() => ({}))) as {
            code?: string;
            reason?: string;
          };
          return response.status === 403 &&
            payload.code?.startsWith('station_control_')
            ? `${payload.code}:${payload.reason}`
            : 'passed';
        };
        return {
          list_delegation_targets: await verdict(
            'POST',
            '/api/orchestration/delegations/options',
            { environmentId: 'env-peer' },
          ),
          list_delegated_tasks: await verdict(
            'GET',
            '/api/orchestration/delegations?environmentId=env-peer',
          ),
          get_task: await verdict(
            'GET',
            '/api/orchestration/delegations/op-thread-a?environmentId=env-peer',
          ),
          'get_task here': await verdict(
            'GET',
            '/api/orchestration/delegations/op-thread-a',
          ),
          'list_delegated_tasks here': await verdict(
            'GET',
            '/api/orchestration/delegations',
          ),
        };
      };
      const OWN = OUT('default-tools-own-project');

      test.each(['bound', 'delegated-custody'] as const)(
        '%s: the options, the task list and a task read are refused there, and still answer here',
        async (channel) => {
          const { base } = await setup();
          support.defaultSet.add('op-caller-a');
          expect(await reads(base, as(channel, 'op-caller-a')())).toEqual({
            list_delegation_targets: OWN,
            list_delegated_tasks: OWN,
            get_task: OWN,
            'get_task here': 'passed',
            'list_delegated_tasks here': 'passed',
          });
          expect(support.asks).toEqual([]);
        },
      );

      test('the same bound operator session without the record still reads there (the control)', async () => {
        const { base } = await setup();
        expect(await reads(base, as('bound', 'op-caller-a')())).toEqual({
          list_delegation_targets: 'passed',
          list_delegated_tasks: 'passed',
          get_task: 'passed',
          'get_task here': 'passed',
          'list_delegated_tasks here': 'passed',
        });
      });
    });

    // The reserved Station Agent holds the whole Station Control server. It
    // is never implicitly available to a chat's default tools: only where a
    // Project's Agent list names it, and then only after the person
    // approves.
    describe('the reserved Station Agent', () => {
      const toStation = (workspace: Record<string, unknown>) => ({
        path: '/api/orchestration/delegations',
        body: { prompt: 'go', target: { agent: 'station', workspace } },
      });

      test('a Project with no Agent list: refused on either channel, nothing asked; a chat without the record still reaches it', async () => {
        const { base } = await setup();
        const request = toStation(P);
        expect(
          await outcome(base, request.path, boundOperator(), request.body),
        ).toBe('reached');
        support.defaultSet.add('op-caller-a');
        support.confirmOutcome = 'approved';
        for (const channel of ['bound', 'delegated-custody'] as const)
          expect([
            channel,
            await outcome(
              base,
              request.path,
              as(channel, 'op-caller-a')(),
              request.body,
            ),
          ]).toEqual([channel, OUT('default-tools-agent')]);
        // An execution override that would run as the Station Agent is one
        // too.
        const override = {
          path: '/api/orchestration/delegations',
          body: {
            prompt: 'go',
            target: {
              agent: {
                kind: 'agent-execution-override',
                agent: 'writer',
                executionAgent: 'station',
              },
              workspace: P,
            },
          },
        };
        expect(
          await outcome(base, override.path, boundOperator(), override.body),
        ).toBe(OUT('default-tools-agent'));
        expect(support.asks).toEqual([]);
      });

      test("a Project whose Agent list names it: the person is asked, in the chat's own Project too; it runs only after approval, and acts for no one", async () => {
        const { base } = await setup();
        support.defaultSet.add('op-caller-a');
        support.projectAgents.set('project-a-slug', ['station']);
        support.agents.set('station', { name: 'Station Assistant' });
        const request = toStation(P);
        expect(
          await outcome(base, request.path, boundOperator(), request.body),
        ).toBe(WAITING);
        expect(support.asks.map((ask) => ask.title)).toEqual([
          'Start work with Station Assistant in Atlas?',
        ]);
        expect(support.dispatched).toEqual([]);
        support.confirmOutcome = 'approved';
        expect(
          await outcome(base, request.path, boundOperator(), request.body),
        ).toBe('reached');
        // The child never acts for the operator, so every operator-role tool
        // of its Station Control server refuses it
        // (`station-control-default-set-caller.test.ts`).
        expect(support.dispatchedAttributions).toEqual(['unattributed-agent']);
      });

      test('a list that names other Agents only does not admit it', async () => {
        const { base } = await setup();
        support.defaultSet.add('op-caller-a');
        support.projectAgents.set('project-a-slug', ['writer']);
        support.confirmOutcome = 'approved';
        const request = toStation(P);
        expect(
          await outcome(base, request.path, boundOperator(), request.body),
        ).toBe(OUT('default-tools-agent'));
        expect(support.dispatched).toEqual([]);
      });
    });
  });

  // #6067 second review, finding 5. The Agent a chat's default tools name
  // must be available where the task runs (`agentAvailableInProject`), the
  // rule a fork or a move already follows. Only a chat's default tools are
  // held to it: the Station Agent, a coordinator and every other Station
  // Control caller delegate exactly as they did before the default tools
  // existed, whatever a Project's Agent list says.
  describe("the target Agent's availability in the target Project", () => {
    const UNAVAILABLE = OUT('agent-unavailable');
    const to = (agent: string, workspace: Record<string, unknown>) => ({
      path: '/api/orchestration/delegations',
      body: { prompt: 'go', target: { agent, workspace } },
    });
    // Everyone who could delegate before the default tools existed.
    const existing: Array<[string, () => Record<string, string>]> = [
      ['the Station Agent (a bound operator)', as('bound', 'op-caller-a')],
      ['a coordinator', asCoordinator('op-caller-a')],
      ['a header credential', as('delegated-custody', 'op-caller-a')],
    ];
    // The third column: what an unreadable Project is refused as. A header
    // credential is stopped by its own-Project rule before availability.
    const defaultSet: Array<[string, () => Record<string, string>, string]> = [
      [
        "a chat's default tools on Claude",
        as('bound', 'op-caller-a'),
        OUT('target-unavailable'),
      ],
      [
        "a chat's default tools on a header credential",
        as('delegated-custody', 'op-caller-a'),
        OUT('default-tools-own-project'),
      ],
    ];

    test.each(existing)(
      '%s delegates to a global Agent the Project list omits, and to an Agent another Project owns, as before',
      async (_label, headers) => {
        const { base } = await setup();
        support.agents.set('reviewer', { name: 'Reviewer' });
        support.agents.set('writer', {
          name: 'Writer',
          project: 'project-b-slug',
        });
        // The Project's list names neither.
        support.projectAgents.set('project-a-slug', ['someone-else']);
        for (const agent of ['reviewer', 'writer', 'station']) {
          const request = to(agent, P);
          expect([
            agent,
            await outcome(base, request.path, headers(), request.body),
          ]).toEqual([agent, 'reached']);
        }
        // An Agent Station cannot read is the dispatch's to answer, as
        // before: the route does not refuse it.
        support.unreadableAgents.add('reviewer');
        const unread = to('reviewer', P);
        expect(await outcome(base, unread.path, headers(), unread.body)).toBe(
          'reached',
        );
        expect(support.dispatched).toHaveLength(4);
        expect(support.asks).toEqual([]);
      },
    );

    test.each(defaultSet)(
      '%s: a Project list that omits a global Agent refuses it; one that names it, or no list, admits it',
      async (_label, headers) => {
        const { base } = await setup();
        support.defaultSet.add('op-caller-a');
        support.agents.set('reviewer', { name: 'Reviewer' });
        const request = to('reviewer', P);
        expect(await outcome(base, request.path, headers(), request.body)).toBe(
          'reached',
        );
        support.projectAgents.set('project-a-slug', ['writer']);
        const refused = await fetch(`${base}${request.path}`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(keyedTurnRequest(request.body)),
        });
        expect(refused.status).toBe(403);
        expect(await refused.json()).toMatchObject({
          code: 'station_control_out_of_scope',
          reason: 'agent-unavailable',
          // In the person's nouns: the Agent's name and the Project's.
          error: expect.stringContaining("Reviewer isn't available in Atlas."),
        });
        support.projectAgents.set('project-a-slug', ['writer', 'reviewer']);
        expect(await outcome(base, request.path, headers(), request.body)).toBe(
          'reached',
        );
        expect(support.dispatched).toHaveLength(2);
      },
    );

    test.each(defaultSet)(
      '%s: an Agent another Project owns is refused, and is admitted in its own Project',
      async (_label, headers) => {
        const { base } = await setup();
        support.defaultSet.add('op-caller-a');
        support.agents.set('writer', {
          name: 'Writer',
          project: 'project-b-slug',
        });
        const request = to('writer', P);
        expect(await outcome(base, request.path, headers(), request.body)).toBe(
          UNAVAILABLE,
        );
        support.agents.set('writer', {
          name: 'Writer',
          project: 'project-a-slug',
        });
        expect(await outcome(base, request.path, headers(), request.body)).toBe(
          'reached',
        );
      },
    );

    test.each(defaultSet)(
      '%s: it fails closed. A Project or an Agent Station cannot read is refused, not left to the dispatch',
      async (_label, headers, unreadableProject) => {
        const { base } = await setup();
        support.defaultSet.add('op-caller-a');
        support.agents.set('reviewer', { name: 'Reviewer' });
        const request = to('reviewer', P);
        expect(await outcome(base, request.path, headers(), request.body)).toBe(
          'reached',
        );
        support.unreadableProjects.add('project-a-slug');
        expect(await outcome(base, request.path, headers(), request.body)).toBe(
          unreadableProject,
        );
        support.unreadableProjects.clear();
        support.unreadableAgents.add('reviewer');
        expect(await outcome(base, request.path, headers(), request.body)).toBe(
          UNAVAILABLE,
        );
        // An Agent the loader has never heard of reads the same.
        const unknown = to('nobody', P);
        expect(await outcome(base, unknown.path, headers(), unknown.body)).toBe(
          UNAVAILABLE,
        );
        expect(support.dispatched).toHaveLength(1);
      },
    );

    test("a chat's default tools outside any Project: only a global Agent is available", async () => {
      const { base } = await setup();
      support.defaultSet.add('op-caller-global');
      const own = realpathSync(makeTempDir('default-tools-own-'));
      support.cwds.set('op-caller-global', own);
      support.agents.set('writer', {
        name: 'Writer',
        project: 'project-a-slug',
      });
      const request = to('writer', { kind: 'directory', cwd: own });
      const refused = await fetch(`${base}${request.path}`, {
        method: 'POST',
        headers: as('bound', 'op-caller-global')(),
        body: JSON.stringify(keyedTurnRequest(request.body)),
      });
      expect(await refused.json()).toMatchObject({
        reason: 'agent-unavailable',
        error: expect.stringContaining(
          "Writer isn't available in chats outside a Project.",
        ),
      });
      support.agents.set('writer', { name: 'Writer' });
      expect(
        await outcome(
          base,
          request.path,
          as('bound', 'op-caller-global')(),
          request.body,
        ),
      ).toBe('reached');
    });

    test("a person's own request is not decided here", async () => {
      const { base } = await setup();
      support.agents.set('writer', {
        name: 'Writer',
        project: 'project-b-slug',
      });
      const request = to('writer', P);
      expect(await outcome(base, request.path, operatorUi, request.body)).toBe(
        'reached',
      );
    });
  });

  // `list_delegation_targets` offers a chat's default tools only what its
  // `delegate_task` will accept, and tells it which targets ask the person
  // first. Every other caller's listing is the one it had before.
  describe('list_delegation_targets offers what delegate_task will accept', () => {
    const options = async (
      base: string,
      headers: Record<string, string>,
      body: Record<string, unknown>,
    ) => {
      const response = await fetch(
        `${base}/api/orchestration/delegations/options`,
        { method: 'POST', headers, body: JSON.stringify(body) },
      );
      const payload = (await response.json()) as {
        reason?: string;
        data?: {
          targets: { id: string; needsApproval?: true }[];
          approvalNote?: string;
        };
      };
      return {
        status: response.status,
        reason: payload.reason,
        targets: payload.data?.targets.map((target) =>
          target.needsApproval ? `${target.id} (asks)` : target.id,
        ),
        note: payload.data?.approvalNote,
      };
    };
    const seed = () => {
      support.optionTargets = [
        { id: 'station' },
        { id: 'reviewer' },
        { id: 'writer' },
      ];
      support.agents.set('station', { name: 'Station Assistant' });
      support.agents.set('reviewer', { name: 'Reviewer' });
      support.agents.set('writer', {
        name: 'Writer',
        project: 'project-b-slug',
      });
    };

    test.each([
      ['the Station Agent (a bound operator)', as('bound', 'op-caller-a')],
      ['a coordinator', asCoordinator('op-caller-a')],
      ['a header credential', as('delegated-custody', 'op-caller-a')],
      ['a person', () => operatorUi],
    ] as Array<[string, () => Record<string, string>]>)(
      '%s is offered the whole listing, as before: a Project list and Agent ownership do not filter it',
      async (_label, headers) => {
        const { base } = await setup();
        seed();
        support.projectAgents.set('project-a-slug', ['station']);
        const listed = await options(base, headers(), {
          projectSlug: 'project-a-slug',
        });
        expect(listed).toEqual({
          status: 200,
          reason: undefined,
          targets: ['station', 'reviewer', 'writer'],
          note: undefined,
        });
      },
    );

    test("a chat's default tools: an Agent another Project owns, the Project list omits, or Station cannot read is not offered", async () => {
      const { base } = await setup();
      seed();
      support.defaultSet.add('op-caller-a');
      const bound = as('bound', 'op-caller-a');
      const OWN = { projectSlug: 'project-a-slug' };
      expect(await options(base, bound(), OWN)).toMatchObject({
        status: 200,
        targets: ['reviewer'],
      });
      support.projectAgents.set('project-a-slug', ['writer']);
      expect((await options(base, bound(), OWN)).targets).toEqual([]);
      support.projectAgents.clear();
      // Fail closed: an unreadable Agent is not offered, and with an
      // unreadable Project nothing is.
      support.unreadableAgents.add('reviewer');
      expect((await options(base, bound(), OWN)).targets).toEqual([]);
      support.unreadableAgents.clear();
      support.unreadableProjects.add('project-a-slug');
      expect((await options(base, bound(), OWN)).targets ?? []).toEqual([]);
    });

    test("a chat's default tools: no Station Agent unless the Project names it; an outside Project lists with the note that the person is asked", async () => {
      const { base } = await setup();
      seed();
      support.defaultSet.add('op-caller-a');
      const bound = as('bound', 'op-caller-a');
      const OWN = { projectSlug: 'project-a-slug' };
      // Its own Project: the reserved Agent is not offered, nothing asks.
      expect(await options(base, bound(), OWN)).toEqual({
        status: 200,
        reason: undefined,
        targets: ['reviewer'],
        note: undefined,
      });
      // The Project names the reserved Agent: offered, marked.
      support.projectAgents.set('project-a-slug', ['station', 'reviewer']);
      const named = await options(base, bound(), OWN);
      expect(named.targets).toEqual(['station (asks)', 'reviewer']);
      expect(named.note).toContain("needs the person's approval");
      // Another Project: every target is marked, and listing asks nobody.
      const outside = await options(base, bound(), {
        projectSlug: 'project-b-slug',
      });
      expect(outside.targets).toEqual(['reviewer (asks)', 'writer (asks)']);
      expect(outside.note).toContain("needs the person's approval");
      expect(support.asks).toEqual([]);
    });
  });

  test('a bound caller acting for another person: a member’s Agent turn is not available yet, whatever the target', async () => {
    const { base } = await setup();
    support.hostThreads.add('person-host-b');
    const bound = as('bound', 'person-caller-a');
    const chat = (aim: Aim) => ROUTES['POST /chat']!(aim)!;
    // Another person is a Project member now, and a
    // member's Agent turn is not available yet (#3277). The Agent audience
    // gate answers before the scope rule with the uniform not-found, for the
    // person's own sessions and for the operator's, remote and ownerless
    // targets alike, so none of them reaches a dispatch.
    const cases: Array<[string, Aim]> = [
      [
        'own other-Project thread',
        { kind: 'thread', threadId: 'person-thread-b' },
      ],
      ['own host thread', { kind: 'thread', threadId: 'person-host-b' }],
      [
        'own global thread',
        { kind: 'thread', threadId: 'person-thread-global' },
      ],
      ['new in another Project', { kind: 'new', workspace: Q }],
      ['the operator’s thread', { kind: 'thread', threadId: 'op-thread-a' }],
      ['remote', { kind: 'new', workspace: P, remote: true }],
      ['an ownerless thread', { kind: 'thread', threadId: 'x-thread-a' }],
    ];
    const outcomes: Array<[string, string]> = [];
    for (const [label, aim] of cases) {
      const request = chat(aim);
      outcomes.push([
        label,
        await outcome(base, request.path, bound(), request.body),
      ]);
    }
    expect(outcomes).toEqual(
      cases.map(([label]) => [label, 'not reached (404 )']),
    );
  });

  test('an account member cannot dispatch an operator-only Agent, even where its membership may execute (#3276)', async () => {
    // Before #3276 a member holding `execute` reached the dispatch here. The
    // Agent audience gate now answers first: `writer` declares no audience,
    // so it is operator-only, and a member gets the uniform not-found
    // whether or not the Project scope rule would admit the dispatch. A
    // member turn on an admitted Agent is refused too until #3277 brings
    // intersection authority (runtime-routes-agent-audience.test.ts).
    const { base } = await setup();
    const member = as('bearer-exposed', 'acct-caller-acct');
    const chat = ROUTES['POST /chat']!;
    const inOwnProject = chat({
      kind: 'new',
      workspace: { kind: 'project', projectSlug: 'account-slug' },
    })!;
    expect(
      await outcome(base, inOwnProject.path, member(), inOwnProject.body),
    ).toBe('not reached (404 )');
    support.accountActions = ['view'];
    expect(
      await outcome(base, inOwnProject.path, member(), inOwnProject.body),
    ).toBe('not reached (404 )');
    const followUp = chat({ kind: 'thread', threadId: 'acct-thread-acct' })!;
    expect(await outcome(base, followUp.path, member(), followUp.body)).toBe(
      'not reached (404 )',
    );
    const boundMember = as('bound', 'acct-caller-acct');
    expect(
      await outcome(base, followUp.path, boundMember(), followUp.body),
    ).toBe('not reached (404 )');
  });

  test('an input reply, and a follow-up to a conversation that has no session yet', async () => {
    const { base } = await setup();
    const reply = (threadId: string, conversationId = threadId) => ({
      message: 'yes',
      conversationId,
      target: { agent: 'writer', environment: { kind: 'current' } },
      expectedInputRequest: { threadId, requestId: 'r', requestEventId: 'e' },
    });
    // In scope: the route's own input-request check answers (not reached:
    // the stub never reports an open request).
    expect(
      await send(
        base,
        '/api/orchestration/chat',
        as('bearer-exposed', 'op-caller-a')(),
        reply('op-thread-a'),
      ),
    ).toEqual({ status: 409, code: 'input_request_changed' });
    expect(
      await send(
        base,
        '/api/orchestration/chat',
        as('bearer-exposed', 'op-caller-a')(),
        reply('op-thread-b'),
      ),
    ).toEqual({ status: 403, code: OUT('other-project') });
    // The reply's own thread decides, not the conversation the body names.
    expect(
      await send(
        base,
        '/api/orchestration/chat',
        as('bearer-exposed', 'op-caller-a')(),
        reply('op-thread-b', 'op-thread-a'),
      ),
    ).toEqual({ status: 403, code: OUT('other-project') });
    // A conversation id with no session is a new session, in the scope the
    // body names.
    const fresh = ROUTES['POST /chat']!({
      kind: 'thread',
      threadId: 'new-conversation',
    })!;
    expect(
      await outcome(
        base,
        fresh.path,
        as('bearer-exposed', 'op-caller-global')(),
        fresh.body,
      ),
    ).toBe('reached');
    // Project a has no working directory here, so the new session gets no
    // default Project and runs in the default session directory.
    expect(
      await outcome(
        base,
        fresh.path,
        as('bearer-exposed', 'op-caller-a')(),
        fresh.body,
      ),
    ).toBe(OUT('global-space'));
  });

  test('answering a worker’s request: a bound caller whose owner holds approve; in the global space, the operator', async () => {
    const { base } = await setup();
    const respond = (taskId: string) => ({
      path: `/api/orchestration/delegations/${taskId}/respond`,
      body: { requestId: 'r', decision: 'accept' },
    });
    const cases: Array<[string, () => Record<string, string>, string, string]> =
      [
        [
          'bound operator, own task',
          as('bound', 'op-caller-a'),
          'op-task-a',
          'reached',
        ],
        [
          'bound operator, another owner’s global task',
          as('bound', 'op-caller-a'),
          'person-task-global',
          'reached',
        ],
        [
          'bearer operator',
          as('bearer-exposed', 'op-caller-a'),
          'op-task-a',
          ASSURANCE,
        ],
        [
          'delegated operator',
          as('delegated-custody', 'op-caller-a'),
          'op-task-a',
          ASSURANCE,
        ],
        [
          'bound person, own Project task',
          as('bound', 'person-caller-a'),
          'person-task-a',
          ROLE,
        ],
        [
          'bound person, own global task',
          as('bound', 'person-caller-a'),
          'person-task-global',
          ROLE,
        ],
        [
          'bound member, own task (contributor)',
          as('bound', 'acct-caller-acct'),
          'acct-task-acct',
          ROLE,
        ],
        [
          'raw token',
          () => internal(),
          'op-task-a',
          'station_control_caller_required',
        ],
      ];
    for (const [label, headers, taskId, expected] of cases) {
      const request = respond(taskId);
      expect([
        label,
        await outcome(base, request.path, headers(), request.body),
      ]).toEqual([label, expected]);
    }
    // An admin holds approve.
    support.accountActions = ['view', 'discuss', 'edit', 'execute', 'approve'];
    const request = respond('acct-task-acct');
    expect(
      await outcome(
        base,
        request.path,
        as('bound', 'acct-caller-acct')(),
        request.body,
      ),
    ).toBe('reached');
    // The operator's UI answers as before.
    expect(await outcome(base, request.path, operatorUi, request.body)).toBe(
      'reached',
    );
  });

  // #2377 slice C3: the interrupt route was the one dispatch route that
  // decided only the remote verdict, so an agent could stop a turn of its
  // owner's session in another Project.
  test('interrupting a task: the raw token, and a bound caller acting for another person', async () => {
    const { base } = await setup();
    const interrupt = (taskId: string) =>
      ROUTES['POST /delegations/:taskId/interrupt']!({
        kind: 'thread',
        threadId: taskId,
      })!;
    const cases: Array<[string, () => Record<string, string>, string, string]> =
      [
        [
          'raw token',
          () => internal(),
          'op-thread-a',
          'station_control_caller_required',
        ],
        [
          'bound person, own other-Project task',
          as('bound', 'person-caller-a'),
          'person-thread-b',
          'reached',
        ],
        [
          'bound person, the operator’s task',
          as('bound', 'person-caller-a'),
          'op-thread-a',
          ROLE,
        ],
        [
          'bearer person, own other-Project task',
          as('bearer-exposed', 'person-caller-a'),
          'person-thread-b',
          OUT('other-project'),
        ],
        [
          'no such task',
          as('bearer-exposed', 'op-caller-a'),
          'new-task',
          ASSURANCE,
        ],
      ];
    for (const [label, headers, taskId, expected] of cases) {
      const request = interrupt(taskId);
      expect([
        label,
        await outcome(base, request.path, headers(), request.body),
      ]).toEqual([label, expected]);
    }
  });

  test('the operator UI is not a station-control caller: it dispatches anywhere, remote included', async () => {
    const { base } = await setup();
    support.hostThreads.add('op-host-a');
    for (const [route, aim] of [
      ['POST /chat', { kind: 'new', workspace: Q, remote: true }],
      ['POST /delegations', { kind: 'new', workspace: UNREADABLE }],
      [
        'POST /chat/:conversationId/continue',
        { kind: 'thread', threadId: 'op-host-a' },
      ],
      [
        'POST /delegations/:taskId/continue',
        { kind: 'thread', threadId: 'person-thread-b' },
      ],
      [
        'POST /delegations/:taskId/interrupt',
        { kind: 'thread', threadId: 'person-thread-b' },
      ],
      [
        'POST /delegations/:taskId/interrupt',
        { kind: 'thread', threadId: 'op-host-a' },
      ],
    ] as const) {
      const request = ROUTES[route]!(aim as Aim)!;
      expect([
        route,
        await outcome(base, request.path, operatorUi, request.body),
      ]).toEqual([route, 'reached']);
    }
  });

  test('no station-control tool reaches the conversation handoff route', async () => {
    const { base } = await setup();
    const body = {
      message: 'go',
      idempotencyKey: 'k',
      target: { agent: 'writer' },
    };
    for (const headers of [
      as('bound', 'op-caller-a'),
      as('delegated-custody', 'op-caller-a'),
      as('bearer-exposed', 'op-caller-a'),
    ])
      expect(
        await outcome(
          base,
          '/api/orchestration/conversations/op-thread-a/handoff',
          headers(),
          body,
        ),
      ).toBe('station_control_route_unmapped');
  });

  // Owner decision: a global agent never reaches into a Project implicitly.
  // A plain folder's scope is the Project whose working directory contains
  // it (canonical paths, whole segments, the deepest Project), else global;
  // a folder Station cannot resolve refuses.
  test('a plain folder is scoped by the Project that contains it', async () => {
    const { base } = await setup();
    const root = realpathSync(makeTempDir('dispatch-folder-scope-'));
    const project = join(root, 'proj');
    const nested = join(project, 'inner');
    const sibling = join(root, 'proj-2');
    for (const dir of [join(project, 'sub'), join(nested, 'deep'), sibling])
      mkdirSync(dir, { recursive: true });
    symlinkSync(join(project, 'sub'), join(root, 'link'));
    support.projectDirs = [
      {
        id: 'project-a',
        slug: 'project-a-slug',
        workingDirectory: `${project}/`,
      },
      { id: 'project-n', slug: 'project-n-slug', workingDirectory: nested },
    ];
    const toFolder = (cwd: string) =>
      ROUTES['POST /chat']!({
        kind: 'new',
        workspace: { kind: 'directory', cwd },
      })!;
    const cases: Array<[string, string, string, string]> = [
      [
        'global caller → folder inside P',
        'op-caller-global',
        join(project, 'sub'),
        OUT('project-from-global'),
      ],
      [
        'caller in P → folder inside P',
        'op-caller-a',
        join(project, 'sub'),
        'reached',
      ],
      ['caller in P → P’s own folder', 'op-caller-a', project, 'reached'],
      [
        'global caller → sibling-prefix folder',
        'op-caller-global',
        sibling,
        'reached',
      ],
      [
        'caller in P → sibling-prefix folder',
        'op-caller-a',
        sibling,
        OUT('global-space'),
      ],
      [
        'global caller → symlink into P',
        'op-caller-global',
        join(root, 'link'),
        OUT('project-from-global'),
      ],
      [
        'caller in P → symlink into P',
        'op-caller-a',
        join(root, 'link'),
        'reached',
      ],
      [
        'caller in P → nested Project',
        'op-caller-a',
        join(nested, 'deep'),
        OUT('other-project'),
      ],
      [
        'caller in nested → nested Project',
        'op-caller-n',
        join(nested, 'deep'),
        'reached',
      ],
      [
        'caller in P → unresolvable folder',
        'op-caller-a',
        join(project, 'missing'),
        OUT('target-unavailable'),
      ],
      [
        'global caller → unresolvable folder',
        'op-caller-global',
        join(root, 'missing'),
        OUT('target-unavailable'),
      ],
    ];
    for (const [label, caller, cwd, expected] of cases) {
      const request = toFolder(cwd);
      expect([
        label,
        await outcome(
          base,
          request.path,
          as('bearer-exposed', caller)(),
          request.body,
        ),
      ]).toEqual([label, expected]);
    }
    // /delegations applies the same folder scope.
    const delegation = ROUTES['POST /delegations']!({
      kind: 'new',
      workspace: { kind: 'directory', cwd: join(project, 'sub') },
    })!;
    expect(
      await outcome(
        base,
        delegation.path,
        as('bearer-exposed', 'op-caller-global')(),
        delegation.body,
      ),
    ).toBe(OUT('project-from-global'));
    // A follow-up to a session with no Project record that runs in P's
    // folder is P's, not the global space's.
    support.cwds.set('op-folder-global', join(project, 'sub'));
    const followUp = ROUTES['POST /chat/:conversationId/continue']!({
      kind: 'thread',
      threadId: 'op-folder-global',
    })!;
    expect(
      await outcome(
        base,
        followUp.path,
        as('bearer-exposed', 'op-caller-global')(),
        followUp.body,
      ),
    ).toBe(OUT('project-from-global'));
    expect(
      await outcome(
        base,
        followUp.path,
        as('bearer-exposed', 'op-caller-a')(),
        followUp.body,
      ),
    ).toBe('reached');
  });

  // Review A1: a Project workspace's `cwd` must lie inside that Project.
  test('a Project workspace with a cwd in another Project’s folder is refused', async () => {
    const { base } = await setup();
    const root = realpathSync(makeTempDir('dispatch-project-cwd-'));
    const pa = join(root, 'pa');
    const pb = join(root, 'pb');
    for (const dir of [join(pa, 'sub'), pb])
      mkdirSync(dir, { recursive: true });
    support.projectDirs = [
      { id: 'project-a', slug: 'project-a-slug', workingDirectory: pa },
      { id: 'project-b', slug: 'project-b-slug', workingDirectory: pb },
    ];
    const caller = as('bearer-exposed', 'op-caller-a');
    for (const [route, cwd, expected] of [
      ['POST /chat', pb, OUT('target-unavailable')],
      ['POST /delegations', pb, OUT('target-unavailable')],
      ['POST /chat', join(pa, 'sub'), 'reached'],
      ['POST /delegations', join(pa, 'sub'), 'reached'],
    ] as const) {
      const request = ROUTES[route]!({
        kind: 'new',
        workspace: { kind: 'project', projectSlug: 'project-a-slug', cwd },
      })!;
      expect([
        route,
        cwd,
        await outcome(base, request.path, caller(), request.body),
      ]).toEqual([route, cwd, expected]);
    }
  });

  // Review A2: a conversation whose newest session is only reserved is a
  // follow-up, scoped by its newest STARTED session, and `host` covers every
  // session of it.
  test('a conversation with a reserved newest session is scoped by its newest started one', async () => {
    const { base } = await setup();
    const global = as('bearer-exposed', 'op-caller-global');
    const inA = as('bearer-exposed', 'op-caller-a');
    const follow = (conversationId: string) =>
      ROUTES['POST /chat']!({ kind: 'thread', threadId: conversationId })!;
    // Project b, newest reserved.
    support.lineage.set('conv-b', ['op-thread-b', 'new-reserved-b']);
    // Global, but a sibling runs host.
    support.hostThreads.add('op-host-global');
    support.lineage.set('conv-h', [
      'op-host-global',
      'op-thread-global',
      'new-reserved-h',
    ]);
    // Nothing started yet.
    support.lineage.set('new-conv-r', ['new-reserved-r']);
    const cases: Array<[string, () => Record<string, string>, string, string]> =
      [
        [
          'Project b, reserved newest, global caller',
          global,
          'conv-b',
          OUT('project-from-global'),
        ],
        [
          'Project b, reserved newest, caller in a',
          inA,
          'conv-b',
          OUT('other-project'),
        ],
        ['host sibling, global caller', global, 'conv-h', OUT('host')],
        ['only reserved sessions', global, 'new-conv-r', ASSURANCE],
      ];
    for (const [label, caller, conversationId, expected] of cases) {
      const request = follow(conversationId);
      expect([
        label,
        await outcome(base, request.path, caller(), request.body),
      ]).toEqual([label, expected]);
    }
    const cont = ROUTES['POST /chat/:conversationId/continue']!({
      kind: 'thread',
      threadId: 'conv-b',
    })!;
    expect(await outcome(base, cont.path, global(), cont.body)).toBe(
      OUT('project-from-global'),
    );
    // The control: a global conversation with nothing unconfined is the
    // global caller's.
    support.lineage.set('conv-g', ['op-thread-global', 'new-reserved-g']);
    const ok = follow('conv-g');
    expect(await outcome(base, ok.path, global(), ok.body)).toBe('reached');
  });

  // Review A4 (n1): `host` is read across the thread's whole conversation,
  // not only the thread the call names.
  test('a thread whose conversation has an unconfined sibling is host', async () => {
    const { base } = await setup();
    support.hostThreads.add('op-host-a');
    support.lineage.set('conv-sibling', ['op-host-a', 'op-thread-a']);
    const reply = {
      message: 'yes',
      conversationId: 'op-thread-a',
      target: { agent: 'writer', environment: { kind: 'current' } },
      expectedInputRequest: {
        threadId: 'op-thread-a',
        requestId: 'r',
        requestEventId: 'e',
      },
    };
    expect(
      await send(
        base,
        '/api/orchestration/chat',
        as('bearer-exposed', 'op-caller-a')(),
        reply,
      ),
    ).toEqual({ status: 403, code: OUT('host') });
    // A task follow-up reads its conversation the same way.
    const task = ROUTES['POST /delegations/:taskId/continue']!({
      kind: 'thread',
      threadId: 'op-thread-a',
    })!;
    expect(
      await outcome(
        base,
        task.path,
        as('bearer-exposed', 'op-caller-a')(),
        task.body,
      ),
    ).toBe(OUT('host'));
  });

  // Review A3: every route that takes an Environment refuses another
  // Station to a caller that is not a bound operator, before resolving it.
  test('task reads, events, interrupts and listings on another Station need a bound operator', async () => {
    const { base } = await setup();
    const request = async (
      method: 'GET' | 'POST',
      path: string,
      headers: Record<string, string>,
      body?: unknown,
    ) => {
      const response = await fetch(`${base}${path}`, {
        method,
        headers,
        ...(body === undefined
          ? {}
          : {
              body: JSON.stringify(
                path.includes('/chat') ||
                  path.includes('/delegations') ||
                  path.includes('/commands')
                  ? keyedTurnRequest(body)
                  : body,
              ),
            }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        code?: string;
        reason?: string;
      };
      return response.status === 403 &&
        payload.code?.startsWith('station_control_')
        ? payload.reason
          ? `${payload.code}:${payload.reason}`
          : payload.code
        : 'passed';
    };
    const remote: Array<['GET' | 'POST', string, unknown]> = [
      [
        'GET',
        '/api/orchestration/delegations/op-thread-a?environmentId=env-peer',
        undefined,
      ],
      [
        'GET',
        '/api/orchestration/delegations/op-thread-a/events?environmentId=env-peer',
        undefined,
      ],
      [
        'POST',
        '/api/orchestration/delegations/op-thread-a/interrupt',
        { environmentId: 'env-peer' },
      ],
      // #2377 slice C2b: a tool's listing and target discovery on a saved
      // Environment go through these routes, which decide the same way.
      [
        'GET',
        '/api/orchestration/delegations?environmentId=env-peer',
        undefined,
      ],
      [
        'POST',
        '/api/orchestration/delegations/options',
        { environmentId: 'env-peer' },
      ],
    ];
    for (const [method, path, body] of remote) {
      expect([
        path,
        await request(
          method,
          path,
          as('bearer-exposed', 'op-caller-a')(),
          body,
        ),
      ]).toEqual([path, OUT('remote')]);
      expect([
        path,
        await request(
          method,
          path,
          as('delegated-custody', 'op-caller-a')(),
          body,
        ),
      ]).toEqual([path, OUT('remote')]);
      expect([
        path,
        await request(method, path, as('bound', 'person-caller-a')(), body),
      ]).toEqual([path, ROLE]);
      expect([
        path,
        await request(method, path, as('bound', 'op-caller-a')(), body),
      ]).toEqual([path, 'passed']);
    }
    // This Station's own task needs no Environment and is not refused here.
    for (const [method, path, body] of [
      ['GET', '/api/orchestration/delegations/op-thread-a', undefined],
      ['POST', '/api/orchestration/delegations/op-thread-a/interrupt', {}],
    ] as const)
      expect([
        path,
        await request(
          method,
          path,
          as('bearer-exposed', 'op-caller-a')(),
          body,
        ),
      ]).toEqual([path, 'passed']);
    // A portable Project workspace runs on the Station that offers it. (A
    // global caller, so only the remote verdict can refuse it.)
    for (const route of ['POST /chat', 'POST /delegations'] as const) {
      const portable = ROUTES[route]!({
        kind: 'new',
        workspace: {
          kind: 'project-portable',
          portableProjectId: 'portable-1',
          resourceId: 'resource-1',
        },
      })!;
      expect([
        route,
        await outcome(
          base,
          portable.path,
          as('bearer-exposed', 'op-caller-global')(),
          portable.body,
        ),
      ]).toEqual([route, OUT('remote')]);
    }
  });

  // Review A5: the route dispatches the canonical folder its check decided
  // on, so the session starts (and records) that path, not the link.
  test('a new session’s folder is dispatched as the canonical path the check resolved', async () => {
    const { base } = await setup();
    const root = realpathSync(makeTempDir('dispatch-canonical-cwd-'));
    mkdirSync(join(root, 'real', 'work'), { recursive: true });
    symlinkSync(join(root, 'real'), join(root, 'link'));
    const viaLink = `${join(root, 'link', 'work')}/`;
    for (const route of ['POST /chat', 'POST /delegations'] as const) {
      support.dispatchedCwds.length = 0;
      const request = ROUTES[route]!({
        kind: 'new',
        workspace: { kind: 'directory', cwd: viaLink },
      })!;
      expect(
        await outcome(
          base,
          request.path,
          as('bearer-exposed', 'op-caller-global')(),
          request.body,
        ),
      ).toBe('reached');
      expect([route, support.dispatchedCwds]).toEqual([
        route,
        [join(root, 'real', 'work')],
      ]);
    }
    // The operator's UI is not rewritten: its request is not scoped here.
    support.dispatchedCwds.length = 0;
    const ui = ROUTES['POST /chat']!({
      kind: 'new',
      workspace: { kind: 'directory', cwd: viaLink },
    })!;
    expect(await outcome(base, ui.path, operatorUi, ui.body)).toBe('reached');
    expect(support.dispatchedCwds).toEqual([viaLink]);
  });

  // Review A6: a session with no workspace starts in the default session
  // directory (the home directory), so its scope is that folder's.
  test('a dispatch with no workspace is scoped by the default session directory', async () => {
    const { base } = await setup();
    const noWorkspace = ROUTES['POST /chat']!({ kind: 'new' })!;
    // Home in no Project: the global space.
    expect(
      await outcome(
        base,
        noWorkspace.path,
        as('bearer-exposed', 'op-caller-global')(),
        noWorkspace.body,
      ),
    ).toBe('reached');
    // Home inside Project a: Project a's.
    support.projectDirs = [
      {
        id: 'project-a',
        slug: 'project-a-slug',
        workingDirectory: realpathSync(homedir()),
      },
    ];
    expect(
      await outcome(
        base,
        noWorkspace.path,
        as('bearer-exposed', 'op-caller-global')(),
        noWorkspace.body,
      ),
    ).toBe(OUT('project-from-global'));
    expect(
      await outcome(
        base,
        noWorkspace.path,
        as('bearer-exposed', 'op-caller-a')(),
        noWorkspace.body,
      ),
    ).toBe('reached');
  });

  // Owner decision 2026-10-13: a station-control caller's new session that
  // names no workspace starts in the caller's own Project (its session
  // record's, with a working directory), as if it had named the Project's
  // slug; every other request is decided as it was sent.
  describe('a new session with no workspace starts in the caller’s own Project', () => {
    /** Project a and b, each with a working directory. */
    function projects() {
      const root = realpathSync(makeTempDir('dispatch-own-project-'));
      for (const dir of ['pa', 'pb']) mkdirSync(join(root, dir));
      support.projectDirs = [
        {
          id: 'project-a',
          slug: 'project-a-slug',
          workingDirectory: join(root, 'pa'),
        },
        {
          id: 'project-b',
          slug: 'project-b-slug',
          workingDirectory: join(root, 'pb'),
        },
      ];
    }

    /** The refusal a request got: its code, reason and copy. */
    async function refusalOf(
      base: string,
      request: { path: string; body: unknown },
      headers: Record<string, string>,
    ): Promise<{
      status: number;
      code?: string;
      reason?: string;
      error?: string;
    }> {
      const response = await fetch(`${base}${request.path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(keyedTurnRequest(request.body)),
      });
      const body = (await response.json().catch(() => ({}))) as {
        code?: string;
        reason?: string;
        error?: string;
      };
      return {
        status: response.status,
        ...(body.code ? { code: body.code } : {}),
        ...(body.reason ? { reason: body.reason } : {}),
        ...(body.error ? { error: body.error } : {}),
      };
    }

    test.each(['POST /chat', 'POST /delegations'])(
      '%s: every caller in Project a starts it in Project a; a global caller as sent',
      async (route) => {
        const { base } = await setup();
        projects();
        const request = ROUTES[route]!({ kind: 'new' })!;
        const rows: Array<[string, string, unknown]> = [];
        for (const [label, headers] of [
          ['bearer-exposed in a', as('bearer-exposed', 'op-caller-a')],
          ['delegated-custody in a', as('delegated-custody', 'op-caller-a')],
          // Bound callers too: an in-process agent in a Project that names
          // no workspace means "here".
          ['bound in a', as('bound', 'op-caller-a')],
          [
            'bearer-exposed in global',
            as('bearer-exposed', 'op-caller-global'),
          ],
          ['bound in global', as('bound', 'op-caller-global')],
        ] as const) {
          support.dispatchedTargets.length = 0;
          const reached = await outcome(
            base,
            request.path,
            headers(),
            request.body,
          );
          const dispatched = support.dispatchedTargets[0] as
            | { environment?: unknown; workspace?: unknown }
            | undefined;
          rows.push([
            label,
            reached,
            dispatched
              ? {
                  environment: dispatched.environment,
                  workspace: dispatched.workspace,
                }
              : undefined,
          ]);
        }
        // The route hands every dispatch an Environment (this Station when
        // the body names none); only the workspace tells the two apart.
        const asSent = {
          environment: { kind: 'current' },
          workspace: undefined,
        };
        const own = {
          environment: { kind: 'current' },
          workspace: { kind: 'project', projectSlug: 'project-a-slug' },
        };
        expect(rows).toEqual([
          ['bearer-exposed in a', 'reached', own],
          ['delegated-custody in a', 'reached', own],
          ['bound in a', 'reached', own],
          ['bearer-exposed in global', 'reached', asSent],
          ['bound in global', 'reached', asSent],
        ]);
      },
    );

    test('no default without a working directory, or when the Project’s slug now names another Project', async () => {
      const { base } = await setup();
      const root = realpathSync(makeTempDir('dispatch-own-project-'));
      for (const [label, projectDirs] of [
        // Project a is listed with no folder to run in.
        ['no working directory', [{ id: 'project-a', slug: 'project-a-slug' }]],
        // Project a is listed under a slug that now leads to Project b.
        [
          'slug names another Project',
          [{ id: 'project-a', slug: 'project-b-slug', workingDirectory: root }],
        ],
      ] as const) {
        support.projectDirs = [...projectDirs];
        for (const route of ['POST /chat', 'POST /delegations']) {
          const request = ROUTES[route]!({ kind: 'new' })!;
          // A caller that is not bound runs as sent: the global space.
          expect([
            label,
            route,
            await outcome(
              base,
              request.path,
              as('bearer-exposed', 'op-caller-a')(),
              request.body,
            ),
          ]).toEqual([label, route, OUT('global-space')]);
          support.dispatchedTargets.length = 0;
          expect(
            await outcome(
              base,
              request.path,
              as('bound', 'op-caller-a')(),
              request.body,
            ),
          ).toBe('reached');
          expect([
            label,
            route,
            (support.dispatchedTargets[0] as { workspace?: unknown }).workspace,
          ]).toEqual([label, route, undefined]);
        }
      }
    });

    // A missing Project must reach the scope rule, as a Project the owner may
    // not use does: a route that failed earlier on the missing one (a 400
    // from reading its default Environment) would tell the two apart.
    test('a named Project that does not exist reaches the scope rule on every new-session route', async () => {
      const { base } = await setup();
      projects();
      for (const route of ['POST /chat', 'POST /delegations']) {
        for (const environment of [undefined, { kind: 'current' }]) {
          const request = ROUTES[route]!({
            kind: 'new',
            workspace: { kind: 'project', projectSlug: 'ghost' },
          })!;
          const body = request.body as { target: Record<string, unknown> };
          if (environment) body.target.environment = environment;
          const refused = await refusalOf(
            base,
            request,
            as('bearer-exposed', 'op-caller-a')(),
          );
          expect([
            route,
            environment?.kind,
            refused.status,
            refused.code,
            refused.reason,
          ]).toEqual([
            route,
            environment?.kind,
            403,
            'station_control_out_of_scope',
            'target-unavailable',
          ]);
        }
      }
      // `/chat/background` shares the foreground route.
      const background = ROUTES['POST /chat']!({
        kind: 'new',
        workspace: { kind: 'project', projectSlug: 'ghost' },
      })!;
      const refused = await refusalOf(
        base,
        { path: '/api/orchestration/chat/background', body: background.body },
        as('bearer-exposed', 'op-caller-a')(),
      );
      expect([refused.status, refused.code, refused.reason]).toEqual([
        403,
        'station_control_out_of_scope',
        'target-unavailable',
      ]);
    });

    test('a caller whose Project Station cannot confirm gets no default: refused, saying why', async () => {
      const { base } = await setup();
      projects();
      support.slugOnly.set('op-caller-slug', 'project-a-slug');
      for (const route of ['POST /chat', 'POST /delegations']) {
        const request = ROUTES[route]!({ kind: 'new' })!;
        const refused = await refusalOf(
          base,
          request,
          as('bearer-exposed', 'op-caller-slug')(),
        );
        expect([route, refused.status, refused.code, refused.reason]).toEqual([
          route,
          403,
          'station_control_out_of_scope',
          'unreadable-caller',
        ]);
        expect(refused.error).toContain(
          'cannot confirm which Project your own Session belongs to',
        );
      }
      // A bound caller is not held to a scope: it runs as sent, with no
      // Project it cannot confirm filled in.
      const request = ROUTES['POST /chat']!({ kind: 'new' })!;
      support.dispatchedTargets.length = 0;
      expect(
        await outcome(
          base,
          request.path,
          as('bound', 'op-caller-slug')(),
          request.body,
        ),
      ).toBe('reached');
      expect(
        (support.dispatchedTargets[0] as { workspace?: unknown }).workspace,
      ).toBeUndefined();
    });

    test('a named workspace, a follow-up and another Station are decided as sent', async () => {
      const { base } = await setup();
      projects();
      const caller = as('bearer-exposed', 'op-caller-a');
      // Another Project, named: refused, and the copy says what to do.
      for (const route of ['POST /chat', 'POST /delegations']) {
        const named = ROUTES[route]!({ kind: 'new', workspace: Q })!;
        const refused = await refusalOf(base, named, caller());
        expect([route, refused.status, refused.code, refused.reason]).toEqual([
          route,
          403,
          'station_control_out_of_scope',
          'other-project',
        ]);
        expect(refused.error).toContain('outside your Project');
        expect(refused.error).toContain('omit projectSlug and projectPath');
        // The copy names no Project.
        expect(refused.error).not.toMatch(/project-[ab]/);
      }
      // A follow-up continues its conversation's binding: no workspace is
      // filled in.
      support.dispatchedTargets.length = 0;
      const followUp = ROUTES['POST /chat']!({
        kind: 'thread',
        threadId: 'op-thread-a',
      })!;
      expect(await outcome(base, followUp.path, caller(), followUp.body)).toBe(
        'reached',
      );
      expect(
        (support.dispatchedTargets[0] as { workspace?: unknown }).workspace,
      ).toBeUndefined();
      // Another Station is never defaulted into a Project here.
      const remote = ROUTES['POST /delegations']!({
        kind: 'new',
        remote: true,
      })!;
      const refused = await refusalOf(base, remote, caller());
      expect([refused.code, refused.reason]).toEqual([
        'station_control_out_of_scope',
        'remote',
      ]);
      support.dispatchedTargets.length = 0;
      expect(
        await outcome(
          base,
          remote.path,
          as('bound', 'op-caller-a')(),
          remote.body,
        ),
      ).toBe('reached');
      expect(support.dispatchedTargets[0]).toMatchObject({
        environment: { kind: 'saved', id: 'env-peer' },
      });
      expect(
        (support.dispatchedTargets[0] as { workspace?: unknown }).workspace,
      ).toBeUndefined();
    });

    test('steering a Session that runs host is refused with the host copy', async () => {
      const { base } = await setup();
      support.hostThreads.add('op-host-a');
      const steer = ROUTES['POST /chat/:conversationId/continue']!({
        kind: 'thread',
        threadId: 'op-host-a',
      })!;
      const refused = await refusalOf(
        base,
        steer,
        as('bearer-exposed', 'op-caller-a')(),
      );
      expect([refused.status, refused.code, refused.reason]).toEqual([
        403,
        'station_control_out_of_scope',
        'host',
      ]);
      expect(refused.error).toContain('runs unconfined (host)');
      expect(refused.error).toContain('Ask the person');
    });
  });

  test('the SSH leaves are the bound operator’s alone; no tool reaches a peer credential', async () => {
    const { base } = await setup();
    const code = async (
      method: string,
      path: string,
      headers: Record<string, string>,
    ) => {
      const response = await fetch(`${base}${path}`, { method, headers });
      const body = (await response.json().catch(() => ({}))) as {
        code?: string;
      };
      return response.status === 403 &&
        body.code?.startsWith('station_control_')
        ? body.code
        : 'passed-guard';
    };
    for (const [method, path] of [
      ['GET', '/api/environments/ssh'],
      ['POST', '/api/environments/ssh/ssh-1/connect'],
    ] as const) {
      expect([
        path,
        await code(method, path, as('bearer-exposed', 'op-caller-a')()),
      ]).toEqual([path, ASSURANCE]);
      expect([
        path,
        await code(method, path, as('delegated-custody', 'op-caller-a')()),
      ]).toEqual([path, ASSURANCE]);
      expect([
        path,
        await code(method, path, as('bound', 'person-caller-a')()),
      ]).toEqual([path, ROLE]);
      expect([path, await code(method, path, internal())]).toEqual([
        path,
        'station_control_caller_required',
      ]);
      expect([
        path,
        await code(method, path, as('bound', 'op-caller-a')()),
      ]).toEqual([path, 'passed-guard']);
    }
    // #2377 slice C2b: the leaf that handed a tool the peer bearer is gone;
    // no tool entry names it, so even a bound operator's tool is refused
    // before any handler, and there is no handler left behind it.
    const leaf = '/api/environments/peers/env-peer/credential';
    for (const headers of [
      as('bound', 'op-caller-a')(),
      as('bearer-exposed', 'op-caller-a')(),
      internal(),
    ])
      expect(await code('GET', leaf, headers)).toBe(
        'station_control_route_unmapped',
      );
  });

  // ── #2377 slice C3b: an agent dispatches without an approval posture ────
  //
  // Owner decision (2026-10-03): a station-control dispatch or follow-up
  // from a caller that is not a bound operator may not carry an approval
  // mode; it is refused, never clamped, whatever the value (Station ranks
  // nothing, so `ask` is refused as surely as `auto`).

  const POSTURE = 'station_control_posture_not_allowed';
  /**
   * The option keys the matrix drives, written out rather than read from
   * `POSTURE_OPTION_KEYS`, so dropping a key from the source fails its row.
   */
  const POSTURE_OPTION_KEY_LITERALS = [
    'approvalMode',
    'mode',
    'permissionMode',
    'autoMode',
  ] as const;
  /** The posture each route's body can carry, by field path. */
  const withOptions = (key: string) =>
    ({
      approvalMode: 'auto',
      mode: 'acceptEdits',
      permissionMode: 'plan',
      autoMode: false,
    })[key];
  const optionVariants = (
    path: string,
    place: (options: Record<string, unknown>) => Record<string, unknown>,
  ): Record<string, Record<string, unknown>> =>
    Object.fromEntries([
      ...POSTURE_OPTION_KEY_LITERALS.map((key) => [
        `${path}.${key}`,
        place({ [key]: withOptions(key) }),
      ]),
      // A posture beside an ordinary option is still a posture.
      [
        `${path}.approvalMode (with effort)`,
        place({ effort: 'high', approvalMode: 'auto' }),
      ],
      [
        `${path}.autoMode (with effort)`,
        place({ effort: 'high', autoMode: false }),
      ],
      [
        `${path}.approvalMode (with speed)`,
        place({ serviceTier: 'ultrafast', approvalMode: 'auto' }),
      ],
    ]);
  const pickVariants = {
    'setApprovalMode (ask)': {
      setApprovalMode: 'ask',
      setApprovalModeBasedOn: null,
    },
    'setApprovalMode (connection-default)': {
      setApprovalMode: 'connection-default',
      setApprovalModeBasedOn: null,
    },
    // A person's approval hint (`recordPersonalApprovalDefault`): an agent's
    // dispatch carries no person's default.
    'personalApprovalDefault (auto)': { personalApprovalDefault: 'auto' },
  };
  const NEW_IN_P = { agent: 'writer', workspace: P };
  const DELEGATION = {
    mode: 'isolated-child',
    depth: 1,
    maxDepth: 2,
    parentAgentSlug: 'writer',
    rootAgentSlug: 'writer',
  };
  const POSTURE_ROUTES: Record<
    string,
    {
      path: string;
      base: Record<string, unknown>;
      variants: Record<string, Record<string, unknown>>;
    }
  > = {
    'POST /chat': {
      path: '/api/orchestration/chat',
      base: { message: 'go', target: NEW_IN_P },
      variants: {
        ...pickVariants,
        ...optionVariants('target.model.options', (options) => ({
          target: { ...NEW_IN_P, model: { options } },
        })),
      },
    },
    'POST /chat/background': {
      path: '/api/orchestration/chat/background',
      base: { message: 'go', target: NEW_IN_P },
      variants: {
        ...pickVariants,
        ...optionVariants('target.model.options', (options) => ({
          target: { ...NEW_IN_P, model: { options } },
        })),
      },
    },
    'POST /chat/delegated': {
      path: '/api/orchestration/chat/delegated',
      base: { message: 'go', target: NEW_IN_P, delegation: DELEGATION },
      variants: {
        ...pickVariants,
        ...optionVariants('target.model.options', (options) => ({
          target: { ...NEW_IN_P, model: { options } },
        })),
      },
    },
    'POST /chat/:conversationId/continue': {
      path: '/api/orchestration/chat/op-thread-a/continue',
      base: { message: 'go' },
      variants: {
        ...pickVariants,
        ...optionVariants('model.options', (options) => ({
          model: { options },
        })),
      },
    },
    'POST /delegations': {
      path: '/api/orchestration/delegations',
      base: { prompt: 'go', target: NEW_IN_P },
      variants: optionVariants('target.model.options', (options) => ({
        target: { ...NEW_IN_P, model: { options } },
      })),
    },
    'POST /delegations/:taskId/continue': {
      path: '/api/orchestration/delegations/op-thread-a/continue',
      base: { message: 'go' },
      variants: optionVariants('modelOptions', (modelOptions) => ({
        modelOptions,
      })),
    },
  };

  test.each(Object.keys(POSTURE_ROUTES))(
    '%s: a posture is refused for every caller but a bound operator and the operator UI',
    async (route) => {
      const { base } = await setup();
      const { path, base: body, variants } = POSTURE_ROUTES[route]!;
      const callers: Array<[string, () => Record<string, string>, string]> = [
        ['bearer-exposed', as('bearer-exposed', 'op-caller-a'), POSTURE],
        ['delegated-custody', as('delegated-custody', 'op-caller-a'), POSTURE],
        // Another person is a Project member now, and a
        // member's Agent turn is not available yet (#3277): a new dispatch
        // finds no Agent its audience admits, a continue is refused as a
        // member turn. Neither reaches the posture check.
        [
          'bound, another person',
          as('bound', 'person-caller-a'),
          route.includes('continue')
            ? 'not reached (403 member_agent_turns_unavailable)'
            : 'not reached (404 )',
        ],
        ['raw token', () => internal(), 'station_control_caller_required'],
        ['bound operator', as('bound', 'op-caller-a'), 'reached'],
        ['operator UI', () => operatorUi, 'reached'],
      ];
      const rows: string[][] = [];
      for (const [field, carried] of Object.entries(variants))
        for (const [label, headers, expected] of callers)
          rows.push([
            field,
            label,
            await outcome(base, path, headers(), { ...body, ...carried }),
            expected,
          ]);
      // Without a posture, nothing here refuses (the raw token is the
      // guard's: no dispatch for a caller-less request, decision 4).
      for (const [label, headers, expected] of [
        ['bearer-exposed', as('bearer-exposed', 'op-caller-a'), 'reached'],
        [
          'delegated-custody',
          as('delegated-custody', 'op-caller-a'),
          'reached',
        ],
        ['raw token', () => internal(), 'station_control_caller_required'],
        ['bound operator', as('bound', 'op-caller-a'), 'reached'],
        ['operator UI', () => operatorUi, 'reached'],
      ] as const)
        rows.push([
          'no posture',
          label,
          await outcome(base, path, headers(), body),
          expected,
        ]);
      for (const [field, label, actual, expected] of rows)
        expect([field, label, actual]).toEqual([field, label, expected]);
    },
  );

  test('a foreground speed choice reaches dispatch without an approval override', async () => {
    const { base } = await setup();
    expect(
      await outcome(
        base,
        '/api/orchestration/chat',
        as('bearer-exposed', 'op-caller-a')(),
        {
          message: 'go',
          target: {
            ...NEW_IN_P,
            model: { options: { serviceTier: 'ultrafast' } },
          },
        },
      ),
    ).toBe('reached');
  });

  /**
   * Fields of the dispatch bodies whose names speak of approvals or modes,
   * and every open option bag, must be a posture field the matrix above
   * refuses or a reviewed exception. A field added to these schemas later
   * fails here until it is classified.
   */
  test('every posture-like field of the dispatch bodies is refused or a reviewed exception', () => {
    // Case-sensitive on `Mode`, so `model` and `modelOptions` are not
    // mistaken for one; a bare `mode` field is.
    const SUSPECT =
      /approv|Approv|permission|Permission|posture|Posture|sandbox|Sandbox|bypass|Bypass|trust|Trust|autonom|Autonom|unattended|Unattended|yolo|unsafe|Unsafe|danger|Danger|^mode$|Mode/;
    const REVIEWED: Record<string, string> = {
      // The basis of a pick; meaningless without `setApprovalMode`.
      setApprovalModeBasedOn: 'basis only',
      // The delegation shape (`isolated-child`), not an approval mode.
      'delegation.mode': 'delegation shape',
      // Only tightens, and a verified caller's claimed delegation is not
      // read at all: it is rebuilt from the caller
      // (`createRequestDelegationResolver`, `deriveCallerChildDelegation`).
      'delegation.denyApprovals': 'tightens; attested claims only',
      // An execution-preparation requirement (#2875), not an approval mode:
      // it only narrows. The receiver refuses unless its own checkout is at
      // the named version, and any mode but `existing-realization` is a
      // typed refusal (`execution-preparation.ts`).
      'target.workspace.preparation.mode': 'preparation requirement; narrows',
    };
    // Open bags that no engine reads as an option. A bag listed here is
    // user data, never applied to the engine's settings.
    const REVIEWED_BAGS: Record<string, string> = {
      // Keyed by the selected skill's declared input ids (an undeclared key
      // is refused in `skill-experience-runtime.ts`) and embedded in the
      // prompt as "user data"; values are strings or attachment indices and
      // are never read as an approval mode or a model option.
      'skillExperience.inputs': 'skill input data, declared ids only',
      'skillExperience.attachmentInputs':
        'attachment indices, declared ids only',
    };
    const fieldsOf = (route: string): ReadonlySet<string> =>
      new Set(
        Object.keys(POSTURE_ROUTES[route]!.variants).map((field) =>
          field.replace(/ \(.*\)$/, ''),
        ),
      );
    const refused: Record<string, ReadonlySet<string>> = {
      foreground: fieldsOf('POST /chat'),
      continueForeground: fieldsOf('POST /chat/:conversationId/continue'),
      delegate: fieldsOf('POST /delegations'),
      continueDelegated: fieldsOf('POST /delegations/:taskId/continue'),
      // No tool reaches the handoff route; its check, on the same fields as
      // `/chat`, is driven in `handoff-posture.routes.test.ts`. Borrowing the
      // `/chat` fields relies on `conversationHandoffSchema` extending
      // `foregroundMessageObjectSchema` (the walk below still visits every
      // handoff field, so one it adds is checked).
      handoff: fieldsOf('POST /chat'),
    };
    const schemas: Record<string, z.ZodTypeAny> = {
      foreground: foregroundMessageObjectSchema,
      continueForeground: continueForegroundMessageSchema,
      delegate: delegateTaskSchema,
      continueDelegated: continueDelegatedTaskBodySchema,
      handoff: conversationHandoffSchema,
    };
    type Def = {
      typeName?: string;
      innerType?: z.ZodTypeAny;
      schema?: z.ZodTypeAny;
      type?: z.ZodTypeAny;
    };
    const defOf = (schema: z.ZodTypeAny) =>
      (schema as unknown as { _def: Def })._def;
    const collect = (
      schema: z.ZodTypeAny,
      path: string,
      out: { path: string; bag: boolean }[],
    ): void => {
      const def = defOf(schema);
      switch (def.typeName) {
        case 'ZodOptional':
        case 'ZodNullable':
        case 'ZodDefault':
          if (def.innerType) collect(def.innerType, path, out);
          return;
        case 'ZodEffects':
          if (def.schema) collect(def.schema, path, out);
          return;
        case 'ZodObject':
          for (const [key, value] of Object.entries(
            (schema as unknown as { shape: Record<string, z.ZodTypeAny> })
              .shape,
          )) {
            const child = path ? `${path}.${key}` : key;
            out.push({ path: child, bag: false });
            collect(value, child, out);
          }
          return;
        case 'ZodUnion':
        case 'ZodDiscriminatedUnion':
          for (const option of (
            schema as unknown as {
              options: z.ZodTypeAny[];
            }
          ).options)
            collect(option, path, out);
          return;
        case 'ZodArray':
          if (def.type) collect(def.type, `${path}[]`, out);
          return;
        case 'ZodRecord':
          out.push({ path, bag: true });
          return;
        default:
          return;
      }
    };
    const unclassified: string[] = [];
    for (const [name, schema] of Object.entries(schemas)) {
      const fields: { path: string; bag: boolean }[] = [];
      collect(schema, '', fields);
      expect([name, fields.length > 0]).toEqual([name, true]);
      const declared = refused[name]!;
      const bags = new Set(
        [...declared].map((field) => field.replace(/\.[^.]+$/, '')),
      );
      for (const { path, bag } of fields) {
        if (bag) {
          if (!bags.has(path) && !Object.hasOwn(REVIEWED_BAGS, path))
            unclassified.push(`${name}: open bag ${path}`);
          continue;
        }
        const leaf = path.split('.').at(-1)!;
        if (!SUSPECT.test(leaf) || Object.hasOwn(REVIEWED, path)) continue;
        if (!declared.has(path)) unclassified.push(`${name}: ${path}`);
      }
    }
    expect(unclassified).toEqual([]);

    // Every option key an engine applies is a refused posture key or a
    // reviewed non-posture one.
    const NOT_POSTURE = new Set([
      'effort',
      'reasoningEffort',
      'thinking',
      'fastMode',
      // Codex service routing/billing, applied by mapServiceTier, grants no tool permissions.
      'serviceTier',
    ]);
    const posture = new Set<string>(POSTURE_OPTION_KEYS);
    const optionKeys = new Set(
      Object.values(PROVIDER_MODEL_OPTION_SUPPORT).flat(),
    );
    expect(optionKeys.size).toBeGreaterThan(0);
    expect(
      [...optionKeys].filter(
        (key) => !posture.has(key) && !NOT_POSTURE.has(key),
      ),
    ).toEqual([]);
  });
});
