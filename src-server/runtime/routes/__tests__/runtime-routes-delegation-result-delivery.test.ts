/**
 * #3158 fix round 1: delegated result delivery through the REAL runtime
 * composition (`configureRuntimeRoutes`): the real credential pipeline and
 * station-control guard, real caller-token mints, the real request-delegation
 * resolver, the production start/steer ports and the event-bus subscription
 * mapping, the hosted-Station exclusion, and the startup reconcile. The
 * delivery records live in a real on-disk EventStore. Stubs stand in only
 * behind the routes: the delegation tool's dispatch and conversation
 * continue (recorded), and orchestration-service reads.
 */
import { writeFileSync, writeSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { serve } from '@hono/node-server';
import {
  AUTOMATIC_DELEGATION_TOOL_NAME,
  isClientOrigin,
} from '@kontourai/station-contracts/client-origin';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { assembleTurnProvenanceEnvelopes } from '@kontourai/station-shared/turn-provenance-fold';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { FileDelegationAttemptClaimStore } from '../../../services/orchestration/delegation-attempt-claim-store.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import {
  EventStore,
  type PersistedRuntimeEvent,
} from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { STATION_CONTROL_CALLER_TOKEN_HEADER } from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { HOSTED_TENANT_REGISTRY_FILE_ENV } from '../../bootstrap/hosted-tenant-mode.js';
import { shutdownRuntimeServices } from '../../bootstrap/runtime-shutdown.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
} from '../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

const PARENT = 'op-caller-global';
const CHILD = 'task:child-runtime-1';
const TASK = 'remote-delegation-task';
const OPERATOR = 'test-only-remote-delegation-operator';

const support = vi.hoisted(() => ({
  notificationService: undefined as unknown,
  /** Every conversation continue the production start port reached. */
  continued: [] as Record<string, unknown>[],
  /** Every orchestration command dispatched (a steer, here). */
  commands: [] as Record<string, unknown>[],
  busy: new Set<string>(),
  /** The steer dispatch throws (after, possibly, being accepted). */
  steerThrows: false,
  inboxNativeSteer: false,
  /** What the conversation's turn ledger answers for a key (#3568 D1). */
  inspect: undefined as
    | ((conversationId: string, clientTurnId: string) => unknown)
    | undefined,
  /** Paired devices still allowed to send (#3568 A2). */
  devices: new Set<string>(),
  taskLead: undefined as string | undefined,
  /** What the orchestration service's own `shutdown()` does (it ends Sessions). */
  orchestrationShutdown: undefined as (() => void) | undefined,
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

vi.mock('../../../tools/station-control-delegation.js', async (original) => {
  const actual =
    await original<
      typeof import('../../../tools/station-control-delegation.js')
    >();
  return {
    ...actual,
    delegateTask: async () => ({
      conversationId: CHILD,
      taskId: CHILD,
      sessionId: CHILD,
      currentSessionId: CHILD,
      status: 'dispatched',
      environment: { id: 'here', name: 'Here', kind: 'current' },
      target: { kind: 'agent', id: 'writer' },
    }),
    continueExecutionTargetMessage: async (input: Record<string, unknown>) => {
      support.continued.push(input);
      return {
        conversationId: String(input.conversationId),
        sessionId: String(input.conversationId),
        providerTurnId: `parent-turn-${support.continued.length}`,
        target: { kind: 'agent', id: 'lead' },
      };
    },
  };
});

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

const makeTempDir = trackTempDirs();
const previewLogger = createLogger({
  name: 'delegation-result-runtime-test',
  level: 'error',
});
let sequence = 0;

function event(
  threadId: string,
  method: string,
  fields: Record<string, unknown> = {},
): CanonicalRuntimeEvent {
  sequence += 1;
  return {
    eventId: `runtime-event-${sequence}`,
    provider: 'claude',
    threadId,
    createdAt: new Date(Date.UTC(2026, 9, 13, 0, 0, sequence)).toISOString(),
    method,
    ...fields,
  } as unknown as CanonicalRuntimeEvent;
}

/**
 * The real runtime composition over `store` (shared by both suites): the
 * runtime routes mount, startup reconcile runs, and the server listens.
 */
async function composeOver(
  homeDir: string,
  store: EventStore,
  closers: Array<() => Promise<void> | void>,
) {
  const delegationResultStore = vi.fn(() => store.delegationResultStore());
  // The effective app config the runtime reads settings from.
  const appConfig: Record<string, unknown> = {};
  const notifications = new NotificationService(
    new EventBus(),
    homeDir,
    999_999,
  );
  closers.push(() => notifications.shutdown());
  support.notificationService = notifications;
  __resetStationServerSelfAttestationForTests();
  const bus = new EventBus();
  const publisher = new OrchestrationService({
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    eventBus: bus,
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  closers.unshift(() => publisher.shutdown());
  const app = new Hono();
  const context = deepStub({
    delegationAttemptClaims: new FileDelegationAttemptClaimStore(homeDir),
    projectSharedTasks: undefined,
    deploymentAuthentication: undefined,
    localAccounts: undefined,
    applicationSessions: undefined,
    app,
    port: 4321,
    appConfig: {},
    featurePreviews: new FeaturePreviewRegistry(homeDir, previewLogger),
    eventBus: bus,
    configLoader: {
      getProjectHomeDir: () => homeDir,
      loadAppConfig: () => ({ ...appConfig }),
      readAppConfigSync: () => ({ ...appConfig }),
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
    // The delivery's reads go to the real store; the rest of the runtime
    // sees inert stubs.
    orchestrationEventStore: deepStub({
      sessionTurnBoundaryAuthority: () => ({
        reconcile: () => ({ kind: 'available', interrupted: [] }),
        hasPossibleEffect: (threadId: string) =>
          store.sessionTurnBoundaryAuthority().hasPossibleEffect(threadId),
      }),
      delegationResultStore,
      peerDelegationAttemptStore: () => store.peerDelegationAttemptStore(),
      readGlobalSequence: (eventId: string) =>
        store.readGlobalSequence(eventId),
      listEventsByMethods: (threadId: string, methods: readonly string[]) =>
        store.listEventsByMethods(threadId, methods),
      listTurnEventsByMethods: (
        threadId: string,
        turnId: string,
        methods: readonly string[],
        limit: number,
        invocationId?: string,
        afterSequence?: number,
        window?: 'earliest' | 'latest',
      ) =>
        store.listTurnEventsByMethods(
          threadId,
          turnId,
          methods,
          limit,
          invocationId,
          afterSequence,
          window,
        ),
      // Delivery resolves content stored out of line on the real store
      // before reading the terminal (event-content-spill).
      resolveEventContent: <T extends PersistedRuntimeEvent>(
        events: readonly T[],
      ) => store.resolveEventContent(events),
      readSessionInventoryHighWater: (threadId: string) =>
        store.readSessionInventoryHighWater(threadId),
      readInputlessTurnDisposition: (threadId: string) =>
        store.readInputlessTurnDisposition(threadId),
      readInvocationTerminal: (
        threadId: string,
        invocationId: string,
        turnId?: string,
      ) => store.readInvocationTerminal(threadId, invocationId, turnId),
      conversationForSession: (threadId: string) =>
        store.conversationForSession(threadId),
      conversationSessions: () => [],
      readSessionByThread: (threadId: string) =>
        store.readSessionByThread(threadId),
      conversationRootFirstPromptedTurn: (threadId: string) =>
        store.conversationRootFirstPromptedTurn(threadId),
      firstTurnStartedWithPrompt: (threadId: string) =>
        store.firstTurnStartedWithPrompt(threadId),
      sessionControlRequestKeys: () => store.sessionControlRequestKeys(),
      threadInboxStore: () => store.threadInboxStore(),
      readSteerInput: (input: Parameters<EventStore['readSteerInput']>[0]) =>
        store.readSteerInput(input),
    }),
    orchestrationService: deepStub({
      publishAutomaticDelegationResult:
        publisher.publishAutomaticDelegationResult.bind(publisher),
      resolveSessionActingPrincipal: () => ({
        id: LOCAL_OPERATOR_PRINCIPAL_ID,
        source: 'session-owner' as const,
      }),
      sessionRecordedOwnerId: () => LOCAL_OPERATOR_PRINCIPAL_ID,
      hasSessionStartRecord: () => true,
      currentConversationSessionId: (conversationId: string) => conversationId,
      canUserReadSession: () => true,
      ownerWritesInSomebodyElses: () => false,
      canUserEndSession: () => true,
      canUserMutateSession: () => true,
      canUserReadConversation: (id: string) => id === PARENT,
      inspectTurnDelivery: (conversationId: string, clientTurnId: string) =>
        support.inspect?.(conversationId, clientTurnId),
      hasActiveTurn: (threadId: string) => support.busy.has(threadId),
      steerFidelityForThread: () =>
        support.inboxNativeSteer ? 'native' : 'none',
      dispatchWithReceipt: async (
        command: Record<string, unknown>,
        dispatchContext: Record<string, unknown>,
      ) => {
        support.commands.push({ ...command, context: dispatchContext });
        if (support.steerThrows) throw new Error('receipt lost');
        if (support.inboxNativeSteer) {
          const input = {
            threadId: String(command.threadId),
            clientInputId: String(command.clientInputId),
            input: String(command.input),
            turnId: String(command.turnId),
          };
          if (store.claimSteerInput(input))
            store.confirmSteerInput(input, input.turnId);
          return {
            result: {
              outcome: 'steered',
              threadId: input.threadId,
              turnId: input.turnId,
            },
          };
        }
        return {
          result: {
            outcome: 'unsupported-engine',
            threadId: command.threadId,
          },
        };
      },
      firstStartedMetadataOfThread: () => ({
        adoptedFromThreadId: 'attached',
      }),
      firstStartedEngineOfThread: () => 'claude',
      sessionRunsHost: () => false,
      shutdown: async () => support.orchestrationShutdown?.(),
    }),
    storageAdapter: deepStub({
      getProject: () => {
        throw new Error('no project');
      },
    }),
    projectMembership: deepStub({
      admissionsForResolvedPrincipal: () => [],
      // The shutdown calls what this returns.
      subscribeJoined: () => () => undefined,
    }),
    taskGraphService: {
      ...routeTaskGraphStub(),
      readTaskView: (id: string) =>
        id === TASK && support.taskLead
          ? { id, sessionId: support.taskLead }
          : null,
    },
    projectService: {
      listProjects: () => [],
      getProject: (slug: string) => ({ slug }),
    },
    environmentSecurityService: deepStub({
      verifyCredential: (credential: string) => credential === OPERATOR,
      authorizeCredential: (credential: string) => credential === OPERATOR,
      verifyOperatorCredential: (credential: string) => credential === OPERATOR,
      resolveGrantedScope: (credential: string) =>
        credential === OPERATOR
          ? 'orchestration:read orchestration:operate'
          : undefined,
      identifyDevice: () => undefined,
      deviceMaySendChat: (deviceId: string) => support.devices.has(deviceId),
      devicePairing: deepStub({}),
    }),
  });
  Reflect.set(context as object, 'buildRuntimeContext', () => context);
  const result = configureRuntimeRoutes(
    context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
  );
  await result.kitLifecycleReady;
  let resolvePort!: (port: number) => void;
  const listening = new Promise<number>((resolve) => {
    resolvePort = resolve;
  });
  const server = serve(
    { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
    (info) => resolvePort((info as AddressInfo).port),
  );
  closers.unshift(
    () =>
      new Promise<void>((resolve) => {
        (
          server as unknown as { closeAllConnections?: () => void }
        ).closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  /** Persist, then publish on the runtime's own bus. */
  const emit = (threadId: string, method: string, fields = {}) => {
    const persisted = event(threadId, method, fields);
    store.appendEvent(persisted);
    bus.emit('orchestration:event', { event: persisted });
  };
  // Run the runtime shutdown at most once, even if a test calls it before cleanup.
  let shutdown: ReturnType<typeof shutdownRuntimeServices> | undefined;
  const stopRuntime = () =>
    (shutdown ??= (async () => {
      result.stopWorktreeSizes?.();
      await result.projectRoomRuntime.close();
      await shutdownRuntimeServices({
        logger: context.logger,
        timers: [],
        orchestrationService: context.orchestrationService,
        mcpConfigs: new Map(),
        activeAgents: new Map(),
        acpBridge: { shutdown: async () => {} },
        feedbackService: { stop: () => {} },
        voiceService: { stop: async () => {} },
        configLoader: { dispose: async () => {} },
      });
    })());
  closers.splice(1, 0, stopRuntime);
  return {
    base: `http://127.0.0.1:${await listening}`,
    emit,
    bus,
    publisher,
    delegationResultStore,
    featurePreviews: context.featurePreviews,
    appConfig,
    shutdown: stopRuntime,
  };
}

describe('configureRuntimeRoutes: delegated result delivery wiring (#3158)', () => {
  const closers: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    __resetStationControlMcpTokensForTests();
    delete process.env[HOSTED_TENANT_REGISTRY_FILE_ENV];
    support.continued.length = 0;
    support.commands.length = 0;
    support.busy.clear();
    support.steerThrows = false;
    support.inboxNativeSteer = false;
    support.inspect = undefined;
    support.devices.clear();
    support.taskLead = undefined;
    support.orchestrationShutdown = undefined;
    for (const close of closers.splice(0)) await close();
  });

  async function setup(
    options: {
      hosted?: boolean;
      /** Before composition: what an earlier process left behind. */
      seed?: (store: EventStore) => void;
    } = {},
  ) {
    const homeDir = makeTempDir('station-delegation-result-runtime-');
    if (options.hosted) {
      const registryPath = join(homeDir, 'tenants.json');
      writeFileSync(
        registryPath,
        JSON.stringify({
          schemaVersion: 1,
          tenants: [{ id: 'alpha', authority: 'alpha.example.test' }],
        }),
      );
      process.env[HOSTED_TENANT_REGISTRY_FILE_ENV] = registryPath;
    }
    const store = new EventStore(join(homeDir, 'orchestration.sqlite'));
    closers.push(() => {
      store.close();
    });
    options.seed?.(store);
    return { homeDir, store, ...(await composeOver(homeDir, store, closers)) };
  }

  const callerHeaders = (channel: 'sdk-in-process' | 'url-token') => ({
    'content-type': 'application/json',
    [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
    [INTERNAL_PROXY_CALLER_HEADER]: 'local',
    [STATION_CONTROL_CALLER_TOKEN_HEADER]: mintStationControlMcpToken(
      PARENT,
      channel,
    ).token,
  });

  async function delegate(
    base: string,
    channel: 'sdk-in-process' | 'url-token',
  ) {
    const response = await fetch(`${base}/api/orchestration/delegations`, {
      method: 'POST',
      headers: callerHeaders(channel),
      body: JSON.stringify({
        clientTurnId: 'fixture-turn-key',
        prompt: 'write the notes',
        target: { environment: { kind: 'current' }, agent: 'writer' },
      }),
    });
    expect(response.status).toBe(200);
  }

  /** The child's first prompted turn is also the title it is listed under. */
  const CHILD_TITLE = 'Write the release notes';
  const settleChild = (
    emit: (threadId: string, method: string, fields?: object) => void,
  ) => {
    emit(CHILD, 'turn.started', {
      turnId: 'child-turn-1',
      prompt: CHILD_TITLE,
    });
    emit(CHILD, 'turn.completed', {
      turnId: 'child-turn-1',
      outputText: 'notes are written',
    });
  };
  /**
   * The child as the delegating start leaves it, a recorded Session: without
   * a record there is no chat to name.
   */
  function recordChild(store: EventStore) {
    const at = new Date().toISOString();
    store.upsertSession({
      provider: 'claude',
      threadId: CHILD,
      status: 'ready',
      createdAt: at,
      updatedAt: at,
    });
  }
  /** The sender a reader sees: the finished chat, named as the Inbox lists it. */
  const recordedSender = {
    kind: 'delegation-result',
    sessionId: CHILD,
    title: CHILD_TITLE,
    engine: 'claude',
  };

  test('Task recovery reads follow the setting and are scoped to the operator and current Task lead', async () => {
    support.taskLead = PARENT;
    const { base, store, appConfig } = await setup();
    const binding = {
      environmentId: 'remote-runner',
      intentDigest: 'private-intent',
      grantBinding: 'private-grant',
    };
    const { attempt } = store.peerDelegationAttemptStore().reserve(
      {
        actor: {
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          attribution: 'verified-bound',
        },
        parentConversationId: PARENT,
        clientTurnId: 'private-client-key',
      },
      binding,
    );
    const url = `${base}/api/tasks/${TASK}/remote-delegations`;
    const headers = { authorization: `Bearer ${OPERATOR}` };
    const off = await fetch(url, { headers });
    expect([off.status, await off.json()]).toEqual([
      404,
      expect.objectContaining({
        code: 'setting_disabled',
        setting: 'peerDelegationRecovery',
      }),
    ]);
    appConfig.peerDelegationRecovery = true;
    const asAgent = await fetch(url, {
      headers: callerHeaders('sdk-in-process'),
    });
    expect(asAgent.status).toBe(403);
    const response = await fetch(url, { headers });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect([response.status, await response.json()]).toEqual([
      200,
      {
        success: true,
        data: {
          attempts: [
            {
              attemptId: attempt.attemptId,
              environmentId: binding.environmentId,
              evidence: { state: 'unknown' },
            },
          ],
          more: false,
        },
      },
    ]);
    support.taskLead = 'unreadable-conversation';
    expect((await fetch(url, { headers })).status).toBe(404);
  });

  test('the production port reads the end of a long streamed turn (#6856)', async () => {
    const { base, emit, store } = await setup();
    recordChild(store);
    await delegate(base, 'sdk-in-process');
    const turnId = 'child-turn-1';
    emit(CHILD, 'turn.started', { turnId, prompt: CHILD_TITLE });
    for (let index = 0; index <= 2_010; index += 1)
      store.appendEvent(
        event(CHILD, 'content.text-delta', {
          turnId,
          itemId: 'text',
          delta: index === 0 ? 'START' : index === 2_010 ? 'CONCLUSION' : 'x',
        }),
      );
    emit(CHILD, 'turn.completed', { turnId });
    await vi.waitFor(() => expect(support.continued).toHaveLength(1));
    const message = String(support.continued[0]!.message);
    expect(message).toContain('xCONCLUSION');
    expect(message).not.toContain('START');
  });

  test("a bound caller's child result starts a parent turn through the production port, as the dispatch was attributed", async () => {
    const { base, emit, store, bus, publisher } = await setup();
    const live: CanonicalRuntimeEvent[] = [];
    const unsubscribe = bus.subscribe((frame) => {
      if (frame.event === 'orchestration:event') {
        const event = frame.data?.event as CanonicalRuntimeEvent | undefined;
        if (event?.method === 'tool.completed' && event.stationDelivery)
          live.push(event);
      }
    });
    closers.push(unsubscribe);
    recordChild(store);
    await delegate(base, 'sdk-in-process');
    settleChild(emit);
    await vi.waitFor(() => expect(support.continued).toHaveLength(1));
    expect(support.continued[0]).toMatchObject({
      conversationId: PARENT,
      userId: LOCAL_OPERATOR_PRINCIPAL_ID,
      ownerAttribution: 'verified-bound',
      fullAccessGrant: null,
      clientOrigin: {
        actor: { kind: 'internal' },
        sender: recordedSender,
      },
    });
    expect(String(support.continued[0]!.message)).toContain(
      '> notes are written',
    );
    // The engine is told the same as before this was recorded: its text has
    // no title, so a re-drive repeats the bytes an earlier attempt started.
    expect(String(support.continued[0]!.message)).not.toContain(CHILD_TITLE);

    const continued = support.continued[0];
    if (
      !isClientOrigin(continued?.clientOrigin) ||
      typeof continued.message !== 'string'
    )
      throw new Error(
        'The production delivery port did not supply a projected input.',
      );
    emit(PARENT, 'turn.started', {
      turnId: 'parent-turn-1',
      prompt: continued.message,
      clientOrigin: continued.clientOrigin,
    });
    const transcript = (threadId: string) =>
      projectRuntimeEventsToMessages(
        store.listEvents(threadId).map(({ payload }) => payload),
      );
    const outgoing = () =>
      transcript(CHILD).flatMap((message) =>
        message.parts.flatMap((part) =>
          part.type === 'tool-invocation' &&
          part.toolName === AUTOMATIC_DELEGATION_TOOL_NAME
            ? [part]
            : [],
        ),
      );
    await vi.waitFor(() => expect(outgoing()).toHaveLength(1));
    expect(live).toHaveLength(1);
    const [childTurn] = assembleTurnProvenanceEnvelopes(
      store.listEvents(CHILD).map(({ payload }) => payload),
    );
    expect(childTurn?.tools).toMatchObject({
      state: 'unavailable',
      reason: 'not-reported-by-engine',
    });
    const incoming = transcript(PARENT).filter(
      (message) =>
        message.role === 'user' &&
        message.metadata?.sender?.kind === 'delegation-result',
    );
    expect(incoming).toHaveLength(1);
    const requestKey = incoming[0]?.metadata?.sender?.requestKey;
    expect(requestKey).toMatch(/^delegation-result:dr-[0-9a-f]+$/u);
    expect(incoming[0]?.metadata?.sender?.sessionId).toBe(CHILD);
    expect(outgoing()[0]).toMatchObject({
      args: { sessionId: PARENT, requestKey },
      state: 'result',
      result: JSON.stringify({ success: true, data: { outcome: 'started' } }),
    });
    const receiptStore = store.delegationResultStore();
    const [receipt] = receiptStore.listForChild(CHILD);
    const markDelivered = vi.fn(() => false);
    expect(
      publisher.publishAutomaticDelegationResult(
        receipt,
        {
          outcome: 'started',
          sessionId: PARENT,
          conversationId: PARENT,
          turnId: 'parent-turn-1',
        },
        true,
        markDelivered,
      ),
    ).toBe(true);
    expect(markDelivered).not.toHaveBeenCalled();
    expect(outgoing()).toHaveLength(1);
    expect(live).toHaveLength(1);
  });

  test("a copied-token (url-token) caller's child result is replayed unattributed, never verified-bound", async () => {
    const { base, emit } = await setup();
    await delegate(base, 'url-token');
    settleChild(emit);
    await vi.waitFor(() => expect(support.continued).toHaveLength(1));
    expect(support.continued[0]!.ownerAttribution).toBe('unattributed-agent');
  });

  test('a busy parent is steered through the production steer port with the recorded attribution', async () => {
    const { base, emit, store } = await setup();
    recordChild(store);
    await delegate(base, 'url-token');
    emit(PARENT, 'turn.started', { turnId: 'parent-turn-a' });
    settleChild(emit);
    await vi.waitFor(() => expect(support.commands).toHaveLength(1));
    expect(support.commands[0]).toMatchObject({
      type: 'steerTurn',
      threadId: PARENT,
      context: {
        ownerAttribution: 'unattributed-agent',
        clientOrigin: {
          actor: { kind: 'internal' },
          sender: recordedSender,
        },
      },
    });
    // The engine cannot steer: the result waits for the parent's turn end.
    expect(support.continued).toHaveLength(0);
    emit(PARENT, 'turn.completed', { turnId: 'parent-turn-a' });
    await vi.waitFor(() => expect(support.continued).toHaveLength(1));
  });

  const automaticEvents = (store: EventStore) =>
    store
      .listEventsByMethods(CHILD, ['tool.completed'])
      .map(({ payload }) => payload)
      .filter(
        (event) =>
          event.method === 'tool.completed' &&
          event.toolName === AUTOMATIC_DELEGATION_TOOL_NAME,
      );

  test('a confirmed automatic steer records one outgoing result', async () => {
    support.inboxNativeSteer = true;
    const { base, emit, store } = await setup();
    recordChild(store);
    await delegate(base, 'sdk-in-process');
    emit(PARENT, 'turn.started', { turnId: 'parent-turn-a' });
    settleChild(emit);
    await vi.waitFor(() =>
      expect(automaticEvents(store)).toEqual([
        expect.objectContaining({
          stationDelivery: {
            sessionId: PARENT,
            requestKey: expect.stringMatching(/^delegation-result:/u),
            text: expect.any(String),
          },
          output: { success: true, data: { outcome: 'steered' } },
        }),
      ]),
    );
    expect(support.continued).toHaveLength(0);
  });

  test('a quarantined child records the receipt without publishing a transcript event', async () => {
    const { base, emit, store, publisher, bus } = await setup();
    const published = vi.fn();
    closers.push(
      bus.subscribe((frame) => {
        if (
          frame.event === 'orchestration:event' &&
          frame.data?.event &&
          'stationDelivery' in Object(frame.data.event)
        )
          published();
      }),
    );
    recordChild(store);
    publisher['quarantinedThreads'].add(CHILD);
    await delegate(base, 'sdk-in-process');
    settleChild(emit);
    await vi.waitFor(() =>
      expect(store.delegationResultStore().listForChild(CHILD)[0]?.state).toBe(
        'delivered',
      ),
    );
    expect(automaticEvents(store)).toEqual([]);
    expect(published).not.toHaveBeenCalled();
  });

  test('a failed append rolls back the receipt and restart reuses the already accepted input', async () => {
    const { base, emit, store, homeDir, shutdown } = await setup();
    recordChild(store);
    const append = store.appendEvent.bind(store);
    const failed = vi.fn();
    const spy = vi
      .spyOn(store, 'appendEvent')
      .mockImplementation((fact, outputs, coCommit) =>
        append(
          fact,
          outputs,
          fact.method === 'tool.completed' && fact.stationDelivery
            ? () => {
                coCommit?.();
                failed();
                throw new Error('Injected outgoing transcript write failure');
              }
            : coCommit,
        ),
      );
    await delegate(base, 'sdk-in-process');
    settleChild(emit);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    expect(store.delegationResultStore().listForChild(CHILD)[0]?.state).toBe(
      'claimed',
    );
    expect(automaticEvents(store)).toEqual([]);
    expect(support.continued).toHaveLength(1);
    await shutdown();
    spy.mockRestore();
    support.inspect = () => ({
      outcome: 'started',
      sessionId: PARENT,
      turnId: 'parent-turn-1',
    });
    await composeOver(homeDir, store, closers);
    await vi.waitFor(() => expect(automaticEvents(store)).toHaveLength(1));
    expect(automaticEvents(store)[0]).toMatchObject({
      stationDelivery: { recipientAnchor: false },
    });
    expect(store.delegationResultStore().listForChild(CHILD)[0]?.state).toBe(
      'delivered',
    );
    expect(support.continued).toHaveLength(1);
  });

  test('startup reconcile delivers a result a previous process left undelivered', async () => {
    await setup({
      seed: (store) => {
        store.delegationResultStore().arm({
          childConversationId: CHILD,
          taskId: CHILD,
          parentConversationId: PARENT,
          actor: {
            userId: LOCAL_OPERATOR_PRINCIPAL_ID,
            attribution: 'verified-bound',
          },
        });
        store.appendEvent(
          event(CHILD, 'turn.started', { turnId: 'child-turn-1' }),
        );
        store.appendEvent(
          event(CHILD, 'turn.completed', {
            turnId: 'child-turn-1',
            outputText: 'finished while down',
          }),
        );
      },
    });
    await vi.waitFor(() => expect(support.continued).toHaveLength(1));
    expect(String(support.continued[0]!.message)).toContain(
      '> finished while down',
    );
  });

  test('runtime shutdown stops result delivery before the orchestration service ends its Sessions; the next start delivers', async () => {
    const { base, emit, store, homeDir, shutdown } = await setup();
    await delegate(base, 'url-token');
    emit(PARENT, 'turn.started', { turnId: 'parent-turn-a' });
    settleChild(emit);
    // The engine cannot steer: the result waits for the parent's turn end.
    await vi.waitFor(() => expect(support.commands).toHaveLength(1));
    // `OrchestrationService.shutdown()` ends its Sessions on the same bus.
    support.orchestrationShutdown = () => {
      emit(PARENT, 'turn.aborted', { turnId: 'parent-turn-a' });
      emit(PARENT, 'session.exited');
    };
    await shutdown();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(support.continued).toHaveLength(0);
    expect(
      store.delegationResultStore().listForChild(CHILD)[0]?.state,
    ).not.toBe('delivered');

    await composeOver(homeDir, store, closers);
    await vi.waitFor(() => expect(support.continued).toHaveLength(1));
    expect(String(support.continued[0]!.message)).toContain(
      '> notes are written',
    );
  });

  test('a hosted Station composes no delivery', async () => {
    const { delegationResultStore } = await setup({
      hosted: true,
      seed: (store) => {
        store.delegationResultStore().arm({
          childConversationId: CHILD,
          taskId: CHILD,
          parentConversationId: PARENT,
          actor: {
            userId: LOCAL_OPERATOR_PRINCIPAL_ID,
            attribution: 'verified-bound',
          },
        });
        store.appendEvent(
          event(CHILD, 'turn.started', { turnId: 'child-turn-1' }),
        );
        store.appendEvent(
          event(CHILD, 'turn.completed', { turnId: 'child-turn-1' }),
        );
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(delegationResultStore).not.toHaveBeenCalled();
    expect(support.continued).toHaveLength(0);
  });

  test('a steer whose dispatch throws stays unconfirmed and is not sent again as a start', async () => {
    support.steerThrows = true;
    const { base, emit, store } = await setup();
    recordChild(store);
    await delegate(base, 'sdk-in-process');
    emit(PARENT, 'turn.started', { turnId: 'parent-turn-a' });
    settleChild(emit);
    await vi.waitFor(() =>
      expect(store.delegationResultStore().listForChild(CHILD)).toEqual([
        expect.objectContaining({ state: 'claimed', attempts: 1 }),
      ]),
    );
    emit(PARENT, 'turn.completed', { turnId: 'parent-turn-a' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(support.continued).toHaveLength(0);
    expect(automaticEvents(store)).toEqual([]);
    expect(store.delegationResultStore().listForChild(CHILD)[0]!.decision).toBe(
      `steer:${PARENT}`,
    );
  });

  test('#3568 D1: a delivery whose key a Session of the parent already started is not continued again', async () => {
    const { base, emit, store } = await setup();
    support.inspect = () => ({
      outcome: 'started',
      sessionId: `${PARENT}:session:earlier`,
      turnId: 'parent-turn-earlier',
    });
    await delegate(base, 'sdk-in-process');
    settleChild(emit);
    await vi.waitFor(() =>
      expect(store.delegationResultStore().listForChild(CHILD)[0]?.state).toBe(
        'delivered',
      ),
    );
    expect(support.continued).toHaveLength(0);
  });

  test.each(['indeterminate', 'expired'] as const)(
    '#3568 R2-1: a delivery whose key a Session of the parent may have taken (%s) is never continued',
    async (outcome) => {
      const { base, emit, store } = await setup();
      support.inspect = () => ({ outcome });
      await delegate(base, 'sdk-in-process');
      settleChild(emit);
      await vi.waitFor(() =>
        expect(
          store.delegationResultStore().listForChild(CHILD)[0],
        ).toMatchObject({ state: 'claimed', unconfirmed: `start:${PARENT}` }),
      );
      expect(support.continued).toHaveLength(0);
    },
  );

  test('#3568 R2-2: a delivery whose key a live attempt holds on another Session is not continued', async () => {
    const { base, emit, store } = await setup();
    support.inspect = () => ({ outcome: 'received' });
    await delegate(base, 'sdk-in-process');
    settleChild(emit);
    await vi.waitFor(() =>
      expect(
        store.delegationResultStore().listForChild(CHILD)[0]?.attempts,
      ).toBeGreaterThan(0),
    );
    expect(support.continued).toHaveLength(0);
  });
});

describe('configureRuntimeRoutes: conversation inbox wiring (#3568)', () => {
  const closers: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    support.continued.length = 0;
    support.commands.length = 0;
    support.busy.clear();
    support.inboxNativeSteer = false;
    support.inspect = undefined;
    support.devices.clear();
    support.orchestrationShutdown = undefined;
    for (const close of closers.splice(0)) await close();
  });

  const held = (
    store: EventStore,
    clientTurnId: string,
    clientOrigin?: Record<string, unknown>,
  ) =>
    store.threadInboxStore().submit({
      conversationId: PARENT,
      clientTurnId,
      payload: {
        message: `held ${clientTurnId}`,
        actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
        ...(clientOrigin ? { clientOrigin: clientOrigin as never } : {}),
      },
      now: Date.now(),
    });

  // The same composition as the delegation suite above, reached through its
  // `setup`; re-declared here so this block owns its own closers.
  async function compose(seed: (store: EventStore) => void) {
    const homeDir = makeTempDir('station-thread-inbox-runtime-');
    const store = new EventStore(join(homeDir, 'orchestration.sqlite'));
    closers.push(() => {
      store.close();
    });
    seed(store);
    return { store, ...(await composeOver(homeDir, store, closers)) };
  }

  test.each([false, true])(
    'startup places a held follow-up through the production port (background=%s)',
    async (background) => {
      support.inspect = () => ({ outcome: 'not-received' });
      const { store } = await compose((store) =>
        store.threadInboxStore().submit({
          conversationId: PARENT,
          clientTurnId: 'k1',
          now: Date.now(),
          payload: {
            message: 'held k1',
            actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
            ...(background ? { automaticBackground: true } : {}),
          },
        }),
      );
      await vi.waitFor(() => expect(support.continued).toHaveLength(1));
      expect(support.continued[0]).toMatchObject({
        conversationId: PARENT,
        message: 'held k1',
        clientTurnId: 'k1',
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        fullAccessGrant: null,
      });
      await vi.waitFor(() =>
        expect(store.threadInboxStore().list(PARENT)[0]?.state).toBe('placed'),
      );
      expect(support.continued[0].automaticBackground).toBe(
        background ? true : undefined,
      );
    },
  );

  test('runtime shutdown stops the inbox before the orchestration service ends its Sessions; the held follow-up waits for the next start', async () => {
    support.inspect = () => ({ outcome: 'not-received' });
    // The conversation is running a turn, so its follow-up waits.
    support.busy.add(PARENT);
    const homeDir = makeTempDir('station-thread-inbox-shutdown-');
    const store = new EventStore(join(homeDir, 'orchestration.sqlite'));
    closers.push(() => {
      store.close();
    });
    held(store, 'held-over-shutdown');
    const { emit, shutdown } = await composeOver(homeDir, store, closers);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(store.threadInboxStore().list(PARENT)).toMatchObject([
      { key: 'held-over-shutdown', state: 'queued' },
    ]);
    // `OrchestrationService.shutdown()` publishes `session.exited` for every
    // tracked Session on the same bus, after which nothing reads as running.
    support.orchestrationShutdown = () => {
      support.busy.clear();
      emit(PARENT, 'session.exited');
    };
    await shutdown();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(support.continued).toHaveLength(0);
    expect(store.threadInboxStore().list(PARENT)).toMatchObject([
      { key: 'held-over-shutdown', state: 'queued' },
    ]);

    // The next start places it, once.
    await composeOver(homeDir, store, closers);
    await vi.waitFor(() =>
      expect(store.threadInboxStore().list(PARENT)[0]?.state).toBe('placed'),
    );
    expect(support.continued).toEqual([
      expect.objectContaining({
        conversationId: PARENT,
        clientTurnId: 'held-over-shutdown',
        message: 'held held-over-shutdown',
      }),
    ]);
  });

  test('startup hands a steer to the production dispatch binding with its recorded actor', async () => {
    support.inboxNativeSteer = true;
    support.busy.add(PARENT);
    const { store } = await compose((store) => {
      store.appendEvent(
        event(PARENT, 'turn.started', {
          turnId: 'active-turn',
          prompt: 'working',
        }),
      );
      store.threadInboxStore().submit({
        conversationId: PARENT,
        clientTurnId: 'native-steer',
        kind: 'steer',
        payload: {
          message: 'change course',
          actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
        },
        now: Date.now(),
      });
    });
    await vi.waitFor(() =>
      expect(store.threadInboxStore().list(PARENT)[0]?.state).toBe('placed'),
    );
    expect(support.commands).toEqual([
      expect.objectContaining({
        type: 'steerTurn',
        threadId: PARENT,
        turnId: 'active-turn',
        clientInputId: 'native-steer',
        input: 'change course',
        context: expect.objectContaining({
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        }),
      }),
    ]);
    expect(
      store.readSteerInput({
        threadId: PARENT,
        clientInputId: 'native-steer',
        input: 'change course',
        turnId: 'active-turn',
      }),
    ).toMatchObject({ outcome: 'steered' });
  });

  test('a real durable boundary holds a queued follow-up until its exact uninvoked owner releases it', async () => {
    support.inspect = () => ({ outcome: 'not-received' });
    const homeDir = makeTempDir('station-thread-inbox-durable-hold-');
    const store = new EventStore(join(homeDir, 'orchestration.sqlite'));
    closers.push(() => {
      store.close();
    });
    const authority = store.sessionTurnBoundaryAuthority();
    const owned = authority.claim(PARENT, new Date().toISOString());
    if (owned.kind !== 'owner')
      throw new Error('actual boundary owner required');
    const boundaryRows = () =>
      store['db']
        .prepare(
          'SELECT * FROM orchestration_turn_boundaries WHERE thread_id=?',
        )
        .all(PARENT);
    const original = boundaryRows();
    let released = false;
    const release = () => {
      if (released) return;
      if (!isDeepStrictEqual(boundaryRows(), original))
        throw new Error('Boundary changed; preserve intervening state');
      expect(owned.claim.notInvoked()).toEqual({ kind: 'applied' });
      released = true;
    };
    const reads = vi.spyOn(authority, 'hasPossibleEffect');
    try {
      expect(original).toHaveLength(1);
      held(store, 'durable-hold');
      const { emit } = await composeOver(homeDir, store, closers);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const queued = store.threadInboxStore().list(PARENT);
      expect(queued).toMatchObject([{ key: 'durable-hold', state: 'queued' }]);
      expect(support.continued).toHaveLength(0);
      expect(support.commands).toHaveLength(0);
      expect(boundaryRows()).toEqual(original);
      expect(reads).toHaveBeenCalledWith(PARENT);
      expect(reads.mock.results).toContainEqual({
        type: 'return',
        value: { kind: 'available', active: true },
      });
      writeSync(
        1,
        `@@STATION_RUNTIME_DURABLE_HOLD@@${JSON.stringify({
          phase: 'held',
          rows: queued,
          boundary: original,
          durableReads: reads.mock.results.slice(0, 32),
          durableReadCount: reads.mock.results.length,
          durableReadsTruncated: reads.mock.results.length > 32,
          continued: support.continued,
          commands: support.commands,
        })}@@END_STATION_RUNTIME_DURABLE_HOLD@@\n`,
      );
      release();
      expect(boundaryRows()).toEqual([]);
      emit(PARENT, 'session.configured');
      await vi.waitFor(() =>
        expect(store.threadInboxStore().list(PARENT)[0]?.state).toBe('placed'),
      );
      expect(support.continued).toHaveLength(1);
      expect(support.continued[0]).toMatchObject({
        conversationId: PARENT,
        clientTurnId: 'durable-hold',
        message: 'held durable-hold',
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        fullAccessGrant: null,
      });
      expect(support.commands).toHaveLength(0);
      expect(reads.mock.results).toContainEqual({
        type: 'return',
        value: { kind: 'available', active: false },
      });
      writeSync(
        1,
        `@@STATION_RUNTIME_DURABLE_HOLD@@${JSON.stringify({
          phase: 'placed',
          rows: store.threadInboxStore().list(PARENT),
          boundary: boundaryRows(),
          durableReads: reads.mock.results.slice(0, 32),
          durableReadCount: reads.mock.results.length,
          durableReadsTruncated: reads.mock.results.length > 32,
          continued: support.continued,
          commands: support.commands,
        })}@@END_STATION_RUNTIME_DURABLE_HOLD@@\n`,
      );
    } finally {
      reads.mockRestore();
      release();
    }
  });

  test('a held follow-up whose key the conversation already started is settled without a send', async () => {
    support.inspect = () => ({
      outcome: 'started',
      sessionId: PARENT,
      turnId: 'turn-already',
    });
    const { store } = await compose((store) => held(store, 'k2'));
    await vi.waitFor(() =>
      expect(store.threadInboxStore().list(PARENT)[0]?.state).toBe('placed'),
    );
    expect(support.continued).toHaveLength(0);
  });

  test('a reader the personal Station lets continue the conversation has a held follow-up delivered', async () => {
    support.inspect = () => ({ outcome: 'not-received' });
    // The conversation's recorded owner is the operator; this sender is not,
    // but may read (and so, by the live rule, continue) it.
    const { store } = await compose((store) =>
      store.threadInboxStore().submit({
        conversationId: PARENT,
        clientTurnId: 'k4',
        payload: {
          message: 'from the reader',
          actor: { userId: 'human:local:reader' },
        },
        now: Date.now(),
      }),
    );
    await vi.waitFor(() => expect(support.continued).toHaveLength(1));
    expect(support.continued[0]).toMatchObject({
      userId: 'human:local:reader',
      message: 'from the reader',
    });
    await vi.waitFor(() =>
      expect(store.threadInboxStore().list(PARENT)[0]?.state).toBe('placed'),
    );
  });

  test('a follow-up from a device that lost the scope to send is refused, never sent', async () => {
    support.inspect = () => ({ outcome: 'not-received' });
    const { store } = await compose((store) =>
      held(store, 'k3', {
        version: 1,
        actor: { kind: 'device', deviceId: 'phone' },
        reported: { version: 1, surface: 'web', build: null },
      }),
    );
    await vi.waitFor(() =>
      expect(store.threadInboxStore().list(PARENT)[0]).toMatchObject({
        state: 'refused',
      }),
    );
    expect(
      JSON.parse(store.threadInboxStore().list(PARENT)[0]!.outcome ?? '{}'),
    ).toMatchObject({ reasonCode: 'device_not_permitted' });
    expect(support.continued).toHaveLength(0);
  });
});
