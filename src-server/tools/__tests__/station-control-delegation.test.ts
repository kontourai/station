import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { agentId, engineId } from '@kontourai/station-contracts/agent-identity';
import { environmentId } from '@kontourai/station-contracts/execution-target';
import {
  PORTABLE_EXECUTION_CONSENT_METADATA_KEY,
  PROVIDER_SESSION_START_FAILED_CODE,
} from '@kontourai/station-contracts/provider';
import { RESOURCE_ENGINE_START_CANCELLED_CODE } from '@kontourai/station-contracts/provider-failure';
import { viewedContentPreimage } from '@kontourai/station-contracts/runtime-event-content';
import type {
  CanonicalRuntimeEvent,
  TokenUsageUpdatedEvent,
  TurnDispatchOrigin,
} from '@kontourai/station-contracts/runtime-events';
import {
  INTERNAL_SESSION_READ_SCOPE,
  parseHostedTenantRegistry,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { testUsesOwnerIds } from '../../__test-utils__/station-owner.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSessionStartInput,
} from '../../providers/adapter-shape.js';
import { SessionStartRefusedError } from '../../providers/adapter-shape.js';
import { AsyncEventQueue } from '../../providers/sessions/async-event-queue.js';
import { createOrchestrationRoutes } from '../../routes/orchestration/orchestration.js';
import { createStationControlDispatchScope } from '../../runtime/mcp/station-control-dispatch-scope.js';
import { delegationGrantSettingsSchema } from '../../security/confinement/delegation-grants.js';
import { bindStationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import { createRuntimeResourcePostureController } from '../../services/infra/resource-posture.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import type { ForegroundInvocationAdmission } from '../../services/orchestration/foreground-invocation-admission.js';
import { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { ReceiverExecutionRefusal } from '../../services/projects/project-contribution-service.js';

import { SpawnGitCommandRunner } from '../../services/projects/worktree-provisioning-service.js';
import { execGit } from '../../utils/git-exec.js';

/**
 * #2377 slice C2b: another Station is reached only through the one remote
 * seam runtime composition passes to these functions. This suite exercises
 * the SERVER side of a cross-Station call (the route's forward), so every
 * exported entry point is called with a real `RemoteStationForwarder` over
 * this fixture: the saved SSH profile `installRemoteStationFetch` describes,
 * else the peer credential for `environment-remote`. A tool's own call (no
 * forwarder) relays to this Station's route instead; that path is pinned in
 * `station-control-delegation-relay.test.ts`.
 */
const remoteFixture = vi.hoisted(() => ({
  claimHome: '',
  ssh: undefined as
    | undefined
    | {
        profile: Record<string, unknown>;
        state: { phase: 'connected'; localUrl: string };
      },
}));

vi.mock('../station-control-delegation.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../station-control-delegation.js')>();
  const { createRemoteStationForwarder } = await import(
    '../../services/remote-stations/remote-station-forwarder.js'
  );
  const remote = createRemoteStationForwarder({
    ssh: {
      list: () => (remoteFixture.ssh ? [remoteFixture.ssh as never] : []),
      connect: async () => remoteFixture.ssh as never,
    },
    peers: {
      get: (environmentId: string) =>
        environmentId === 'environment-remote'
          ? {
              environmentId,
              apiBase: 'http://127.0.0.1:45123',
              scope: 'orchestration:read orchestration:operate',
              credential: 'peer-secret',
              label: 'Station B',
              createdAt: 0,
              updatedAt: 0,
            }
          : null,
    },
  });
  const { FileDelegationAttemptClaimStore } = await import(
    '../../services/orchestration/delegation-attempt-claim-store.js'
  );
  type Remote = typeof remote;
  return {
    ...actual,
    discoverDelegationOptions: (input: never, r?: Remote) =>
      actual.discoverDelegationOptions(input, r ?? remote),
    delegateTask: (
      input: Parameters<typeof actual.delegateTask>[0],
      service?: never,
      r?: Remote,
      readGrants?: Parameters<typeof actual.delegateTask>[3],
      operatorOnlyAgent?: Parameters<typeof actual.delegateTask>[4],
    ) =>
      actual.delegateTask(
        {
          ...input,
          userId:
            input.userId ??
            input.readAuthority?.userId ??
            'delegation-test-user',
          delegationAttemptClaimStore:
            input.delegationAttemptClaimStore ??
            new FileDelegationAttemptClaimStore(remoteFixture.claimHome),
        },
        service,
        r ?? remote,
        readGrants,
        operatorOnlyAgent,
      ),
    executeExecutionTargetMessage: (
      input: never,
      service?: never,
      admission?: never,
      r?: Remote,
    ) =>
      actual.executeExecutionTargetMessage(
        input,
        service,
        admission,
        r ?? remote,
      ),
    continueExecutionTargetMessage: (
      input: never,
      service?: never,
      r?: Remote,
    ) => actual.continueExecutionTargetMessage(input, service, r ?? remote),
    continueDelegatedTask: (input: never, service?: never, r?: Remote) =>
      actual.continueDelegatedTask(input, service, r ?? remote),
    respondToDelegatedTaskRequest: (
      input: never,
      service?: never,
      r?: Remote,
    ) => actual.respondToDelegatedTaskRequest(input, service, r ?? remote),
    interruptDelegatedTask: (input: never, service?: never, r?: Remote) =>
      actual.interruptDelegatedTask(input, service, r ?? remote),
    listDelegatedTasks: (input: never, service?: never, r?: Remote) =>
      actual.listDelegatedTasks(input, service, r ?? remote),
    observeDelegatedTask: (input: never, service?: never, r?: Remote) =>
      actual.observeDelegatedTask(input, service, r ?? remote),
    observeDelegatedTaskEvents: (input: never, service?: never, r?: Remote) =>
      actual.observeDelegatedTaskEvents(input, service, r ?? remote),
    refreshPeerDelegationActivity: (input: never, service: never, r?: Remote) =>
      actual.refreshPeerDelegationActivity(input, service, r ?? remote),
  };
});

beforeEach(() => {
  remoteFixture.ssh = undefined;
  remoteFixture.claimHome = makeTempDir('delegation-runtime-claims-');
});

process.env.STATION_API_BASE = 'http://control-delegation.test';
process.env.STATION_INTERNAL_API_TOKEN = 'internal-test-token';

const CURRENT_API = 'http://control-delegation.test';
const makeTempDir = trackTempDirs();
const REMOTE_API = 'http://127.0.0.1:45123';
const fetchMock = vi.fn<typeof fetch>();

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function bodyOf(call: Parameters<typeof fetch>) {
  return JSON.parse(String(call[1]?.body)) as Record<string, unknown>;
}

function currentTarget(agent = 'reviewer') {
  return {
    environment: { kind: 'current' as const },
    agent: agentId(agent),
  };
}

function savedTarget(agent = 'codex') {
  return {
    environment: {
      kind: 'saved' as const,
      id: environmentId('environment-remote'),
    },
    agent: agentId(agent),
  };
}

function delegationHandle(overrides: Record<string, unknown> = {}) {
  return {
    taskId: 'task-1',
    sessionId: 'task-1',
    status: 'dispatched',
    environment: {
      id: 'environment-current',
      name: 'Current environment',
      kind: 'current',
    },
    target: { kind: 'agent', id: 'reviewer' },
    resolution: {
      schemaVersion: 'station.execution-resolution/v1',
      resolvedAt: '2026-08-01T00:00:00.000Z',
      environmentId: 'environment-current',
      agentId: 'reviewer',
      engine: { kind: 'station' },
      provider: 'station-agent',
      modelLaunchPlan: {
        kind: 'engine-selected',
        evidence: 'adapter-declared',
      },
    },
    ...overrides,
  };
}

function foregroundHandle(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: 'conversation-1',
    sessionId: 'conversation-1',
    providerTurnId: 'provider-turn-1',
    target: { kind: 'agent', id: 'codex' },
    resolution: {
      schemaVersion: 'station.execution-resolution/v1',
      resolvedAt: '2026-08-01T00:00:00.000Z',
      environmentId: 'environment-remote',
      agentId: 'codex',
      engine: { kind: 'connection', connectionId: 'codex' },
      provider: 'codex',
      modelLaunchPlan: {
        kind: 'engine-selected',
        evidence: 'adapter-declared',
      },
    },
    ...overrides,
  };
}

function localService() {
  const sessionCommands = {
    execute: vi.fn(
      async (command: Record<string, unknown>, _context: unknown) => ({
        status: 'accepted' as const,
        receipt: { commandId: 'command-1', status: 'accepted' },
        session: command,
      }),
    ),
  };
  const startSessionInternal = vi.fn(
    async (
      command: Record<string, unknown>,
      context: unknown,
      _internal?: unknown,
    ) => sessionCommands.execute(command, context),
  );
  return {
    readPendingConversationSubmission: vi.fn(() => undefined),
    inspectTurnDelivery: vi.fn(() => ({ outcome: 'not-received' as const })),
    prepareInitialConversationForkContext: vi.fn(() => undefined),
    assertConversationForkContextEnvironment: vi.fn(() => undefined),
    readSession: vi.fn(async (_sessionId?: string) => null),
    currentConversationSessionId: vi.fn(
      (conversationId: string) => conversationId,
    ),
    ownerWritesInSomebodyElses: vi.fn(() => false),
    // Every conversation a test names already has a Session, unless a test
    // says it is new.
    conversationSessionIds: vi.fn((conversationId: string) => [conversationId]),
    // #4512: an ordinary conversation's Session works for its person.
    sessionDispatchFacts: vi.fn((_threadId: string) => ({
      taskBound: false,
      delegatedChild: false,
      priorOrigin: (): TurnDispatchOrigin => 'interactive',
    })),
    getProviderAdapter: vi.fn(() => ({
      metadata: {
        modelLaunch: {
          defaultAtStart: 'engine-selected',
          omissionAtResume: 'engine-selected',
          omissionPerTurn: 'engine-selected',
          overrideAtStart: true,
          overrideAtResume: true,
          overridePerTurn: true,
        },
      },
    })),
    dispatchWithReceipt: vi.fn(
      async (
        command: Record<string, unknown>,
        _context?: unknown,
        _internal?: unknown,
      ) => ({
        receipt: { commandId: 'command-1', status: 'accepted' },
        result:
          command.type === 'sendTurn'
            ? { turnId: 'provider-turn-local' }
            : command,
      }),
    ),
    sessionCommands,
    startSessionInternal,
  };
}

function foregroundAdmission(): ForegroundInvocationAdmission {
  return {
    agentId: agentId('reviewer'),
    agentSpec: { name: 'Captured reviewer', prompt: 'Captured instructions' },
    project: {
      id: 'project-id-workspace',
      slug: 'workspace',
      name: 'Workspace',
      workingDirectory: '/tmp/workspace',
      createdAt: '2026-09-04T00:00:00.000Z',
      updatedAt: '2026-09-04T00:00:00.000Z',
    },
    // The captured mode this admission was minted with (#2144 slice 2).
    // Shared here: this fixture's project names no workspace mode and the
    // fixture Station has no default.
    workspaceIsolationMode: 'shared',
    message: 'Captured host action body',
    invoke: vi.fn(async (_phase, _actual, effect) => effect()),
  };
}

/** Minimal provider adapter for the real-lineage continuation test: only
 * startSession and sendTurn behavior matter; everything else is inert. */
class ContinuationFakeAdapter implements ProviderAdapterShape {
  readonly provider: 'claude' | 'station-agent';
  readonly sessions = new Map<
    string,
    {
      provider: 'claude' | 'station-agent';
      threadId: string;
      status: 'ready';
      createdAt: string;
      updatedAt: string;
    }
  >();
  private readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  private readonly startedThreadIds: string[] = [];
  readonly startSession = vi.fn(async (input: ProviderSessionStartInput) => {
    this.startedThreadIds.push(input.threadId);
    const session = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready' as const,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.sessions.set(input.threadId, session);
    // Like the real adapter, publish the server-owned start metadata used
    // to authorize native history; a session row alone has no Agent binding.
    this.events.push({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      method: 'session.started',
      createdAt: session.createdAt,
      metadata: input.metadata,
    });
    return session;
  });
  readonly sendTurn = vi.fn(async (input: { threadId: string }) => ({
    threadId: input.threadId,
    turnId: 'claude-turn',
  }));
  readonly interruptTurn = vi.fn(async () => ({
    outcome: 'no-active-turn' as const,
  }));
  readonly steerTurn = vi.fn(async () => undefined);
  readonly respondToRequest = vi.fn(async () => undefined);
  startedSessionThreadIds() {
    return this.startedThreadIds;
  }

  async listSessions() {
    return [...this.sessions.values()];
  }
  async hasSession(threadId: string) {
    return this.sessions.has(threadId);
  }
  async discardSession(threadId: string) {
    this.sessions.delete(threadId);
  }
  async stopSession(threadId: string) {
    this.sessions.delete(threadId);
  }
  async stopAll() {
    this.sessions.clear();
  }
  async getPrerequisites() {
    return [];
  }
  streamEvents(options?: { signal?: AbortSignal }) {
    return this.events.iterable(options);
  }
  readonly metadata: ProviderAdapterMetadata;

  constructor(provider: 'claude' | 'station-agent') {
    this.provider = provider;
    this.metadata = {
      displayName: `${provider} Runtime`,
      description: `${provider} adapter for tests`,
      capabilities: ['agent-runtime'],
      engineId: engineId(provider),
      builtin: true,
      // archive#980 shape (mirrors the orchestration-service test fake): the
      // private station-agent adapter carries the real engineId 'station'.
      ...(provider === 'station-agent'
        ? { engineId: engineId('station') }
        : {}),
      modelLaunch: {
        defaultAtStart: 'engine-selected',
        omissionAtResume: 'engine-selected',
        omissionPerTurn: 'engine-selected',
        overrideAtStart: true,
        overrideAtResume: true,
        overridePerTurn: true,
      },
    };
  }
}

const hostedRegistry = parseHostedTenantRegistry({
  schemaVersion: 1,
  tenants: [
    { id: 'alpha', authority: 'alpha.station.test' },
    { id: 'bravo', authority: 'bravo.station.test' },
  ],
});

function hostedAuthority(tenant: 'alpha' | 'bravo' | undefined) {
  return sessionReadAuthorityFromRequest(
    'shared-user',
    tenant
      ? {
          tenantId: hostedRegistry.tenants.find((entry) => entry.id === tenant)!
            .id,
        }
      : undefined,
    hostedRegistry,
  );
}

function localDelegatedTaskService(
  lifecycleState = 'running',
  provider?: string,
) {
  const session = {
    threadId: 'task-alpha',
    lifecycleState,
    ...(provider ? { provider } : {}),
    eventCount: 2,
    delegation: {
      taskId: 'task-alpha',
      environmentId: 'environment-current',
      environmentName: 'Current environment',
      targetKind: 'agent',
      targetId: 'reviewer',
    },
  };
  const events = [
    {
      method: 'session.configured',
      metadata: {
        taskId: 'task-alpha',
        environmentId: 'environment-current',
        environmentName: 'Current environment',
        targetKind: 'agent',
        targetId: 'reviewer',
        userId: 'shared-user',
      },
    },
    {
      method: 'request.opened',
      requestId: 'request-alpha',
      requestType: 'approval',
      allowedDecisions: approvalDecisions({ includeCancel: true }),
    },
  ];
  const detail = { session, events };
  const canRead = (authority: {
    tenantExecutionContext?: { tenantId: string };
  }) => authority.tenantExecutionContext?.tenantId === 'alpha';
  return {
    readPendingConversationSubmission: vi.fn(() => undefined),
    inspectTurnDelivery: vi.fn(() => ({ outcome: 'not-received' as const })),
    prepareInitialConversationForkContext: vi.fn(() => undefined),
    assertConversationForkContextEnvironment: vi.fn(() => undefined),
    listSessionReadModel: vi.fn(async (authority) =>
      canRead(authority) ? [session] : [],
    ),
    readSession: vi.fn(async (_taskId, authority) =>
      canRead(authority) ? detail : null,
    ),
    readCurrentConversationSession: vi.fn(async (_conversationId, authority) =>
      canRead(authority) ? detail : null,
    ),
    currentConversationSessionId: vi.fn(() => 'task-alpha'),
    ownerWritesInSomebodyElses: vi.fn(() => false),
    reservedConversationHandoff: vi.fn(() => undefined),
    resolveConversationContinuation: vi.fn(async () => ({
      sessionId:
        lifecycleState === 'completed'
          ? 'task-alpha:session:child-1'
          : 'task-alpha',
      startRequired: lifecycleState === 'completed',
    })),
    startSessionInternal: vi.fn(async (command) => ({
      status: 'accepted',
      // Every SessionCommandOutcome variant carries a receipt; archive#4232 made the
      // foreground seam read `receipt.commandId`, so a double that omits it
      // no longer models the real contract.
      receipt: { commandId: 'start-command-1', status: 'accepted' },
      session: { threadId: command.input.threadId },
    })),
    getProviderAdapter: vi.fn(() => undefined),
    readSessionEventPage: vi.fn(async (_taskId, { authority }) =>
      canRead(authority)
        ? {
            session,
            events: events.map((event, index) => ({
              sequence: index + 1,
              event,
            })),
            nextSequence: 2,
            hasMore: false,
          }
        : null,
    ),
    dispatchWithReceipt: vi.fn(async (command: Record<string, unknown>) => ({
      receipt: { commandId: 'command-1', status: 'accepted' },
      result:
        command.type === 'sendTurn'
          ? { turnId: 'provider-turn-local' }
          : command,
    })),
  };
}

function installCurrentStationFetch(projectDirectory?: string) {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === `${CURRENT_API}/.well-known/station/v1`) {
      return json({ environmentId: 'environment-current' });
    }
    if (url === `${CURRENT_API}/api/agents/reviewer`) {
      return json({
        success: true,
        data: { slug: 'reviewer', name: 'Reviewer', available: true },
      });
    }
    if (projectDirectory && url === `${CURRENT_API}/api/projects/workspace`) {
      return json({
        success: true,
        data: { workingDirectory: projectDirectory },
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
}

function installRemoteStationFetch(
  canonicalPath:
    | '/api/orchestration/delegations'
    | '/api/orchestration/chat'
    | '/api/orchestration/chat/delegated'
    | '/api/orchestration/chat/background'
    | '/api/orchestration/chat/conversation-1/continue',
  responseData: unknown,
  discovery?: {
    workingDirectory: string;
    remoteHome?: string | null;
    verifiedProjectPath?: string;
    projects?: Record<string, string>;
    existingSessionCwd?: string;
  },
) {
  remoteFixture.ssh = {
    profile: {
      id: 'profile-1',
      name: 'Home media',
      environmentId: 'environment-remote',
      remoteHome:
        discovery && 'remoteHome' in discovery
          ? discovery.remoteHome
          : '/home/user',
      verifiedProjectPath: discovery?.verifiedProjectPath ?? '/srv/station',
    },
    state: { phase: 'connected', localUrl: REMOTE_API },
  };
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === `${CURRENT_API}/.well-known/station/v1`) {
      return json({ environmentId: 'environment-current' });
    }
    const projectPrefix = `${REMOTE_API}/api/projects/`;
    const projectSlug = url.startsWith(projectPrefix)
      ? decodeURIComponent(url.slice(projectPrefix.length))
      : undefined;
    const workingDirectory = projectSlug
      ? (discovery?.projects?.[projectSlug] ??
        (projectSlug === 'workspace' ? discovery?.workingDirectory : undefined))
      : undefined;
    if (workingDirectory) {
      return json({
        success: true,
        data: { workingDirectory },
      });
    }
    if (
      discovery?.existingSessionCwd &&
      url === `${REMOTE_API}/api/orchestration/sessions/conversation-1`
    ) {
      return json({
        success: true,
        data: {
          session: { cwd: discovery.existingSessionCwd },
          events: [],
        },
      });
    }
    if (discovery && url === `${REMOTE_API}/api/connections/agents`) {
      return json({ success: true, data: [] });
    }
    if (discovery && url === `${REMOTE_API}/api/connections/models`) {
      return json({ success: true, data: [] });
    }
    if (discovery && url === `${REMOTE_API}/api/agents`) {
      return json({ success: true, data: [] });
    }
    if (url === `${REMOTE_API}${canonicalPath}`) {
      return json({ success: true, data: responseData });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
}

const delegatedWorktreeTarget = {
  target: {
    ...currentTarget(),
    workspace: { kind: 'project' as const, projectSlug: 'workspace' },
  },
};

async function worktreeExecutionFixture(
  resourcePosture?: ReturnType<typeof createRuntimeResourcePostureController>,
) {
  const root = realpathSync(makeTempDir('delegate-worktree-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = async (...args: string[]) =>
    (await execGit(args, { cwd: repo })).stdout;
  await git('init', '--quiet');
  await git(
    '-c',
    'user.name=Station Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '--allow-empty',
    '-m',
    'base',
  );
  const head = await git('rev-parse', 'HEAD');
  const status = await git('status', '--porcelain');
  installCurrentStationFetch(repo);
  const adapter = new ContinuationFakeAdapter('station-agent');
  const eventStore = new EventStore(join(root, 'orchestration.sqlite'));
  const service = new OrchestrationService({
    adapterRegistry: {
      register() {},
      get: (provider) => (provider === adapter.provider ? adapter : undefined),
      list: () => [adapter],
    },
    eventBus: new EventBus(),
    eventStore,
    resourcePosture,
    listProjects: () => [{ slug: 'workspace', workingDirectory: repo }],
    resolveStationDefaultWorkspaceIsolation: async () => 'worktree',
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  service.initialize();
  return { root, repo, git, head, status, adapter, service, eventStore };
}

async function delegatedWorktreeRoutes(
  service: OrchestrationService,
  scope?: ReturnType<typeof createStationControlDispatchScope>,
) {
  const { delegateTask } = await import('../station-control-delegation.js');
  return createOrchestrationRoutes(service, {
    eventBus: new EventBus(),
    logger: { debug: vi.fn() },
    getUserId: () => 'worktree-owner',
    delegateTask: (input) => delegateTask(input, service),
    ...(scope ? { stationControlDispatchScope: scope } : {}),
  });
}

function requestDelegatedWorktree(app: Pick<Hono, 'request'>) {
  return app.request('/delegations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...delegatedWorktreeTarget,
      prompt: 'Run in an isolated checkout',
      clientTurnId: 'delegate-worktree',
    }),
  });
}

describe('Station Control canonical Environment + Agent execution', () => {
  // The worktree fixture's user stands for the Station's owner.
  testUsesOwnerIds('worktree-owner');
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  test('discovers only ready receiver providers for the Station engine', async () => {
    installRemoteStationFetch(
      '/api/orchestration/delegations',
      {},
      { workingDirectory: '/srv/station' },
    );
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${REMOTE_API}/api/agents`)
        return json({
          success: true,
          data: [
            {
              slug: 'station',
              name: 'Station Assistant',
              executionDefault: true,
            },
          ],
        });
      if (url === `${REMOTE_API}/api/connections/models`)
        return json({
          success: true,
          data: [
            {
              kind: 'model',
              enabled: true,
              status: 'ready',
              config: {
                modelOptions: [
                  {
                    id: 'receiver-model',
                    name: 'Receiver model',
                    originalId: 'receiver-model',
                    apiKey: 'must-not-leak',
                  },
                ],
              },
            },
            {
              kind: 'model',
              enabled: false,
              status: 'ready',
              config: { modelOptions: [{ id: 'disabled-model' }] },
            },
            {
              kind: 'model',
              enabled: true,
              status: 'error',
              config: { modelOptions: [{ id: 'broken-model' }] },
            },
          ],
        });
      return original(input, init);
    });
    const { discoverDelegationOptions } = await import(
      '../station-control-delegation.js'
    );
    const catalog = await discoverDelegationOptions({
      environmentId: 'environment-remote',
    });
    expect(catalog.targets[0]?.models).toEqual([
      {
        id: 'receiver-model',
        name: 'Receiver model',
        originalId: 'receiver-model',
      },
    ]);
    expect(catalog.targets[0]?.capabilities.modelSelection).toBe(true);
    expect(catalog.targets[0]?.engineId).toBe('station');
    expect(JSON.stringify(catalog)).not.toContain('must-not-leak');
  });

  // #2266: a Muse connection whose catalog is empty can still apply an
  // explicit selector. Discovery reads that from the adapter's declared
  // launch capability, carried on the connection view the real inspector
  // builds over a real (serve) MuseAdapter whose `model/list` was empty.
  test('a Muse target with an empty live catalog still offers model selection (#2266)', async () => {
    const { MuseAdapter } = await import(
      '../../providers/adapters/muse-adapter.js'
    );
    const { FakeMuseServeHost, loadMuseServeCapture } = await import(
      '../../providers/__tests__/muse-serve-replay.js'
    );
    const { createConnectionInspector } = await import(
      '../../services/connections/connection-inspector.js'
    );
    const { setProviderAdapterRegistrationProvenance } = await import(
      '../../providers/adapter-shape.js'
    );
    const { engineConnectionId } = await import(
      '@kontourai/station-contracts/agent-identity'
    );
    const initialize = loadMuseServeCapture('steer').find(
      (frame) =>
        frame.dir === 's2c' &&
        (frame.msg.result as { schema?: unknown } | undefined)?.schema,
    )!.msg.result;
    const muse = new MuseAdapter({
      serve: {
        spawnHost: () => {
          const host = new FakeMuseServeHost(['serve']);
          void (async () => {
            const consumed = new Set<unknown>();
            for (const [method, result] of [
              ['initialize', initialize],
              [
                'model/list',
                {
                  providerId: 'meta',
                  profileId: null,
                  source: 'bundledCatalog',
                  models: [],
                },
              ],
            ] as const) {
              const request = await host.nextRequest(
                method,
                consumed as Set<never>,
              );
              consumed.add(request);
              host.writeFrame({ jsonrpc: '2.0', id: request.id, result });
            }
          })().catch(() => {});
          return { process: host };
        },
        terminateHost: async (spawned) => {
          (spawned.process as InstanceType<typeof FakeMuseServeHost>).exit(0);
        },
      },
      findBinary: () => '/usr/local/bin/muse',
      runCommand: async () => ({ code: 0, stdout: 'muse 1.4.18', stderr: '' }),
      credentialFileExists: () => true,
      env: {},
    });
    setProviderAdapterRegistrationProvenance(muse, 'builtin');
    const inspection = (await createConnectionInspector({
      adapters: () => [muse],
      appConfig: () => ({ agentConnections: {} }) as never,
      acpConnections: () => [],
      acpStatus: () => ({}),
      publicConnection: (runtimeId) => ({
        id: engineConnectionId('muse'),
        engineId: runtimeId,
      }),
      now: () => Date.parse('2026-11-13T00:00:00.000Z'),
    }).inspect({ kind: 'runtime-capability-inventory' })) as unknown as {
      connections: Array<Record<string, unknown>>;
    };
    const view = inspection.connections[0]!;
    expect(view.runtimeCatalog).toMatchObject({ source: 'live', models: [] });
    expect(view.modelLaunch).toMatchObject({ overrideAtStart: true });

    const discover = async (connection: Record<string, unknown>) => {
      installRemoteStationFetch(
        '/api/orchestration/delegations',
        {},
        { workingDirectory: '/srv/station' },
      );
      const original = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url === `${REMOTE_API}/api/connections/agents`)
          return json({
            success: true,
            data: [{ ...connection, status: 'ready', enabled: true }],
          });
        if (url === `${REMOTE_API}/api/agents`)
          return json({
            success: true,
            data: [
              {
                slug: 'muse',
                name: 'Muse',
                execution: { agentConnectionId: 'muse' },
              },
            ],
          });
        return original(input, init);
      });
      const { discoverDelegationOptions } = await import(
        '../station-control-delegation.js'
      );
      return (
        await discoverDelegationOptions({ environmentId: 'environment-remote' })
      ).targets[0];
    };
    const viewJson = JSON.parse(JSON.stringify(view));
    const target = await discover(viewJson);
    expect(target?.models).toEqual([]);
    expect(target?.capabilities.modelSelection).toBe(true);
    // An older host's view carries no declaration: the catalog decides.
    const { modelLaunch: _absent, ...olderView } = viewJson;
    const older = await discover(olderView);
    expect(older?.capabilities.modelSelection).toBe(false);
  });

  test('rejects a tilde suffix collision while discovering remote delegation options', async () => {
    installRemoteStationFetch(
      '/api/orchestration/delegations',
      {},
      {
        workingDirectory: '~/work',
        verifiedProjectPath: '/srv/anything/work',
      },
    );
    const { discoverDelegationOptions } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      discoverDelegationOptions({
        environmentId: 'environment-remote',
        projectSlug: 'workspace',
      }),
    ).rejects.toThrow('configured project path differs from verified path');
  });

  test('accepts remote-home-expanded equality while preserving unverified label', async () => {
    installRemoteStationFetch(
      '/api/orchestration/delegations',
      {},
      {
        workingDirectory: '~/station',
        verifiedProjectPath: '/home/user/station',
      },
    );
    const { discoverDelegationOptions } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      discoverDelegationOptions({
        environmentId: 'environment-remote',
        projectSlug: 'workspace',
      }),
    ).resolves.toMatchObject({
      project: { slug: 'workspace', slugJoin: 'unverified-cross-machine' },
    });
  });

  test('a worker whose engine has not answered is no refusal', async () => {
    installRemoteStationFetch(
      '/api/orchestration/delegations',
      {},
      { workingDirectory: '/srv/station' },
    );
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === `${REMOTE_API}/api/connections/agents`)
        return json({
          success: true,
          data: [
            {
              id: 'codex',
              name: 'Codex',
              enabled: true,
              status: 'degraded',
              readiness: 'checking',
              capabilities: ['agent-runtime'],
              config: {},
            },
          ],
        });
      if (String(input) === `${REMOTE_API}/api/agents`)
        return json({
          success: true,
          data: [
            {
              slug: 'coder',
              name: 'Coder',
              execution: { agentConnectionId: 'codex' },
              available: false,
              readiness: 'checking',
            },
          ],
        });
      return base(input, init);
    });
    const { discoverDelegationOptions } = await import(
      '../station-control-delegation.js'
    );
    const { targets } = await discoverDelegationOptions({
      environmentId: 'environment-remote',
    });
    expect(targets).toMatchObject([
      { id: 'coder', ready: false, readiness: 'checking' },
    ]);
    expect(targets[0]).not.toHaveProperty('unavailableReason');
  });

  test('targets preserves the target Station authored-Agent refusal reason (#2845)', async () => {
    installRemoteStationFetch(
      '/api/orchestration/delegations',
      {},
      { workingDirectory: '/srv/station' },
    );
    const baseImplementation = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${REMOTE_API}/api/connections/agents`) {
        return json({
          success: true,
          data: [
            {
              id: 'claude',
              enabled: true,
              status: 'ready',
              capabilities: ['agent-runtime'],
              config: {},
            },
          ],
        });
      }
      if (url === `${REMOTE_API}/api/agents`) {
        return json({
          success: true,
          data: [
            {
              slug: 'claude',
              name: 'Claude Code',
              execution: { agentConnectionId: 'claude' },
              available: false,
              executionDefault: true,
              unsupportedProfileCapabilities: [],
              engineDefault: true,
              enable: { engineConnectionId: 'claude' },
              unavailableReason:
                "Agent 'claude' has no authored Agent definition, so Station cannot start new sessions or continue existing conversations with it. Enable this engine by creating an Agent for it — new chats will run as that Agent; existing conversations stay readable.",
            },
          ],
        });
      }
      return baseImplementation(input, init);
    });
    const { discoverDelegationOptions } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      discoverDelegationOptions({ environmentId: 'environment-remote' }),
    ).resolves.toMatchObject({
      targets: [
        {
          id: 'claude',
          ready: false,
          unsupportedProfileCapabilities: [],
          executionDefault: true,
          executionReady: true,
          engineConnectionId: 'claude',
          unavailableReason:
            "Agent 'claude' has no authored Agent definition, so Station cannot start new sessions or continue existing conversations with it. Enable this engine by creating an Agent for it — new chats will run as that Agent; existing conversations stay readable.",
        },
      ],
    });
  });

  test('fails closed for a tilde path when the profile predates remoteHome', async () => {
    installRemoteStationFetch(
      '/api/orchestration/delegations',
      {},
      {
        workingDirectory: '~/station',
        verifiedProjectPath: '/home/user/station',
        remoteHome: null,
      },
    );
    const { discoverDelegationOptions } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      discoverDelegationOptions({
        environmentId: 'environment-remote',
        projectSlug: 'workspace',
      }),
    ).rejects.toThrow(/re-verify|remote home/i);
  });

  test('raw byte equality earns directory-corroborated', async () => {
    installRemoteStationFetch(
      '/api/orchestration/delegations',
      {},
      {
        workingDirectory: '/srv/station',
        verifiedProjectPath: '/srv/station',
      },
    );
    const { discoverDelegationOptions } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      discoverDelegationOptions({
        environmentId: 'environment-remote',
        projectSlug: 'workspace',
      }),
    ).resolves.toMatchObject({
      project: { slug: 'workspace', slugJoin: 'directory-corroborated' },
    });
  });

  test('persists shared Project isolation at delegated creation', async () => {
    const mode = 'shared';
    installCurrentStationFetch();
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input) === `${CURRENT_API}/api/projects/workspace`
        ? json({
            success: true,
            data: {
              workingDirectory: '/tmp/workspace',
              defaultWorkspaceIsolation: mode,
            },
          })
        : original(input, init),
    );
    const service = localService();
    const { delegateTask } = await import('../station-control-delegation.js');
    await delegateTask(
      {
        prompt: 'Retain the resolved Project policy',
        target: {
          ...currentTarget(),
          workspace: { kind: 'project', projectSlug: 'workspace' },
        },
      },
      service as never,
    );
    expect(service.sessionCommands.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          workspaceIsolation: expect.objectContaining({ mode }),
          metadata: expect.objectContaining({
            projectSlug: 'workspace',
            workspaceIsolation: expect.objectContaining({ mode }),
          }),
        }),
      }),
      expect.anything(),
    );
  });

  test('starts a delegated child in its own Git worktree', async () => {
    const { repo, git, head, status, adapter, service, eventStore } =
      await worktreeExecutionFixture();
    try {
      const { delegateTask } = await import('../station-control-delegation.js');
      const recheck = vi.fn((directory: string | undefined) => {
        expect(directory).toBe(repo);
        return repo;
      });
      // The route passes the caller's id, here the Station's owner.
      const handle = await delegateTask(
        {
          prompt: 'Run in an isolated checkout',
          userId: 'worktree-owner',
          dispatchCwdAdmission: { recheck },
          ...delegatedWorktreeTarget,
        },
        service,
      );

      expect(adapter.startSession).toHaveBeenCalledTimes(1);
      const start = adapter.startSession.mock.calls[0]![0];
      expect(start.threadId).toBe(handle.taskId);
      expect(start.cwd).toBeDefined();
      expect(start.cwd).not.toBe(repo);
      expect(start.metadata?.dispatchCanonicalCwd).toBe(start.cwd);
      expect(start.metadata?.worktree).toMatchObject({
        path: start.cwd,
        baseCommit: head.trim(),
      });
      expect(
        (
          await execGit(['rev-parse', '--show-toplevel'], { cwd: start.cwd })
        ).stdout.trim(),
      ).toBe(start.cwd);
      expect(await git('rev-parse', 'HEAD')).toBe(head);
      expect(await git('status', '--porcelain')).toBe(status);
    } finally {
      await service.shutdown();
      eventStore.close();
    }
  });

  test.each(['during provisioning', 'after start preparation'] as const)(
    'refuses a scoped delegated start when the Project is repointed %s',
    async (stage) => {
      const resourcePosture = createRuntimeResourcePostureController();
      const { root, repo, git, head, status, adapter, service, eventStore } =
        await worktreeExecutionFixture(resourcePosture);
      let projectDirectory = repo;
      const replacement = join(root, 'replacement');
      mkdirSync(replacement);
      await execGit(['init', '--quiet'], { cwd: replacement });
      const scope = createStationControlDispatchScope({
        resolveRecord: () => undefined,
        sessionOwnerId: () => undefined,
        sessionExists: () => false,
        sessionRunsHost: () => false,
        conversationThreads: () => [],
        conversationSessionIds: () => [],
        defaultSessionDirectory: () => undefined,
        projectIdForSlug: (slug) =>
          slug === 'workspace' ? 'project-id' : undefined,
        projectDirectories: () => [
          {
            id: 'project-id',
            slug: 'workspace',
            workingDirectory: projectDirectory,
          },
        ],
        sessionCwd: () => undefined,
        ownerMay: (ownerId, projectId) =>
          ownerId === 'worktree-owner' && projectId === 'project-id',
      });
      const run = SpawnGitCommandRunner.prototype.run;
      const provision = vi
        .spyOn(SpawnGitCommandRunner.prototype, 'run')
        .mockImplementation(async function (
          this: SpawnGitCommandRunner,
          args,
          options,
        ) {
          const result = await run.call(this, args, options);
          if (
            stage === 'during provisioning' &&
            args.includes('worktree') &&
            args.includes('add')
          )
            projectDirectory = replacement;
          return result;
        });
      const reserve = resourcePosture.reserveEngineStart.bind(resourcePosture);
      const engineAdmission = vi
        .spyOn(resourcePosture, 'reserveEngineStart')
        .mockImplementation(() => {
          if (stage === 'after start preparation')
            projectDirectory = replacement;
          return reserve();
        });
      try {
        const worktrees = await git('worktree', 'list', '--porcelain');
        const branches = await git('branch', '--list');
        const app = new Hono();
        app.use('*', async (c, next) => {
          bindStationControlRequestAuthority(c.req.raw, {
            kind: 'caller',
            caller: {
              sessionId: 'parent-session',
              assurance: 'delegated-custody',
              localProjectId: 'project-id',
              projectIdSource: 'session-record',
              principal: {
                id: 'worktree-owner',
                source: 'session-owner',
                elevationEligible: true,
              },
            },
            boundOperator: false,
          });
          await next();
        });
        app.route('/', await delegatedWorktreeRoutes(service, scope));

        const response = await requestDelegatedWorktree(app);

        expect(projectDirectory).toBe(replacement);
        expect(response.status, await response.clone().text()).toBe(403);
        expect(await response.json()).toMatchObject({
          success: false,
          code: 'station_control_out_of_scope',
        });
        expect(adapter.startSession).not.toHaveBeenCalled();
        expect(adapter.sendTurn).not.toHaveBeenCalled();
        expect(await git('worktree', 'list', '--porcelain')).toBe(worktrees);
        expect(await git('branch', '--list')).toBe(branches);
        expect(await git('rev-parse', 'HEAD')).toBe(head);
        expect(await git('status', '--porcelain')).toBe(status);
      } finally {
        engineAdmission.mockRestore();
        provision.mockRestore();
        await service.shutdown();
        eventStore.close();
      }
    },
  );

  test('returns worktree_unavailable after provisioning fails without touching the base checkout', async () => {
    const { repo, git, head, adapter, service, eventStore } =
      await worktreeExecutionFixture();
    try {
      writeFileSync(join(repo, 'operator-edit'), 'preserve this');
      const status = await git('status', '--porcelain');
      const response = await requestDelegatedWorktree(
        await delegatedWorktreeRoutes(service),
      );

      expect(response.status, await response.clone().text()).toBe(409);
      expect(await response.json()).toMatchObject({
        success: false,
        code: 'worktree_unavailable',
        error: expect.stringContaining('dirty repository'),
      });
      expect(adapter.startSession).not.toHaveBeenCalled();
      expect(adapter.sendTurn).not.toHaveBeenCalled();
      expect(await git('rev-parse', 'HEAD')).toBe(head);
      expect(await git('status', '--porcelain')).toBe(status);
    } finally {
      await service.shutdown();
      eventStore.close();
    }
  });

  test('refuses a Task room start on a worktree-isolated Project', async () => {
    const { adapter, service, eventStore, git } =
      await worktreeExecutionFixture();
    try {
      const worktrees = await git('worktree', 'list', '--porcelain');
      const { delegateTask } = await import('../station-control-delegation.js');
      await expect(
        delegateTask(
          {
            ...delegatedWorktreeTarget,
            prompt: 'Work on this Task',
            taskRoomInvocationAdmission: {
              roomBinding: { projectId: 'project-id', taskId: 'room-task' },
              recheck: async () => {},
            },
          },
          service,
        ),
      ).rejects.toMatchObject({
        code: 'worktree_unavailable',
        message: expect.stringContaining(
          'Task-room starts cannot provision a worktree',
        ),
      });
      expect(adapter.startSession).not.toHaveBeenCalled();
      expect(adapter.sendTurn).not.toHaveBeenCalled();
      expect(await git('worktree', 'list', '--porcelain')).toBe(worktrees);
    } finally {
      await service.shutdown();
      eventStore.close();
    }
  });

  test('removes the delegated worktree on definite adapter refusal', async () => {
    const { git, head, status, adapter, service, eventStore } =
      await worktreeExecutionFixture();
    try {
      const worktrees = await git('worktree', 'list', '--porcelain');
      const branches = await git('branch', '--list');
      const { delegateTask } = await import('../station-control-delegation.js');

      adapter.startSession.mockRejectedValueOnce(
        new SessionStartRefusedError(
          'Adapter declined the start',
          PROVIDER_SESSION_START_FAILED_CODE,
        ),
      );
      await expect(
        delegateTask(
          {
            ...delegatedWorktreeTarget,
            prompt: 'Run in an isolated checkout',
            userId: 'worktree-owner',
          },
          service,
        ),
      ).rejects.toThrow(/Adapter declined|engine/i);

      expect(adapter.startSession).toHaveBeenCalledOnce();
      expect(adapter.sendTurn).not.toHaveBeenCalled();
      expect(await git('worktree', 'list', '--porcelain')).toBe(worktrees);
      expect(await git('branch', '--list')).toBe(branches);
      expect(await git('rev-parse', 'HEAD')).toBe(head);
      expect(await git('status', '--porcelain')).toBe(status);
    } finally {
      await service.shutdown();
      eventStore.close();
    }
  });

  test.each(['foreground', 'delegated'] as const)(
    'Stop during %s worktree provisioning cancels the start and a later message starts in isolation',
    async (kind) => {
      const { repo, git, head, status, adapter, service, eventStore } =
        await worktreeExecutionFixture();
      let checkoutEntered!: (path: string) => void;
      const entered = new Promise<string>((resolve) => {
        checkoutEntered = resolve;
      });
      let proceed!: () => void;
      const continueGit = new Promise<void>((resolve) => {
        proceed = resolve;
      });
      const run = SpawnGitCommandRunner.prototype.run;
      const paused = vi
        .spyOn(SpawnGitCommandRunner.prototype, 'run')
        .mockImplementation(async function (
          this: SpawnGitCommandRunner,
          args,
          options,
        ) {
          const result = await run.call(this, args, options);
          if (args.includes('worktree') && args.includes('add')) {
            checkoutEntered(args.at(-2)!);
            await continueGit;
          }
          return result;
        });
      try {
        const worktrees = await git('worktree', 'list', '--porcelain');
        const branches = await git('branch', '--list');
        const { delegateTask, executeExecutionTargetMessage } = await import(
          '../station-control-delegation.js'
        );
        const input = {
          ...delegatedWorktreeTarget,
          userId: 'worktree-owner',
          conversationId: 'conversation:worktree-stop',
          message: 'Stop this start',
          clientTurnId: 'stop-during-provisioning',
        };
        const sessionId =
          kind === 'delegated'
            ? 'task:11111111-1111-4111-8111-111111111111'
            : input.conversationId;
        const send = (clientTurnId: string) =>
          kind === 'delegated'
            ? delegateTask(
                {
                  ...delegatedWorktreeTarget,
                  userId: input.userId,
                  sessionId,
                  prompt: input.message,
                  clientTurnId,
                },
                service,
              )
            : executeExecutionTargetMessage(
                { ...input, clientTurnId },
                service,
              );
        const start = send(input.clientTurnId);
        const rejected = expect(start).rejects.toMatchObject({
          code: RESOURCE_ENGINE_START_CANCELLED_CODE,
        });
        const path = await Promise.race([
          entered,
          start.then(() => {
            throw new Error('Start completed without pausing Git checkout.');
          }),
        ]);
        expect(existsSync(path)).toBe(true);

        const stopped = await service.dispatchWithReceipt(
          {
            type: 'interruptTurn',
            threadId: sessionId,
            clientTurnId: input.clientTurnId,
          },
          { userId: input.userId, personStop: true },
        );
        expect(stopped.result).toMatchObject({ outcome: 'pending-turn-start' });
        proceed();
        await rejected;

        expect(adapter.startSession).not.toHaveBeenCalled();
        expect(adapter.sendTurn).not.toHaveBeenCalled();
        expect(existsSync(path)).toBe(false);
        expect(await git('worktree', 'list', '--porcelain')).toBe(worktrees);
        expect(await git('branch', '--list')).toBe(branches);
        expect(await git('rev-parse', 'HEAD')).toBe(head);
        expect(await git('status', '--porcelain')).toBe(status);

        await send('after-stop');
        expect(adapter.startSession).toHaveBeenCalledTimes(1);
        expect(adapter.startSession.mock.calls[0]![0].cwd).toBe(path);
        expect(path).not.toBe(repo);
        expect(adapter.sendTurn).toHaveBeenCalledTimes(1);
      } finally {
        proceed();
        paused.mockRestore();
        await service.shutdown();
        eventStore.close();
      }
    },
  );

  // Station #90 lane D (B2/R1): the delegated start hands the route-set
  // owner attribution to the service's start choke point in its dispatch
  // context, and only when set.
  test.each([
    ['marked', 'unattributed-agent' as const],
    ['plain', undefined],
  ])(
    'a %s delegated start carries the owner attribution in its start context exactly when the route set it',
    async (_name, ownerAttribution) => {
      installCurrentStationFetch();
      const service = localService();
      const { delegateTask } = await import('../station-control-delegation.js');
      await delegateTask(
        {
          prompt: 'Delegated by an agent',
          target: currentTarget(),
          userId: 'shared-user',
          ...(ownerAttribution ? { ownerAttribution } : {}),
        },
        service as never,
      );
      const context = service.sessionCommands.execute.mock
        .calls[0][1] as Record<string, unknown>;
      expect(context.userId).toBe('shared-user');
      if (ownerAttribution)
        expect(context.ownerAttribution).toBe(ownerAttribution);
      else expect(context).not.toHaveProperty('ownerAttribution');
    },
  );

  test.each(['foreground', 'delegation'] as const)(
    '%s uses receiver binding resolution before constructing a start',
    async (kind) => {
      installCurrentStationFetch('/tmp/legacy');
      const rebound = join(tmpdir(), 'station-rebound-fixture');
      const resolveProjectSessionDirectory = vi.fn(async () => rebound);
      const service = { ...localService(), resolveProjectSessionDirectory };
      const { delegateTask, executeExecutionTargetMessage } = await import(
        '../station-control-delegation.js'
      );
      const target = {
        ...currentTarget(),
        workspace: { kind: 'project' as const, projectSlug: 'workspace' },
      };
      if (kind === 'foreground') {
        await executeExecutionTargetMessage(
          { target, message: 'Use this Project', userId: 'test-user' },
          service as never,
        );
      } else {
        await delegateTask(
          { target, prompt: 'Use this Project' },
          service as never,
        );
      }
      expect(resolveProjectSessionDirectory).toHaveBeenCalledWith('workspace');
      expect(service.startSessionInternal).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({ cwd: rebound }),
        }),
        expect.anything(),
        expect.anything(),
      );
    },
  );

  test('binding refusal prevents foreground planning from retaining the legacy cwd', async () => {
    installCurrentStationFetch('/tmp/legacy');
    const service = {
      ...localService(),
      resolveProjectSessionDirectory: vi.fn(async () => {
        throw new Error('binding missing');
      }),
    };
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    await expect(
      executeExecutionTargetMessage(
        {
          target: {
            ...currentTarget(),
            workspace: { kind: 'project', projectSlug: 'workspace' },
          },
          message: 'Use this Project',
        },
        service as never,
      ),
    ).rejects.toThrow('binding missing');
    expect(service.startSessionInternal).not.toHaveBeenCalled();
  });

  test('a matching standing grant reaches a direct child and the grandchild stays at the floor', async () => {
    installCurrentStationFetch('/tmp/workspace');
    const fallback = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${CURRENT_API}/api/agents/reviewer`) {
        return json({
          success: true,
          data: {
            slug: 'reviewer',
            available: true,
            execution: { agentConnectionId: 'codex' },
          },
        });
      }
      if (url === `${CURRENT_API}/api/connections/codex`) {
        return json({
          success: true,
          data: {
            id: 'codex',
            kind: 'agent',
            type: 'codex',
            enabled: true,
            status: 'ready',
            capabilities: ['agent-runtime'],
            config: { provider: 'codex' },
          },
        });
      }
      return fallback(input, init);
    });
    const service = {
      ...localService(),
      delegationParentActive: () => true,
      delegationParentHasFullAccess: () => true,
    };
    const grant = {
      ...delegationGrantSettingsSchema.parse({
        access: 'full-access',
        agents: ['reviewer'],
        models: ['coding-model'],
        projects: ['workspace'],
        ownWorktree: false,
      }),
      id: 'test-grant',
      createdAt: 0,
      createdBy: 'operator' as const,
    };
    const { delegateTask } = await import('../station-control-delegation.js');

    for (const depth of [1, 2]) {
      const parentSessionId = `parent-${depth}`;
      await delegateTask(
        {
          prompt: 'Check the workspace',
          target: {
            ...currentTarget(),
            workspace: { kind: 'project', projectSlug: 'workspace' },
            model: { override: 'coding-model' },
          },
          delegation: {
            mode: 'isolated-child',
            depth,
            maxDepth: 3,
            parentSessionId,
            parentAgentSlug: 'parent' as never,
            rootAgentSlug: 'root' as never,
          },
          delegationProvenance: 'caller-derived',
          delegationGrantParent: {
            sessionId: parentSessionId,
            conversationId: parentSessionId,
            projectSlug: 'workspace',
            credentialCurrent: () => true,
          },
        },
        service as never,
        undefined,
        () => [grant],
        async () => true,
      );
    }

    const [child, grandchild] = service.startSessionInternal.mock.calls;
    expect(child?.[2]).toMatchObject({ delegationLaunch: { grant } });
    expect(grandchild?.[2]).not.toHaveProperty('delegationLaunch');
  });

  test('executes a local delegation through the injected canonical service', async () => {
    installCurrentStationFetch();
    const service = localService();
    const authority = hostedAuthority('alpha');
    const { delegateTask } = await import('../station-control-delegation.js');
    const clientOrigin = {
      version: 1 as const,
      actor: { kind: 'operator' as const },
      reported: { version: 1 as const, surface: 'web' as const, build: '1041' },
    };

    const result = await delegateTask(
      {
        prompt: 'Inspect the checkout',
        target: currentTarget(),
        sessionId: 'task:11111111-1111-4111-8111-111111111111',
        readAuthority: authority,
        clientOrigin,
      },
      service as never,
    );

    expect(result).toMatchObject({
      taskId: 'task:11111111-1111-4111-8111-111111111111',
      target: { kind: 'agent', id: 'reviewer' },
      resolution: { engine: { kind: 'station' } },
    });
    expect(service.sessionCommands.execute).toHaveBeenCalledTimes(1);
    expect(service.startSessionInternal.mock.calls[0]?.[2]).toMatchObject({
      resourceAdmissionIntent: 'delegated_background',
    });
    expect(service.dispatchWithReceipt).toHaveBeenCalledTimes(1);
    // #4512: the delegated first turn is Station's, though a person asked
    // for the delegation (their operator origin rides the same dispatch).
    expect(service.dispatchWithReceipt.mock.calls[0][2]).toMatchObject({
      dispatchOrigin: 'delegation',
    });
    expect(service.sessionCommands.execute.mock.calls[0][0]).toMatchObject({
      type: 'start-session',
      input: {
        threadId: 'task:11111111-1111-4111-8111-111111111111',
        provider: 'station-agent',
        persistSession: true,
        metadata: {
          agentId: 'reviewer',
          targetKind: 'agent',
          targetId: 'reviewer',
          environmentId: 'environment-current',
        },
      },
    });
    expect(service.dispatchWithReceipt.mock.calls[0][0]).toMatchObject({
      type: 'sendTurn',
      input: {
        threadId: 'task:11111111-1111-4111-8111-111111111111',
        input: 'Inspect the checkout',
      },
    });
    expect(service.sessionCommands.execute.mock.calls[0][1]).toEqual({
      userId: 'shared-user',
      tenantExecutionContext: { tenantId: 'alpha', source: 'request' },
      clientOrigin,
    });
    expect(service.dispatchWithReceipt.mock.calls[0][1]).toEqual({
      userId: 'shared-user',
      tenantExecutionContext: { tenantId: 'alpha', source: 'request' },
      clientOrigin,
    });
    const { buildOrchestrationSessionSummary } = await import(
      '../../services/orchestration/orchestration-session-state.js'
    );
    const summary = buildOrchestrationSessionSummary({
      persisted: {
        provider: 'station-agent',
        threadId: 'task:11111111-1111-4111-8111-111111111111',
        status: 'ready',
        createdAt: '2026-08-30T00:00:00.000Z',
        updatedAt: '2026-08-30T00:00:01.000Z',
      },
      answerability: {
        threadAttachment: 'detached',
        providerRegistered: true,
        observedBy: 'test',
        observedAt: '2026-08-30T00:00:02.000Z',
      },
      events: [
        {
          eventId: 'delegated-turn-started',
          provider: 'station-agent',
          threadId: 'task:11111111-1111-4111-8111-111111111111',
          turnId: 'provider-turn-local',
          createdAt: '2026-08-30T00:00:01.000Z',
          method: 'turn.started',
          clientOrigin,
        } as never,
      ],
    });
    expect(summary.turnOrigin).toEqual({
      latest: clientOrigin,
      hasOtherOrigins: false,
    });
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes('/api/orchestration/commands'),
      ),
    ).toBe(false);
  });

  test.each([
    ['sandbox_unavailable', /host.*sandbox/i],
    ['provider_model_unavailable', /provider.*model.*availability/i],
  ] as const)(
    'a local %s start failure keeps its safe diagnostic in the delegate tool envelope',
    async (code, guidance) => {
      installCurrentStationFetch();
      const service = localService();
      service.sessionCommands.execute.mockResolvedValueOnce({
        status: 'failed',
        receipt: { commandId: 'command-1', status: 'failed' },
        code,
        message: '/private/secret-proof',
      } as never);
      const { delegateTask } = await import('../station-control-delegation.js');
      const { delegationToolResult } = await import(
        '../station-control-shared.js'
      );
      const response = await delegationToolResult(() =>
        delegateTask(
          { prompt: 'Inspect the checkout', target: currentTarget() },
          service as never,
        ),
      );
      expect(response.isError).toBe(true);
      const body = JSON.parse(response.content[0].text);
      expect(body).toMatchObject({
        success: false,
        code,
        error: expect.stringMatching(guidance),
      });
      expect(JSON.stringify(response)).not.toContain('secret-proof');
      expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
    },
  );

  test.each([true, false])(
    'does not retry an indeterminate delegation start (session returned: %s)',
    async (hasSession) => {
      installCurrentStationFetch();
      const service = localService();
      service.sessionCommands.execute.mockResolvedValueOnce({
        status: 'indeterminate',
        receipt: { commandId: 'command-1', status: 'accepted' },
        receiptStatus: 'unavailable',
        ...(hasSession
          ? {
              session: {
                threadId: 'task:22222222-2222-4222-8222-222222222222',
              },
            }
          : {}),
        message: 'Session started, but receipt persistence is unavailable.',
      } as never);
      const { delegateTask } = await import('../station-control-delegation.js');

      await expect(
        delegateTask(
          {
            prompt: 'Inspect the checkout',
            target: currentTarget(),
            sessionId: 'task:22222222-2222-4222-8222-222222222222',
            readAuthority: hostedAuthority('alpha'),
          },
          service as never,
        ),
      ).rejects.toThrow(
        'Session task:22222222-2222-4222-8222-222222222222 may already be running; do not retry automatically.',
      );
      expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
    },
  );

  // archive#4543: a caller-supplied `sessionId` is stamped into
  // `metadata.conversationId` via the `conversationIdentity` internal
  // escape hatch — a reserved key whose contract (provider.ts's
  // `CONVERSATION_ID_RESERVED_METADATA_KEY` docblock) promises it is
  // "always resolved by Station". An MCP-tool caller can supply an
  // arbitrary custom `sessionId` (station-control-operations-tools.ts);
  // this proves a non-conforming one is rejected before it can be
  // laundered through that key, and before any resolution HTTP call runs.
  test('rejects a custom session id that is not the task:<uuid> form Station mints (station#4543 LOW-2)', async () => {
    installCurrentStationFetch();
    const service = localService();
    const { delegateTask } = await import('../station-control-delegation.js');

    await expect(
      delegateTask(
        {
          prompt: 'Inspect the checkout',
          target: currentTarget(),
          sessionId: 'not-a-task-id',
          readAuthority: hostedAuthority('alpha'),
        },
        service as never,
      ),
    ).rejects.toThrow(
      "Invalid session id 'not-a-task-id': a custom session id must match the 'task:<uuid>' form Station mints",
    );
    expect(service.sessionCommands.execute).not.toHaveBeenCalled();
    expect(service.startSessionInternal).not.toHaveBeenCalled();
    // The guard fires before Agent/connection resolution — only the
    // unavoidable current-environment handshake hits the network.
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes('/api/agents/'),
      ),
    ).toBe(false);
  });

  test('rejects a hosted delegation with no trusted request authority before resolving a target', async () => {
    const previous = process.env.STATION_HOSTED_TENANT_REGISTRY_FILE;
    process.env.STATION_HOSTED_TENANT_REGISTRY_FILE =
      '/deployment/tenants.json';
    try {
      const { delegateTask } = await import('../station-control-delegation.js');
      await expect(
        delegateTask({ prompt: 'Run tests', target: savedTarget() }),
      ).rejects.toThrow('Delegation requires trusted hosted request authority');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) {
        delete process.env.STATION_HOSTED_TENANT_REGISTRY_FILE;
      } else {
        process.env.STATION_HOSTED_TENANT_REGISTRY_FILE = previous;
      }
    }
  });

  test('sends a remote delegation only to the target Station canonical route', async () => {
    const handle = delegationHandle({
      environment: {
        id: 'environment-remote',
        name: 'Home media',
        kind: 'ssh',
      },
      target: { kind: 'agent', id: 'codex' },
    });
    installRemoteStationFetch('/api/orchestration/delegations', {
      ...handle,
      activityThreadId: 'receiver-supplied',
    });
    const { delegateTask } = await import('../station-control-delegation.js');

    await expect(
      delegateTask({ prompt: 'Run tests', target: savedTarget() }),
    ).resolves.toEqual(handle);

    const call = fetchMock.mock.calls.find(
      ([url]) => String(url) === `${REMOTE_API}/api/orchestration/delegations`,
    );
    expect(call).toBeDefined();
    expect(bodyOf(call!)).toEqual({
      clientTurnId: expect.any(String),
      prompt: 'Run tests',
      target: {
        environment: { kind: 'current' },
        agent: 'codex',
        workspace: { kind: 'directory', cwd: '/srv/station' },
      },
    });
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes('/api/orchestration/commands'),
      ),
    ).toBe(false);
  });

  test("answers a receiver's folder refusal with this Station's own sentence, never the receiver's text", async () => {
    installRemoteStationFetch('/api/orchestration/delegations', {});
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input) === `${REMOTE_API}/api/orchestration/delegations`
        ? json(
            {
              success: false,
              code: 'working-directory-not-granted',
              error: 'RECEIVER-TEXT must not be relayed',
            },
            403,
          )
        : base(input, init),
    );
    const { delegateTask, REMOTE_FOLDER_NOT_GRANTED_MESSAGE } = await import(
      '../station-control-delegation.js'
    );

    const failure = await delegateTask({
      prompt: 'Run tests',
      target: savedTarget(),
    }).catch((error: unknown) => error as Error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(REMOTE_FOLDER_NOT_GRANTED_MESSAGE);
    expect((failure as Error).message).not.toContain('RECEIVER-TEXT');
    expect((failure as Error).message).toContain('coding:exec');
    expect((failure as Error).message).toContain('--project');
  });

  test('keeps the generic answer for a receiver 403 that is not the folder refusal', async () => {
    installRemoteStationFetch('/api/orchestration/delegations', {});
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input) === `${REMOTE_API}/api/orchestration/delegations`
        ? json({ success: false, code: 'other-refusal', error: 'x' }, 403)
        : base(input, init),
    );
    const { delegateTask, REMOTE_FOLDER_NOT_GRANTED_MESSAGE } = await import(
      '../station-control-delegation.js'
    );

    const failure = await delegateTask({
      prompt: 'Run tests',
      target: savedTarget(),
    }).catch((error: unknown) => error as Error);

    expect((failure as Error).message).not.toBe(
      REMOTE_FOLDER_NOT_GRANTED_MESSAGE,
    );
  });

  function installAcceptedPeerDispatch() {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`) {
        return json({ environmentId: 'environment-current' });
      }
      if (url === `${REMOTE_API}/api/orchestration/delegations`) {
        return json({
          success: true,
          data: delegationHandle({
            taskId: 'task-peer-847',
            sessionId: 'peer-child-session',
            activityThreadId: 'receiver-supplied',
            provider: 'codex',
            environment: {
              id: 'environment-remote',
              name: 'Current environment',
              kind: 'current',
            },
            target: { kind: 'agent', id: 'codex' },
          }),
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
  }

  test('omits a peer-supplied Activity link without a local Activity record', async () => {
    installAcceptedPeerDispatch();
    const { delegateTask } = await import('../station-control-delegation.js');
    const receipt = await delegateTask({
      prompt: 'Run the peer checks',
      target: savedTarget(),
    });
    expect(receipt).not.toHaveProperty('activityThreadId');
  });

  test('links an accepted peer dispatch to the sending Station’s Activity record (#847)', async () => {
    installAcceptedPeerDispatch();
    const activityThreadId = 'peer-delegation:0123456789abcdef0123456789abcdef';
    const recordPeerDelegationActivityDispatch = vi.fn(() => activityThreadId);
    const { delegateTask } = await import('../station-control-delegation.js');

    const receipt = await delegateTask(
      { prompt: 'Run the peer checks', target: savedTarget() },
      { recordPeerDelegationActivityDispatch } as never,
    );

    expect(receipt).toMatchObject({
      activityThreadId,
      taskId: 'task-peer-847',
      conversationId: 'task-peer-847',
      sessionId: 'peer-child-session',
      currentSessionId: 'peer-child-session',
    });
    expect(recordPeerDelegationActivityDispatch).toHaveBeenCalledWith({
      taskId: 'task-peer-847',
      conversationId: 'task-peer-847',
      prompt: 'Run the peer checks',
      userId: expect.any(String),
      environment: {
        id: 'environment-remote',
        name: 'Station B',
        kind: 'peer',
      },
      target: { kind: 'agent', id: 'codex' },
    });
  });

  test('returns a successful peer observation when local Activity bookkeeping throws (#847 fix round)', async () => {
    const recordPeerDelegationActivityOutcome = vi.fn(() => {
      throw new Error('local projection failed');
    });
    const snapshot = {
      conversationId: 'task-peer-847-observe',
      taskId: 'task-peer-847-observe',
      sessionId: 'task-peer-847-observe',
      currentSessionId: 'task-peer-847-observe',
      status: 'needs_input',
      environment: {
        id: 'environment-current',
        name: 'Current environment',
        kind: 'current',
      },
      target: { kind: 'agent', id: 'codex' },
      eventCount: 1,
      canInterrupt: false,
      resumable: false,
    };
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`) {
        return json({ environmentId: 'environment-current' });
      }
      if (
        url ===
        `${REMOTE_API}/api/orchestration/delegations/task-peer-847-observe`
      ) {
        return json({ success: true, data: snapshot });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      observeDelegatedTask(
        {
          taskId: 'task-peer-847-observe',
          environmentId: 'environment-remote',
        },
        { recordPeerDelegationActivityOutcome } as never,
      ),
    ).resolves.toMatchObject({ status: 'needs_input' });
    expect(recordPeerDelegationActivityOutcome).toHaveBeenCalledWith({
      taskId: 'task-peer-847-observe',
      environmentId: 'environment-remote',
      status: 'needs_input',
    });
  });

  test('bounds the older-peer 404 fallback session read with the observation timeout (#847 fix round)', async () => {
    let fallbackSignal: AbortSignal | undefined;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`) {
        return json({ environmentId: 'environment-current' });
      }
      if (
        url === `${REMOTE_API}/api/orchestration/delegations/task-peer-legacy`
      ) {
        return json({ success: false, error: 'route not found' }, 404);
      }
      if (url === `${REMOTE_API}/api/orchestration/sessions/task-peer-legacy`) {
        fallbackSignal = init?.signal ?? undefined;
        return json({
          success: true,
          data: {
            session: {
              provider: 'codex',
              threadId: 'task-peer-legacy',
              lifecycleState: 'running',
            },
            events: [
              {
                method: 'session.started',
                metadata: {
                  taskId: 'task-peer-legacy',
                  conversationId: 'task-peer-legacy',
                  environmentId: 'environment-remote',
                  environmentName: 'Station B',
                  targetKind: 'agent',
                  targetId: 'codex',
                },
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      observeDelegatedTask({
        taskId: 'task-peer-legacy',
        environmentId: 'environment-remote',
        readTimeoutMs: 1_500,
      }),
    ).resolves.toMatchObject({ status: 'running' });
    expect(fallbackSignal).toBeInstanceOf(AbortSignal);
  });

  // #2377: the target Station's words are replaced by this
  // Station's fixed copy and the status (they reach an agent's tool result);
  // there is still exactly one request and no fallback.
  test('reports a target-side validation error as fixed copy, without a fallback', async () => {
    installRemoteStationFetch('/api/orchestration/delegations', undefined);
    // Replace only the canonical target response with a rejection while the
    // SSH resolution requests continue through the installed implementation.
    const baseImplementation = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === `${REMOTE_API}/api/orchestration/delegations`) {
        return json(
          { success: false, error: 'Agent is not currently launchable.' },
          400,
        );
      }
      return baseImplementation(input, init);
    });
    const { delegateTask } = await import('../station-control-delegation.js');

    await expect(
      delegateTask({ prompt: 'Run tests', target: savedTarget() }),
    ).rejects.toThrow(
      'The selected Station could not start the delegated task (HTTP 400)',
    );
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).endsWith('/api/orchestration/delegations'),
      ),
    ).toHaveLength(1);
  });

  test('executes a remote foreground message through /chat with the full target input', async () => {
    const handle = foregroundHandle();
    installRemoteStationFetch('/api/orchestration/chat', handle);
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      executeExecutionTargetMessage({
        target: savedTarget(),
        message: 'Inspect this',
        conversationId: 'conversation-1',
        ambientContext: '[Timezone: America/Denver]',
        clientTurnId: 'client-turn-1',
      }),
    ).resolves.toEqual(handle);

    const call = fetchMock.mock.calls.find(
      ([url]) => String(url) === `${REMOTE_API}/api/orchestration/chat`,
    );
    expect(bodyOf(call!)).toEqual({
      target: {
        environment: { kind: 'current' },
        agent: 'codex',
        workspace: { kind: 'directory', cwd: '/srv/station' },
      },
      message: 'Inspect this',
      conversationId: 'conversation-1',
      ambientContext: '[Timezone: America/Denver]',
      clientTurnId: 'client-turn-1',
    });
  });

  test('preserves remote foreground indeterminacy as typed no-retry evidence', async () => {
    installRemoteStationFetch('/api/orchestration/chat', {});
    const baseImplementation = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === `${REMOTE_API}/api/orchestration/chat`) {
        return json(
          {
            success: false,
            error:
              'Session may already be running; do not retry automatically.',
            code: 'foreground_message_indeterminate',
            outcome: 'indeterminate',
            receipt: {
              commandId: 'command-uncertain',
              threadId: 'conversation-uncertain',
              commandType: 'startSession',
              status: 'accepted',
              createdAt: '2026-08-13T00:00:00.000Z',
            },
            receiptStatus: 'unavailable',
            session: {
              threadId: 'conversation-uncertain',
              provider: 'claude',
              status: 'ready',
              createdAt: '2026-08-13T00:00:00.000Z',
              updatedAt: '2026-08-13T00:00:00.000Z',
            },
          },
          409,
        );
      }
      return baseImplementation(input, init);
    });
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      executeExecutionTargetMessage({
        target: savedTarget(),
        message: 'Do not dispatch twice',
        conversationId: 'conversation-uncertain',
      }),
    ).rejects.toMatchObject({
      name: 'ForegroundMessageIndeterminateError',
      code: 'foreground_message_indeterminate',
      detail: {
        receiptStatus: 'unavailable',
        session: { threadId: 'conversation-uncertain' },
      },
    });
  });

  test('uses the fixed delegated route for a cross-Station child message', async () => {
    const handle = foregroundHandle();
    installRemoteStationFetch('/api/orchestration/chat/delegated', handle);
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    const delegation = {
      mode: 'isolated-child' as const,
      depth: 1,
      maxDepth: 2,
      parentAgentSlug: 'parent' as never,
      rootAgentSlug: 'root' as never,
    };

    await expect(
      executeExecutionTargetMessage({
        target: savedTarget(),
        message: 'Delegated remote work',
        conversationId: 'conversation-delegated-remote',
        delegation,
      }),
    ).resolves.toEqual(handle);

    const call = fetchMock.mock.calls.find(
      ([url]) =>
        String(url) === `${REMOTE_API}/api/orchestration/chat/delegated`,
    );
    expect(bodyOf(call!)).toMatchObject({ delegation });

    fetchMock.mockClear();
    const restricted = { ...delegation, toolAllowlistConstraints: [[]] };
    const { delegateTask } = await import('../station-control-delegation.js');
    await expect(
      delegateTask({
        target: savedTarget(),
        prompt: 'Delegated remote work',
        delegation: restricted,
      }),
    ).rejects.toMatchObject({ code: 'delegation_lineage_unavailable' });
    await expect(
      executeExecutionTargetMessage({
        target: savedTarget(),
        message: 'Delegated remote work',
        delegation: restricted,
      }),
    ).rejects.toMatchObject({ code: 'delegation_lineage_unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('preserves detail-less remote foreground indeterminacy and ambiguous responses', async () => {
    installRemoteStationFetch('/api/orchestration/chat', {});
    const baseImplementation = fetchMock.getMockImplementation()!;
    let response: 'detail-less' | 'invalid-json' | 'network' = 'detail-less';
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) !== `${REMOTE_API}/api/orchestration/chat`) {
        return baseImplementation(input, init);
      }
      if (response === 'network') throw new TypeError('socket closed');
      if (response === 'invalid-json') {
        return new Response('<not json>', { status: 200 });
      }
      return json(
        {
          success: false,
          error: 'The remote Station cannot confirm foreground delivery.',
          code: 'foreground_message_indeterminate',
          outcome: 'indeterminate',
        },
        409,
      );
    });
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    const send = () =>
      executeExecutionTargetMessage({
        target: savedTarget(),
        message: 'Do not retry this foreground dispatch',
      });

    await expect(send()).rejects.toMatchObject({
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
    response = 'invalid-json';
    await expect(send()).rejects.toMatchObject({
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
    response = 'network';
    await expect(send()).rejects.toMatchObject({
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
  });

  test('a further message to a chat on another Station says that the chat is there', async () => {
    const path = '/api/orchestration/chat/conversation-1/continue';
    installRemoteStationFetch(path, foregroundHandle(), {
      workingDirectory: '/srv/station',
      existingSessionCwd: '/srv/station',
    });
    const { continueExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    await continueExecutionTargetMessage({
      conversationId: 'conversation-1',
      environment: { kind: 'saved', id: environmentId('environment-remote') },
      message: 'And one more thing',
    });
    const sent = fetchMock.mock.calls.find(
      ([url]) => String(url) === `${REMOTE_API}${path}`,
    );
    expect(bodyOf(sent!)).toMatchObject({
      message: 'And one more thing',
      environment: { kind: 'current' },
    });
  });

  test('requires a typed provider turn receipt for remote continuation', async () => {
    installRemoteStationFetch(
      '/api/orchestration/chat/conversation-1/continue',
      { ...foregroundHandle(), providerTurnId: '' },
      { workingDirectory: '/srv/station', existingSessionCwd: '/srv/station' },
    );
    const { continueExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueExecutionTargetMessage({
        conversationId: 'conversation-1',
        environment: { kind: 'saved', id: environmentId('environment-remote') },
        message: 'Continue without a receipt',
      }),
    ).rejects.toMatchObject({
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
  });

  /**
   * #2436: a Station that predates the approval command validates the
   * body with a schema that has no `setApprovalMode`, and zod strips unknown
   * keys. The pick must still reach such a Station through the channel it
   * has always applied: `model.options.approvalMode`.
   */
  describe('an approval pick sent to another Station', () => {
    async function olderRemoteSees(
      path:
        | '/api/orchestration/chat'
        | '/api/orchestration/chat/conversation-1/continue',
    ) {
      const { continueForegroundMessageSchema, foregroundMessageObjectSchema } =
        await import('../../routes/orchestration/orchestration.js');
      const call = fetchMock.mock.calls.find(
        ([url]) => String(url) === `${REMOTE_API}${path}`,
      );
      const body = bodyOf(call!);
      // The pre-#2436 schemas: the same objects without the new keys.
      const older =
        path === '/api/orchestration/chat'
          ? foregroundMessageObjectSchema.omit({
              setApprovalMode: true,
              setApprovalModeBasedOn: true,
            })
          : continueForegroundMessageSchema;
      return { sent: body, parsed: older.parse(body) as Record<string, any> };
    }

    test('a /chat send carries it both as the command and on the options an older Station applies', async () => {
      installRemoteStationFetch('/api/orchestration/chat', foregroundHandle());
      const { executeExecutionTargetMessage } = await import(
        '../station-control-delegation.js'
      );
      await executeExecutionTargetMessage({
        target: savedTarget(),
        message: 'Tighten this',
        conversationId: 'conversation-1',
        setApprovalMode: 'ask',
        setApprovalModeBasedOn: 7,
      });
      const { sent, parsed } = await olderRemoteSees('/api/orchestration/chat');
      expect(sent).toMatchObject({
        setApprovalMode: 'ask',
        setApprovalModeBasedOn: 7,
      });
      expect(parsed).not.toHaveProperty('setApprovalMode');
      expect(parsed.target.model.options.approvalMode).toBe('ask');
    });

    test('a continue forwards it too, on both channels', async () => {
      installRemoteStationFetch(
        '/api/orchestration/chat/conversation-1/continue',
        foregroundHandle(),
        {
          workingDirectory: '/srv/station',
          existingSessionCwd: '/srv/station',
        },
      );
      const { continueExecutionTargetMessage } = await import(
        '../station-control-delegation.js'
      );
      await continueExecutionTargetMessage({
        conversationId: 'conversation-1',
        environment: { kind: 'saved', id: environmentId('environment-remote') },
        message: 'Continue tighter',
        setApprovalMode: 'ask',
        setApprovalModeBasedOn: 3,
        model: { options: { effort: 'low' } },
      });
      const { sent, parsed } = await olderRemoteSees(
        '/api/orchestration/chat/conversation-1/continue',
      );
      expect(sent).toMatchObject({
        setApprovalMode: 'ask',
        setApprovalModeBasedOn: 3,
      });
      expect(parsed.model.options).toEqual({
        effort: 'low',
        approvalMode: 'ask',
      });
    });

    test('a send with no pick adds no posture', async () => {
      installRemoteStationFetch('/api/orchestration/chat', foregroundHandle());
      const { executeExecutionTargetMessage } = await import(
        '../station-control-delegation.js'
      );
      await executeExecutionTargetMessage({
        target: savedTarget(),
        message: 'No pick',
        conversationId: 'conversation-1',
      });
      const { sent } = await olderRemoteSees('/api/orchestration/chat');
      expect(sent).not.toHaveProperty('setApprovalMode');
      expect(sent.target).not.toHaveProperty('model');
    });
  });

  test('refuses a saved remote Environment before any handoff transport effect', async () => {
    const { handoffExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    await expect(
      handoffExecutionTargetMessage({
        target: savedTarget(),
        message: 'Do not serialize the handoff intent',
        idempotencyKey: 'handoff-remote-1',
      }),
    ).rejects.toThrow('only on the conversation current Environment');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('preserves detail-less remote continuation indeterminacy', async () => {
    installRemoteStationFetch(
      '/api/orchestration/chat/conversation-1/continue',
      {},
      { workingDirectory: '/srv/station', existingSessionCwd: '/srv/station' },
    );
    const baseImplementation = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (
        String(input) ===
        `${REMOTE_API}/api/orchestration/chat/conversation-1/continue`
      ) {
        return json(
          {
            success: false,
            code: 'foreground_message_indeterminate',
            outcome: 'indeterminate',
            error: 'Continuation may already be running.',
          },
          409,
        );
      }
      return baseImplementation(input, init);
    });
    const { continueExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueExecutionTargetMessage({
        conversationId: 'conversation-1',
        environment: { kind: 'saved', id: environmentId('environment-remote') },
        message: 'Do not continue twice',
      }),
    ).rejects.toMatchObject({
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
  });

  test('rejects remote foreground continuation when a pre-fix conversation cwd escapes the verified SSH workspace', async () => {
    installRemoteStationFetch(
      '/api/orchestration/chat/conversation-1/continue',
      foregroundHandle(),
      { workingDirectory: '/srv/station', existingSessionCwd: '/srv/secret' },
    );
    const { continueExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueExecutionTargetMessage({
        conversationId: 'conversation-1',
        environment: { kind: 'saved', id: environmentId('environment-remote') },
        message: 'Continue only in the verified checkout',
      }),
    ).rejects.toThrow('does not match the verified SSH environment workspace');
    expect(
      fetchMock.mock.calls.some(
        ([url]) =>
          String(url) ===
          `${REMOTE_API}/api/orchestration/chat/conversation-1/continue`,
      ),
    ).toBe(false);
  });

  test('continues remote foreground work only after confirming the persisted cwd matches the verified SSH workspace', async () => {
    const handle = foregroundHandle();
    installRemoteStationFetch(
      '/api/orchestration/chat/conversation-1/continue',
      handle,
      { workingDirectory: '/srv/station', existingSessionCwd: '/srv/station' },
    );
    const { continueExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueExecutionTargetMessage({
        conversationId: 'conversation-1',
        environment: { kind: 'saved', id: environmentId('environment-remote') },
        message: 'Continue only in the verified checkout',
      }),
    ).resolves.toEqual(handle);
    expect(
      fetchMock.mock.calls.some(
        ([url]) =>
          String(url) ===
          `${REMOTE_API}/api/orchestration/sessions/conversation-1`,
      ),
    ).toBe(true);
  });

  test('delegate_task refuses to reattach a legacy worktree record and directs the caller to start fresh', async () => {
    installCurrentStationFetch('/tmp/workspace');
    const owner = 'legacy-owner';
    const service = localService();
    service.readSession.mockResolvedValue({
      session: { cwd: '/tmp/workspace' },
      events: [
        {
          method: 'session.started',
          metadata: {
            environmentId: 'environment-current',
            targetKind: 'agent',
            targetId: 'reviewer',
            workspaceIsolation: { mode: 'worktree' },
            userId: owner,
          },
        },
      ],
    } as never);
    const { delegateTask } = await import('../station-control-delegation.js');
    await expect(
      delegateTask(
        {
          ...delegatedWorktreeTarget,
          userId: owner,
          prompt: 'Reattach',
          sessionId: 'task:11111111-1111-4111-8111-111111111111',
        },
        service as never,
      ),
    ).rejects.toMatchObject({
      code: 'continuation_workspace_corrupt_worktree_binding',
      message: expect.stringContaining('Start a fresh Session'),
    });
    expect(service.startSessionInternal).not.toHaveBeenCalled();
    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('a legacy worktree record keeps its original isolation after the Project default changes and directs the caller to start fresh', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`) {
        return json({ environmentId: 'environment-current' });
      }
      if (url === `${CURRENT_API}/api/agents/codex`) {
        return json({
          success: true,
          data: { slug: 'codex', available: true },
        });
      }
      if (url === `${CURRENT_API}/api/projects/workspace`) {
        return json({
          success: true,
          data: {
            workingDirectory: '/srv/station',
            defaultWorkspaceIsolation: 'shared',
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const orchestrationService = localService();
    orchestrationService.currentConversationSessionId.mockReturnValue(
      'conversation:local-project:session:b',
    );
    orchestrationService.readSession.mockImplementation(
      async (sessionId?: string) =>
        ({
          session: { cwd: '/srv/station' },
          events: [
            {
              method: 'session.configured',
              metadata:
                sessionId === 'conversation:local-project:session:b'
                  ? {
                      environmentId: 'environment-current',
                      targetKind: 'agent',
                      targetId: 'codex',
                      connectionId: 'codex',
                    }
                  : {
                      environmentId: 'environment-current',
                      targetKind: 'agent',
                      targetId: 'legacy-agent-a',
                      projectSlug: 'workspace',
                      workspaceIsolation: { mode: 'worktree' },
                    },
            },
          ],
        }) as never,
    );
    const { continueExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueExecutionTargetMessage(
        {
          conversationId: 'conversation:local-project',
          message: 'Continue in the original isolation',
        },
        orchestrationService as never,
      ),
    ).rejects.toMatchObject({
      code: 'continuation_workspace_corrupt_worktree_binding',
      message: expect.stringContaining('Start a fresh Session'),
    });
    expect(orchestrationService.startSessionInternal).not.toHaveBeenCalled();
    expect(orchestrationService.dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('retires a never-used predecessor through the conditional service operation once the successor has started', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`) {
        return json({ environmentId: 'environment-current' });
      }
      if (url === `${CURRENT_API}/api/agents/codex`) {
        return json({
          success: true,
          data: { slug: 'codex', available: true },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const orchestrationService = localService();
    const retireNeverRanSession = vi.fn(async () => ({ stopped: true }));
    Object.assign(orchestrationService, {
      resolveConversationContinuation: vi.fn(async () => ({
        sessionId: 'conversation:retire:session:2',
        startRequired: true,
        retirePredecessorSessionId: 'conversation:retire',
      })),
      retireNeverRanSession,
    });
    orchestrationService.readSession.mockResolvedValue({
      session: { cwd: '/srv/scratch' },
      events: [
        {
          method: 'session.configured',
          metadata: {
            environmentId: 'environment-current',
            targetKind: 'agent',
            targetId: 'codex',
          },
        },
      ],
    } as never);
    const { continueExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await continueExecutionTargetMessage(
      {
        userId: 'test-user',
        conversationId: 'conversation:retire',
        message: 'Use the other model',
      },
      orchestrationService as never,
    );

    // The stop is decided inside the service, not by an unconditional
    // `stopSession` dispatch from this wrapper.
    await vi.waitFor(() =>
      expect(retireNeverRanSession).toHaveBeenCalledWith(
        'conversation:retire',
        expect.objectContaining({ userId: 'test-user' }),
      ),
    );
    expect(orchestrationService.dispatchWithReceipt).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'stopSession' }),
      expect.anything(),
    );
  });

  // archive#3421: this is the seam the bug lived in. The pure binding function
  // is tested separately; what was broken is that a DIRECTORY-bound
  // conversation reached the continuation with no workspace at all, because
  // only the project shape was rebuilt. Swapping the session-cwd read for a
  // field nothing writes leaves the pure tests green and restores the bug, so
  // the seam needs its own proof.
  test.each([
    ['opencode', 'opencode'],
    ['acp', 'acp'],
  ] as const)(
    'a follow-up keeps the provider its current session runs on (stored %s, R2)',
    async (stored, expected) => {
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === `${CURRENT_API}/.well-known/station/v1`)
          return json({ environmentId: 'environment-current' });
        if (url === `${CURRENT_API}/api/agents/opencode-agent`)
          return json({
            success: true,
            data: {
              slug: 'opencode-agent',
              available: true,
              execution: { agentConnectionId: 'opencode' },
            },
          });
        if (url === `${CURRENT_API}/api/connections/opencode`)
          return json({
            success: true,
            data: {
              id: 'opencode',
              kind: 'agent',
              type: 'acp',
              name: 'OpenCode',
              enabled: true,
              status: 'ready',
              capabilities: ['agent-runtime', 'acp'],
              prerequisites: [],
              // The preview is now off: a new chat would get `acp`.
              config: { engineId: 'acp', provider: 'acp' },
            },
          });
        throw new Error(`Unexpected request: ${url}`);
      });
      const orchestrationService = localService();
      const resolveConversationContinuation = vi.fn(async () => ({
        sessionId: 'conversation:opencode:session:2',
        startRequired: true,
      }));
      Object.assign(orchestrationService, { resolveConversationContinuation });
      orchestrationService.readSession.mockResolvedValue({
        session: { cwd: '/srv/scratch', provider: stored },
        events: [
          {
            method: 'session.configured',
            metadata: {
              environmentId: 'environment-current',
              targetKind: 'agent',
              targetId: 'opencode-agent',
              connectionId: 'opencode',
            },
          },
        ],
      } as never);
      const { continueExecutionTargetMessage } = await import(
        '../station-control-delegation.js'
      );
      await continueExecutionTargetMessage(
        {
          userId: 'test-user',
          conversationId: 'conversation:opencode',
          message: 'Keep going',
        },
        orchestrationService as never,
      ).catch(() => undefined);
      expect(resolveConversationContinuation).toHaveBeenCalledWith(
        'conversation:opencode',
        expect.anything(),
        expect.objectContaining({ provider: expected }),
      );
    },
  );

  test('continues local work for a conversation bound to a directory rather than a project', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`) {
        return json({ environmentId: 'environment-current' });
      }
      if (url === `${CURRENT_API}/api/agents/codex`) {
        return json({
          success: true,
          data: { slug: 'codex', available: true },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const orchestrationService = localService();
    const resolveConversationContinuation = vi.fn(async () => ({
      sessionId: 'conversation:local-directory:session:1',
      startRequired: true,
      transcriptSeed: 'Prior conversation transcript: token amber-42.',
    }));
    Object.assign(orchestrationService, { resolveConversationContinuation });
    orchestrationService.readSession.mockResolvedValue({
      session: { cwd: '/srv/scratch' },
      events: [
        {
          method: 'session.configured',
          metadata: {
            environmentId: 'environment-current',
            targetKind: 'agent',
            targetId: 'codex',
            // No projectSlug: a plain `station chat` from a shell.
          },
        },
      ],
    } as never);
    const { continueExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueExecutionTargetMessage(
        {
          userId: 'test-user',
          conversationId: 'conversation:local-directory',
          message: 'Continue where this conversation already lives',
        },
        orchestrationService as never,
      ),
    ).resolves.toMatchObject({
      conversationId: 'conversation:local-directory',
    });
    // No project lookup: the binding names a directory, so nothing should try
    // to resolve a project's working directory for it.
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes('/api/projects/'),
      ),
    ).toBe(false);
    expect(resolveConversationContinuation).toHaveBeenCalledWith(
      'conversation:local-directory',
      expect.anything(),
      { provider: 'station-agent' },
    );
    expect(orchestrationService.sessionCommands.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          threadId: 'conversation:local-directory:session:1',
          cwd: '/srv/scratch',
          metadata: expect.objectContaining({
            conversationId: 'conversation:local-directory',
          }),
        }),
      }),
      expect.anything(),
    );
    expect(orchestrationService.dispatchWithReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'sendTurn',
        input: expect.objectContaining({
          threadId: 'conversation:local-directory:session:1',
          ambientContext: expect.stringContaining('amber-42'),
        }),
      }),
      expect.anything(),
      expect.objectContaining({
        nativeMemoryReadAuthority: expect.objectContaining({
          userId: 'test-user',
        }),
      }),
    );
  });

  test('rejects direct remote delegation to a project outside the verified SSH workspace', async () => {
    installRemoteStationFetch(
      '/api/orchestration/delegations',
      {},
      {
        workingDirectory: '/srv/station',
        projects: { secret: '/srv/secret' },
      },
    );
    const { delegateTask } = await import('../station-control-delegation.js');

    await expect(
      delegateTask({
        prompt: 'Inspect the secret checkout',
        target: {
          ...savedTarget(),
          workspace: { kind: 'project', projectSlug: 'secret' },
        },
      }),
    ).rejects.toThrow('does not match the verified SSH environment workspace');
    expect(
      fetchMock.mock.calls.some(
        ([url]) =>
          String(url) === `${REMOTE_API}/api/orchestration/delegations`,
      ),
    ).toBe(false);
  });

  test('rejects remote foreground dispatch to a directory outside the verified SSH workspace', async () => {
    installRemoteStationFetch(
      '/api/orchestration/chat',
      {},
      {
        workingDirectory: '/srv/station',
      },
    );
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      executeExecutionTargetMessage({
        target: {
          ...savedTarget(),
          workspace: { kind: 'directory', cwd: '/srv/secret' },
        },
        message: 'Inspect the secret checkout',
      }),
    ).rejects.toThrow('does not match the verified SSH environment workspace');
    expect(
      fetchMock.mock.calls.some(
        ([url]) => String(url) === `${REMOTE_API}/api/orchestration/chat`,
      ),
    ).toBe(false);
  });

  test("answers a receiver's folder refusal on a remote foreground send with this Station's own sentence", async () => {
    installRemoteStationFetch('/api/orchestration/chat', {});
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input) === `${REMOTE_API}/api/orchestration/chat`
        ? json(
            {
              success: false,
              code: 'working-directory-not-granted',
              error: 'RECEIVER-TEXT must not be relayed',
            },
            403,
          )
        : base(input, init),
    );
    const { executeExecutionTargetMessage, REMOTE_FOLDER_NOT_GRANTED_MESSAGE } =
      await import('../station-control-delegation.js');

    const failure = await executeExecutionTargetMessage({
      target: savedTarget(),
      message: 'Inspect',
    }).catch((error: unknown) => error as Error);

    expect((failure as Error).message).toBe(REMOTE_FOLDER_NOT_GRANTED_MESSAGE);
  });

  test('executes a local foreground message through the injected service', async () => {
    installCurrentStationFetch();
    const service = localService();
    const authority = hostedAuthority('alpha');
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    const result = await executeExecutionTargetMessage(
      {
        userId: 'test-user',
        target: currentTarget(),
        message: 'Inspect this',
        conversationId: 'conversation-local',
        clientTurnId: 'client-turn-local',
        readAuthority: authority,
      },
      service as never,
    );

    expect(result).toMatchObject({
      conversationId: 'conversation-local',
      target: { kind: 'agent', id: 'reviewer' },
    });
    expect(service.startSessionInternal).toHaveBeenCalledTimes(1);
    expect(service.startSessionInternal.mock.calls[0]?.[2]).toMatchObject({
      resourceAdmissionIntent: 'interactive_user',
    });
    expect(service.dispatchWithReceipt).toHaveBeenCalledTimes(1);
    expect(service.dispatchWithReceipt.mock.calls[0][0]).toMatchObject({
      type: 'sendTurn',
      input: {
        threadId: 'conversation-local',
        input: 'Inspect this',
        clientTurnId: 'client-turn-local',
      },
    });
    expect(service.sessionCommands.execute.mock.calls[0][1]).toEqual({
      userId: 'shared-user',
      tenantExecutionContext: { tenantId: 'alpha', source: 'request' },
    });
    expect(service.dispatchWithReceipt.mock.calls[0][1]).toEqual({
      userId: 'shared-user',
      tenantExecutionContext: { tenantId: 'alpha', source: 'request' },
    });
  });

  test('carries captured Pane admission through the real foreground bridge', async () => {
    installCurrentStationFetch();
    const service = localService();
    const admission = foregroundAdmission();
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    const result = await executeExecutionTargetMessage(
      {
        target: {
          ...currentTarget(),
          workspace: { kind: 'project', projectSlug: 'workspace' },
        },
        message: admission.message,
        userId: 'shared-user',
        readAuthority: hostedAuthority('alpha'),
      },
      service as never,
      admission,
    );

    expect(result).toMatchObject({
      target: { kind: 'agent', id: 'reviewer' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(service.startSessionInternal.mock.calls[0]?.[2]).toMatchObject({
      foregroundInvocationAdmission: admission,
    });
    expect(service.dispatchWithReceipt.mock.calls[0]?.[2]).toMatchObject({
      foregroundInvocationAdmission: admission,
    });
  });

  test.each([
    ['saved Environment', { target: savedTarget('reviewer') }],
    [
      'model override',
      { target: { ...currentTarget(), model: { override: 'other' } } },
    ],
    [
      'attachment',
      {
        attachments: [
          {
            kind: 'file',
            name: 'x',
            mediaType: 'text/plain',
            dataUrl: 'data:text/plain,x',
          },
        ],
      },
    ],
    ['ambient context', { ambientContext: 'late replacement' }],
  ])(
    'refuses Pane admission with %s before local adapter effects',
    async (_name, overrides) => {
      installCurrentStationFetch();
      const service = localService();
      const admission = foregroundAdmission();
      const { executeExecutionTargetMessage } = await import(
        '../station-control-delegation.js'
      );
      const target = {
        ...currentTarget(),
        workspace: { kind: 'project' as const, projectSlug: 'workspace' },
      };
      await expect(
        executeExecutionTargetMessage(
          {
            target,
            message: admission.message,
            userId: 'shared-user',
            readAuthority: hostedAuthority('alpha'),
            ...overrides,
          } as never,
          service as never,
          admission,
        ),
      ).rejects.toThrow('captured Workspace Pane action is unavailable');
      expect(service.startSessionInternal).not.toHaveBeenCalled();
      expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
    },
  );

  test('derives webhook admission from the server-owned ephemeral seam', async () => {
    installCurrentStationFetch();
    const service = localService();
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await executeExecutionTargetMessage(
      {
        userId: 'test-user',
        target: currentTarget(),
        message: 'Webhook delivery',
        conversationId: 'conversation-webhook',
        ephemeral: true,
        webhookTokenId: 'token-1',
        readAuthority: hostedAuthority('alpha'),
      },
      service as never,
    );

    expect(service.startSessionInternal.mock.calls[0]?.[2]).toMatchObject({
      ephemeralSessionVisibility: true,
      resourceAdmissionIntent: 'webhook',
    });
  });

  test('derives delegated/background admission from server-carried delegation metadata', async () => {
    installCurrentStationFetch();
    const service = localService();
    // The conversation is a delegated child Station derived.
    service.sessionDispatchFacts.mockImplementation(() => ({
      taskBound: false,
      delegatedChild: true,
      priorOrigin: (): TurnDispatchOrigin => 'delegation',
    }));
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await executeExecutionTargetMessage(
      {
        userId: 'test-user',
        target: currentTarget(),
        message: 'Delegated delivery',
        conversationId: 'conversation-delegated',
        delegation: {
          mode: 'isolated-child',
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: 'parent' as never,
          rootAgentSlug: 'root' as never,
        },
        delegationProvenance: 'caller-derived',
        readAuthority: hostedAuthority('alpha'),
      },
      service as never,
    );

    expect(service.startSessionInternal.mock.calls[0]?.[2]).toMatchObject({
      resourceAdmissionIntent: 'delegated_background',
    });
    // #4512: the same server-carried fact classifies the send's turn.
    const sendTurn = service.dispatchWithReceipt.mock.calls.find(
      (call: unknown[]) => (call[0] as { type?: string }).type === 'sendTurn',
    );
    expect(sendTurn?.[2]).toMatchObject({ dispatchOrigin: 'delegation' });
  });

  test('#4830: a delegated send naming a fresh conversation id is delegation, not unknown', async () => {
    installCurrentStationFetch();
    const service = localService();
    // No Session holds the id yet: the send starts the delegated child.
    service.conversationSessionIds.mockImplementation(() => []);
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    await executeExecutionTargetMessage(
      {
        userId: 'test-user',
        target: currentTarget(),
        message: 'Delegated to a named new conversation',
        conversationId: 'conversation-fresh',
        delegation: {
          mode: 'isolated-child',
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: 'parent' as never,
          rootAgentSlug: 'root' as never,
        },
        delegationProvenance: 'caller-derived',
        readAuthority: hostedAuthority('alpha'),
      },
      service as never,
    );
    const sendTurn = service.dispatchWithReceipt.mock.calls.find(
      (call: unknown[]) => (call[0] as { type?: string }).type === 'sendTurn',
    );
    expect(sendTurn?.[2]).toMatchObject({ dispatchOrigin: 'delegation' });
  });

  test("#4830: a delegated send into a person's existing chat keeps that chat the person's", async () => {
    installCurrentStationFetch();
    const service = localService();
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    await executeExecutionTargetMessage(
      {
        userId: 'test-user',
        target: currentTarget(),
        message: 'A message into a person chat',
        conversationId: 'conversation-person',
        delegation: {
          mode: 'isolated-child',
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: 'parent' as never,
          rootAgentSlug: 'root' as never,
        },
        delegationProvenance: 'caller-derived',
        readAuthority: hostedAuthority('alpha'),
      },
      service as never,
    );
    const sendTurn = service.dispatchWithReceipt.mock.calls.find(
      (call: unknown[]) => (call[0] as { type?: string }).type === 'sendTurn',
    );
    expect(sendTurn?.[2]).toMatchObject({ dispatchOrigin: 'unknown' });
  });

  test("#4512: a requester's own delegation claim does not classify the turn as delegation", async () => {
    installCurrentStationFetch();
    const service = localService();
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    await executeExecutionTargetMessage(
      {
        userId: 'test-user',
        target: currentTarget(),
        message: 'A person naming a delegation',
        conversationId: 'conversation-claimed',
        delegation: {
          mode: 'isolated-child',
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: 'parent' as never,
          rootAgentSlug: 'root' as never,
        },
        delegationProvenance: 'direct-claim',
        readAuthority: hostedAuthority('alpha'),
      },
      service as never,
    );
    const sendTurn = service.dispatchWithReceipt.mock.calls.find(
      (call: unknown[]) => (call[0] as { type?: string }).type === 'sendTurn',
    );
    expect(sendTurn).toBeDefined();
    expect(
      (sendTurn?.[2] as { dispatchOrigin?: string } | undefined)
        ?.dispatchOrigin,
    ).toBeUndefined();
    // #4568: a foreground send names no respawn intent; the service derives
    // it from who caused the turn.
    expect(
      (sendTurn?.[2] as { resourceAdmissionIntent?: string } | undefined)
        ?.resourceAdmissionIntent,
    ).toBeUndefined();
  });

  test('derives queued/background admission from the fixed background route seam', async () => {
    installCurrentStationFetch();
    const service = localService();
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await executeExecutionTargetMessage(
      {
        userId: 'test-user',
        target: currentTarget(),
        message: 'Queued replay',
        conversationId: 'conversation-background',
        automaticBackground: true,
        readAuthority: hostedAuthority('alpha'),
      },
      service as never,
    );

    expect(service.startSessionInternal.mock.calls[0]?.[2]).toMatchObject({
      resourceAdmissionIntent: 'queued_background',
    });
    // #4512: no delegation context, so the send names no delegated origin.
    const sendTurn = service.dispatchWithReceipt.mock.calls.find(
      (call: unknown[]) => (call[0] as { type?: string }).type === 'sendTurn',
    );
    expect(sendTurn).toBeDefined();
    expect(
      (sendTurn?.[2] as { dispatchOrigin?: string } | undefined)
        ?.dispatchOrigin,
    ).toBeUndefined();
    // #4568: the send's own respawn of a cold Session stays background too.
    expect(sendTurn?.[2]).toMatchObject({
      resourceAdmissionIntent: 'queued_background',
    });
  });

  test('refuses a foreground start without fabricating a session when provider creation is uncertain', async () => {
    installCurrentStationFetch();
    const service = localService();
    service.sessionCommands.execute.mockResolvedValueOnce({
      status: 'indeterminate',
      receipt: { commandId: 'unknown-creation', status: 'accepted' },
      receiptStatus: 'unavailable',
      message: 'Provider creation is unresolved.',
      code: 'SESSION_START_INDETERMINATE',
    } as never);
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    await expect(
      executeExecutionTargetMessage(
        {
          userId: 'test-user',
          target: currentTarget(),
          message: 'Do not dispatch twice',
          conversationId: 'unknown-creation',
          readAuthority: hostedAuthority('alpha'),
        },
        service as never,
      ),
    ).rejects.toMatchObject({
      name: 'SessionStartIndeterminateError',
      code: 'SESSION_START_INDETERMINATE',
    });
    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('returns typed indeterminate foreground evidence instead of dispatching a second turn', async () => {
    installCurrentStationFetch();
    const service = localService();
    service.sessionCommands.execute.mockResolvedValueOnce({
      status: 'indeterminate',
      receipt: {
        commandId: 'command-uncertain',
        threadId: 'conversation-uncertain',
        commandType: 'startSession',
        status: 'accepted',
        createdAt: '2026-08-13T00:00:00.000Z',
      },
      receiptStatus: 'unavailable',
      session: {
        threadId: 'conversation-uncertain',
        provider: 'claude',
        status: 'ready',
        createdAt: '2026-08-13T00:00:00.000Z',
        updatedAt: '2026-08-13T00:00:00.000Z',
      },
      message: 'Session started, but its accepted receipt is unavailable.',
    } as never);
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      executeExecutionTargetMessage(
        {
          userId: 'test-user',
          target: currentTarget(),
          message: 'Do not dispatch twice',
          conversationId: 'conversation-uncertain',
          readAuthority: hostedAuthority('alpha'),
        },
        service as never,
      ),
    ).rejects.toMatchObject({
      name: 'ForegroundMessageIndeterminateError',
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
      detail: {
        receiptStatus: 'unavailable',
        session: { threadId: 'conversation-uncertain' },
      },
    });
    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('continues a remote task through its canonical delegation route', async () => {
    const followUp = {
      taskId: 'task-1',
      sessionId: 'task-1',
      status: 'dispatched',
      environment: {
        id: 'environment-remote',
        name: 'Home media',
        kind: 'ssh',
      },
      target: { kind: 'agent', id: 'codex' },
    };
    installRemoteStationFetch('/api/orchestration/delegations', followUp);
    const baseImplementation = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (
        String(input) ===
        `${REMOTE_API}/api/orchestration/delegations/task-1/continue`
      ) {
        return json({ success: true, data: followUp });
      }
      return baseImplementation(input, init);
    });
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueDelegatedTask({
        taskId: 'task-1',
        environmentId: 'environment-remote',
        message: 'Continue',
        modelOptions: { reasoningEffort: 'high' },
      }),
    ).resolves.toMatchObject(followUp);

    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith('/delegations/task-1/continue'),
    );
    expect(bodyOf(call!)).toEqual({
      clientTurnId: expect.any(String),
      message: 'Continue',
      modelOptions: { reasoningEffort: 'high' },
    });
  });

  test('supervises a remote conversation through its current child Session, never its completed root (station#3414)', async () => {
    const conversationId = 'task:remote-root';
    const currentSessionId = 'task:remote-root:session:child-2';
    const snapshot = {
      conversationId,
      taskId: conversationId,
      sessionId: currentSessionId,
      currentSessionId,
      status: 'running',
      environment: {
        id: 'environment-remote',
        name: 'Home media',
        kind: 'ssh',
      },
      target: { kind: 'agent', id: 'codex' },
      pendingRequest: {
        id: 'request-child',
        allowedDecisions: approvalDecisions({ includeCancel: true }),
      },
      eventCount: 2,
      canInterrupt: true,
      resumable: false,
    };
    installRemoteStationFetch('/api/orchestration/delegations', {});
    const baseImplementation = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (
        url ===
        `${REMOTE_API}/api/orchestration/delegations/${encodeURIComponent(conversationId)}`
      ) {
        return json({ success: true, data: snapshot });
      }
      if (
        url ===
        `${REMOTE_API}/api/orchestration/delegations/${encodeURIComponent(conversationId)}/events`
      ) {
        return json({
          success: true,
          data: {
            ...snapshot,
            events: [
              {
                sequence: 1,
                method: 'turn.started',
                kind: 'lifecycle',
              },
            ],
            nextCursor: 'station-task-events:v1:1',
            hasMore: false,
          },
        });
      }
      if (
        url ===
        `${REMOTE_API}/api/orchestration/delegations/${encodeURIComponent(conversationId)}/respond`
      ) {
        expect(bodyOf([input, init] as Parameters<typeof fetch>)).toEqual({
          requestId: 'request-child',
          decision: 'accept',
        });
        return json({
          success: true,
          data: {
            ...snapshot,
            requestId: 'request-child',
            status: 'resolved',
            decision: 'accept',
          },
        });
      }
      if (
        url ===
        `${REMOTE_API}/api/orchestration/delegations/${encodeURIComponent(conversationId)}/interrupt`
      ) {
        expect(bodyOf([input, init] as Parameters<typeof fetch>)).toEqual({});
        return json({
          success: true,
          data: { ...snapshot, interruptRequested: true },
        });
      }
      return baseImplementation(input, init);
    });
    const {
      interruptDelegatedTask,
      observeDelegatedTask,
      observeDelegatedTaskEvents,
      respondToDelegatedTaskRequest,
    } = await import('../station-control-delegation.js');

    await expect(
      observeDelegatedTask({
        taskId: conversationId,
        environmentId: 'environment-remote',
      }),
    ).resolves.toMatchObject({ currentSessionId });
    await expect(
      observeDelegatedTaskEvents({
        taskId: conversationId,
        environmentId: 'environment-remote',
      }),
    ).resolves.toMatchObject({ currentSessionId, events: [{ sequence: 1 }] });
    await expect(
      respondToDelegatedTaskRequest({
        taskId: conversationId,
        environmentId: 'environment-remote',
        requestId: 'request-child',
        decision: 'accept',
      }),
    ).resolves.toMatchObject({ currentSessionId });
    await expect(
      interruptDelegatedTask({
        taskId: conversationId,
        environmentId: 'environment-remote',
      }),
    ).resolves.toMatchObject({ currentSessionId, interruptRequested: true });

    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes(`/sessions/${encodeURIComponent(conversationId)}`),
      ),
    ).toBe(false);
  });

  /**
   * archive#3414. This is a Conversation capability, not a claim that its
   * current child Session itself can be reopened. A busy child refuses a
   * concurrent turn; a completed/failed/canceled child is continued by
   * reserving the next child.
   */
  test('reports continuation capability from the current child state, not as a constant', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      observeDelegatedTask(
        { taskId: 'task-alpha', readAuthority: authority },
        localDelegatedTaskService('running') as never,
      ),
    ).resolves.toMatchObject({ status: 'running', resumable: false });

    // A completed child is replaceable under the same durable Conversation.
    await expect(
      observeDelegatedTask(
        { taskId: 'task-alpha', readAuthority: authority },
        localDelegatedTaskService('completed') as never,
      ),
    ).resolves.toMatchObject({ status: 'completed', resumable: true });

    // Failed/canceled child Sessions also preserve the Conversation and can
    // start the next child.
    await expect(
      observeDelegatedTask(
        { taskId: 'task-alpha', readAuthority: authority },
        localDelegatedTaskService('failed') as never,
      ),
    ).resolves.toMatchObject({ status: 'failed', resumable: true });

    // A state this contract does not recognize projects as `unknown`, and a
    // capability nobody can compute is not claimed.
    await expect(
      observeDelegatedTask(
        { taskId: 'task-alpha', readAuthority: authority },
        localDelegatedTaskService('not-a-lifecycle-state') as never,
      ),
    ).resolves.toMatchObject({ status: 'unknown', resumable: false });

    // Every remaining lifecycle state, both directions, so the derivation is
    // pinned rather than sampled: a hand-listed set and this contract-derived
    // one agree on today's states and diverge on tomorrow's, and only an
    // exhaustive check can say which one is running.
    for (const [status, expected] of [
      ['queued', true],
      ['canceled', true],
      ['needs_input', false],
      ['review_pending', false],
      ['blocked', false],
    ] as const) {
      await expect(
        observeDelegatedTask(
          { taskId: 'task-alpha', readAuthority: authority },
          localDelegatedTaskService(status) as never,
        ),
      ).resolves.toMatchObject({ status, resumable: expected });
    }
  });

  /**
   * #764 diagnosis, pinned. A cleanly completed external-engine (ACP) turn —
   * `turn.completed` with a non-cancelled finishReason as its terminal event
   * — folds `completed` through the REAL lifecycle projection and therefore
   * reads resumable. The live "(no longer accepts follow-up turns)" reading
   * for a completed task is the OTHER fold: an unresolved `request.opened`
   * after the terminal event, which pins `review_pending`; that snapshot
   * correctly steers to `respond`, not continue, so its non-resumable line
   * is honest. resumable's derivation itself is not weakened.
   */
  test('folds a completed external-engine delegated task as resumable, and a trailing unresolved request as not (#764)', async () => {
    const { projectSessionLifecycle } = await import(
      '../../services/orchestration/session-lifecycle-service.js'
    );
    const baseSession = {
      provider: 'acp',
      threadId: 'task-acp',
      status: 'ready',
      createdAt: '2026-08-27T00:00:00.000Z',
      updatedAt: '2026-08-27T00:00:05.000Z',
    } as never;
    const completedTurn = [
      { method: 'session.started', initialState: 'created' },
      { method: 'session.configured' },
      { method: 'turn.started', turnId: 'turn-1' },
      { method: 'turn.completed', turnId: 'turn-1', finishReason: 'stop' },
    ] as never[];
    const withTrailingRequest = [
      ...completedTurn,
      {
        method: 'request.opened',
        requestId: 'request-late',
        requestType: 'approval',
      },
    ] as never[];

    expect(
      projectSessionLifecycle({
        session: baseSession,
        events: completedTurn,
      }),
    ).toMatchObject({ lifecycleState: 'idle' });
    expect(
      projectSessionLifecycle({
        session: baseSession,
        events: withTrailingRequest,
      }),
    ).toMatchObject({ lifecycleState: 'review_pending' });

    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      observeDelegatedTask(
        { taskId: 'task-alpha', readAuthority: authority },
        localDelegatedTaskService('completed', 'acp') as never,
      ),
    ).resolves.toMatchObject({ status: 'completed', resumable: true });

    const reviewPending = localDelegatedTaskService('review_pending', 'acp');
    await expect(
      observeDelegatedTask(
        { taskId: 'task-alpha', readAuthority: authority },
        reviewPending as never,
      ),
    ).resolves.toMatchObject({
      status: 'review_pending',
      resumable: false,
      pendingRequest: { id: 'request-alpha' },
    });
  });

  test('status routes through the lineage-aware read when the current session id is not the root (routing pin only) (#764)', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const service = localDelegatedTaskService('completed');
    // This is a DOUBLE, not a lineage fixture: its readSession returns detail
    // for any id, so it cannot discriminate look-through from raw reads. It
    // pins only the ROUTING — loadDelegatedTask must call the lineage-aware
    // readCurrentConversationSession for a current-env task. The actual
    // reserved-but-unstarted look-through (and the retried continue through
    // it) is proven against the REAL service/store below.
    service.currentConversationSessionId = vi.fn(
      () => 'task-alpha:session:reserved-child',
    );
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      observeDelegatedTask(
        { taskId: 'task-alpha', readAuthority: authority },
        service as never,
      ),
    ).resolves.toMatchObject({
      status: 'completed',
      resumable: true,
      sessionId: 'task-alpha',
    });
    expect(service.readCurrentConversationSession).toHaveBeenCalledWith(
      'task-alpha',
      expect.anything(),
    );
  });

  // #764: the only tool-layer proof of the reserved-unstarted
  // tail used the stub double above, whose readSession answers for ANY id and
  // therefore cannot fail. This one builds the real EventStore and real
  // OrchestrationService so the reservation, the lineage read, and the
  // retried continue all run the production derivations.
  test('a reconciled continue after an uncertain start reuses the same reserved child through the real lineage store (#764)', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'delegate-continuation-'));
    const eventStore = new EventStore(join(tmp, 'orchestration.sqlite'));
    let service: OrchestrationService | undefined;
    try {
      const claude = new ContinuationFakeAdapter('claude');
      const stationAgent = new ContinuationFakeAdapter('station-agent');
      const adapters = [claude, stationAgent];
      service = new OrchestrationService({
        adapterRegistry: {
          register() {},
          get(provider: string) {
            return adapters.find((adapter) => adapter.provider === provider);
          },
          list() {
            return adapters;
          },
        },
        eventBus: new EventBus(),
        eventStore,
        logger: { debug: vi.fn(), warn: vi.fn() },
      });
      // The Station's owner continues their own Task.
      const authority = sessionReadAuthorityFromRequest(
        'worktree-owner',
        undefined,
        undefined,
      );
      const conversationId = 'task-continue-real';
      const binding = {
        taskId: 'task-continue-real',
        conversationId,
        environmentId: 'environment-current',
        environmentName: 'Current environment',
        targetKind: 'agent',
        targetId: 'reviewer',
        userId: 'worktree-owner',
      };
      const started = await service.sessionCommands.execute(
        {
          type: 'start-session',
          input: {
            threadId: conversationId,
            provider: 'claude',
            metadata: { userId: 'worktree-owner' },
          },
        },
        { userId: 'worktree-owner' },
      );
      if (started.status !== 'accepted') throw new Error(started.message);
      eventStore.appendEvent({
        eventId: 'continue-real-configured',
        provider: 'claude',
        threadId: conversationId,
        sessionId: conversationId,
        method: 'session.configured',
        metadata: binding,
        createdAt: '2026-08-28T00:00:00.500Z',
      });
      eventStore.appendEvent({
        eventId: 'continue-real-completed',
        provider: 'claude',
        threadId: conversationId,
        sessionId: conversationId,
        method: 'session.state-changed',
        from: 'running',
        to: 'completed',
        sessionState: 'completed',
        previousState: 'running',
        transitionReason: 'turn_completed',
        transitionSource: 'runtime',
        createdAt: '2026-08-28T00:00:01.000Z',
      });

      installCurrentStationFetch();
      const { continueDelegatedTask } = await import(
        '../station-control-delegation.js'
      );

      // The provider call throws after entry. Without a definitive provider
      // refusal receipt, this is uncertain rather than proof of no effects.
      // The reserved child must remain the sole lineage tail.
      stationAgent.startSession.mockImplementationOnce(async () => {
        throw new Error('simulated failed start');
      });
      await expect(
        continueDelegatedTask(
          {
            taskId: conversationId,
            message: 'first attempt',
            readAuthority: authority,
          },
          service as never,
        ),
      ).rejects.toThrow('simulated failed start');
      const lineage = eventStore.conversationSessions(conversationId);
      expect(lineage).toHaveLength(2);
      const reservedChildId = lineage.at(-1)!.sessionId;
      await expect(
        continueDelegatedTask(
          {
            taskId: conversationId,
            message: 'unsafe immediate retry',
            readAuthority: authority,
          },
          service as never,
        ),
      ).rejects.toThrow("Your new message wasn't sent.");
      expect(stationAgent.startSession).toHaveBeenCalledTimes(1);
      // Production observes terminal evidence only after its append commits;
      // a failed exit is retryable, while exit code 0 would mark this child completed.
      const exited: CanonicalRuntimeEvent = {
        eventId: 'confirmed-start-terminal',
        provider: stationAgent.provider,
        threadId: reservedChildId,
        sessionId: reservedChildId,
        method: 'session.exited',
        exitCode: 1,
        createdAt: new Date().toISOString(),
      };
      eventStore.appendEvent(exited);
      expect(eventStore.sessionTurnBoundaryAuthority().observe(exited)).toEqual(
        { kind: 'applied' },
      );

      // The retry must look through the reserved-unstarted tail to the
      // predecessor's binding and REUSE the same reserved child identity,
      // not dead-end on a missing binding and not reserve a second child.
      const retry = await continueDelegatedTask(
        {
          taskId: conversationId,
          message: 'retry after failed start',
          readAuthority: authority,
        },
        service as never,
      );
      expect(retry).toMatchObject({
        conversationId,
        taskId: conversationId,
        sessionId: reservedChildId,
        currentSessionId: reservedChildId,
        status: 'dispatched',
      });
      expect(
        eventStore.conversationSessions(conversationId),
        'the retry must reuse the reservation, not mint a second child',
      ).toHaveLength(2);
      expect(stationAgent.startedSessionThreadIds()).toEqual([reservedChildId]);
    } finally {
      try {
        await service?.shutdown();
      } finally {
        eventStore.close();
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  test('continues an ended task through a child Session rather than reopening its predecessor', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const service = localDelegatedTaskService('completed');
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueDelegatedTask(
        {
          taskId: 'task-alpha',
          message: 'One more thing',
          readAuthority: authority,
        },
        service as never,
      ),
    ).resolves.toMatchObject({
      conversationId: 'task-alpha',
      taskId: 'task-alpha',
      sessionId: 'task-alpha:session:child-1',
      currentSessionId: 'task-alpha:session:child-1',
    });
    expect(service.startSessionInternal).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          threadId: 'task-alpha:session:child-1',
        }),
      }),
      expect.anything(),
      expect.objectContaining({
        conversationIdentity: expect.objectContaining({
          conversationId: 'task-alpha',
        }),
      }),
    );
    expect(service.dispatchWithReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'sendTurn',
        input: expect.objectContaining({
          threadId: 'task-alpha:session:child-1',
        }),
      }),
      expect.anything(),
      expect.objectContaining({ nativeMemoryReadAuthority: authority }),
    );
  });

  // Station #90 lane D (D2): the child a follow-up starts carries the
  // route-set owner attribution, like a fresh delegation.
  test('a follow-up child Session carries the unattributed-agent marker the route set', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const service = localDelegatedTaskService('completed');
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    await continueDelegatedTask(
      {
        taskId: 'task-alpha',
        message: 'One more thing',
        readAuthority: authority,
        ownerAttribution: 'unattributed-agent',
      },
      service as never,
    );
    const [command, context] = service.startSessionInternal.mock
      .calls[0] as unknown as [
      { input: { threadId: string } },
      Record<string, unknown>,
    ];
    expect(command.input.threadId).toBe('task-alpha:session:child-1');
    expect(context.ownerAttribution).toBe('unattributed-agent');
  });

  test('a foreground start carries the owner attribution in its start context', async () => {
    installCurrentStationFetch();
    const service = localService();
    const { executeExecutionTargetMessage } = await import(
      '../station-control-delegation.js'
    );
    await executeExecutionTargetMessage(
      {
        target: currentTarget(),
        message: 'agent-started foreground',
        userId: 'shared-user',
        ownerAttribution: 'unattributed-agent',
      },
      service as never,
    );
    const context = service.startSessionInternal.mock.calls[0]?.[1] as
      | Record<string, unknown>
      | undefined;
    expect(context?.ownerAttribution).toBe('unattributed-agent');
  });

  test('a marked portable task refuses continuation without a fresh offer admission', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const base = localDelegatedTaskService('completed');
    // The persisted session binding carries the server-minted portable
    // consent marker (stamped at dispatch, re-stamped after the
    // reserved-key strip) — a follow-up without a freshly re-admitted
    // offer must refuse BEFORE any provider effect, not silently bypass
    // the explicit portable mode's contract across the persist boundary.
    const markedDetail = {
      session: {
        threadId: 'task-alpha',
        lifecycleState: 'completed',
        eventCount: 2,
        delegation: {
          taskId: 'task-alpha',
          environmentId: 'environment-current',
          environmentName: 'Current environment',
          targetKind: 'agent',
          targetId: 'reviewer',
        },
      },
      events: [
        {
          method: 'session.configured',
          metadata: {
            taskId: 'task-alpha',
            environmentId: 'environment-current',
            environmentName: 'Current environment',
            targetKind: 'agent',
            targetId: 'reviewer',
            userId: 'shared-user',
            [PORTABLE_EXECUTION_CONSENT_METADATA_KEY]: {
              portableProjectId: 'prj_shared',
              resourceId: 'git.example/acme/repo',
              localProjectId: 'local-project-1',
            },
          },
        },
      ],
    };
    const service = {
      ...base,
      readSession: vi.fn(async () => markedDetail),
      readCurrentConversationSession: vi.fn(async () => markedDetail),
    };
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueDelegatedTask(
        {
          taskId: 'task-alpha',
          message: 'One more thing',
          readAuthority: authority,
        },
        service as never,
      ),
    ).rejects.toMatchObject({ code: 'receiver_execution_not_offered' });
    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
    expect(service.startSessionInternal).not.toHaveBeenCalled();
  });

  test.each(
    [
      { portableProjectId: 'prj_shared', resourceId: 'git.example/acme/repo' },
      {
        portableProjectId: 42,
        resourceId: 'git.example/acme/repo',
        localProjectId: 'local-project-1',
      },
      {
        portableProjectId: 'prj_shared',
        resourceId: null,
        localProjectId: 'local-project-1',
      },
      { portableProjectId: '', resourceId: 'git.example/acme/repo' },
      null,
      'corrupted marker',
      [],
    ].map((marker) => ({ marker })),
  )(
    'an unprovable portable marker fails closed with history retained: %j',
    async ({ marker }) => {
      installCurrentStationFetch();
      const authority = hostedAuthority('alpha');
      const base = localDelegatedTaskService('completed');
      // A marker minted before the ORIGINAL-incarnation field existed
      // cannot prove its association: the follow-up fails closed with the
      // named stale outcome — never silently upgraded — while the thread's
      // history stays readable for a new explicit execution.
      const legacyMarkedDetail = {
        session: {
          threadId: 'task-alpha',
          lifecycleState: 'completed',
          eventCount: 2,
          delegation: {
            taskId: 'task-alpha',
            environmentId: 'environment-current',
            environmentName: 'Current environment',
            targetKind: 'agent',
            targetId: 'reviewer',
          },
        },
        events: [
          {
            method: 'session.configured',
            metadata: {
              taskId: 'task-alpha',
              environmentId: 'environment-current',
              environmentName: 'Current environment',
              targetKind: 'agent',
              targetId: 'reviewer',
              userId: 'shared-user',
              [PORTABLE_EXECUTION_CONSENT_METADATA_KEY]: marker,
            },
          },
        ],
      };
      const service = {
        ...base,
        readSession: vi.fn(async () => legacyMarkedDetail),
        readCurrentConversationSession: vi.fn(async () => legacyMarkedDetail),
      };
      const { continueDelegatedTask, observeDelegatedTask } = await import(
        '../station-control-delegation.js'
      );

      await expect(
        continueDelegatedTask(
          {
            taskId: 'task-alpha',
            message: 'One more thing',
            readAuthority: authority,
            // Even a willing factory cannot upgrade a legacy marker.
            authorizeReceiverExecution: vi.fn(async () => {
              throw new Error('must not mint for a stale marker');
            }),
          },
          service as never,
        ),
      ).rejects.toMatchObject({ code: 'receiver_execution_consent_stale' });
      expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
      expect(service.startSessionInternal).not.toHaveBeenCalled();
      // History is retained: the task still observes as completed.
      await expect(
        observeDelegatedTask(
          { taskId: 'task-alpha', readAuthority: authority },
          service as never,
        ),
      ).resolves.toMatchObject({ status: 'completed' });
    },
  );

  test('a marked portable continue mints from the marker and threads admission to the child effects', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const base = localDelegatedTaskService('completed');
    // The persisted marker names the full association INCLUDING the
    // ORIGINAL incarnation. The follow-up body carries no portable ids
    // at all — the mint must name the marker's ids, never caller input.
    const markedDetail = {
      session: {
        threadId: 'task-alpha',
        lifecycleState: 'completed',
        eventCount: 2,
        delegation: {
          taskId: 'task-alpha',
          environmentId: 'environment-current',
          environmentName: 'Current environment',
          targetKind: 'agent',
          targetId: 'reviewer',
        },
      },
      events: [
        {
          method: 'session.configured',
          metadata: {
            taskId: 'task-alpha',
            environmentId: 'environment-current',
            environmentName: 'Current environment',
            targetKind: 'agent',
            targetId: 'reviewer',
            userId: 'shared-user',
            [PORTABLE_EXECUTION_CONSENT_METADATA_KEY]: {
              portableProjectId: 'prj_shared',
              resourceId: 'git.example/acme/repo',
              localProjectId: 'local-project-1',
            },
          },
        },
      ],
    };
    const service = {
      ...base,
      readSession: vi.fn(async () => markedDetail),
      readCurrentConversationSession: vi.fn(async () => markedDetail),
    };
    const recheck = vi.fn(async () => {});
    const authorizeReceiverExecution = vi.fn(
      async (_workspace: {
        portableProjectId: string;
        resourceId: string;
      }) => ({
        portableProjectId: 'prj_shared',
        resourceId: 'git.example/acme/repo',
        admittedProject: {
          slug: 'receiver-local',
          localProjectId: 'local-project-1',
          resourcePath: '/fixture/checkout',
        },
        recheck,
      }),
    );
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueDelegatedTask(
        {
          taskId: 'task-alpha',
          message: 'Follow up on the receiver',
          readAuthority: authority,
          authorizeReceiverExecution,
        },
        service as never,
      ),
    ).resolves.toMatchObject({ sessionId: 'task-alpha:session:child-1' });
    // Minted exactly once, for the MARKER's ids — the body has no ids.
    expect(authorizeReceiverExecution).toHaveBeenCalledTimes(1);
    expect(authorizeReceiverExecution.mock.calls[0]![0]).toEqual({
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
    });
    expect(recheck).toHaveBeenCalled();
    // The new child session starts under the admission, scoped to the
    // lineage-resolved child thread with the server-minted consent
    // (identity plus ORIGINAL incarnation) re-stamped.
    expect(service.startSessionInternal).toHaveBeenCalledTimes(1);
    const startInternal = (
      service.startSessionInternal.mock.calls as unknown as Array<
        [unknown, unknown, Record<string, any> | undefined]
      >
    )[0]![2];
    expect(startInternal?.receiverExecutionAdmission?.admitted).toMatchObject({
      threadId: 'task-alpha:session:child-1',
      projectSlug: 'receiver-local',
      cwd: resolve('/fixture/checkout'),
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
      localProjectId: 'local-project-1',
    });
    expect(startInternal?.portableExecutionConsent).toEqual({
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
      localProjectId: 'local-project-1',
    });
    // The turn effect carries the same admission, scoped to the child.
    const turnInternal = (
      service.dispatchWithReceipt.mock.calls as unknown as Array<
        [unknown, unknown, Record<string, any> | undefined]
      >
    ).find((call) => (call[0] as { type?: string }).type === 'sendTurn')?.[2];
    expect(turnInternal?.receiverExecutionAdmission?.admitted).toMatchObject({
      threadId: 'task-alpha:session:child-1',
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
      localProjectId: 'local-project-1',
    });
  });

  test('a withdrawal between mint and dispatch refuses the portable continue', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const base = localDelegatedTaskService('completed');
    const markedDetail = {
      session: {
        threadId: 'task-alpha',
        lifecycleState: 'completed',
        eventCount: 2,
        delegation: {
          taskId: 'task-alpha',
          environmentId: 'environment-current',
          environmentName: 'Current environment',
          targetKind: 'agent',
          targetId: 'reviewer',
        },
      },
      events: [
        {
          method: 'session.configured',
          metadata: {
            taskId: 'task-alpha',
            environmentId: 'environment-current',
            environmentName: 'Current environment',
            targetKind: 'agent',
            targetId: 'reviewer',
            userId: 'shared-user',
            [PORTABLE_EXECUTION_CONSENT_METADATA_KEY]: {
              portableProjectId: 'prj_shared',
              resourceId: 'git.example/acme/repo',
              localProjectId: 'local-project-1',
            },
          },
        },
      ],
    };
    const service = {
      ...base,
      readSession: vi.fn(async () => markedDetail),
      readCurrentConversationSession: vi.fn(async () => markedDetail),
    };
    // The mint succeeds; the operator withdraws the offer before the
    // dispatch. The mint-time recheck refuses with no provider effect.
    const authorizeReceiverExecution = vi.fn(
      async (_workspace: {
        portableProjectId: string;
        resourceId: string;
      }) => ({
        portableProjectId: 'prj_shared',
        resourceId: 'git.example/acme/repo',
        admittedProject: {
          slug: 'receiver-local',
          localProjectId: 'local-project-1',
          resourcePath: '/fixture/checkout',
        },
        recheck: async () => {
          throw new ReceiverExecutionRefusal(
            'receiver_execution_not_offered',
            'This Station does not currently offer execution for the requested Project resource.',
          );
        },
      }),
    );
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      continueDelegatedTask(
        {
          taskId: 'task-alpha',
          message: 'Follow up after withdrawal',
          readAuthority: authority,
          authorizeReceiverExecution,
        },
        service as never,
      ),
    ).rejects.toMatchObject({ code: 'receiver_execution_not_offered' });
    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
    expect(service.startSessionInternal).not.toHaveBeenCalled();
  });

  test('a marked portable respond threads a fresh admission scoped to the current session', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const base = localDelegatedTaskService('running');
    const markedDetail = {
      session: {
        threadId: 'task-alpha',
        lifecycleState: 'running',
        eventCount: 3,
        delegation: {
          taskId: 'task-alpha',
          environmentId: 'environment-current',
          environmentName: 'Current environment',
          targetKind: 'agent',
          targetId: 'reviewer',
        },
      },
      events: [
        {
          method: 'session.configured',
          metadata: {
            taskId: 'task-alpha',
            environmentId: 'environment-current',
            environmentName: 'Current environment',
            targetKind: 'agent',
            targetId: 'reviewer',
            userId: 'shared-user',
            [PORTABLE_EXECUTION_CONSENT_METADATA_KEY]: {
              portableProjectId: 'prj_shared',
              resourceId: 'git.example/acme/repo',
              localProjectId: 'local-project-1',
            },
          },
        },
        {
          method: 'request.opened',
          requestId: 'request-alpha',
          requestType: 'approval',
          allowedDecisions: approvalDecisions({ includeCancel: true }),
        },
      ],
    };
    const service = {
      ...base,
      readSession: vi.fn(async () => markedDetail),
      readCurrentConversationSession: vi.fn(async () => markedDetail),
    };
    const recheck = vi.fn(async () => {});
    const authorizeReceiverExecution = vi.fn(
      async (_workspace: {
        portableProjectId: string;
        resourceId: string;
      }) => ({
        portableProjectId: 'prj_shared',
        resourceId: 'git.example/acme/repo',
        admittedProject: {
          slug: 'receiver-local',
          localProjectId: 'local-project-1',
          resourcePath: '/fixture/checkout',
        },
        recheck,
      }),
    );
    const { respondToDelegatedTaskRequest } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      respondToDelegatedTaskRequest(
        {
          taskId: 'task-alpha',
          requestId: 'request-alpha',
          decision: 'accept',
          readAuthority: authority,
          authorizeReceiverExecution,
        },
        service as never,
      ),
    ).resolves.toMatchObject({ requestId: 'request-alpha' });
    expect(authorizeReceiverExecution).toHaveBeenCalledTimes(1);
    expect(authorizeReceiverExecution.mock.calls[0]![0]).toEqual({
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
    });
    // The thread id is the lineage-resolved current session (the trusted
    // owner), never a body id — the body carries no thread at all.
    expect(service.dispatchWithReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'respondToRequest',
        threadId: 'task-alpha',
        requestId: 'request-alpha',
      }),
      expect.anything(),
      expect.objectContaining({
        receiverExecutionAdmission: expect.objectContaining({
          admitted: expect.objectContaining({
            threadId: 'task-alpha',
            portableProjectId: 'prj_shared',
            resourceId: 'git.example/acme/repo',
            localProjectId: 'local-project-1',
          }),
        }),
      }),
    );
  });

  // docs/design/event-content-spill.md: an approval whose bound call holds
  // spilled arguments (a Codex file change's diff) is answered with the
  // digest covering them, so the server's content gate admits it.
  // docs/design/event-content-spill.md: the tool echoes the server's
  // binding (what an allow must load and the digest the gate checks).
  test('refuses every decision while the current host has no approval choices', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const service = localDelegatedTaskService('running');
    const detail = (await service.readSession('task-alpha', authority))!;
    Object.assign(detail.events[1]!, { allowedDecisions: undefined });
    const { respondToDelegatedTaskRequest } = await import(
      '../station-control-delegation.js'
    );
    for (const decision of [
      'accept',
      'acceptForSession',
      'decline',
      'cancel',
    ] as const) {
      await expect(
        respondToDelegatedTaskRequest(
          {
            taskId: 'task-alpha',
            requestId: 'request-alpha',
            decision,
            readAuthority: authority,
          },
          service as never,
        ),
      ).rejects.toThrow(
        'Open the request in Station to use its current choices.',
      );
    }
    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('allows a request with spilled content by echoing the server binding', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const service = Object.assign(localDelegatedTaskService('running'), {
      readApprovalContentBinding: vi.fn(() => ({
        requestEventId: 'open-fc',
        request: {},
        bound: [],
        required: true,
        viewedContentDigest: `sha256-${'d'.repeat(64)}`,
      })),
    });
    const { respondToDelegatedTaskRequest } = await import(
      '../station-control-delegation.js'
    );
    await respondToDelegatedTaskRequest(
      {
        taskId: 'task-alpha',
        requestId: 'request-alpha',
        decision: 'accept',
        readAuthority: authority,
      },
      service as never,
    );
    expect(service.readApprovalContentBinding).toHaveBeenCalledWith(
      'task-alpha',
      'request-alpha',
      authority,
    );
    expect(service.dispatchWithReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'respondToRequest',
        expectedRequestEventId: 'open-fc',
        viewedContentDigest: `sha256-${'d'.repeat(64)}`,
      }),
      expect.anything(),
      undefined,
    );
  });

  test("pins the request event the tool read, not the binding's current one", async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const service = Object.assign(localDelegatedTaskService('running'), {
      readApprovalContentBinding: vi.fn(() => ({
        requestEventId: 'open-current',
        request: {},
        bound: [],
        required: true,
        viewedContentDigest: `sha256-${'d'.repeat(64)}`,
      })),
    });
    // The detail the tool reads names the request event it saw.
    const detail = (await service.readSession('task-alpha', authority))!;
    Object.assign(detail.events[1]!, { eventId: 'open-read' });
    const { respondToDelegatedTaskRequest } = await import(
      '../station-control-delegation.js'
    );
    await respondToDelegatedTaskRequest(
      {
        taskId: 'task-alpha',
        requestId: 'request-alpha',
        decision: 'accept',
        readAuthority: authority,
      },
      service as never,
    );
    expect(service.dispatchWithReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRequestEventId: 'open-read' }),
      expect.anything(),
      undefined,
    );
  });

  // The binding comes from the real OrchestrationService over a real
  // EventStore holding a stored request and its bound tool.started whose
  // arguments were stored out of line: the digest the tool sends is the one
  // the server's own binding computes over both, not the request alone.
  test('echoes the real service binding over a stored request and its spilled bound call', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const eventStore = new EventStore(
      join(makeTempDir('delegate-binding-'), 'orchestration.sqlite'),
    );
    const real = new OrchestrationService({
      adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
      eventBus: new EventBus(),
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    try {
      real.initialize();
      const at = new Date().toISOString();
      eventStore.upsertSession({
        provider: 'codex',
        threadId: 'task-alpha',
        status: 'ready',
        createdAt: at,
        updatedAt: at,
      });
      eventStore.appendEvent({
        eventId: 'start-fc',
        provider: 'codex',
        threadId: 'task-alpha',
        createdAt: at,
        method: 'tool.started',
        itemId: 'item-fc',
        toolCallId: 'item-fc',
        toolName: 'apply_patch',
        arguments: { changes: { 'a.ts': { diff: 'x\n'.repeat(40_000) } } },
      });
      eventStore.appendEvent({
        eventId: 'open-fc',
        provider: 'codex',
        threadId: 'task-alpha',
        createdAt: at,
        method: 'request.opened',
        requestId: 'request-alpha',
        requestType: 'approval',
        title: 'Approve file changes',
        payload: { itemId: 'item-fc' },
      });
      const binding = real.readApprovalContentBinding(
        'task-alpha',
        'request-alpha',
        INTERNAL_SESSION_READ_SCOPE,
      )!;
      expect(binding.required).toBe(true);
      expect(binding.bound).toHaveLength(1);
      const service = Object.assign(localDelegatedTaskService('running'), {
        // Authorization is the stub's; what is bound and digested is real.
        readApprovalContentBinding: (threadId: string, requestId: string) =>
          real.readApprovalContentBinding(
            threadId,
            requestId,
            INTERNAL_SESSION_READ_SCOPE,
          ),
      });
      const { respondToDelegatedTaskRequest } = await import(
        '../station-control-delegation.js'
      );
      await respondToDelegatedTaskRequest(
        {
          taskId: 'task-alpha',
          requestId: 'request-alpha',
          decision: 'accept',
          readAuthority: authority,
        },
        service as never,
      );
      const requestOnly = `sha256-${createHash('sha256')
        .update(viewedContentPreimage(binding.request))
        .digest('hex')}`;
      const covering = `sha256-${createHash('sha256')
        .update(viewedContentPreimage(binding.request, binding.bound))
        .digest('hex')}`;
      expect(covering).not.toBe(requestOnly);
      expect(service.dispatchWithReceipt).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'respondToRequest',
          expectedRequestEventId: 'open-fc',
          viewedContentDigest: covering,
        }),
        expect.anything(),
        undefined,
      );
    } finally {
      await real.shutdown();
      eventStore.close();
    }
  });

  test('an interrupt on a marked portable session acquires no new authority', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const base = localDelegatedTaskService('running');
    const markedDetail = {
      session: {
        threadId: 'task-alpha',
        lifecycleState: 'running',
        eventCount: 2,
        delegation: {
          taskId: 'task-alpha',
          environmentId: 'environment-current',
          environmentName: 'Current environment',
          targetKind: 'agent',
          targetId: 'reviewer',
        },
      },
      events: [
        {
          method: 'session.configured',
          metadata: {
            taskId: 'task-alpha',
            environmentId: 'environment-current',
            environmentName: 'Current environment',
            targetKind: 'agent',
            targetId: 'reviewer',
            userId: 'shared-user',
            [PORTABLE_EXECUTION_CONSENT_METADATA_KEY]: {
              portableProjectId: 'prj_shared',
              resourceId: 'git.example/acme/repo',
              localProjectId: 'local-project-1',
            },
          },
        },
      ],
    };
    const service = {
      ...base,
      readSession: vi.fn(async () => markedDetail),
      readCurrentConversationSession: vi.fn(async () => markedDetail),
    };
    const { interruptDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    // Stopping/cancellation mints nothing and takes no admission input:
    // the interrupt input has no factory slot at all.
    await expect(
      interruptDelegatedTask(
        { taskId: 'task-alpha', readAuthority: authority },
        service as never,
      ),
    ).resolves.toMatchObject({ interruptRequested: true });
    expect(service.dispatchWithReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'interruptTurn' }),
      expect.anything(),
    );
  });

  test('defers model-option capability to the current continuation resolver, not the predecessor provider (station#3414)', async () => {
    installCurrentStationFetch();
    const authority = hostedAuthority('alpha');
    const baseImplementation = fetchMock.getMockImplementation()!;
    const installCurrentEngine = (provider: 'codex' | 'acp') => {
      fetchMock.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url === `${CURRENT_API}/api/agents/reviewer`) {
          return json({
            success: true,
            data: {
              slug: 'reviewer',
              name: 'Reviewer',
              available: true,
              execution: { agentConnectionId: 'current-engine' },
            },
          });
        }
        if (url === `${CURRENT_API}/api/connections/current-engine`) {
          return json({
            success: true,
            data: {
              id: 'current-engine',
              kind: 'agent',
              type: provider === 'codex' ? 'codex' : 'acp',
              enabled: true,
              status: 'ready',
              capabilities: ['agent-runtime'],
              config: { provider },
            },
          });
        }
        return baseImplementation(input, init);
      });
    };
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    // The predecessor says station-agent, which used to reject every option
    // before the child could resolve. The current codex Agent accepts this
    // exact option, so it must reach the shared resolver and child dispatch.
    installCurrentEngine('codex');
    const accepted = localDelegatedTaskService('completed', 'station-agent');
    await expect(
      continueDelegatedTask(
        {
          taskId: 'task-alpha',
          message: 'Continue with current engine',
          modelOptions: { reasoningEffort: 'high' },
          readAuthority: authority,
        },
        accepted as never,
      ),
    ).resolves.toMatchObject({ sessionId: 'task-alpha:session:child-1' });
    expect(accepted.dispatchWithReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          modelOptions: { reasoningEffort: 'high' },
        }),
      }),
      expect.anything(),
      expect.objectContaining({ nativeMemoryReadAuthority: authority }),
    );

    // The inverse proves the old predecessor can no longer launder an option
    // through a child whose actual provider refuses it.
    installCurrentEngine('acp');
    const rejected = localDelegatedTaskService('completed', 'codex');
    await expect(
      continueDelegatedTask(
        {
          taskId: 'task-alpha',
          message: 'Reject against the current engine',
          modelOptions: { reasoningEffort: 'high' },
          readAuthority: hostedAuthority('alpha'),
        },
        rejected as never,
      ),
    ).rejects.toThrow(
      "Unsupported option 'reasoningEffort' for acp target 'reviewer'",
    );
    expect(rejected.startSessionInternal).not.toHaveBeenCalled();
  });

  test('uses trusted alpha authority for every local delegated-task callback without recursive HTTP', async () => {
    installCurrentStationFetch();
    const service = localDelegatedTaskService();
    const authority = hostedAuthority('alpha');
    const {
      continueDelegatedTask,
      interruptDelegatedTask,
      listDelegatedTasks,
      observeDelegatedTask,
      observeDelegatedTaskEvents,
      respondToDelegatedTaskRequest,
    } = await import('../station-control-delegation.js');

    await expect(
      listDelegatedTasks({ readAuthority: authority }, service as never),
    ).resolves.toMatchObject({ tasks: [{ taskId: 'task-alpha' }] });
    await expect(
      observeDelegatedTask(
        { taskId: 'task-alpha', readAuthority: authority },
        service as never,
      ),
    ).resolves.toMatchObject({ taskId: 'task-alpha' });
    await expect(
      observeDelegatedTaskEvents(
        { taskId: 'task-alpha', readAuthority: authority },
        service as never,
      ),
    ).resolves.toMatchObject({
      events: expect.arrayContaining([
        expect.objectContaining({ sequence: 1 }),
      ]),
    });
    await continueDelegatedTask(
      {
        taskId: 'task-alpha',
        message: 'Continue',
        readAuthority: authority,
      },
      service as never,
    );
    await respondToDelegatedTaskRequest(
      {
        taskId: 'task-alpha',
        requestId: 'request-alpha',
        decision: 'accept',
        readAuthority: authority,
      },
      service as never,
    );
    await interruptDelegatedTask(
      { taskId: 'task-alpha', readAuthority: authority },
      service as never,
    );

    expect(service.dispatchWithReceipt).toHaveBeenCalledTimes(3);
    const dispatchCalls = service.dispatchWithReceipt.mock
      .calls as unknown as Array<[unknown, unknown]>;
    for (const [, context] of dispatchCalls) {
      expect(context).toEqual({
        userId: 'shared-user',
        tenantExecutionContext: { tenantId: 'alpha', source: 'request' },
      });
    }
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes('/api/orchestration/'),
      ),
    ).toBe(false);
  });

  test('fails closed for missing or bravo authority before local task control', async () => {
    installCurrentStationFetch();
    const service = localDelegatedTaskService();
    const { interruptDelegatedTask, observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      observeDelegatedTask(
        { taskId: 'task-alpha', readAuthority: hostedAuthority(undefined) },
        service as never,
      ),
    ).rejects.toThrow('Delegation requires trusted hosted request authority');
    await expect(
      interruptDelegatedTask(
        { taskId: 'task-alpha', readAuthority: hostedAuthority('bravo') },
        service as never,
      ),
    ).rejects.toThrow('Delegated task not found');

    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes('/api/orchestration/'),
      ),
    ).toBe(false);
  });

  // #3158: the stop's derived outcome reaches the route, which
  // undoes a delegated-result cancel when nothing was interrupted.
  test('reports the outcome the orchestration service derived for the interrupt', async () => {
    installCurrentStationFetch();
    const service = localDelegatedTaskService();
    const authority = hostedAuthority('alpha');
    const { interruptDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    service.dispatchWithReceipt.mockResolvedValueOnce({
      receipt: { commandId: 'command-1', status: 'accepted' },
      result: { outcome: 'no-active-turn', threadId: 'task-alpha' },
    } as never);
    await expect(
      interruptDelegatedTask(
        { taskId: 'task-alpha', turnId: 'turn-old', readAuthority: authority },
        service as never,
      ),
    ).resolves.toMatchObject({
      interruptRequested: true,
      interruptOutcome: 'no-active-turn',
    });
    expect(service.dispatchWithReceipt.mock.calls[0]![0]).toEqual({
      type: 'interruptTurn',
      threadId: 'task-alpha',
      turnId: 'turn-old',
    });

    service.dispatchWithReceipt.mockResolvedValueOnce({
      receipt: { commandId: 'command-2', status: 'accepted' },
      result: { outcome: 'cooperative', threadId: 'task-alpha', turnId: 't' },
    } as never);
    await expect(
      interruptDelegatedTask(
        { taskId: 'task-alpha', readAuthority: authority },
        service as never,
      ),
    ).resolves.toMatchObject({ interruptOutcome: 'cooperative' });

    // A result that names no known outcome is reported as unknown, not guessed.
    service.dispatchWithReceipt.mockResolvedValueOnce({
      receipt: { commandId: 'command-3', status: 'accepted' },
      result: { outcome: 'stopped-maybe' },
    } as never);
    const unknown = await interruptDelegatedTask(
      { taskId: 'task-alpha', readAuthority: authority },
      service as never,
    );
    expect(unknown.interruptRequested).toBe(true);
    expect(unknown).not.toHaveProperty('interruptOutcome');
  });
});

/**
 * archive#1783 (ADR 0012 residual) — the delegation tool is an HTTP client
 * to a TARGET environment's Station, and the delegating AGENT reads its
 * snapshot as a statement about that environment. Reporting an open request
 * with no qualification told the agent to wait for an answer that
 * environment can no longer produce: the same defect the UI surfaces had,
 * arriving through a tool result instead of a screen.
 *
 * The consumer is a machine, so the fix is a structured passthrough of the
 * target's own observation — never a local re-derivation, which this process
 * could not perform (it holds neither the target's adapter registry nor its
 * thread attachments).
 */
describe('observeDelegatedTask reports the last decision apart from its delivery (#2880)', () => {
  function installTaskFetch(decisionEvents: Array<Record<string, unknown>>) {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`) {
        return json({ environmentId: 'environment-current' });
      }
      if (url === `${CURRENT_API}/api/orchestration/delegations/task-1`) {
        return json({ success: false, error: 'route not found' }, 404);
      }
      if (url === `${CURRENT_API}/api/orchestration/sessions/task-1`) {
        return json({
          success: true,
          data: {
            session: { threadId: 'task-1', status: 'running' },
            events: [
              {
                method: 'session.configured',
                metadata: {
                  taskId: 'task-1',
                  environmentId: 'environment-current',
                  targetKind: 'agent',
                  targetId: 'reviewer',
                },
              },
              {
                method: 'request.opened',
                requestId: 'req-1',
                requestType: 'approval',
                title: 'touch probe.txt',
              },
              ...decisionEvents,
            ],
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  const recorded = (acknowledgement?: string) => ({
    method: 'request.resolved',
    requestId: 'req-1',
    status: 'approved',
    ...(acknowledgement ? { acknowledgement } : {}),
  });
  const delivery = (fields: Record<string, unknown>) => ({
    method: 'request.delivery',
    requestId: 'req-1',
    ...fields,
  });

  test.each([
    [
      'awaiting an engine acknowledgement',
      [recorded('engine')],
      { delivery: 'awaiting-acknowledgement' },
    ],
    [
      'acknowledged by the engine',
      [recorded('engine'), delivery({ outcome: 'acknowledged', waitedMs: 12 })],
      { delivery: 'acknowledged', waitedMs: 12 },
    ],
    [
      'not acknowledged within the window',
      [
        recorded('engine'),
        delivery({
          outcome: 'unacknowledged',
          reason: 'no-acknowledgement',
          waitedMs: 30_000,
        }),
      ],
      {
        delivery: 'unacknowledged',
        reason: 'no-acknowledgement',
        waitedMs: 30_000,
      },
    ],
    [
      'a late acknowledgement superseding the warning',
      [
        recorded('engine'),
        delivery({
          outcome: 'unacknowledged',
          reason: 'no-acknowledgement',
          waitedMs: 30_000,
        }),
        delivery({ outcome: 'acknowledged', waitedMs: 31_000 }),
      ],
      { delivery: 'acknowledged', waitedMs: 31_000 },
    ],
    [
      'an engine with no acknowledgement',
      [recorded('none')],
      { delivery: 'not-reported' },
    ],
    [
      'a decision predating delivery reporting',
      [recorded()],
      { delivery: 'not-reported' },
    ],
    [
      'Station consuming it in-process',
      [recorded('in-process')],
      {
        delivery: 'in-process',
      },
    ],
  ])('%s', async (_name, decisionEvents, expected) => {
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    installTaskFetch(decisionEvents);

    const snapshot = await observeDelegatedTask({ taskId: 'task-1' });

    expect(snapshot.lastDecision).toEqual({
      requestId: 'req-1',
      status: 'approved',
      ...expected,
    });
    // The recorded decision closes the request whatever its delivery.
    expect(snapshot.pendingRequest).toBeUndefined();
  });

  test('a delivery observation for another request never speaks for this one', async () => {
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    installTaskFetch([
      recorded('engine'),
      {
        ...delivery({ outcome: 'acknowledged', waitedMs: 5 }),
        requestId: 'req-other',
      },
    ]);
    const snapshot = await observeDelegatedTask({ taskId: 'task-1' });
    expect(snapshot.lastDecision?.delivery).toBe('awaiting-acknowledgement');
  });

  test('an earlier unacknowledged decision stays visible after a later one is acknowledged', async () => {
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    const on = (requestId: string, event: Record<string, unknown>) => ({
      ...event,
      requestId,
    });
    installTaskFetch([
      // req-1: never acknowledged.
      recorded('engine'),
      delivery({
        outcome: 'unacknowledged',
        reason: 'no-acknowledgement',
        waitedMs: 30_000,
      }),
      // req-2: unacknowledged, then a late acknowledgement supersedes it.
      on('req-2', recorded('engine')),
      on('req-2', delivery({ outcome: 'unacknowledged', waitedMs: 30_000 })),
      on('req-2', delivery({ outcome: 'acknowledged', waitedMs: 31_000 })),
      // req-3: the latest decision, acknowledged.
      on('req-3', recorded('engine')),
      on('req-3', delivery({ outcome: 'acknowledged', waitedMs: 9 })),
    ]);
    const snapshot = await observeDelegatedTask({ taskId: 'task-1' });
    expect(snapshot.lastDecision).toMatchObject({
      requestId: 'req-3',
      delivery: 'acknowledged',
    });
    expect(snapshot.earlierUnacknowledgedDecisions).toEqual([
      {
        requestId: 'req-1',
        status: 'approved',
        delivery: 'unacknowledged',
        reason: 'no-acknowledgement',
        waitedMs: 30_000,
      },
    ]);
  });

  test('a request the engine closed before Station answered reads closed-by-engine', async () => {
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    // The shape the Codex transport publishes: no acknowledgement, because
    // Station made no decision.
    installTaskFetch([
      {
        method: 'request.resolved',
        requestId: 'req-1',
        status: 'cancelled',
        response: { reason: 'closed-by-engine' },
      },
    ]);
    const snapshot = await observeDelegatedTask({ taskId: 'task-1' });
    expect(snapshot.lastDecision).toEqual({
      requestId: 'req-1',
      status: 'cancelled',
      delivery: 'closed-by-engine',
    });
  });

  test('an earlier request is judged on its latest request.resolved', async () => {
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    installTaskFetch([
      // req-1 was reported unacknowledged, then resolved again: the
      // re-resolution has no report yet, so it is awaiting, not unacknowledged.
      recorded('engine'),
      delivery({ outcome: 'unacknowledged', reason: 'no-acknowledgement' }),
      { ...recorded('engine'), status: 'denied' },
      {
        method: 'request.resolved',
        requestId: 'req-3',
        status: 'approved',
        acknowledgement: 'engine',
      },
      {
        method: 'request.delivery',
        requestId: 'req-3',
        outcome: 'acknowledged',
        waitedMs: 9,
      },
    ]);
    const snapshot = await observeDelegatedTask({ taskId: 'task-1' });
    expect(snapshot.lastDecision?.requestId).toBe('req-3');
    expect(snapshot).not.toHaveProperty('earlierUnacknowledgedDecisions');
  });

  test('no earlier list when the only unacknowledged decision is the latest', async () => {
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    installTaskFetch([
      recorded('engine'),
      delivery({ outcome: 'unacknowledged', reason: 'invalid-reply' }),
    ]);
    const snapshot = await observeDelegatedTask({ taskId: 'task-1' });
    expect(snapshot.lastDecision?.delivery).toBe('unacknowledged');
    expect(snapshot).not.toHaveProperty('earlierUnacknowledgedDecisions');
  });
});

describe('observeDelegatedTask answerability passthrough (station#1783)', () => {
  const observation = {
    answerable: false,
    qualification: 'provider_absent',
    observedBy: 'remote-station#99',
    observedAt: '2026-08-03T12:04:03.000Z',
  };

  function installTaskFetch(session: Record<string, unknown>) {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`) {
        return json({ environmentId: 'environment-current' });
      }
      if (url === `${CURRENT_API}/api/orchestration/delegations/task-1`) {
        return json({ success: false, error: 'route not found' }, 404);
      }
      if (url === `${CURRENT_API}/api/orchestration/sessions/task-1`) {
        return json({
          success: true,
          data: {
            session,
            events: [
              {
                method: 'session.configured',
                metadata: {
                  taskId: 'task-1',
                  environmentId: 'environment-current',
                  targetKind: 'agent',
                  targetId: 'reviewer',
                },
              },
              {
                method: 'request.opened',
                requestId: 'req-stranded',
                requestType: 'approval',
                title: 'Allow write',
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  test('forwards the target Station observation verbatim on the pending request', async () => {
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    installTaskFetch({ threadId: 'task-1', answerability: observation });

    const snapshot = await observeDelegatedTask({ taskId: 'task-1' });

    // Anti-filter: the pending request is still reported.
    expect(snapshot.pendingRequest?.id).toBe('req-stranded');
    // ...and the delegating agent is told, in structured form, that nothing
    // in the target environment could answer it as of that timestamp.
    expect(snapshot.pendingRequest?.answerability).toEqual(observation);
  });

  test('control: an answerable target reports the positive arm', async () => {
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    installTaskFetch({
      threadId: 'task-1',
      answerability: { answerable: true },
    });

    const snapshot = await observeDelegatedTask({ taskId: 'task-1' });
    expect(snapshot.pendingRequest?.answerability).toEqual({
      answerable: true,
    });
  });

  test('a pre-ADR-0012 target sending no decoration is not claimed unanswerable', async () => {
    // The response is parsed, not validated, so the required member is
    // `undefined` at runtime against an older peer. Normalizing at this
    // boundary is what stops a consumer folding `answerability.answerable`
    // and throwing — and the reader has no standing to claim `unanswerable`
    // about a registry it cannot see.
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    installTaskFetch({ threadId: 'task-1' });

    const snapshot = await observeDelegatedTask({ taskId: 'task-1' });
    expect(snapshot.pendingRequest?.answerability).toEqual({
      answerable: true,
    });
  });

  test('a negative arm with no basis is downgraded, not laundered through the tool', async () => {
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    installTaskFetch({
      threadId: 'task-1',
      answerability: { answerable: false, qualification: 'provider_absent' },
    });

    const snapshot = await observeDelegatedTask({ taskId: 'task-1' });
    expect(snapshot.pendingRequest?.answerability).toEqual({
      answerable: true,
    });
  });

  // archive#3963: `message` is pinned alongside `name`/`kind`/`status` for
  // every row here. The http rows (401/403/500) carry the target's own
  // `payload.error` text through unmodified; `timeout` (transport) and
  // `malformed` have no body to read a message from, so `getCanonical` falls
  // back to its fixed `unavailableMessage` — that fallback sentence is the
  // one archive#3963 found silently collapsing distinct conditions when nothing
  // pinned its wording, so it is asserted explicitly here rather than left
  // to drift in either direction.
  test.each([
    [
      '401',
      () => json({ success: false, error: 'unauthorized' }, 401),
      401,
      'http',
      'unauthorized',
    ],
    [
      '403',
      () => json({ success: false, error: 'forbidden' }, 403),
      403,
      'http',
      'forbidden',
    ],
    [
      '500',
      () => json({ success: false, error: 'remote failure' }, 500),
      500,
      'http',
      'remote failure',
    ],
    [
      'timeout',
      () => Promise.reject(new Error('timeout')),
      undefined,
      'transport',
      'The selected Station could not read the delegated task',
    ],
    [
      'malformed',
      () => new Response('not-json', { status: 200 }),
      200,
      'malformed',
      'The selected Station could not read the delegated task',
    ],
  ])(
    'does not degrade a canonical %s failure into the legacy root Session',
    async (_label, canonicalResult, status, kind, message) => {
      let legacyReads = 0;
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === `${CURRENT_API}/.well-known/station/v1`) {
          return json({ environmentId: 'environment-current' });
        }
        if (url === `${CURRENT_API}/api/orchestration/delegations/task-1`) {
          return await canonicalResult();
        }
        if (url === `${CURRENT_API}/api/orchestration/sessions/task-1`) {
          legacyReads += 1;
          return json({ success: true, data: { session: {}, events: [] } });
        }
        throw new Error(`Unexpected request: ${url}`);
      });
      const { observeDelegatedTask } = await import(
        '../station-control-delegation.js'
      );

      await expect(
        observeDelegatedTask({ taskId: 'task-1' }),
      ).rejects.toMatchObject({
        name: 'CanonicalDelegationReadError',
        kind,
        message,
        ...(status === undefined ? {} : { status }),
      });
      expect(legacyReads).toBe(0);
    },
  );

  // archive#3963: `observeDelegatedTaskEvents` shares `getCanonical` with
  // `observeDelegatedTask` above but has no equivalent coverage of its own
  // canonical-failure classification. Only the two classifications that
  // actually fall back to the generic `unavailableMessage` are pinned here
  // (an http failure's own `payload.error` is already covered by the
  // sibling table above and by the wired-route regression test).
  test.each([
    [
      'timeout',
      () => Promise.reject(new Error('timeout')),
      undefined,
      'transport',
    ],
    [
      'malformed',
      () => new Response('not-json', { status: 200 }),
      200,
      'malformed',
    ],
  ])(
    'observeDelegatedTaskEvents pins the generic fallback sentence for a canonical %s failure',
    async (_label, canonicalResult, status, kind) => {
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === `${CURRENT_API}/.well-known/station/v1`) {
          return json({ environmentId: 'environment-current' });
        }
        if (
          url === `${CURRENT_API}/api/orchestration/delegations/task-1/events`
        ) {
          return await canonicalResult();
        }
        throw new Error(`Unexpected request: ${url}`);
      });
      const { observeDelegatedTaskEvents } = await import(
        '../station-control-delegation.js'
      );

      await expect(
        observeDelegatedTaskEvents({ taskId: 'task-1' }),
      ).rejects.toMatchObject({
        name: 'CanonicalDelegationReadError',
        kind,
        message: 'The selected Station could not read delegated task events',
        ...(status === undefined ? {} : { status }),
      });
    },
  );
});

describe('observeDelegatedTaskEvents production summary binding (station#2843)', () => {
  const authority = hostedAuthority('alpha');

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  function productionEventPageService(environmentId = 'environment-current') {
    const calls: number[] = [];
    const events = [
      {
        method: 'session.configured',
        createdAt: '2026-08-16T05:50:00.000Z',
        metadata: {
          taskId: 'task-production',
          environmentId,
          environmentName: 'Current environment',
          targetKind: 'agent',
          targetId: 'codex',
        },
      },
      { method: 'turn.completed', createdAt: '2026-08-16T05:51:00.000Z' },
    ];
    const session = {
      threadId: 'task-production',
      lifecycleState: 'completed',
      eventCount: events.length,
      delegation: {
        taskId: 'task-production',
        environmentId,
        environmentName: 'Current environment',
        targetKind: 'agent-app',
        targetId: 'codex',
      },
    };
    const detail = { session, events };
    return {
      calls,
      readSession: vi.fn(async () => detail),
      readCurrentConversationSession: vi.fn(async () => detail),
      readSessionEventPage: vi.fn(
        async (
          _taskId: string,
          options: { afterSequence: number; limit: number },
        ) => {
          calls.push(options.afterSequence);
          const allEvents = events.map((event, index) => ({
            sequence: index + 1,
            event,
          }));
          const pageEvents = allEvents
            .filter((entry) => entry.sequence > options.afterSequence)
            .slice(0, options.limit);
          const nextSequence =
            pageEvents.at(-1)?.sequence ?? options.afterSequence;
          return {
            // This is the real buildOrchestrationSessionSummary shape for an
            // Agent-app delegation. The public task API deliberately projects
            // both internal Agent and Agent-app targets as kind: "agent".
            session,
            events: pageEvents,
            nextSequence,
            hasMore: nextSequence < allEvents.length,
          };
        },
      ),
    };
  }

  test('reads the first page and continues from its opaque cursor', async () => {
    installCurrentStationFetch();
    const service = productionEventPageService();
    const { observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );

    const first = await observeDelegatedTaskEvents(
      { taskId: 'task-production', limit: 1, readAuthority: authority },
      service as never,
    );
    expect(first).toMatchObject({
      taskId: 'task-production',
      target: { kind: 'agent', id: 'codex' },
      events: [{ sequence: 1 }],
      nextCursor: 'station-task-events:v1:1',
      hasMore: true,
    });

    const second = await observeDelegatedTaskEvents(
      {
        taskId: 'task-production',
        cursor: first.nextCursor,
        limit: 1,
        readAuthority: authority,
      },
      service as never,
    );
    expect(second).toMatchObject({
      events: [{ sequence: 2 }],
      nextCursor: 'station-task-events:v1:2',
      hasMore: false,
    });
    expect(service.calls).toEqual([0, 1]);
  });

  test('still rejects a production-shaped task bound to another environment', async () => {
    installCurrentStationFetch();
    const service = productionEventPageService('environment-other');
    const { observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      observeDelegatedTaskEvents(
        { taskId: 'task-production', readAuthority: authority },
        service as never,
      ),
    ).rejects.toThrow(
      'The requested task does not match a delegated-task binding in the selected environment',
    );
  });

  // archive#3408: the message must name only what this branch checks. User
  // ownership is enforced by the authority-filtered session read, not here.
  test('the binding refusal does not claim to have checked the Station user (station#3408)', async () => {
    installCurrentStationFetch();
    const service = productionEventPageService('environment-other');
    const { observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      observeDelegatedTaskEvents(
        { taskId: 'task-production', readAuthority: authority },
        service as never,
      ),
    ).rejects.toThrow(/^(?!.*Station user).*$/);
  });

  /**
   * archive#3408, the contract the issue is actually about: `delegate status`
   * and `delegate events` must agree about one task.
   *
   * They read the SAME launch binding through two different paths — status
   * reads the raw `session.configured` event, events reads the delegation
   * record `buildOrchestrationSessionSummary` projects from it. Both launch
   * writers persist `targetKind: 'agent'`, and the projection's allowlist
   * dropped exactly that value, so `events` saw a delegation record with no
   * target and refused the caller's own task while `status` accepted it.
   *
   * This drives ONE event through the REAL summary builder rather than
   * hand-feeding a delegation record to the mock — the projection is the only
   * thing that was broken, so a fixture that supplies its output tests
   * nothing. `userId` is present in the binding and must not appear in the
   * projected record or gate either read.
   */
  test('status and events agree on the binding of a locally-launched task (station#3408)', async () => {
    installCurrentStationFetch();
    const { buildOrchestrationSessionSummary } = await import(
      '../../services/orchestration/orchestration-session-state.js'
    );
    const { observeDelegatedTask, observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );

    const bindingEvent = {
      provider: 'station-agent',
      threadId: 'task:local',
      eventId: 'evt-local-1',
      createdAt: '2026-08-19T00:00:01.000Z',
      method: 'session.configured',
      sessionId: 'task:local',
      metadata: {
        taskId: 'task:local',
        environmentId: 'environment-current',
        environmentName: 'Current environment',
        targetKind: 'agent',
        targetId: 'reviewer',
        userId: 'shared-user',
      },
    };
    const summary = buildOrchestrationSessionSummary({
      answerability: {
        threadAttachment: 'detached',
        providerRegistered: true,
        observedBy: 'test-instance#0',
        observedAt: '2026-08-19T00:00:00.000Z',
      },
      persisted: {
        provider: 'station-agent',
        threadId: 'task:local',
        status: 'ready',
        createdAt: '2026-08-19T00:00:00.000Z',
        updatedAt: '2026-08-19T00:00:01.000Z',
      },
      events: [bindingEvent as never],
    });
    const service = {
      // `delegate status` reads the raw binding event.
      readSession: vi.fn(async () => ({
        session: { threadId: 'task:local', lifecycleState: 'running' },
        events: [bindingEvent],
      })),
      readCurrentConversationSession: vi.fn(async () => ({
        session: { threadId: 'task:local', lifecycleState: 'running' },
        events: [bindingEvent],
      })),
      // `delegate events` reads the projected summary built from that event.
      readSessionEventPage: vi.fn(async () => ({
        session: summary,
        events: [{ sequence: 1, event: bindingEvent }],
        nextSequence: 1,
        hasMore: false,
      })),
    };

    const status = await observeDelegatedTask(
      { taskId: 'task:local', readAuthority: authority },
      service as never,
    );
    const page = await observeDelegatedTaskEvents(
      { taskId: 'task:local', readAuthority: authority },
      service as never,
    );

    // The archive#3408 contract itself, asserted first so a regression in the
    // projection reads as "the two verbs disagree" rather than as a shape nit.
    expect(status.target).toEqual({ kind: 'agent', id: 'reviewer' });
    expect(page.target).toEqual(status.target);
    expect(page.taskId).toBe(status.taskId);

    // And the projected record carries the target without having started
    // disclosing the binding user to session-list clients.
    expect(summary.delegation).toMatchObject({
      taskId: 'task:local',
      targetKind: 'agent',
      targetId: 'reviewer',
    });
    expect(summary.delegation).not.toHaveProperty('userId');
  });

  test('still delegates user ownership to the authority-filtered session read', async () => {
    installCurrentStationFetch();
    const readSession = vi.fn(async () => null);
    const readSessionEventPage = vi.fn(async () => null);
    const { observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );

    await expect(
      observeDelegatedTaskEvents(
        {
          taskId: 'task-production',
          readAuthority: hostedAuthority('bravo'),
        },
        { readSession, readSessionEventPage } as never,
      ),
    ).rejects.toThrow('Delegated task not found');
    expect(readSession).toHaveBeenCalledWith(
      'task-production',
      hostedAuthority('bravo'),
      expect.any(Object),
    );
    expect(readSessionEventPage).not.toHaveBeenCalled();
  });

  describe('#484 peer-hop portable refusal translation', () => {
    const PORTABLE_WORKSPACE = {
      kind: 'project-portable' as const,
      portableProjectId: 'prj_portable-proof',
      resourceId: 'git-fixture.example.test/portable-proof/repo',
    };

    function portableInput() {
      return {
        prompt: 'Portable dispatch',
        target: { ...savedTarget(), workspace: PORTABLE_WORKSPACE },
        isRequestAuthorityCurrent: () => true,
      };
    }

    function installPortablePeerFetch(peerPost: () => Response) {
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === `${CURRENT_API}/.well-known/station/v1`) {
          return json({ environmentId: 'environment-current' });
        }
        if (url === `${REMOTE_API}/.well-known/station/v1`) {
          return json({
            environmentId: 'environment-remote',
            capabilities: { portableExecutionOffers: true },
          });
        }
        if (url === `${REMOTE_API}/api/orchestration/delegations`) {
          return peerPost();
        }
        throw new Error(`Unexpected request: ${url}`);
      });
    }

    test('keeps a receiver 403 portable refusal as that code/403 at the controller', async () => {
      installPortablePeerFetch(() =>
        json(
          {
            success: false,
            error:
              'This Station does not currently offer execution for the requested Project resource.',
            code: 'receiver_execution_not_offered',
          },
          403,
        ),
      );
      const { delegateTask } = await import('../station-control-delegation.js');
      const error = await delegateTask(portableInput()).catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as { name?: string }).name).toBe(
        'ReceiverExecutionRefusal',
      );
      expect((error as { code?: string }).code).toBe(
        'receiver_execution_not_offered',
      );
      expect((error as Error).message).toBe(
        'This Station does not currently offer execution for the requested Project resource.',
      );
    });

    test('maps a peer 401 to the actionable authority-changed refusal without relaying peer text', async () => {
      installPortablePeerFetch(() =>
        json({ error: { code: 'authentication_required' } }, 401),
      );
      const { delegateTask } = await import('../station-control-delegation.js');
      const error = await delegateTask(portableInput()).catch(
        (caught: unknown) => caught,
      );
      expect((error as { name?: string }).name).toBe(
        'ReceiverExecutionRefusal',
      );
      expect((error as { code?: string }).code).toBe(
        'receiver_execution_authority_changed',
      );
      expect((error as Error).message).toBe(
        'Portable execution authority changed before forwarding.',
      );
    });

    test.each(['insufficient_scope', { code: 'insufficient_scope' }])(
      'maps a peer insufficient_scope 403 (%j) to the authority-changed refusal',
      async (errorBody) => {
        installPortablePeerFetch(() => json({ error: errorBody }, 403));
        const { delegateTask } = await import(
          '../station-control-delegation.js'
        );
        const error = await delegateTask(portableInput()).catch(
          (caught: unknown) => caught,
        );
        expect((error as { name?: string }).name).toBe(
          'ReceiverExecutionRefusal',
        );
        expect((error as { code?: string }).code).toBe(
          'receiver_execution_authority_changed',
        );
      },
    );

    test.each(['constructor', 'toString', '__proto__'])(
      'rejects inherited property %s as an unknown refusal code',
      async (code) => {
        installPortablePeerFetch(() =>
          json({ code, error: 'private peer diagnostic' }, 403),
        );
        const { delegateTask } = await import(
          '../station-control-delegation.js'
        );
        const error = await delegateTask(portableInput()).catch(
          (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(Error);
        expect((error as { name?: string }).name).not.toBe(
          'ReceiverExecutionRefusal',
        );
        expect((error as { code?: string }).code).toBeUndefined();
        expect((error as Error).message).toBe(
          'The selected Station could not start the delegated task',
        );
      },
    );

    test('does NOT launder an unknown peer 500 into an authorization refusal', async () => {
      installPortablePeerFetch(() =>
        json({ success: false, error: 'database on fire' }, 500),
      );
      const { delegateTask } = await import('../station-control-delegation.js');
      const error = await delegateTask(portableInput()).catch(
        (caught: unknown) => caught,
      );
      expect((error as { name?: string }).name).not.toBe(
        'ReceiverExecutionRefusal',
      );
      expect((error as Error).message).toBe(
        'The selected Station could not start the delegated task',
      );
    });

    describe('forwarded follow-ups (#484 continuation)', () => {
      function installFollowUpPeerFetch(
        peerPost: () => Response,
        pendingRequest = {
          id: 'request-alpha',
          allowedDecisions: approvalDecisions({ includeCancel: true }),
        } as {
          id: string;
          allowedDecisions?: ReturnType<typeof approvalDecisions>;
        },
      ) {
        fetchMock.mockImplementation(async (input) => {
          const url = String(input);
          if (url === `${CURRENT_API}/.well-known/station/v1`) {
            return json({ environmentId: 'environment-current' });
          }
          if (url === `${REMOTE_API}/api/orchestration/delegations/task-alpha`)
            return json({ success: true, data: { pendingRequest } });
          if (
            url ===
              `${REMOTE_API}/api/orchestration/delegations/task-alpha/continue` ||
            url ===
              `${REMOTE_API}/api/orchestration/delegations/task-alpha/respond`
          ) {
            return peerPost();
          }
          throw new Error(`Unexpected request: ${url}`);
        });
      }

      function followUpInput() {
        return {
          taskId: 'task-alpha',
          environmentId: 'environment-remote',
          readAuthority: hostedAuthority('alpha'),
        };
      }

      test('keeps a receiver 403 portable refusal on a forwarded continue', async () => {
        installFollowUpPeerFetch(() =>
          json(
            {
              success: false,
              error:
                'This portable task cannot continue without a current execution offer for its Project resource.',
              code: 'receiver_execution_not_offered',
            },
            403,
          ),
        );
        const { continueDelegatedTask } = await import(
          '../station-control-delegation.js'
        );
        const error = await continueDelegatedTask({
          ...followUpInput(),
          message: 'One more thing',
        }).catch((caught: unknown) => caught);
        expect((error as { name?: string }).name).toBe(
          'ReceiverExecutionRefusal',
        );
        expect((error as { code?: string }).code).toBe(
          'receiver_execution_not_offered',
        );
      });

      test.each(['accept', 'acceptForSession', 'decline', 'cancel'] as const)(
        'refuses %s when an older peer publishes no approval choices',
        async (decision) => {
          const peerPost = vi.fn(() =>
            json({
              success: true,
              data: { requestId: 'request-alpha', status: 'resolved' },
            }),
          );
          installFollowUpPeerFetch(peerPost, { id: 'request-alpha' });
          const { respondToDelegatedTaskRequest } = await import(
            '../station-control-delegation.js'
          );
          await expect(
            respondToDelegatedTaskRequest({
              ...followUpInput(),
              requestId: 'request-alpha',
              decision,
            }),
          ).rejects.toThrow(
            'Open the request in Station to use its current choices.',
          );
          expect(peerPost).not.toHaveBeenCalled();
        },
      );

      test('keeps a receiver 403 stale refusal on a forwarded respond', async () => {
        installFollowUpPeerFetch(() =>
          json(
            {
              success: false,
              error:
                'This portable task predates its Project identity record and cannot continue. Start a new portable execution.',
              code: 'receiver_execution_consent_stale',
            },
            403,
          ),
        );
        const { respondToDelegatedTaskRequest } = await import(
          '../station-control-delegation.js'
        );
        const error = await respondToDelegatedTaskRequest({
          ...followUpInput(),
          requestId: 'request-alpha',
          decision: 'accept',
        }).catch((caught: unknown) => caught);
        expect((error as { name?: string }).name).toBe(
          'ReceiverExecutionRefusal',
        );
        expect((error as { code?: string }).code).toBe(
          'receiver_execution_consent_stale',
        );
      });

      test('leaves a peer 401 on a forwarded continue as the generic sentinel, never a portable refusal', async () => {
        installFollowUpPeerFetch(() =>
          json({ success: false, error: 'peer credential rejected' }, 401),
        );
        const { continueDelegatedTask } = await import(
          '../station-control-delegation.js'
        );
        const error = await continueDelegatedTask({
          ...followUpInput(),
          message: 'One more thing',
        }).catch((caught: unknown) => caught);
        expect((error as { name?: string }).name).toBe(
          'PeerPortableFollowUpError',
        );
        expect((error as { name?: string }).name).not.toBe(
          'ReceiverExecutionRefusal',
        );
        // Caller-safe generic: the peer's text never crosses the seam.
        expect((error as Error).message).toBe(
          'The selected Station could not continue the delegated task',
        );
      });

      test.each(['constructor', '__proto__'])(
        'rejects inherited property %s as an unknown follow-up refusal code',
        async (code) => {
          installFollowUpPeerFetch(() =>
            json({ code, error: 'private peer diagnostic' }, 403),
          );
          const { continueDelegatedTask } = await import(
            '../station-control-delegation.js'
          );
          const error = await continueDelegatedTask({
            ...followUpInput(),
            message: 'One more thing',
          }).catch((caught: unknown) => caught);
          expect((error as { name?: string }).name).toBe(
            'PeerPortableFollowUpError',
          );
          expect((error as { name?: string }).name).not.toBe(
            'ReceiverExecutionRefusal',
          );
          expect((error as Error).message).toBe(
            'The selected Station could not continue the delegated task',
          );
        },
      );

      test.each([
        [
          'malformed JSON body',
          () => new Response('not json', { status: 200 }),
        ],
        [
          'peer 500 disclosing paths',
          () =>
            json(
              {
                success: false,
                error: 'ENOENT /peer/home/secret.ts in prompt "hello"',
              },
              500,
            ),
        ],
        ['ok response without a handle', () => json({ success: true }, 200)],
      ])(
        'maps %s to the generic sentinel without leaking peer text',
        async (_label, peerPost) => {
          installFollowUpPeerFetch(peerPost as () => Response);
          const { continueDelegatedTask } = await import(
            '../station-control-delegation.js'
          );
          const error = await continueDelegatedTask({
            ...followUpInput(),
            message: 'One more thing',
          }).catch((caught: unknown) => caught);
          expect((error as { name?: string }).name).toBe(
            'PeerPortableFollowUpError',
          );
          expect((error as Error).message).toBe(
            'The selected Station could not continue the delegated task',
          );
        },
      );
    });
  });
});

describe('#2324 a delegated task event carries a provider-triggered turn’s trigger', () => {
  test('forwards trigger on the start and terminal of a turn the engine opened itself, and on nothing else', async () => {
    const { projectDelegatedTaskEvent } = await import(
      '../station-control-delegation.js'
    );
    const base = {
      eventId: 'e',
      provider: 'claude',
      threadId: 'task:t',
      createdAt: '2026-09-23T00:00:00.000Z',
      turnId: 'provider:p',
    };
    const trigger = { metadata: { trigger: 'provider' } };
    expect(
      projectDelegatedTaskEvent(1, {
        ...base,
        method: 'turn.started',
        ...trigger,
      }),
    ).toMatchObject({
      kind: 'lifecycle',
      status: 'running',
      trigger: 'provider',
    });
    expect(
      projectDelegatedTaskEvent(2, {
        ...base,
        method: 'turn.completed',
        outputText: 'finished',
        ...trigger,
      }),
    ).toMatchObject({
      kind: 'message',
      status: 'completed',
      text: 'finished',
      trigger: 'provider',
    });
    expect(
      projectDelegatedTaskEvent(3, {
        ...base,
        method: 'turn.aborted',
        reason: 'interrupted',
        ...trigger,
      }),
    ).toMatchObject({
      kind: 'lifecycle',
      status: 'stopped',
      trigger: 'provider',
    });
    expect(
      projectDelegatedTaskEvent(4, {
        ...base,
        method: 'runtime.error',
        severity: 'error',
        message: 'overloaded',
        ...trigger,
      }),
    ).toMatchObject({ kind: 'runtime', trigger: 'provider' });
    // A caller's turn, and a delta inside the provider turn, carry none.
    expect(
      projectDelegatedTaskEvent(4, {
        ...base,
        turnId: 'user-turn',
        method: 'turn.completed',
      }),
    ).not.toHaveProperty('trigger');
    expect(
      projectDelegatedTaskEvent(5, {
        ...base,
        method: 'content.text-delta',
        delta: 'x',
        ...trigger,
      }),
    ).not.toHaveProperty('trigger');
  });
});

describe('#225 a delegated task usage event keeps every canonical usage field', () => {
  test('projects canonical token counters and bounds the opaque tier', async () => {
    const { projectDelegatedTaskEvent } = await import(
      '../station-control-delegation.js'
    );
    const usageEvent = {
      eventId: 'usage-1',
      provider: 'claude',
      threadId: 'task:t',
      createdAt: '2026-10-11T00:00:00.000Z',
      turnId: 'turn-1',
      method: 'token-usage.updated',
      promptTokens: 1200,
      completionTokens: 300,
      reasoningTokens: 120,
      totalTokens: 1500,
      cacheReadTokens: 900,
      cacheWriteTokens: 44785,
      cacheWriteTokens5m: 40000,
      cacheWriteTokens1h: 4785,
      serviceTier: 'standard',
      contextTokens: 62000,
      contextWindowTokens: 200000,
      contextPercent: 31,
      reportedCostUsd: 0.42,
      reportedCost: { amount: 0.07, unit: 'credit', scope: 'turn' },
      pricingSnapshot: {
        id: 'catalog-1',
        capturedAt: '2026-10-11T00:00:00.000Z',
        currency: 'USD',
        provider: 'anthropic',
        model: 'claude-x',
      },
    } satisfies TokenUsageUpdatedEvent;

    expect(projectDelegatedTaskEvent(7, usageEvent)).toEqual({
      sequence: 7,
      method: 'token-usage.updated',
      eventId: 'usage-1',
      kind: 'usage',
      createdAt: '2026-10-11T00:00:00.000Z',
      turnId: 'turn-1',
      promptTokens: 1200,
      completionTokens: 300,
      reasoningTokens: 120,
      totalTokens: 1500,
      cacheReadTokens: 900,
      cacheWriteTokens: 44785,
      cacheWriteTokens5m: 40000,
      cacheWriteTokens1h: 4785,
      serviceTier: 'standard',
      contextTokens: 62000,
      contextWindowTokens: 200000,
      contextPercent: 31,
    });
    expect(
      projectDelegatedTaskEvent(11, { ...usageEvent, contextPercent: 100.5 }),
    ).not.toHaveProperty('contextPercent');

    const longTier = projectDelegatedTaskEvent(8, {
      ...usageEvent,
      serviceTier: 't'.repeat(500),
    });
    expect(longTier).not.toHaveProperty('serviceTier');
    const firstDroppedTier = projectDelegatedTaskEvent(10, {
      ...usageEvent,
      serviceTier: 't'.repeat(65),
    });
    expect(firstDroppedTier).not.toHaveProperty('serviceTier');
    const boundaryTier = projectDelegatedTaskEvent(9, {
      ...usageEvent,
      serviceTier: 't'.repeat(64),
    });
    expect(boundaryTier.serviceTier).toBe('t'.repeat(64));
  });
});

/**
 * #2708 A-3a: `getAgent` now keeps a refusal's `code`, and the delegate
 * route relays a typed code it finds on the error (`delegationRefusal`, the
 * receiver-refusal mapping). Only the current Station's Agent is read here
 * (a peer target forwards before resolution); its refusal rides as a
 * `LocalStationRefusal` cause, which only the station-control tools read,
 * never as the error's `code`.
 */
describe('delegation Agent and Project reads keep a refusal code off the route', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  const REFUSAL = {
    success: false,
    code: 'delegation_depth_exceeded',
    error: 'Delegation depth exceeded.',
  };

  test('this Station’s coded Agent refusal rides as a LocalStationRefusal cause', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`)
        return json({ environmentId: 'environment-current' });
      if (url === `${CURRENT_API}/api/agents/reviewer`)
        return json(REFUSAL, 403);
      throw new Error(`Unexpected request: ${url}`);
    });
    const { delegateTask } = await import('../station-control-delegation.js');
    const { LocalStationRefusal } = await import(
      '../station-control-shared.js'
    );

    const error = await delegateTask(
      { prompt: 'Local work', target: currentTarget() },
      localService() as never,
    ).catch((caught: unknown) => caught);

    expect((error as { code?: unknown }).code).toBeUndefined();
    expect((error as Error).message).toBe('Delegation depth exceeded.');
    const cause = (error as Error).cause;
    expect(cause).toBeInstanceOf(LocalStationRefusal);
    expect(cause).toMatchObject({ refusalCode: 'delegation_depth_exceeded' });
  });

  test('this Station’s coded Project refusal rides as a LocalStationRefusal cause', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`)
        return json({ environmentId: 'environment-current' });
      if (url === `${CURRENT_API}/api/agents/reviewer`)
        return json({
          success: true,
          data: { slug: 'reviewer', name: 'Reviewer', available: true },
        });
      if (url === `${CURRENT_API}/api/projects/workspace`)
        return json(REFUSAL, 403);
      throw new Error(`Unexpected request: ${url}`);
    });
    const { delegateTask } = await import('../station-control-delegation.js');
    const { LocalStationRefusal } = await import(
      '../station-control-shared.js'
    );

    const error = await delegateTask(
      {
        prompt: 'Local work',
        target: {
          ...currentTarget(),
          workspace: { kind: 'project', projectSlug: 'workspace' },
        },
      },
      localService() as never,
    ).catch((caught: unknown) => caught);

    expect(fetchMock).toHaveBeenCalledWith(
      `${CURRENT_API}/api/projects/workspace`,
      expect.anything(),
    );
    expect((error as { code?: unknown }).code).toBeUndefined();
    expect((error as Error).message).toBe('Delegation depth exceeded.');
    expect((error as Error).cause).toBeInstanceOf(LocalStationRefusal);
  });
});

/**
 * #2708: the one place a delegation read decides whether a refusal's code is
 * this Station's. Both the Agent and the Project read go through it; only a
 * `current` target keeps the code, and only as a cause.
 */
describe('readRelayingLocalRefusal', () => {
  let readRelayingLocalRefusal: typeof import('../station-control-delegation.js').readRelayingLocalRefusal;
  let LocalStationRefusal: typeof import('../station-control-shared.js').LocalStationRefusal;
  beforeEach(async () => {
    ({ readRelayingLocalRefusal } = await import(
      '../station-control-delegation.js'
    ));
    ({ LocalStationRefusal } = await import('../station-control-shared.js'));
  });

  const refusal = () =>
    new StationHttpError(403, 'Delegation depth exceeded.', {
      code: 'delegation_depth_exceeded',
    });
  const failed = (kind: string, error: unknown) =>
    readRelayingLocalRefusal({ kind }, async () => {
      throw error;
    }).catch((caught: unknown) => caught as Error);

  test('this Station’s coded refusal rides as a cause, never as code', async () => {
    const error = await failed('current', refusal());

    expect(error).not.toBeInstanceOf(StationHttpError);
    expect((error as { code?: unknown }).code).toBeUndefined();
    expect(error.message).toBe('Delegation depth exceeded.');
    expect(error.cause).toBeInstanceOf(LocalStationRefusal);
    expect(error.cause).toMatchObject({
      refusalCode: 'delegation_depth_exceeded',
    });
  });

  test('delegated_tool_blocked reaches the MCP caller as a coded error result', async () => {
    const { delegationToolResult } = await import(
      '../station-control-shared.js'
    );
    const error = await failed(
      'current',
      new StationHttpError(403, "'delegate_task' is not allowed here.", {
        code: 'delegated_tool_blocked',
      }),
    );

    const result = await delegationToolResult(async () => {
      throw error;
    });

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      success: false,
      code: 'delegated_tool_blocked',
    });
  });

  // #2377: another Station's words are dropped as well as its
  // code; only the status survives, in this Station's fixed copy.
  test.each(['peer', 'ssh'])(
    'a %s Station’s coded refusal loses its code and its words',
    async (kind) => {
      const error = await failed(kind, refusal());

      expect((error as { code?: unknown }).code).toBeUndefined();
      expect(error.message).toBe(
        'The selected Station refused the request (HTTP 403)',
      );
      expect(error.cause).toBeUndefined();
    },
  );

  test('a refusal without a code carries no cause', async () => {
    const error = await failed('current', new StationHttpError(404, 'gone'));

    expect(error.message).toBe('gone');
    expect(error.cause).toBeUndefined();
  });

  test('a failure that is not a refusal passes through unchanged', async () => {
    const transport = new TypeError('fetch failed');

    expect(await failed('current', transport)).toBe(transport);
  });

  test('an answer passes through', async () => {
    await expect(
      readRelayingLocalRefusal({ kind: 'peer' }, async () => 42),
    ).resolves.toBe(42);
  });
});

/**
 * `delegatedInputAnswers`: an answer to a delegated task's open INPUT
 * request is delivered only bound to that exact request. The executing
 * Station checks the binding before dispatch and hands it to the
 * orchestration service, which re-checks it at engine invocation; a sender
 * forwards a bound answer only to a Station advertising the capability.
 */
describe('bound answers to a delegated input request (delegatedInputAnswers)', () => {
  const BINDING = {
    threadId: 'task-alpha',
    requestId: 'request-alpha',
    requestEventId: 'event-request-alpha',
  };

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  function receiverService(open: boolean) {
    const service = localDelegatedTaskService('needs_input');
    const inspected: unknown[] = [];
    return {
      service: {
        ...service,
        inspectInputReplyContext: vi.fn((reference: unknown) => {
          inspected.push(reference);
          return open
            ? { state: 'open', reference }
            : { state: 'unavailable', reference };
        }),
      },
      inspected,
    };
  }

  test('the executing Station dispatches the answer carrying the binding', async () => {
    installCurrentStationFetch();
    const { service, inspected } = receiverService(true);
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    await continueDelegatedTask(
      {
        taskId: 'task-alpha',
        message: 'Use the staging bucket',
        expectedInputRequest: BINDING,
        readAuthority: hostedAuthority('alpha'),
      },
      service as never,
    );
    expect(inspected).toEqual([BINDING]);
    expect(service.dispatchWithReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'sendTurn',
        input: expect.objectContaining({ expectedInputRequest: BINDING }),
      }),
      expect.anything(),
      expect.anything(),
    );
  });

  test('a stale request id is refused before any dispatch', async () => {
    installCurrentStationFetch();
    const { service } = receiverService(false);
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    await expect(
      continueDelegatedTask(
        {
          taskId: 'task-alpha',
          message: 'Too late',
          expectedInputRequest: { ...BINDING, requestId: 'request-gone' },
          readAuthority: hostedAuthority('alpha'),
        },
        service as never,
      ),
    ).rejects.toMatchObject({ code: 'input_request_changed' });
    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('a bound answer with a model change is refused before any Session starts', async () => {
    installCurrentStationFetch();
    const { service, inspected } = receiverService(true);
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    await expect(
      continueDelegatedTask(
        {
          taskId: 'task-alpha',
          message: 'Use staging',
          model: 'another-model',
          expectedInputRequest: BINDING,
          readAuthority: hostedAuthority('alpha'),
        },
        service as never,
      ),
    ).rejects.toMatchObject({ code: 'input_binding_model_change' });
    expect(inspected).toEqual([]);
    expect(service.startSessionInternal).not.toHaveBeenCalled();
    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('a binding naming another Session than the task’s current one is refused', async () => {
    installCurrentStationFetch();
    const { service, inspected } = receiverService(true);
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    await expect(
      continueDelegatedTask(
        {
          taskId: 'task-alpha',
          message: 'Elsewhere',
          expectedInputRequest: { ...BINDING, threadId: 'some-other-session' },
          readAuthority: hostedAuthority('alpha'),
        },
        service as never,
      ),
    ).rejects.toMatchObject({ code: 'input_request_changed' });
    expect(inspected).toEqual([]);
    expect(service.dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('the task status read carries single-call scope from the recorded approval', async () => {
    installCurrentStationFetch();
    const service = localDelegatedTaskService('needs_input');
    const detail = await service.readSession(
      'task-alpha',
      hostedAuthority('alpha'),
    );
    const { publishApprovalDecisions } = await import(
      '../../services/orchestration/approval-choices.js'
    );
    (detail as { events: unknown[] }).events.push(
      publishApprovalDecisions({
        method: 'request.opened',
        threadId: 'task-alpha',
        createdAt: '2026-12-09T00:00:00Z',
        title: 'Read reports',
        provider: 'claude',
        requestId: 'request-reports',
        eventId: 'event-reports',
        requestType: 'approval',
        payload: { toolName: 'mcp__reports__read', singleCallApproval: true },
      }),
    );
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    const snapshot = await observeDelegatedTask(
      { taskId: 'task-alpha', readAuthority: hostedAuthority('alpha') },
      service as never,
    );
    expect(snapshot.pendingRequest).toMatchObject({
      id: 'request-reports',
      singleCallApproval: true,
      allowedDecisions: [
        expect.objectContaining({ decision: 'accept' }),
        expect.objectContaining({ decision: 'decline' }),
        { decision: 'cancel' },
      ],
    });
  });

  test('the status read reports the open request’s event id and presented question', async () => {
    installCurrentStationFetch();
    const service = localDelegatedTaskService('needs_input');
    const detail = await service.readSession(
      'task-alpha',
      hostedAuthority('alpha'),
    );
    (detail as { events: unknown[] }).events.push({
      eventId: 'event-question',
      method: 'request.opened',
      requestId: 'request-question',
      requestType: 'input',
      title: 'Which bucket?',
      description: 'The release needs a destination bucket.',
    });
    const { observeDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    const snapshot = await observeDelegatedTask(
      { taskId: 'task-alpha', readAuthority: hostedAuthority('alpha') },
      service as never,
    );
    expect(snapshot.pendingRequest).toMatchObject({
      id: 'request-question',
      type: 'input',
      eventId: 'event-question',
      body: expect.stringContaining('destination bucket'),
    });
  });

  function peerFetch(
    capabilities: Record<string, boolean>,
    continueStatus = 200,
  ) {
    const posted: Array<Record<string, unknown>> = [];
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`)
        return json({ environmentId: 'environment-current' });
      if (url === `${REMOTE_API}/.well-known/station/v1`)
        return json({ environmentId: 'environment-remote', capabilities });
      if (
        url === `${REMOTE_API}/api/orchestration/delegations/task-peer/continue`
      ) {
        posted.push(JSON.parse(String(init?.body)));
        if (continueStatus !== 200)
          return json(
            {
              success: false,
              error: 'peer prose',
              code: 'input_request_changed',
            },
            continueStatus,
          );
        return json({
          success: true,
          data: {
            conversationId: 'task-peer',
            taskId: 'task-peer',
            sessionId: 'peer-session',
            currentSessionId: 'peer-session',
            status: 'dispatched',
            environment: {
              id: 'environment-remote',
              name: 'Station B',
              kind: 'current',
            },
            target: { kind: 'agent', id: 'codex' },
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    return posted;
  }

  const PEER_BINDING = {
    threadId: 'peer-session',
    requestId: 'peer-request',
    requestEventId: 'peer-event',
  };

  test('a Station without the capability never receives the answer', async () => {
    const posted = peerFetch({ delegationAttemptClaims: true });
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    await expect(
      continueDelegatedTask({
        taskId: 'task-peer',
        environmentId: 'environment-remote',
        message: 'Use staging',
        expectedInputRequest: PEER_BINDING,
      }),
    ).rejects.toMatchObject({ code: 'input_binding_unsupported' });
    expect(posted).toEqual([]);
  });

  test('a handshake advertising the flag for another environment is refused', async () => {
    const posted: unknown[] = [];
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CURRENT_API}/.well-known/station/v1`)
        return json({ environmentId: 'environment-current' });
      if (url === `${REMOTE_API}/.well-known/station/v1`)
        return json({
          environmentId: 'environment-somewhere-else',
          capabilities: { delegatedInputAnswers: true },
        });
      if (url.endsWith('/continue')) posted.push(url);
      throw new Error(`Unexpected request: ${url}`);
    });
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    await expect(
      continueDelegatedTask({
        taskId: 'task-peer',
        environmentId: 'environment-remote',
        message: 'Use staging',
        expectedInputRequest: PEER_BINDING,
      }),
    ).rejects.toMatchObject({ code: 'input_binding_unsupported' });
    expect(posted).toEqual([]);
  });

  test('a Station advertising the capability receives the binding', async () => {
    const posted = peerFetch({ delegatedInputAnswers: true });
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    await continueDelegatedTask({
      taskId: 'task-peer',
      environmentId: 'environment-remote',
      message: 'Use staging',
      expectedInputRequest: PEER_BINDING,
    });
    expect(posted).toEqual([
      {
        clientTurnId: expect.any(String),
        message: 'Use staging',
        expectedInputRequest: PEER_BINDING,
      },
    ]);
  });

  test('the receiver’s changed-request refusal keeps its code across the seam', async () => {
    peerFetch({ delegatedInputAnswers: true }, 409);
    const { continueDelegatedTask } = await import(
      '../station-control-delegation.js'
    );
    await expect(
      continueDelegatedTask({
        taskId: 'task-peer',
        environmentId: 'environment-remote',
        message: 'Use staging',
        expectedInputRequest: PEER_BINDING,
      }),
    ).rejects.toMatchObject({ code: 'input_request_changed' });
  });
});

describe('peer delegation Activity and inventory', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  function peerActivity() {
    const eventStore = new EventStore(
      join(makeTempDir('delegation-peer-refresh-'), 'orchestration.sqlite'),
    );
    const service = new OrchestrationService({
      adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
      eventBus: new EventBus(),
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    service.initialize();
    const authorityFor = (userId: string) =>
      sessionReadAuthorityFromRequest(userId, undefined, undefined);
    const dispatch = (
      taskId: string,
      userId: string,
      id = 'environment-remote',
    ) =>
      service.recordPeerDelegationActivityDispatch({
        taskId,
        conversationId: taskId,
        prompt: `Work on ${taskId}`,
        userId,
        environment: {
          id,
          name: 'Station B',
          kind: 'peer',
        },
        target: { kind: 'agent', id: 'codex' },
      });
    return { service, eventStore, dispatch, authorityFor };
  }

  test('lists only readable sender dispatches verified by the selected peer, even when it uses a different identity', async () => {
    const { service, eventStore, dispatch } = peerActivity();
    try {
      dispatch('task-mine', 'alice');
      dispatch('task-private', 'bob');
      dispatch('task-elsewhere', 'alice', 'another-peer');
      dispatch('task-refused', 'alice');
      const environmentId = 'environment-remote';
      const sessions = [
        'task-private',
        'task-elsewhere',
        'task-refused',
        'task-mine',
      ].map((taskId) => ({
        threadId: taskId,
        lifecycleState: 'idle',
        eventCount: 2,
        delegation: {
          taskId,
          environmentId,
          targetKind: 'agent',
          targetId: 'codex',
        },
      }));
      fetchMock.mockImplementation(async (input) => {
        const url = new URL(String(input));
        if (
          url.origin === CURRENT_API &&
          url.pathname === '/.well-known/station/v1'
        )
          return json({ environmentId: 'environment-current' });
        if (url.origin !== REMOTE_API) throw new Error('Unexpected Station');
        if (url.pathname === '/api/orchestration/sessions/read-model')
          return json({ success: true, data: sessions });
        const session = sessions.find(
          (s) =>
            url.pathname ===
            `/api/orchestration/sessions/${s.threadId}/event-page`,
        );
        if (!session || session.threadId === 'task-refused')
          return json({ success: false }, 403);
        const metadata = {
          ...session.delegation,
          userId: 'receiver-peer-device',
        };
        return json({
          success: true,
          data: {
            session,
            events: [
              { sequence: 1, event: { method: 'session.started', metadata } },
              { sequence: 2, event: { method: 'turn.completed' } },
            ],
          },
        });
      });
      const { listDelegatedTasks } = await import(
        '../station-control-delegation.js'
      );
      const list = (userId: string) =>
        listDelegatedTasks({ environmentId, userId }, service);
      await expect(list('alice')).resolves.toMatchObject({
        tasks: [{ taskId: 'task-mine', status: 'completed' }],
        truncated: false,
      });
      await expect(list('bob')).resolves.toMatchObject({
        tasks: [{ taskId: 'task-private' }],
      });
      await expect(list('receiver-peer-device')).resolves.toMatchObject({
        tasks: [],
      });
    } finally {
      await service.shutdown();
      eventStore.close();
    }
  });

  test('work on a Station that doesn’t answer is marked as last known until that Station answers again', async () => {
    const { service, eventStore, dispatch, authorityFor } = peerActivity();
    try {
      dispatch('task-peer-unread', 'owner-user');
      let peer: 'running' | 'completed' | 'error' | 'off' = 'running';
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === `${CURRENT_API}/.well-known/station/v1`)
          return json({ environmentId: 'environment-current' });
        if (!url.startsWith(`${REMOTE_API}/api/orchestration/delegations/`))
          throw new Error(`Unexpected request: ${url}`);
        if (peer === 'off') throw new TypeError('fetch failed');
        if (peer === 'error')
          return new Response(
            JSON.stringify({ success: false, error: 'No such task' }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
        return json({
          success: true,
          data: {
            conversationId: 'task-peer-unread',
            taskId: 'task-peer-unread',
            sessionId: 'task-peer-unread',
            currentSessionId: 'task-peer-unread',
            status: peer,
            environment: {
              id: 'environment-remote',
              name: 'Station B',
              kind: 'peer',
            },
            target: { kind: 'agent', id: 'codex' },
            eventCount: 1,
            canInterrupt: false,
            resumable: false,
          },
        });
      });
      const { observeDelegatedTask, refreshPeerDelegationActivity } =
        await import('../station-control-delegation.js');
      const authority = authorityFor('owner-user');
      const look = { userId: 'owner-user', readAuthority: authority };
      const row = async (
        answers: typeof peer,
        read = () => refreshPeerDelegationActivity(look, service),
      ) => {
        peer = answers;
        await read();
        const session = (
          await service.listSessionReadModel(authority, {
            purpose: 'session-list',
          })
        ).find(({ delegation }) => delegation?.taskId === 'task-peer-unread');
        return [
          session?.lifecycleState,
          session?.delegation?.statusUnavailable ?? false,
        ];
      };
      expect(await row('running')).toEqual(['running', false]);
      // One miss says nothing yet; the second in a row does.
      expect(await row('error')).toEqual(['running', false]);
      expect(await row('error')).toEqual(['running', true]);
      expect(await row('off')).toEqual(['running', true]);
      expect(await row('running')).toEqual(['running', false]);
      expect(await row('off')).toEqual(['running', false]);
      expect(await row('running')).toEqual(['running', false]);
      expect(await row('off')).toEqual(['running', false]);
      expect(await row('off')).toEqual(['running', true]);
      // The task's own page can be the first to hear that it is done.
      expect(
        await row('completed', async () => {
          await observeDelegatedTask(
            {
              ...look,
              taskId: 'task-peer-unread',
              environmentId: 'environment-remote',
            },
            service,
          );
        }),
      ).toEqual(['completed', false]);
    } finally {
      await service.shutdown();
      eventStore.close();
    }
  });

  test('who may not see the work elsewhere neither sets nor clears that its state is the last known, and two looks that fail together are one', async () => {
    const { service, eventStore, dispatch, authorityFor } = peerActivity();
    try {
      const taskId = 'task-peer-two-people';
      dispatch(taskId, 'owner-user');
      const asked: Array<(answer: Response | Error) => void> = [];
      fetchMock.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url === `${CURRENT_API}/.well-known/station/v1`)
          return json({ environmentId: 'environment-current' });
        if (!url.startsWith(`${REMOTE_API}/api/orchestration/delegations/`))
          throw new Error(`Unexpected request: ${url}`);
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          );
          asked.push((answer) =>
            answer instanceof Error ? reject(answer) : resolve(answer),
          );
        });
      });
      const { refreshPeerDelegationActivity } = await import(
        '../station-control-delegation.js'
      );
      const look = (userId: string) =>
        refreshPeerDelegationActivity(
          { userId, readAuthority: authorityFor(userId) },
          service,
        );
      const lastKnown = async () =>
        (
          await service.listSessionReadModel(authorityFor('owner-user'), {
            purpose: 'session-list',
          })
        ).find(({ delegation }) => delegation?.taskId === taskId)?.delegation
          ?.statusUnavailable ?? false;
      const askedCount = (count: number) =>
        vi.waitFor(() => expect(asked).toHaveLength(count));
      const off = () => new TypeError('fetch failed');

      // Two looks at one moment fail together.
      const both = [look('owner-user'), look('owner-user')];
      await askedCount(2);
      asked[0](off());
      asked[1](off());
      await Promise.all(both);
      expect(await lastKnown()).toBe(false);

      await look('other-user');
      expect(asked).toHaveLength(2);
      expect(await lastKnown()).toBe(false);

      const again = look('owner-user');
      await askedCount(3);
      asked[2](off());
      await again;
      expect(await lastKnown()).toBe(true);

      await look('other-user');
      expect(asked).toHaveLength(3);
      expect(await lastKnown()).toBe(true);

      // A slow line's answer is an answer.
      const slow = look('owner-user');
      await askedCount(4);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      asked[3](
        json({
          success: true,
          data: {
            conversationId: taskId,
            taskId,
            sessionId: taskId,
            currentSessionId: taskId,
            status: 'running',
            environment: {
              id: 'environment-remote',
              name: 'Station B',
              kind: 'peer',
            },
            target: { kind: 'agent', id: 'codex' },
            eventCount: 1,
            canInterrupt: false,
            resumable: false,
          },
        }),
      );
      await slow;
      expect(await lastKnown()).toBe(false);
    } finally {
      await service.shutdown();
      eventStore.close();
    }
  });

  // Through the REAL route, the REAL refresh it starts, and a REAL
  // OrchestrationService over a real EventStore: the refresh reads only the
  // caller's peer delegation records, so the request pays for one full
  // read-model build, and the refresh still advances peer Activity.
  test('GET /sessions/read-model builds one full read model and still reconciles readable peer Activity', async () => {
    const { service, eventStore, dispatch, authorityFor } = peerActivity();
    try {
      const at = new Date().toISOString();
      for (const threadId of ['owner-chat-1', 'owner-chat-2']) {
        eventStore.upsertSession({
          provider: 'codex',
          threadId,
          status: 'ready',
          createdAt: at,
          updatedAt: at,
        });
        eventStore.appendEvent({
          eventId: `${threadId}-started`,
          provider: 'codex',
          threadId,
          createdAt: at,
          method: 'session.started',
          sessionId: threadId,
          metadata: { userId: 'owner-user' },
        });
      }
      dispatch('task-peer-5051-mine', 'owner-user');
      // Another person's record on the same peer: the owner's refresh must
      // neither read it nor ask the peer about it.
      dispatch('task-peer-5051-theirs', 'other-user');

      const peerReads: string[] = [];
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === `${CURRENT_API}/.well-known/station/v1`)
          return json({ environmentId: 'environment-current' });
        const prefix = `${REMOTE_API}/api/orchestration/delegations/`;
        if (url.startsWith(prefix)) {
          const taskId = decodeURIComponent(url.slice(prefix.length));
          peerReads.push(taskId);
          return json({
            success: true,
            data: {
              conversationId: taskId,
              taskId,
              sessionId: taskId,
              currentSessionId: taskId,
              status: 'running',
              environment: {
                id: 'environment-remote',
                name: 'Station B',
                kind: 'peer',
              },
              target: { kind: 'agent', id: 'codex' },
              eventCount: 1,
              canInterrupt: false,
              resumable: false,
            },
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      });

      const reads: Array<{ purpose: string; scoped: boolean }> = [];
      const listSessionReadModel = service.listSessionReadModel.bind(service);
      vi.spyOn(service, 'listSessionReadModel').mockImplementation(
        (authority, options) => {
          reads.push({
            purpose: options.purpose,
            scoped: options.threadIds !== undefined,
          });
          return listSessionReadModel(authority, options);
        },
      );
      const { refreshPeerDelegationActivity } = await import(
        '../station-control-delegation.js'
      );
      const { createOrchestrationRoutes } = await import(
        '../../routes/orchestration/orchestration.js'
      );
      const refreshes: Promise<void>[] = [];
      const app = createOrchestrationRoutes(service, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn(), warn: vi.fn() },
        getUserId: () => 'owner-user',
        refreshDelegatedTaskActivity: (input) => {
          const refresh = refreshPeerDelegationActivity(
            { ...input, readAuthority: authorityFor(input.userId) },
            service,
          );
          refreshes.push(refresh);
          return refresh;
        },
      });

      const response = await app.request('/sessions/read-model');
      expect(response.status).toBe(200);
      expect(refreshes).toHaveLength(1);
      await refreshes[0];

      // One full build for the request; the refresh's read is scoped.
      expect(reads.filter((read) => !read.scoped)).toEqual([
        { purpose: 'session-list', scoped: false },
      ]);
      expect(reads.filter((read) => read.scoped)).toEqual([
        { purpose: 'peer-delegation-refresh', scoped: true },
      ]);
      const byPurpose = service.sessionReadModelMeasurement().byPurpose;
      expect(byPurpose['session-list']).toMatchObject({
        reads: 1,
        threadScopedReads: 0,
      });
      expect(byPurpose['peer-delegation-refresh']).toMatchObject({
        reads: 1,
        threadScopedReads: 1,
        threadsConsidered: 1,
      });

      // The refresh asked the peer about the caller's own record only, and
      // advanced it; the unreadable record is untouched.
      expect(peerReads).toEqual(['task-peer-5051-mine']);
      const stateOf = async (userId: string, taskId: string) =>
        (
          await listSessionReadModel(authorityFor(userId), {
            purpose: 'session-list',
          })
        ).find((session) => session.delegation?.taskId === taskId)
          ?.lifecycleState;
      expect(await stateOf('owner-user', 'task-peer-5051-mine')).toBe(
        'running',
      );
      expect(await stateOf('owner-user', 'task-peer-5051-theirs')).toBe(
        undefined,
      );
      expect(await stateOf('other-user', 'task-peer-5051-theirs')).toBe(
        'queued',
      );
    } finally {
      await service.shutdown();
      eventStore.close();
    }
  });
});

describe('#5077 task event cursors are bounded by the per-thread high water', () => {
  const TASK_ID = 'task-events-gap';
  const authority = sessionReadAuthorityFromRequest(
    'shared-user',
    undefined,
    undefined,
  );

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  /**
   * A real EventStore + OrchestrationService holding one delegated task whose
   * thread sequences run 1..8: session.started, the launch binding, then six
   * text deltas (`delta-1`..`delta-6` at sequences 3..8).
   */
  async function withDelegatedTask(
    run: (fixture: {
      eventStore: EventStore;
      service: OrchestrationService;
      deleteEvents: (...eventIds: string[]) => void;
    }) => Promise<void>,
  ) {
    const eventStore = new EventStore(
      join(makeTempDir('task-events-gap-'), 'orchestration.sqlite'),
    );
    const service = new OrchestrationService({
      adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
      eventBus: new EventBus(),
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
    try {
      service.initialize();
      const at = '2026-11-16T00:00:00.000Z';
      eventStore.upsertSession({
        provider: 'claude',
        threadId: TASK_ID,
        status: 'ready',
        createdAt: at,
        updatedAt: at,
      });
      eventStore.appendEvent({
        eventId: 'gap-started',
        provider: 'claude',
        threadId: TASK_ID,
        sessionId: TASK_ID,
        method: 'session.started',
        metadata: { userId: 'shared-user' },
        createdAt: at,
      });
      eventStore.appendEvent({
        eventId: 'gap-configured',
        provider: 'claude',
        threadId: TASK_ID,
        sessionId: TASK_ID,
        method: 'session.configured',
        metadata: {
          taskId: TASK_ID,
          conversationId: TASK_ID,
          environmentId: 'environment-current',
          environmentName: 'Current environment',
          targetKind: 'agent',
          targetId: 'reviewer',
          userId: 'shared-user',
        },
        createdAt: at,
      });
      for (let index = 1; index <= 6; index += 1) {
        eventStore.appendEvent({
          eventId: `delta-${index}`,
          provider: 'claude',
          threadId: TASK_ID,
          method: 'content.text-delta',
          itemId: 'item-1',
          delta: `part ${index}`,
          createdAt: at,
        });
      }
      const deleteEvents = (...eventIds: string[]) => {
        const remove = eventStore['db'].prepare(
          'DELETE FROM orchestration_events WHERE id = ?',
        );
        for (const eventId of eventIds) remove.run(eventId);
      };
      await run({ eventStore, service, deleteEvents });
    } finally {
      await service.shutdown();
      eventStore.close();
    }
  }

  async function pageThrough(
    read: (cursor: string | undefined) => Promise<{
      events: Array<{ sequence: number; eventId?: string }>;
      eventCount: number;
      nextCursor: string;
      hasMore: boolean;
    }>,
  ) {
    const seen: Array<{ sequence: number; eventId?: string }> = [];
    const cursors: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 20; pages += 1) {
      const page = await read(cursor);
      seen.push(
        ...page.events.map(({ sequence, eventId }) => ({ sequence, eventId })),
      );
      cursors.push(page.nextCursor);
      cursor = page.nextCursor;
      if (!page.hasMore) return { seen, cursors, eventCount: page.eventCount };
    }
    throw new Error('task event paging did not finish');
  }

  test('pages every remaining event in order across per-thread sequence gaps', async () => {
    installCurrentStationFetch();
    const { observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );
    await withDelegatedTask(async ({ eventStore, service, deleteEvents }) => {
      // Sequences 4 and 6 go; 8 (the thread's high water) stays. Six events
      // remain, so the final page's nextSequence (8) exceeds the count.
      deleteEvents('delta-2', 'delta-4');
      expect(eventStore.countEventsByThread(TASK_ID)).toBe(6);

      const { seen, cursors, eventCount } = await pageThrough((cursor) =>
        observeDelegatedTaskEvents(
          { taskId: TASK_ID, cursor, limit: 2, readAuthority: authority },
          service as never,
        ),
      );

      expect(seen).toEqual([
        { sequence: 1, eventId: 'gap-started' },
        { sequence: 2, eventId: 'gap-configured' },
        { sequence: 3, eventId: 'delta-1' },
        { sequence: 5, eventId: 'delta-3' },
        { sequence: 7, eventId: 'delta-5' },
        { sequence: 8, eventId: 'delta-6' },
      ]);
      expect(cursors).toEqual([
        'station-task-events:v1:2',
        'station-task-events:v1:5',
        'station-task-events:v1:8',
      ]);
      expect(eventCount).toBe(6);

      // A cursor above the count but within the high water is a valid resume.
      await expect(
        observeDelegatedTaskEvents(
          {
            taskId: TASK_ID,
            cursor: 'station-task-events:v1:7',
            readAuthority: authority,
          },
          service as never,
        ),
      ).resolves.toMatchObject({
        events: [{ sequence: 8, eventId: 'delta-6' }],
        nextCursor: 'station-task-events:v1:8',
        hasMore: false,
      });
    });
  });

  test('still refuses a cursor beyond the high water of a gapped thread', async () => {
    installCurrentStationFetch();
    const { observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );
    await withDelegatedTask(async ({ service, deleteEvents }) => {
      deleteEvents('delta-2', 'delta-4');
      await expect(
        observeDelegatedTaskEvents(
          {
            taskId: TASK_ID,
            cursor: 'station-task-events:v1:9',
            readAuthority: authority,
          },
          service as never,
        ),
      ).rejects.toThrow(
        'The task event cursor is ahead of the available task history; restart without a cursor',
      );
    });
  });

  test('pages a gap-free thread exactly as before', async () => {
    installCurrentStationFetch();
    const { observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );
    await withDelegatedTask(async ({ service }) => {
      const { seen, cursors, eventCount } = await pageThrough((cursor) =>
        observeDelegatedTaskEvents(
          { taskId: TASK_ID, cursor, limit: 3, readAuthority: authority },
          service as never,
        ),
      );
      expect(seen.map(({ sequence }) => sequence)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8,
      ]);
      expect(cursors).toEqual([
        'station-task-events:v1:3',
        'station-task-events:v1:6',
        'station-task-events:v1:8',
      ]);
      expect(eventCount).toBe(8);
      await expect(
        observeDelegatedTaskEvents(
          {
            taskId: TASK_ID,
            cursor: 'station-task-events:v1:9',
            readAuthority: authority,
          },
          service as never,
        ),
      ).rejects.toThrow('ahead of the available task history');
    });
  });

  // Every Station since the founding commit answers a remote task-events read
  // through its own `/delegations/:taskId/events` route and validates the page
  // against its own store; the calling client only relays the canonical page.
  // So a client of any version paging a newer, gapped host never applies the
  // count check itself. This drives the client's canonical path against the
  // real route over a gapped store.
  test('a client reading a gapped host through the canonical route pages without a client-side bound', async () => {
    const { observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );
    const { createOrchestrationRoutes } = await import(
      '../../routes/orchestration/orchestration.js'
    );
    await withDelegatedTask(async ({ service, deleteEvents }) => {
      deleteEvents('delta-2', 'delta-4');
      const host = createOrchestrationRoutes(service, {
        eventBus: new EventBus(),
        logger: { debug: vi.fn(), warn: vi.fn() },
        getUserId: () => 'shared-user',
        observeDelegatedTaskEvents: (input) =>
          observeDelegatedTaskEvents(
            { ...input, readAuthority: authority },
            service as never,
          ),
      });
      const routed: string[] = [];
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === `${CURRENT_API}/.well-known/station/v1`)
          return json({ environmentId: 'environment-current' });
        const prefix = `${CURRENT_API}/api/orchestration`;
        if (url.startsWith(`${prefix}/delegations/`)) {
          routed.push(url.slice(prefix.length));
          return host.request(url.slice(prefix.length));
        }
        throw new Error(`Unexpected request: ${url}`);
      });

      // No local service: this is the relaying client, not the host.
      const { seen, cursors } = await pageThrough((cursor) =>
        observeDelegatedTaskEvents({ taskId: TASK_ID, cursor, limit: 2 }),
      );
      expect(seen.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 5, 7, 8]);
      expect(cursors.at(-1)).toBe('station-task-events:v1:8');
      expect(routed).toHaveLength(3);
    });
  });

  // A newer client reading a page from a host that predates
  // `highWaterSequence` falls back to the count, which is that host's high
  // water because its log has no gaps.
  test('falls back to the event count for a page without a high water', async () => {
    installCurrentStationFetch();
    const { observeDelegatedTaskEvents } = await import(
      '../station-control-delegation.js'
    );
    const binding = {
      method: 'session.configured',
      createdAt: '2026-11-16T00:00:00.000Z',
      metadata: {
        taskId: TASK_ID,
        environmentId: 'environment-current',
        environmentName: 'Current environment',
        targetKind: 'agent',
        targetId: 'reviewer',
      },
    };
    const olderHost = (page: {
      eventCount: number;
      nextSequence: number;
      sequences: number[];
      highWaterSequence?: number;
    }) => {
      const session = {
        threadId: TASK_ID,
        lifecycleState: 'completed',
        eventCount: page.eventCount,
        delegation: {
          taskId: TASK_ID,
          environmentId: 'environment-current',
          environmentName: 'Current environment',
          targetKind: 'agent',
          targetId: 'reviewer',
        },
      };
      const detail = { session, events: [binding] };
      return {
        readSession: vi.fn(async () => detail),
        readCurrentConversationSession: vi.fn(async () => detail),
        readSessionEventPage: vi.fn(async () => ({
          session,
          events: page.sequences.map((sequence) => ({
            sequence,
            event: binding,
          })),
          nextSequence: page.nextSequence,
          hasMore: false,
          ...(page.highWaterSequence === undefined
            ? {}
            : { highWaterSequence: page.highWaterSequence }),
        })),
      };
    };

    await expect(
      observeDelegatedTaskEvents(
        { taskId: TASK_ID, readAuthority: authority },
        olderHost({
          eventCount: 2,
          nextSequence: 2,
          sequences: [1, 2],
        }) as never,
      ),
    ).resolves.toMatchObject({ nextCursor: 'station-task-events:v1:2' });
    await expect(
      observeDelegatedTaskEvents(
        {
          taskId: TASK_ID,
          cursor: 'station-task-events:v1:3',
          readAuthority: authority,
        },
        olderHost({ eventCount: 2, nextSequence: 3, sequences: [] }) as never,
      ),
    ).rejects.toThrow('ahead of the available task history');
    await expect(
      observeDelegatedTaskEvents(
        { taskId: TASK_ID, readAuthority: authority },
        olderHost({
          eventCount: 2,
          nextSequence: 3,
          sequences: [1, 3],
        }) as never,
      ),
    ).rejects.toThrow('The selected Station returned invalid task event state');
    // The same page with a high water is a valid gapped page.
    await expect(
      observeDelegatedTaskEvents(
        { taskId: TASK_ID, readAuthority: authority },
        olderHost({
          eventCount: 2,
          nextSequence: 3,
          sequences: [1, 3],
          highWaterSequence: 3,
        }) as never,
      ),
    ).resolves.toMatchObject({
      events: [{ sequence: 1 }, { sequence: 3 }],
      nextCursor: 'station-task-events:v1:3',
    });
  });
});
