/**
 * #5869: where a stepped automation run's engine is chosen, and where it is
 * not.
 *
 * An Agent on Station's own engine has its stepped runs started on the
 * adapter that answers from its saved model provider. That is decided in two
 * places only: the Task dispatch (a field the Automation runtime alone sets)
 * and the continuation of a turn bound to its own Session. This suite drives
 * the real dispatch, the real Agent start resolver and the real
 * continuation, over a real OrchestrationService and EventStore, with two
 * fake engines: Station's own, and a text-only one. Every other kind of
 * start with the same Agent must resolve to Station's own engine, exactly as
 * without this change.
 */
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { agentId, engineId } from '@kontourai/station-contracts/agent-identity';
import type { EngineId } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { TEST_AUTHOR } from '../../../__test-utils__/task-change-author.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSessionStartInput,
} from '../../../providers/adapter-shape.js';
import { OllamaAdapter } from '../../../providers/adapters/ollama-adapter.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { scheduledDedicatedStartPort } from '../../../runtime/routes/conversation-start-ports.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { FileDelegationAttemptClaimStore } from '../../../services/orchestration/delegation-attempt-claim-store.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import { composeTaskDispatcher } from '../../../services/projects/task-dispatch-composition.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import {
  continueExecutionTargetMessage,
  delegateTask,
  executeExecutionTargetMessage,
  resolveTaskDispatchAgentStart,
} from '../../../tools/station-control-delegation.js';
import { createTaskRoutes } from '../tasks.js';

const CURRENT_API = 'http://stepped-engine-branch.test';
const ENVIRONMENT_ID = 'environment-current';
// The Automation runtime dispatches a rule's run as the Station's owner
// (`automation-actions-runtime.ts`); the UI and chat callers here are the owner.
const OWNER = LOCAL_OPERATOR_PRINCIPAL_ID;
const STATION_ENGINE = 'station-agent' as EngineId;
const TEXT_ENGINE = 'fixture-text' as EngineId;

class FakeEngine implements ProviderAdapterShape {
  private readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  private readonly sessions = new Set<string>();
  readonly metadata: ProviderAdapterMetadata;
  constructor(
    readonly provider: EngineId,
    declared: Partial<ProviderAdapterMetadata> = {},
  ) {
    this.metadata = {
      displayName: `${provider} for tests`,
      description: `${provider} adapter for tests`,
      capabilities: ['agent-runtime'],
      engineId: engineId('station'),
      builtin: true,
      modelLaunch: {
        defaultAtStart: 'engine-selected',
        omissionAtResume: 'retain-session-model',
        omissionPerTurn: 'retain-session-model',
        overrideAtStart: true,
        overrideAtResume: true,
        overridePerTurn: true,
      },
      ...declared,
    };
  }
  readonly startSession = vi.fn(async (input: ProviderSessionStartInput) => {
    const now = new Date().toISOString();
    this.sessions.add(input.threadId);
    this.events.push({
      eventId: crypto.randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      method: 'session.started',
      initialState: 'created',
      createdAt: now,
      metadata: { ...input.metadata, cwd: input.cwd },
    } as CanonicalRuntimeEvent);
    return {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready' as const,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.modelId ? { model: input.modelId } : {}),
      createdAt: now,
      updatedAt: now,
    };
  });
  readonly sendTurn = vi.fn(async (input: ProviderSendTurnInput) => ({
    threadId: input.threadId,
    turnId: `turn-${this.sendTurn.mock.calls.length}`,
  }));
  readonly interruptTurn = vi.fn(async () => ({
    outcome: 'no-active-turn' as const,
  }));
  readonly steerTurn = vi.fn(async () => undefined);
  readonly respondToRequest = vi.fn(async () => undefined);
  readonly getPrerequisites = vi.fn(async () => []);
  async listSessions() {
    return [];
  }
  async hasSession(threadId: string) {
    return this.sessions.has(threadId);
  }
  async stopSession(threadId: string) {
    this.sessions.delete(threadId);
  }
  async stopAll() {
    this.sessions.clear();
  }
  streamEvents(options?: { signal?: AbortSignal }) {
    return this.events.iterable(options);
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('where a stepped automation run’s engine is chosen (#5869)', () => {
  const makeTempDir = trackTempDirs();
  const services: OrchestrationService[] = [];
  const stores: EventStore[] = [];
  let home: string;
  let workspace: string;

  beforeEach(() => {
    process.env.STATION_API_BASE = CURRENT_API;
    process.env.STATION_INTERNAL_API_TOKEN = 'internal-test-token';
    home = makeTempDir('stepped-branch-');
    workspace = realpathSync(makeTempDir('stepped-branch-ws-'));
    // This Station's own reads, in the shapes its routes return. The Agent is
    // bound to no engine connection: it runs on Station's own engine.
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url === `${CURRENT_API}/.well-known/station/v1`)
          return json({ environmentId: ENVIRONMENT_ID });
        if (url === `${CURRENT_API}/api/agents/writer`)
          return json({
            success: true,
            data: {
              slug: 'writer',
              name: 'Writer',
              available: true,
              execution: { modelId: 'the-agents-model' },
            },
          });
        if (url === `${CURRENT_API}/api/projects/project-alpha`)
          return json({
            success: true,
            data: {
              id: 'project-alpha',
              slug: 'project-alpha',
              name: 'Project alpha',
              workingDirectory: workspace,
            },
          });
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
  });

  afterEach(async () => {
    try {
      for (const service of services.splice(0)) await service.shutdown();
    } finally {
      for (const store of stores.splice(0)) store.close();
      vi.unstubAllGlobals();
    }
  });

  function compose(extra: ProviderAdapterShape[] = []) {
    const eventStore = new EventStore(join(home, 'orchestration.sqlite'));
    stores.push(eventStore);
    const station = new FakeEngine(STATION_ENGINE);
    // As the direct-chat adapters declare it: text only, answering from a
    // saved model provider.
    const text = new FakeEngine(TEXT_ENGINE, {
      steppedAutomation: {
        ground: 'text-only',
        modelProviderTypes: ['fixture-model'],
      },
    });
    const engines: ProviderAdapterShape[] = [station, text, ...extra];
    const service = new OrchestrationService({
      adapterRegistry: {
        register() {},
        get: (provider: string) =>
          engines.find((engine) => engine.provider === provider),
        list: () => engines,
      },
      eventBus: new EventBus(),
      eventStore,
      logger: { debug: vi.fn(), warn: vi.fn() },
      resolveSessionAgent: createSessionAgentResolver({
        loadAgentSpec: async (slug) =>
          slug === 'writer'
            ? {
                name: 'Writer',
                prompt: 'You write.',
                execution: { modelId: 'the-agents-model' },
              }
            : null,
        resolveToolServer: async () => null,
        resolveSkillDir: async () => null,
      }),
    });
    services.push(service);
    const graph = new TaskGraphService(home, {
      orchestrationService: service,
      projectService: {
        getProject: (slug: string) => {
          if (slug !== 'project-alpha') throw new Error('missing project');
          return {
            id: slug,
            slug,
            name: 'Project alpha',
            workingDirectory: workspace,
            createdAt: '2026-10-22T00:00:00.000Z',
            updatedAt: '2026-10-22T00:00:00.000Z',
          };
        },
      },
    });
    const dispatcher = composeTaskDispatcher(graph, {
      resolveAgentStart: (input) =>
        resolveTaskDispatchAgentStart(input, service),
    });
    const routes = createTaskRoutes(graph, {
      taskDispatcher: dispatcher,
      readAuthorityForRequest: () =>
        sessionReadAuthorityFromRequest(OWNER, undefined, undefined),
      canReadSession: () => true,
      resolveProjectWorkspace: (projectId: string) =>
        projectId === 'project-alpha' ? workspace : undefined,
    });
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        credential: 'operator-credential',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    app.route('/', routes);
    return { app, dispatcher, service, station, text };
  }

  async function createTask(app: Hono): Promise<string> {
    const created = await readJson(
      await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'project-alpha',
          title: 'Write it up',
          agentId: 'writer',
        }),
      }),
    );
    expect(created.success).toBe(true);
    return created.data.id as string;
  }

  const authority = () =>
    sessionReadAuthorityFromRequest(OWNER, undefined, undefined);

  /** As the Automation runtime dispatches a stepped run's Task. */
  async function steppedDispatch(
    world: ReturnType<typeof compose>,
    taskId: string,
  ) {
    const outcome = await world.dispatcher.dispatch(taskId, {
      agentId: 'writer',
      fullAccessGrant: null,
      author: TEST_AUTHOR,
      ownerUserId: OWNER,
      sourceSurface: 'automation-rule',
      steppedAutomationStart: {
        provider: TEXT_ENGINE,
        modelId: 'model-of-the-saved-provider',
      },
    });
    if (outcome.kind !== 'dispatched')
      throw new Error(`not dispatched: ${JSON.stringify(outcome)}`);
    return outcome.result.session.threadId;
  }

  test('the resolver itself is untouched: the Agent resolves to Station’s own engine', async () => {
    const { service } = compose();
    const start = await resolveTaskDispatchAgentStart(
      { agentId: 'writer', projectSlug: 'project-alpha' },
      service,
    );
    expect(start.provider).toBe(STATION_ENGINE);
    expect(start.metadata.connectionId).toBeUndefined();
  });

  test('a stepped run’s dispatch starts the Session on the engine its admission named, as the Agent, in the Agent’s Project, with no model options', async () => {
    const world = compose();
    const taskId = await createTask(world.app);
    const sessionId = await steppedDispatch(world, taskId);
    expect(world.station.startSession).not.toHaveBeenCalled();
    expect(world.text.startSession).toHaveBeenCalledTimes(1);
    const start = world.text.startSession.mock.calls[0]![0];
    expect(start).toMatchObject({
      threadId: sessionId,
      provider: TEXT_ENGINE,
      modelId: 'model-of-the-saved-provider',
      cwd: workspace,
      metadata: expect.objectContaining({
        agentId: 'writer',
        agentSlug: 'writer',
        targetKind: 'agent',
        environmentId: ENVIRONMENT_ID,
        projectSlug: 'project-alpha',
      }),
    });
    expect(start.modelOptions?.approvalMode).toBeUndefined();
    // The adapter that can answer from a saved provider is told which
    // Session is starting; Station's own engine never is.
    expect(world.text.getPrerequisites).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: sessionId }),
    );
  });

  test('the branch hands a stepped run only to an engine that declares the ground: any other is refused before anything starts', async () => {
    const world = compose();
    const taskId = await createTask(world.app);
    for (const provider of [STATION_ENGINE, 'an-engine-nobody-registered']) {
      const outcome = await world.dispatcher.dispatch(taskId, {
        agentId: 'writer',
        fullAccessGrant: null,
        author: TEST_AUTHOR,
        ownerUserId: OWNER,
        sourceSurface: 'automation-rule',
        steppedAutomationStart: {
          provider: provider as EngineId,
          modelId: 'model-of-the-saved-provider',
        },
      });
      expect(outcome).toMatchObject({
        kind: 'failed',
        reason: expect.stringContaining(
          'starts only on an engine that declares it may run one',
        ),
      });
    }
    expect(world.station.startSession).not.toHaveBeenCalled();
    expect(world.text.startSession).not.toHaveBeenCalled();
  });

  test('a stepped run’s turn reaches no engine that declares no ground, whatever engine its Session landed on', async () => {
    const world = compose();
    const taskId = await createTask(world.app);
    // As if the branch had handed the run to Station's own engine: the same
    // Agent, dispatched with no stepped start.
    const outcome = await world.dispatcher.dispatch(taskId, {
      agentId: 'writer',
      fullAccessGrant: null,
      author: TEST_AUTHOR,
      ownerUserId: OWNER,
      sourceSurface: 'automation-rule',
    });
    if (outcome.kind !== 'dispatched')
      throw new Error(`not dispatched: ${JSON.stringify(outcome)}`);
    const sessionId = outcome.result.session.threadId;
    expect(world.station.startSession).toHaveBeenCalledTimes(1);
    // The run's own admission says the turn is a stepped run's and lets it
    // through; the send site is what is under test.
    world.service.registerTurnAdmission((input) =>
      input.threadId === sessionId
        ? { allowed: true, steppedAutomation: true }
        : { allowed: true },
    );
    await expect(
      world.service.dispatch({
        type: 'sendTurn',
        input: {
          threadId: sessionId,
          input: 'Step one',
          clientTurnId: 'step-1',
        },
      }),
    ).rejects.toThrow(
      /may not run an automation in steps\. Nothing was sent\./,
    );
    expect(world.station.sendTurn).not.toHaveBeenCalled();
    expect(world.text.sendTurn).not.toHaveBeenCalled();
  });

  test('the branch is not taken for a Task dispatched from the UI or by an agent: the same Agent starts on Station’s own engine, and the route cannot ask otherwise', async () => {
    const world = compose();
    const taskId = await createTask(world.app);
    const response = await world.app.request(`/${taskId}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'writer',
        // A caller that names the field over HTTP gains nothing.
        steppedAutomationStart: { provider: TEXT_ENGINE, modelId: 'x' },
      }),
    });
    const body = await readJson(response);
    // The route's body names no such field, so it is dropped before the
    // dispatcher sees it and the Task starts as any other.
    expect(body.success).toBe(true);
    expect(world.text.startSession).not.toHaveBeenCalled();
    expect(body.data.dispatch.provider).toBe(STATION_ENGINE);
    expect(world.station.startSession).toHaveBeenCalledTimes(1);
    const asked = world.station.getPrerequisites.mock.calls as unknown[][];
    expect(asked[0]?.[0]).not.toHaveProperty('threadId');
  });

  test('the branch is not taken for a chat: a new conversation with the same Agent starts on Station’s own engine', async () => {
    const world = compose();
    const handle = await executeExecutionTargetMessage(
      {
        target: {
          environment: { kind: 'current' },
          agent: agentId('writer'),
          workspace: { kind: 'project', projectSlug: 'project-alpha' },
        },
        message: 'Draft the notes',
        clientTurnId: 'person-1',
        userId: OWNER,
        readAuthority: authority(),
      },
      world.service,
    );
    expect(world.text.startSession).not.toHaveBeenCalled();
    expect(world.station.startSession).toHaveBeenCalledTimes(1);
    expect(world.station.startSession.mock.calls[0]![0]).toMatchObject({
      threadId: handle.sessionId,
      provider: STATION_ENGINE,
    });
  });

  test('the branch is not taken for a scheduled job: its dedicated conversation starts the same Agent on Station’s own engine', async () => {
    const world = compose();
    // The port production composes for a schedule's first run.
    const start = scheduledDedicatedStartPort({
      execute: (input, context) =>
        executeExecutionTargetMessage(
          input,
          world.service,
          undefined,
          undefined,
          context,
        ),
      readAuthorityForExecution: () => authority(),
    });
    const started = await start({
      conversationId: crypto.randomUUID(),
      agent: 'writer',
      workspace: { kind: 'project', projectSlug: 'project-alpha' },
      message: 'Write the weekly notes',
      title: 'Weekly notes',
      clientTurnId: 'schedule-1',
      actor: { userId: OWNER },
    });
    expect(world.text.startSession).not.toHaveBeenCalled();
    expect(world.station.startSession).toHaveBeenCalledTimes(1);
    expect(world.station.startSession.mock.calls[0]![0]).toMatchObject({
      threadId: started.sessionId,
      provider: STATION_ENGINE,
    });
  });

  test('the branch is not taken for a delegated Session: a Session delegated to the same Agent starts on Station’s own engine', async () => {
    const world = compose();
    const handle = await delegateTask(
      {
        prompt: 'Check the notes',
        delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(home),
        target: {
          environment: { kind: 'current' },
          agent: agentId('writer'),
          workspace: { kind: 'project', projectSlug: 'project-alpha' },
        },
        userId: OWNER,
        readAuthority: authority(),
      },
      world.service,
    );
    expect(handle.taskId).toMatch(/\S/);
    expect(world.text.startSession).not.toHaveBeenCalled();
    expect(world.station.startSession).toHaveBeenCalledTimes(1);
    expect(world.station.startSession.mock.calls[0]![0]).toMatchObject({
      provider: STATION_ENGINE,
    });
  });

  test('a later step, bound to its own Session, is sent to the engine that Session started on', async () => {
    const world = compose();
    const taskId = await createTask(world.app);
    const sessionId = await steppedDispatch(world, taskId);
    const resolver = vi.spyOn(world.service, 'resolveConversationContinuation');
    const handle = await continueExecutionTargetMessage(
      {
        conversationId: sessionId,
        message: 'Step two',
        userId: OWNER,
        readAuthority: authority(),
      },
      world.service,
      undefined,
      {
        inboxPlacement: true,
        sameSessionOnly: true,
        expectedInboxSessionId: sessionId,
      },
    );
    expect(handle).toMatchObject({ conversationId: sessionId, sessionId });
    expect(resolver.mock.calls[0]![2]).toMatchObject({
      provider: TEXT_ENGINE,
      sameSessionOnly: true,
    });
    expect(world.text.sendTurn).toHaveBeenCalledTimes(1);
    expect(world.text.sendTurn.mock.calls[0]![0]).toMatchObject({
      threadId: sessionId,
    });
    expect(world.text.startSession).toHaveBeenCalledTimes(1);
    expect(world.station.startSession).not.toHaveBeenCalled();
    expect(world.station.sendTurn).not.toHaveBeenCalled();
  });

  test.each([
    ['a person’s follow-up in the chat', undefined],
    [
      'a delegated send or a wake placed by the inbox',
      { inboxPlacement: true as const },
    ],
  ])(
    'the branch is not taken for %s: the conversation resolves to the Agent’s own engine, as without this change',
    async (_name, context) => {
      const world = compose();
      const taskId = await createTask(world.app);
      const sessionId = await steppedDispatch(world, taskId);
      const resolver = vi.spyOn(
        world.service,
        'resolveConversationContinuation',
      );
      await continueExecutionTargetMessage(
        {
          conversationId: sessionId,
          message: 'What did you find?',
          userId: OWNER,
          readAuthority: authority(),
        },
        world.service,
        undefined,
        context ? { ...context, expectedInboxSessionId: sessionId } : undefined,
      ).catch(() => undefined);
      // Whatever the continuation then does with a conversation whose engine
      // differs from the Agent's, it was asked for the Agent's own engine.
      expect(resolver).toHaveBeenCalled();
      expect(resolver.mock.calls[0]![2]).toMatchObject({
        provider: STATION_ENGINE,
      });
      expect(resolver.mock.calls[0]![2]).not.toHaveProperty('sameSessionOnly');
    },
  );

  test('a turn bound to its own Session is resolved as the engine it started on only while that engine declares it serves stepped runs', async () => {
    const world = compose();
    const taskId = await createTask(world.app);
    const sessionId = await steppedDispatch(world, taskId);
    // The adapter stops declaring it.
    (world.text as { metadata: ProviderAdapterMetadata }).metadata = {
      ...world.text.metadata,
      steppedAutomation: undefined,
    };
    const resolver = vi.spyOn(world.service, 'resolveConversationContinuation');
    await continueExecutionTargetMessage(
      {
        conversationId: sessionId,
        message: 'Step two',
        userId: OWNER,
        readAuthority: authority(),
      },
      world.service,
      undefined,
      {
        inboxPlacement: true,
        sameSessionOnly: true,
        expectedInboxSessionId: sessionId,
      },
    ).catch(() => undefined);
    // The continuation is asked for the Agent's own engine again, as
    // without this change. Whether the turn may be sent at all is the run's
    // own admission and the service's send site, tested with the runtime.
    expect(resolver.mock.calls[0]?.[2]).toMatchObject({
      provider: STATION_ENGINE,
    });
    expect(world.station.startSession).not.toHaveBeenCalled();
  });

  /** A model client that records what each call was handed. */
  function recordingClient(fail?: string) {
    const calls: Record<string, unknown>[] = [];
    return {
      calls,
      llm: {
        listModelCatalog: vi.fn(async () => {
          if (fail) throw new Error(fail);
          return { source: 'live', models: [{ id: 'm', name: 'm' }] };
        }),
        healthCheck: vi.fn(async () => {
          if (fail) throw new Error(fail);
          return true;
        }),
        createStream: vi.fn((options: Record<string, unknown>) => {
          calls.push(options);
          if (fail) throw new Error(fail);
          return (async function* () {
            yield { type: 'text-delta', content: 'Done.' };
            yield { type: 'finish', finishReason: 'stop' };
          })();
        }),
      },
    };
  }

  test('the real Ollama-compatible adapter through the real service: a stepped run starts on it bound to its saved provider, and its turn is one model call with no tool list', async () => {
    // The adapter's own default client stands for its default local server:
    // nothing may be asked of it.
    const own = recordingClient('The adapter’s default server was asked.');
    const saved = recordingClient();
    const ollama = new OllamaAdapter('http://default.invalid', {
      llm: own.llm,
    } as never);
    const world = compose([ollama]);
    // As the Automation runtime hands it: what a stepped run's Session
    // answers from, and the saved provider's id for the launch plan.
    world.service.configureSteppedModelProviders(
      async () => ({
        llm: saved.llm as never,
        modelId: 'model-of-the-saved-provider',
        systemPrompt: 'You write.',
      }),
      () => 'saved-provider-id',
    );
    const taskId = await createTask(world.app);
    const outcome = await world.dispatcher.dispatch(taskId, {
      agentId: 'writer',
      fullAccessGrant: null,
      author: TEST_AUTHOR,
      ownerUserId: OWNER,
      sourceSurface: 'automation-rule',
      steppedAutomationStart: {
        provider: ollama.provider,
        modelId: 'model-of-the-saved-provider',
      },
    });
    if (outcome.kind !== 'dispatched')
      throw new Error(`not dispatched: ${JSON.stringify(outcome)}`);
    const sessionId = outcome.result.session.threadId;
    expect(outcome.result.session).toMatchObject({
      provider: ollama.provider,
      model: 'model-of-the-saved-provider',
    });
    world.service.registerTurnAdmission((input) =>
      input.threadId === sessionId
        ? { allowed: true, steppedAutomation: true }
        : { allowed: true },
    );
    await world.service.dispatch({
      type: 'sendTurn',
      input: { threadId: sessionId, input: 'Step one', clientTurnId: 'step-1' },
    });
    await vi.waitFor(() => expect(saved.calls).toHaveLength(1));
    expect(Object.keys(saved.calls[0]!).sort()).toEqual([
      'messages',
      'model',
      'signal',
    ]);
    expect(saved.calls[0]).toMatchObject({
      model: 'model-of-the-saved-provider',
      messages: [
        { role: 'system', content: 'You write.' },
        { role: 'user', content: expect.stringContaining('Step one') },
      ],
    });
    expect(own.calls).toEqual([]);
    expect(own.llm.listModelCatalog).not.toHaveBeenCalled();
    expect(own.llm.healthCheck).not.toHaveBeenCalled();
    expect(world.station.startSession).not.toHaveBeenCalled();
  });

  test('with no saved provider behind it, a start on that adapter is refused by the service, as on `main`', async () => {
    const own = recordingClient();
    const ollama = new OllamaAdapter('http://default.invalid', {
      llm: own.llm,
    } as never);
    const world = compose([ollama]);
    world.service.configureSteppedModelProviders(
      async () => undefined,
      () => undefined,
    );
    const taskId = await createTask(world.app);
    const outcome = await world.dispatcher.dispatch(taskId, {
      agentId: 'writer',
      fullAccessGrant: null,
      author: TEST_AUTHOR,
      ownerUserId: OWNER,
      sourceSurface: 'automation-rule',
      steppedAutomationStart: { provider: ollama.provider, modelId: 'm' },
    });
    expect(outcome).toMatchObject({
      kind: 'failed',
      reason: expect.stringContaining('model-required'),
    });
    expect(own.calls).toEqual([]);
  });
});
