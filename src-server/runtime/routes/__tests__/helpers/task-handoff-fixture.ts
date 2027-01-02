import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { ProjectSupervisionView } from '@kontourai/station-contracts/project-supervision';
import type {
  TaskDispatchInput,
  TaskDispatchResult,
  TaskRecord,
} from '@kontourai/station-contracts/task-graph';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, expect, vi } from 'vitest';
import { readJson } from '../../../../__test-utils__/read-json.js';
import {
  continuityRegistry,
  TerminalHandoffAdapter,
} from '../../../../__test-utils__/scripted-continuity-adapter.js';
import { trackTempDirs } from '../../../../__test-utils__/temp-dirs.js';
import type { ProviderSendTurnInput } from '../../../../providers/adapter-shape.js';
import { __resetStationServerSelfAttestationForTests } from '../../../../security/station-server-scope.js';
import { LaunchabilityRevision } from '../../../../services/connections/launchability-revision.js';
import { FeaturePreviewRegistry } from '../../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID as owner } from '../../../../services/identity/principal-resolver.js';
import { NotificationService } from '../../../../services/notifications/notification-service.js';
import { EventBus } from '../../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../../../services/orchestration/session-agent-resolution.js';
import type { ThreadInboxDelivery } from '../../../../services/orchestration/thread-inbox.js';
import { AttentionProjectionService } from '../../../../services/projects/attention-projection.js';
import { composeTaskDispatcher } from '../../../../services/projects/task-dispatch-composition.js';
import { TaskGraphService } from '../../../../services/projects/task-graph-service.js';
import { EnvironmentSecurityService } from '../../../../services/ssh/environment-security-service.js';
import {
  assertTaskDispatchAgentExists,
  continueExecutionTargetMessage,
  executeExecutionTargetMessage,
  resolveTaskDispatchAgentStart,
} from '../../../../tools/station-control-delegation.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../../tools/station-control-shared.js';
import { createLogger } from '../../../../utils/logger.js';
import { shutdownRuntimeServices } from '../../../bootstrap/runtime-shutdown.js';
import { __resetStationControlMcpTokensForTests } from '../../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes } from '../../runtime-routes.js';

// Only unrelated support services are inert. Capture the delivery instance
// constructed by configureRuntimeRoutes, including its placement checks.
const support = vi.hoisted(() => ({
  inbox: undefined as (() => ThreadInboxDelivery | undefined) | undefined,
  notifications: undefined as NotificationService | undefined,
  attention: undefined as AttentionProjectionService | undefined,
}));
vi.mock('../../runtime-route-support.js', async (importOriginal) => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    ...(await importOriginal<
      typeof import('../../runtime-route-support.js')
    >()),
    createRuntimeSystemRouteDeps: () => stub,
    configureRuntimeSupportServices(
      _context: unknown,
      _flow: unknown,
      options: { threadInbox: () => ThreadInboxDelivery | undefined },
    ) {
      support.inbox = options.threadInbox;
      return {
        schedulerService: stub,
        webPushEnabled: false,
        webPushService: stub,
        notificationService: support.notifications,
        attentionProjection: support.attention,
      };
    },
  };
});

function inert<T extends object>(fields: T) {
  const empty: unknown = new Proxy(() => undefined, {
    get: (_, key) => (key === 'then' ? undefined : empty),
  });
  return new Proxy(fields, {
    get: (target, key) => (key in target ? Reflect.get(target, key) : empty),
  });
}

class FixtureProviders extends LaunchabilityRevision {
  listProviderConnections() {
    return [];
  }

  deliveries = 0;
  override onLaunchabilityChange(listener: (revision: number) => void) {
    return super.onLaunchabilityChange((revision) => {
      this.deliveries++;
      listener(revision);
    });
  }
}

const temp = trackTempDirs();
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  const failures: unknown[] = [];
  for (const close of cleanup.splice(0).reverse()) {
    try {
      await close();
    } catch (error) {
      failures.push(error);
    }
  }
  support.inbox = undefined;
  support.attention = undefined;
  support.notifications = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  __resetStationControlMcpTokensForTests();
  __resetStationServerSelfAttestationForTests();
  if (failures.length)
    throw new AggregateError(failures, 'Task handoff cleanup failed');
});

const current = 'http://handoff-engine.test';
const credential = 'fixture-task-handoff-operator';
const projectId = 'project-alpha';
const slug = 'task-lead';
const actor = {
  userId: owner,
  readAuthority: sessionReadAuthorityFromRequest(owner, undefined, undefined),
};
const execution = {
  agentConnectionId: engineConnectionId('claude'),
  modelId: 'haiku',
};
const agent = {
  slug,
  name: 'Task lead',
  prompt: 'Check the payment form.',
  available: true,
  execution,
};

// Hold only the terminal event. The real service has admitted the turn and
// the inbox must wait for its completion before placing another one.
class HandoffEngine extends TerminalHandoffAdapter {
  hold?: string;
  private finish?: () => void;
  override async sendTurn(input: ProviderSendTurnInput) {
    if (input.threadId !== this.hold) return super.sendTurn(input);
    if (this.finish) throw new Error('Two turns ran on the held coordinator');
    this.hold = undefined;
    this.turns.push(input);
    const turnId = crypto.randomUUID();
    const base = {
      threadId: input.threadId,
      turnId,
      provider: this.provider,
      invocationId: input.invocationId,
    };
    this.events.push({
      ...base,
      eventId: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      method: 'turn.started',
      prompt: input.input,
    });
    this.finish = () =>
      this.events.push({
        ...base,
        eventId: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        method: 'turn.completed',
        outputText: 'Ready.',
      });
    return { threadId: input.threadId, turnId };
  }
  release() {
    const finish = this.finish;
    if (!finish) throw new Error('No coordinator turn is waiting');
    this.finish = undefined;
    finish();
  }
}

export async function taskHandoffFixture() {
  __resetStationServerSelfAttestationForTests();
  const home = temp('station-handoff-');
  const workspace = realpathSync(temp('station-handoff-project-'));
  const now = new Date().toISOString();
  const project = {
    id: projectId,
    slug: projectId,
    name: 'Project alpha',
    workingDirectory: workspace,
    createdAt: now,
    updatedAt: now,
  };
  const projectService = {
    listProjects: () => [project],
    getProject(id: string) {
      if (id !== projectId) throw new Error('Unknown project');
      return project;
    },
  };
  const resolveProjectWorkspace = (id: string) =>
    id === projectId ? workspace : undefined;
  const apiFetch = globalThis.fetch;
  vi.stubEnv('STATION_API_BASE', current);
  vi.stubEnv('STATION_INTERNAL_API_TOKEN', 'fixture-task-handoff-internal');
  const connection = {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude',
    enabled: true,
    capabilities: ['agent-runtime'],
    config: { provider: 'claude' },
    status: 'ready',
    prerequisites: [],
  };
  const records = new Map<string, unknown>([
    ['/api/agents/' + slug, agent],
    ['/api/connections/claude', connection],
    ['/api/projects/' + projectId, project],
  ]);
  vi.stubGlobal('fetch', async (input: Request | string | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== current) {
      throw new Error('Unexpected external request in task handoff fixture');
    }
    if (url.pathname === '/.well-known/station/v1')
      return Response.json({ environmentId: 'environment-current' });
    if (!records.has(url.pathname))
      throw new Error('Unexpected executor read ' + url.pathname);
    return Response.json({ success: true, data: records.get(url.pathname) });
  });

  const logger = createLogger({ name: 'task-handoff' });
  const bus = new EventBus();
  const previews = new FeaturePreviewRegistry(home, logger);
  const coordinatorSessionPreview = previews.bind({
    id: 'coordinator-session',
    label: 'Coordinator chat',
    description: 'Coordinator messages',
  });
  const notifications = new NotificationService(bus, home, 999_999);
  cleanup.push(() => notifications.shutdown());
  support.notifications = notifications;
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  cleanup.push(async () => {
    await store.close();
  });
  const engine = new HandoffEngine('claude');
  const service = new OrchestrationService({
    adapterRegistry: continuityRegistry([engine]),
    eventBus: bus,
    eventStore: store,
    logger,
    resolveSessionAgent: createSessionAgentResolver({
      loadAgentSpec: async (id) => (id === slug ? agent : null),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    }),
  });
  cleanup.push(() =>
    shutdownRuntimeServices({
      logger,
      timers: [],
      orchestrationService: service,
      mcpConfigs: new Map(),
      activeAgents: new Map(),
      acpBridge: { shutdown: async () => {} },
      feedbackService: { stop: () => {} },
      voiceService: { stop: async () => {} },
    }),
  );
  support.attention = new AttentionProjectionService(
    notifications,
    service,
    {} as never,
  );
  const graph = new TaskGraphService(home, {
    orchestrationService: service,
    projectService,
    resolveProjectWorkspace,
  });
  const dispatcher = composeTaskDispatcher(graph, {
    orchestrationService: service,
    resolveProjectWorkspace,
    resolveAgentStart: (input) => resolveTaskDispatchAgentStart(input, service),
    assertAgentExists: (id) => assertTaskDispatchAgentExists(id, service),
  });
  const security = new EnvironmentSecurityService({
    homeDir: join(home, 'security-home'),
  });
  await security.initialize();
  const accepts = (value: string) => value === credential;
  const app = new Hono();
  let ready!: (port: number) => void;
  const bound = new Promise<number>((resolve) => {
    ready = resolve;
  });
  const server = serve(
    { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
    (info) => ready(info.port),
  );
  cleanup.push(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const port = await bound;
  const providerService = new FixtureProviders();
  const connectionService = inert({
    endWith: (dispose: () => void) => {
      cleanup.push(dispose);
    },
    accountsInUse: async () => new Map<string, string | undefined>(),
    checkGatedModelConnectionIds: () => new Set<string>(),
    listRuntimeConnections: async () => [],
  });
  // Register this first so it runs after every connection disposer, including
  // subscriptions made inside configureRuntimeRoutes. Each test owns its source.
  cleanup.push(() => {
    const before = providerService.deliveries;
    providerService.commit();
    expect(providerService.deliveries, 'retained provider listener').toBe(
      before,
    );
  });
  const appConfig: AppConfig = {
    defaultModel: execution.modelId,
    invokeModel: execution.modelId,
    structureModel: execution.modelId,
  };
  const context = inert({
    app,
    port,
    appConfig,
    getLiveAppConfig: () => appConfig,
    managedPolicy: null,
    eventBus: bus,
    logger,
    featurePreviews: previews,
    coordinatorSessionPreview,
    projectSharedTasks: undefined,
    projectMembership: undefined,
    deploymentAuthentication: undefined,
    localAccounts: undefined,
    applicationSessions: undefined,
    externalSessionHistory: undefined,
    configLoader: {
      getProjectHomeDir: () => home,
      loadAppConfig: () => appConfig,
      loadAgent: async () => agent,
    },
    activeAgents: new Map(),
    agentService: { listAgents: () => [agent], getAgent: async () => agent },
    agentMetadataMap: new Map(),
    agentFixedTokens: new Map(),
    agentTools: new Map(),
    agentStats: new Map(),
    agentStatus: new Map(),
    memoryAdapters: new Map(),
    metricsLog: [],
    monitoringEvents: [],
    orchestrationEventStore: store,
    orchestrationService: service,
    taskGraphService: graph,
    taskDispatcher: dispatcher,
    providerService,
    connectionService,
    projectService,
    storageAdapter: inert({ getProject: projectService.getProject }),
    environmentSecurityService: inert({
      devicePairing: inert({
        listKnownPrincipals: () => [{ id: owner, display: 'Owner' }],
        listDevices: () => [],
      }),
      verifyCredential: accepts,
      authorizeCredential: accepts,
      verifyOperatorCredential: accepts,
      resolveGrantedScope: (value: string) =>
        accepts(value) ? 'orchestration:read orchestration:operate' : undefined,
      identifyDevice: () => undefined,
      signRevisionEvidenceAuthorityBinding:
        security.signRevisionEvidenceAuthorityBinding.bind(security),
    }),
  });
  Reflect.set(context, 'buildRuntimeContext', () => context);
  const configured = configureRuntimeRoutes(
    context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
  );
  cleanup.push(async () => {
    expect((await configured.projectTaskRoomRuntime?.close())?.kind).toBe(
      'closed',
    );
  });
  cleanup.push(() => configured.projectRoomRuntime.close());
  cleanup.push(() => configured.stopWorktreeSizes?.());
  await configured.kitLifecycleReady;
  // ConnectionLists must have subscribed through the actual route composition.
  const before = providerService.deliveries;
  providerService.commit();
  expect(providerService.deliveries).toBeGreaterThan(before);
  const inbox = support.inbox?.();
  if (!inbox) throw new Error('Production thread inbox did not start');
  await previews.setEnabled('coordinator-session', true);
  await previews.setEnabled('project-supervision', true);

  const request = (
    path: string,
    method = 'GET',
    body?: unknown,
    agentRequest = false,
  ) => {
    if (!path.startsWith('/api/')) throw new Error('Expected a local API path');
    return apiFetch('http://127.0.0.1:' + port + path, {
      method,
      headers: {
        authorization: 'Bearer ' + credential,
        ...(agentRequest
          ? {
              [STATION_CONTROL_ORIGIN_HEADER]:
                STATION_CONTROL_ORIGIN_AGENT_TOOL,
            }
          : {}),
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };
  async function data<T>(path: string, method = 'GET', body?: unknown) {
    const response = await request(path, method, body);
    const json = await readJson<{ success: boolean; data: T; error?: string }>(
      response,
    );
    expect(
      response.ok && json.success,
      method + ' ' + path + ' ' + JSON.stringify(json),
    ).toBe(true);
    return json.data;
  }
  const chat = async (message: string) => {
    const handle = await executeExecutionTargetMessage(
      {
        ...actor,
        message,
        clientTurnId: crypto.randomUUID(),
        target: {
          environment: { kind: 'current' },
          agent: agentId(slug),
          workspace: {
            kind: 'project',
            projectSlug: projectId,
            cwd: workspace,
          },
        },
      },
      service,
    );
    await completed(handle.sessionId, handle.providerTurnId);
    return handle;
  };
  async function completed(session: string, turnId: string | undefined) {
    if (!turnId) throw new Error('No provider turn');
    return vi.waitFor(
      () => {
        const event = store.latestEventByMethod(
          session,
          'turn.completed',
        )?.payload;
        if (
          event?.method !== 'turn.completed' ||
          event.turnId !== turnId ||
          service.hasActiveTurn(session)
        )
          throw new Error('Waiting for ' + turnId);
        return event.eventId;
      },
      { timeout: 5000 },
    );
  }
  const coordinator = await chat('Watch for completed work.');
  store.setConversationName(coordinator.conversationId, 'Release coordinator');
  await data('/api/orchestration/coordinator', 'PUT', {
    conversationId: coordinator.conversationId,
  });
  const entries = () => inbox.list(coordinator.conversationId);
  const receipts = () =>
    store
      .threadInboxStore()
      .list(coordinator.conversationId)
      .filter((entry) => entry.key.startsWith('project-supervision:'));
  const deliveries = () =>
    engine.turns.filter((turn) =>
      turn.input.includes('Station Project supervision'),
    );
  const send = (conversationId: string, message: string) =>
    continueExecutionTargetMessage(
      {
        ...actor,
        conversationId,
        message,
        clientTurnId: crypto.randomUUID(),
      },
      service,
    );
  async function holdCoordinator() {
    engine.hold = coordinator.sessionId;
    await send(coordinator.conversationId, 'Keep this turn open.');
    await vi.waitFor(() =>
      expect(service.hasActiveTurn(coordinator.sessionId)).toBe(true),
    );
  }
  async function createTask(automation = false) {
    const task = await data<TaskRecord>('/api/tasks', 'POST', {
      projectId,
      title: 'Checkout',
      agentId: slug,
      ...(automation ? { createdBy: 'automation-rule' } : {}),
    });
    expect(task.createdBy).toBe(automation ? 'automation-rule' : 'user');
    const path = '/api/tasks/' + task.id;
    const edit = await data<{ kind: string; intentId: string; digest: string }>(
      path + '/room/edit-plan',
      'POST',
      {
        intentId: crypto.randomUUID(),
        desiredText:
          '## Goal\nFix checkout\n## Done when\n- [ ] Reject invalid amounts',
        selection: { anchor: 0, focus: 0 },
      },
    );
    expect(edit.kind).toBe('planned');
    expect(
      await data(path + '/room/batches', 'POST', {
        intentId: edit.intentId,
        intentDigest: edit.digest,
      }),
    ).toMatchObject({ kind: 'committed' });
    const supervision =
      path +
      '/supervision?away=1&taskCreatedAt=' +
      encodeURIComponent(task.createdAt);
    const read = () => data<ProjectSupervisionView>(supervision);
    const command = (revision: string, maxWakes = 3) => ({
      action: 'start-away',
      revision,
      maxWakes,
      hours: 4,
      expectedGeneration: 0,
    });
    async function start(maxWakes = 3) {
      const draft = await read();
      expect(draft.intent).toBeNull();
      expect(draft.away?.blocked).toBeUndefined();
      expect(draft.away?.plan).toMatchObject({
        goal: 'Fix checkout',
        requirements: ['Reject invalid amounts'],
        lead: 'Checkout lead',
        coordinator: 'Release coordinator',
      });
      const revision = draft.away?.plan?.revision;
      if (!revision) throw new Error('Missing saved plan');
      const started = await data<ProjectSupervisionView>(
        supervision,
        'PUT',
        command(revision, maxWakes),
      );
      expect(started.intent).toMatchObject({
        state: 'active',
        generation: 1,
        away: { revision },
        policy: { maxWakes },
      });
      return started;
    }
    const stop = () =>
      data<ProjectSupervisionView>(supervision, 'PUT', {
        action: 'stop-away',
        expectedGeneration: 1,
      });
    const stored = () => {
      const file = JSON.parse(
        readFileSync(join(home, 'task-graph.json'), 'utf8'),
      ) as { tasks: TaskRecord[] };
      const record = file.tasks.find((item) => item.id === task.id);
      if (!record) throw new Error('Task missing from disk');
      return record;
    };
    if (automation) {
      const record = stored();
      expect(record.createdBy).toBe('automation-rule');
      expect(record).not.toHaveProperty('automation');
    }
    return { task, path, supervision, read, command, start, stop, stored };
  }
  async function unassigned(link = false, automation = false) {
    const item = await createTask(automation);
    await data(item.path + '/status', 'PATCH', { status: 'in_progress' });
    if (link) {
      const ordinary = await chat('Explain this payment.');
      const ref = {
        sessionId: ordinary.sessionId,
        turnId: ordinary.providerTurnId,
      };
      await data(item.path + '/references', 'POST', { kind: 'turn', ...ref });
      expect(await data(item.path + '/turn-references')).toContainEqual(
        expect.objectContaining({ state: 'available', ...ref }),
      );
    }
    expect(item.stored().status).toBe('in_progress');
    expect(item.stored().sessionId).toBeUndefined();
    return item;
  }
  async function otherOwner() {
    const item = await dispatch();
    // A different person cannot start a local coding engine. Model a saved
    // chat whose latest session already belongs to that person.
    const createdAt = new Date().toISOString();
    const threadId = store.reserveNextConversationSession({
      conversationId: item.lead,
      predecessorSessionId: item.lead,
      proposedSessionId: crypto.randomUUID(),
      createdAt,
    }).lineage.sessionId;
    store.upsertSession({
      threadId,
      provider: 'claude',
      status: 'closed',
      cwd: workspace,
      createdAt,
      updatedAt: createdAt,
    });
    const userId = 'human:person:other';
    store.appendEvent({
      eventId: crypto.randomUUID(),
      method: 'session.started',
      sessionId: threadId,
      threadId,
      provider: 'claude',
      createdAt,
      metadata: { userId },
    });
    expect(service.currentConversationSessionId(item.lead)).toBe(threadId);
    expect(service.sessionRecordedOwnerId(threadId)).toBe(userId);
    expect(item.stored().sessionId).toBe(item.lead);
    return item;
  }
  async function dispatch(automation = false) {
    const item = await createTask(automation);
    const input: TaskDispatchInput = {
      agentId: slug,
      runtimeConfig: { cwd: workspace },
      sourceSurface: 'project-page',
    };
    const result = await data<TaskDispatchResult>(
      item.path + '/dispatch',
      'POST',
      input,
    );
    expect(result.dispatch).toMatchObject({
      taskId: item.task.id,
      provider: 'claude',
      outcome: 'started',
      sourceSurface: input.sourceSurface,
    });
    const lead = result.dispatch.sessionId;
    const stored = item.stored();
    expect(stored).toMatchObject({ sessionId: lead, status: 'in_progress' });
    expect(stored).not.toHaveProperty('dispatchReservation');
    await vi.waitFor(() =>
      expect(service.sessionRecordedOwnerId(lead)).toBe(owner),
    );
    expect(store.readSessionByThread(lead)?.cwd).toBe(workspace);
    expect(store.conversationForSession(lead)?.conversationId).toBe(lead);
    expect(store.readProjectTaskRoomExecutionBinding(lead)).toMatchObject({
      projectId,
      taskId: item.task.id,
    });
    expect(lead).not.toBe(coordinator.conversationId);
    store.setConversationName(lead, 'Checkout lead');
    const complete = async () => {
      const turn = await send(lead, 'Check the payment amount.');
      expect(turn.sessionId).toBe(lead);
      return completed(lead, turn.providerTurnId);
    };
    return { ...item, lead, complete };
  }
  return {
    owner,
    actor,
    workspace,
    service,
    store,
    previews,
    coordinator,
    engine,
    request,
    entries,
    receipts,
    deliveries,
    holdCoordinator,
    dispatch,
    unassigned,
    otherOwner,
  };
}
