import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getRequestListener } from '@hono/node-server';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { agentId as parseAgentId } from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
} from '@kontourai/station-contracts/http';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  continueExecutionMessage,
  sendExecutionMessageWithInventory,
} from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { createGateTestRegistry } from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  STATION_AGENT_STREAM_STALL_TIMEOUT_MS,
  StationAgentAdapter,
} from '../../../providers/adapters/station-agent-adapter.js';
import { createChatRoutes } from '../../../routes/chat/chat.js';
import { createOrchestrationRoutes } from '../../../routes/orchestration/orchestration.js';
import { ManagedModelUnavailableError } from '../../../runtime/plugins/runtime-provider-resolution.js';
import type { RuntimeContext } from '../../../runtime/types.js';
import { ApprovalRegistry } from '../../approvals/approval-registry.js';
import { ProviderService } from '../../connections/provider-service.js';
import {
  type ExecutionTargetExecutionDependencies,
  executeForegroundMessage,
} from '../../execution-target/execution-target-execution.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const makeTempDir = trackTempDirs();
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

const threadId = 'relay-session';
// The Station's owner in person: Station's own engine runs a chat that may
// reach the computer only for them, so a made-up id would be refused first.
const owner = LOCAL_OPERATOR_PRINCIPAL_ID;
const conversationId = threadId;
const environmentId = 'relay-environment';
const readScope = sessionReadAuthorityFromRequest(owner, undefined, undefined);
const model = 'scripted-selector';
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const marked = {
  success: false,
  error: 'Recorded refusal',
  code: 'model_provider_ambiguous',
  failurePhase: 'refused',
};

async function relay(
  input: {
    active?: boolean;
    assistantEngineState?: RuntimeContext['assistantEngineState'];
    settleBuiltinEngine?: RuntimeContext['settleBuiltinEngine'];
    reloading?: boolean;
    agentConfigurationReload?: () => Promise<void> | undefined;
    modelOverride?: boolean;
    injected?: boolean;
    appDefault?: string;
    catalogRefusal?: boolean;
    changeConfigurationAtAdmission?: boolean;
    legacyRetirement?: 'applied' | 'unavailable';
    script?: () => Response | undefined;
  } = {},
) {
  const agentId = input.assistantEngineState ? 'station' : 'relay-agent';
  const root = makeTempDir('station-relay-refusal-');
  const database = join(root, 'events.sqlite');
  let store = new EventStore(database);
  const appConfig: AppConfig = {
    defaultModel: '',
    invokeModel: '',
    structureModel: '',
    defaultLLMProvider: input.changeConfigurationAtAdmission
      ? 'first'
      : input.appDefault,
  };
  const connections: ProviderConnectionConfig[] = ['first', 'second'].map(
    (id) => ({
      id,
      type: 'ollama',
      name: id,
      enabled: true,
      capabilities: ['llm'],
      config: { defaultModel: model },
    }),
  );
  const storage = { listProviderConnections: () => connections };
  const providerService = new ProviderService(
    storage as RuntimeContext['storageAdapter'],
    async () => appConfig,
  );
  const modelInventory = vi
    .spyOn(providerService, 'resolveModelForProvider')
    .mockImplementation(async (_providerId, requested) => requested);
  const spec: AgentSpec = { name: agentId, prompt: '', model };
  const streamText = vi.fn();
  const createModel = vi.fn();
  const getMemory = vi.fn(() => null);
  const agent = { getMemory, streamText };
  const responses: unknown[] = [];
  const app = new Hono();
  let outer = new Hono();
  app.all('/api/orchestration/*', (c) => outer.fetch(c.req.raw));
  const metricsLog: RuntimeContext['metricsLog'] = [];
  const ctx = {
    monitoringEvents: [],
    metricsLog,
    get orchestrationEventStore() {
      return store;
    },
    appConfig,
    providerService,
    logger,
    agentConfigurationReload: input.agentConfigurationReload,
    assistantEngineState: input.assistantEngineState,
    settleBuiltinEngine: input.settleBuiltinEngine,
    getAgentConfigurationRevision: () => (input.reloading ? null : 0),
    commitAgentConfigurationRead: async (
      revision: number,
      operation: () => Promise<unknown>,
    ) => {
      if (input.reloading || revision !== 0)
        throw new Error('Unexpected relay configuration revision');
      return operation();
    },
    configLoader: {
      loadAgent: async () => spec,
      getProjectHomeDir: () => root,
      getLaunchabilityRevision: () => 0,
    },
    framework: {
      createModel,
      createTempAgent: async () => agent,
    },
    storageAdapter: storage,
    agentSpecs: input.assistantEngineState
      ? new Map()
      : new Map([[agentId, spec]]),
    agentStatus: new Map(),
    agentStats: new Map(),
    agentHooksMap: new Map(),
    agentTools: new Map(),
    activeAgents: input.active ? new Map([[agentId, agent]]) : new Map(),
    knowledgeService: {
      getInjectContext: async () => null,
      getRAGContextDetailed: async () => null,
    },
    feedbackService: {
      getBehaviorGuidelinesDetailed: () => null,
      getRatings: () => [],
    },
    memoryAdapters: new Map(),
  };
  let relayCalls = 0;
  let beforeRelay: (() => void) | undefined;
  app.use('/api/agents/*', async (c, next) => {
    relayCalls++;
    beforeRelay?.();
    const scripted = input.script?.();
    if (scripted) return scripted;
    await next();
    if (!c.res.ok) responses.push(await c.res.clone().json());
  });
  app.route('/api/agents', createChatRoutes(ctx as unknown as RuntimeContext));
  const server = createServer(getRequestListener(app.fetch));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No relay port');
  const claim = vi.spyOn(store, 'claimChatTurn');
  let useLegacyBoundary = Boolean(input.legacyRetirement);
  if (input.legacyRetirement) {
    const authority = store.sessionTurnBoundaryAuthority();
    vi.spyOn(store, 'sessionTurnBoundaryAuthority').mockReturnValue({
      ...authority,
      get reserve() {
        return useLegacyBoundary ? undefined : authority.reserve;
      },
      claim: (id, at) => {
        const owned = authority.claim(id, at);
        if (!useLegacyBoundary) return owned;
        if (owned.kind !== 'owner') return owned;
        const {
          recordDefinitiveRefusal: _durableSettlement,
          terminalObserved,
          ...claim
        } = owned.claim;
        return {
          kind: 'owner',
          claim: {
            ...claim,
            terminalObserved: (turnId) =>
              input.legacyRetirement === 'unavailable'
                ? { kind: 'unavailable' }
                : terminalObserved(turnId),
          },
        };
      },
    });
  }
  let approvalRegistry: ApprovalRegistry;
  const makeService = () => {
    const eventBus = new EventBus();
    approvalRegistry = new ApprovalRegistry(logger, { eventBus });
    const options = {
      eventBus,
      approvalRegistry,
      hasAgent: () => true,
    };
    const adapter = input.injected
      ? new StationAgentAdapter({
          ...options,
          apiBase: `http://127.0.0.1:${address.port}`,
        })
      : StationAgentAdapter.forLocalRuntime(address.port, options);
    return new OrchestrationService({
      eventBus,
      eventStore: store,
      adapterRegistry: createGateTestRegistry(adapter),
      logger,
    });
  };
  let service = makeService();
  const wireOuter = () => {
    const apiBase = `http://127.0.0.1:${address.port}`;
    const deps: ExecutionTargetExecutionDependencies = {
      resolveEnvironmentAccess: async () => ({
        kind: 'current',
        apiBase,
        environmentId,
        environmentName: 'Local Station',
      }),
      getAgent: async () => {
        if (input.changeConfigurationAtAdmission)
          appConfig.defaultLLMProvider = undefined;
        return {
          slug: agentId,
          available: !input.catalogRefusal,
          ...(input.catalogRefusal
            ? {
                unavailableReason: 'Recorded catalog diagnosis',
                unavailableFix: {
                  kind: 'model-connection',
                  code: 'model_provider_ambiguous',
                },
              }
            : {}),
        };
      },
      getConnection: async () => {
        throw new Error('No engine connection requested');
      },
      getProject: async () => undefined,
      getProviderAdapter: (provider) => service.getProviderAdapter(provider),
      readSessionBinding: async (_access, id) =>
        store.conversationSessions(id).length
          ? { environmentId, agentId, userId: owner }
          : null,
      inspectConversationTurnKey: (_access, id, key, digest) =>
        service.inspectTurnDelivery(id, key, readScope, digest),
      readInitialConversationContext: async () => undefined,
      resolveConversationSession: async () => ({
        sessionId: threadId,
        startRequired: false,
      }),
      startSession: async () => {
        throw new Error('Fixture already has a linked Session');
      },
      sendTurn: async (_access, turn, context) => {
        const result = await service.dispatchWithReceipt(
          { type: 'sendTurn', input: turn },
          { userId: owner },
          { submissionDigest: context?.submissionDigest },
        );
        if (!result.result || !('turnId' in result.result))
          throw new Error('Expected a turn receipt');
        return { turnId: result.result.turnId };
      },
    };
    const target = {
      environment: { kind: 'current' } as const,
      agent: parseAgentId(agentId),
      ...(input.modelOverride ? { model: { override: model } } : {}),
    };
    outer = new Hono();
    outer.use('*', async (c, next) => {
      await next();
      c.header(STATION_ENVELOPE_HEADER, STATION_ENVELOPE_HEADER_VALUE);
    });
    outer.route(
      '/api/orchestration',
      createOrchestrationRoutes(service, {
        eventBus: new EventBus(),
        logger,
        getUserId: () => owner,
        executeForegroundMessage: (body) =>
          executeForegroundMessage(body, deps),
        continueForegroundMessage: (body) =>
          executeForegroundMessage({ ...body, target }, deps),
      }),
    );
    return {
      chat: (clientTurnId: string) =>
        sendExecutionMessageWithInventory(
          apiBase,
          { conversationId, message: 'hello', clientTurnId, target },
          async () => {
            throw new Error('No skill inventory expected');
          },
        ),
      continue: (clientTurnId: string) =>
        continueExecutionMessage(apiBase, conversationId, {
          message: 'hello',
          clientTurnId,
        }),
    };
  };
  const sdk = wireOuter();
  cleanup.push(async () => {
    await service.shutdown();
    store.close();
  });
  const started = await service.startSessionInternal(
    {
      type: 'start-session',
      input: {
        threadId,
        provider: 'station-agent',
        metadata: { agentId, agentSlug: agentId, userId: owner },
      },
    },
    { userId: owner },
    {
      conversationIdentity: {
        conversationId,
        environmentId,
      },
    },
  );
  expect(started).toMatchObject({ status: 'accepted', session: { threadId } });
  await vi.waitFor(() =>
    expect(store.conversationForSession(threadId)).toMatchObject({
      conversationId,
    }),
  );

  return {
    responses,
    get approvalRegistry() {
      return approvalRegistry;
    },
    expectFinalizedOnce: () =>
      vi.waitFor(() =>
        expect(metricsLog).toEqual([
          expect.objectContaining({ event: 'completion', agentSlug: agentId }),
        ]),
      ),
    createModel,
    getMemory,
    streamText,
    claim,
    modelInventory,
    appConfig,
    spec,
    store,
    database,
    relayCalls: () => relayCalls,
    stop: (clientTurnId: string) =>
      service.dispatchWithReceipt(
        { type: 'interruptTurn', threadId, clientTurnId },
        { userId: owner, personStop: true },
      ),
    restoreCurrentBoundary: () => {
      useLegacyBoundary = false;
    },
    beforeRelay: (callback: () => void) => {
      beforeRelay = callback;
    },
    sdk,
    send: (
      clientTurnId = 'relay-key',
      interactive = false,
      clientKey?: string,
    ) =>
      service
        .dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: {
              threadId,
              clientTurnId,
              ...(clientKey ? { clientKey } : {}),
              input: 'hello',
              ...(input.modelOverride ? { modelId: model } : {}),
            },
          },
          {
            userId: owner,
            ...(interactive
              ? {
                  clientOrigin: {
                    version: 1 as const,
                    actor: { kind: 'operator' as const },
                    reported: {
                      version: 1 as const,
                      surface: 'web' as const,
                      build: null,
                    },
                  },
                }
              : {}),
          },
        )
        .catch((error: unknown) => {
          if (
            error instanceof Error &&
            (!('code' in error) || error.code === undefined)
          )
            throw new Error(error.message, { cause: error });
          throw error;
        }),
    restart: async () => {
      await service.shutdown();
      store.close();
      store = new EventStore(database);
      service = makeService();
      wireOuter();
    },
  };
}

test('Stop cancels only the waiting message before the local relay prepares it', async () => {
  let entered!: () => void;
  const entry = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release!: () => void;
  const writer = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = true;
  const f = await relay({
    active: true,
    agentConfigurationReload: () => {
      entered();
      return waiting ? writer : undefined;
    },
  });
  const result = f.sdk.continue('waiting').catch((error: unknown) => error);
  try {
    expect(await Promise.race([entry.then(() => 'waiting'), result])).toBe(
      'waiting',
    );
    expect((await f.stop('another-message')).result).toMatchObject({
      outcome: 'no-active-turn',
    });
    expect((await f.stop('waiting')).result).toMatchObject({
      outcome: 'pending-turn-start',
    });
    expect(await result).toMatchObject({
      code: 'agent_start_cancelled',
      kind: 'cancelled',
      failurePhase: 'refused',
      retryable: false,
    });
  } finally {
    waiting = false;
    release();
  }
  expect(f.claim).not.toHaveBeenCalled();
  expect(f.createModel).not.toHaveBeenCalled();
  expect(f.streamText).not.toHaveBeenCalled();
  expect(f.store.listEventPayloads(threadId, ['turn.started'])).toEqual([]);
  await expect(f.sdk.continue('waiting')).rejects.toMatchObject({
    code: 'client_turn_settled',
  });
  expect(f.relayCalls()).toBe(1);
});

test.each(['opening', 'streaming'] as const)(
  'Stop after approval prevents relay dispatch while %s and leaves the next turn usable',
  async (stage) => {
    const { createVoltAgentLifecycleHooks, toVoltAgentTool } = await import(
      '../../../runtime/frameworks/voltagent-adapter.js'
    );
    const f = await relay({ active: true, appDefault: 'first' });
    const registry = f.approvalRegistry;
    const grant = vi.fn();
    const execute = vi.fn(async () => 'done');
    const tool = toVoltAgentTool({
      name: 'review_decide',
      description: 'Record a review',
      execute,
    });
    const hooks = createVoltAgentLifecycleHooks('relay-agent', {
      beforeToolCall: async (call, invocation) => {
        const approved = await registry.register(call.toolCallId);
        if (approved) invocation.onToolDispatch?.(grant);
        return approved;
      },
    });
    const attempts: Promise<unknown>[] = [];
    const signals: AbortSignal[] = [];
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    let approved = false;
    const closed = vi.fn();
    const pulled = vi.fn();
    f.streamText.mockImplementation(async (_, { abortSignal }) => {
      const index = signals.push(abortSignal);
      const callId = `review-${index}`;
      const options = {
        conversationId: threadId,
        context: new Map(),
        toolContext: { name: tool.name, callId, messages: [], abortSignal },
      };
      const dispatch = async () => {
        await hooks.onToolStart!({
          tool,
          context: options,
          args: {},
          options,
        } as never);
        if (index === 1) {
          approved = true;
          await wait;
        }
        return tool.execute!({}, options);
      };
      const attempt = dispatch();
      attempts.push(attempt);
      // Keep a rejection observable even if the HTTP stream is closed first.
      const settled = Promise.allSettled([attempt]);
      if (stage === 'opening') await settled;
      const fullStream = (async function* () {
        await settled;
        pulled(index);
        yield { type: 'text-delta', text: 'Fixture answer' };
      })();
      const close = fullStream.return.bind(fullStream);
      fullStream.return = (value) => {
        closed(index);
        return close(value);
      };
      return { fullStream };
    });

    const storedKey = stage === 'streaming' ? 'handoff:stored' : 'first';
    const clientKey = stage === 'streaming' ? 'handoff:displayed' : undefined;
    const stopKey = clientKey ?? storedKey;
    const sending = f.send(storedKey, true, clientKey);
    try {
      await vi.waitFor(() => expect(registry.has('review-1')).toBe(true));
      expect(registry.resolve('review-1', true)).toBe(true);
      await vi.waitFor(() => expect(approved).toBe(true));
      if (stage === 'streaming') await sending;
      else
        expect(f.store.listEventPayloads(threadId, ['turn.started'])).toEqual(
          [],
        );
      expect((await f.stop('other')).result).toMatchObject({
        outcome: 'no-active-turn',
      });
      expect(signals[0]?.aborted).toBe(false);
      const stopped = await f.stop(stopKey);
      expect(stopped.result).toMatchObject({
        outcome: 'cooperative',
        turnId: expect.any(String),
      });
      expect(signals[0]?.aborted).toBe(true);
    } finally {
      release();
      registry.cancel('review-1');
    }
    await expect(attempts[0]).rejects.toMatchObject({ name: 'AbortError' });
    const { result } = await sending;
    if (!result || !('turnId' in result))
      throw new Error('Missing stopped turn');
    await vi.waitFor(() =>
      expect(
        f.store.listEventPayloads(threadId, [
          'turn.started',
          'turn.aborted',
          'turn.completed',
          'runtime.error',
        ]),
      ).toMatchObject([
        {
          method: 'turn.started',
          turnId: result.turnId,
          clientTurnId: stopKey,
          clientOrigin: { actor: { kind: 'operator' } },
        },
        {
          method: 'turn.aborted',
          turnId: result.turnId,
          reason: 'interrupted',
        },
      ]),
    );
    if (stage === 'opening') {
      await vi.waitFor(() => expect(closed).toHaveBeenCalledExactlyOnceWith(1));
      expect(pulled).not.toHaveBeenCalled();
    }
    expect(grant).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect((await f.send(storedKey, true, clientKey)).result).toMatchObject({
      turnId: result.turnId,
    });
    expect(f.relayCalls()).toBe(1);

    const next = f.send('next', true);
    try {
      await vi.waitFor(() => expect(registry.has('review-2')).toBe(true));
      expect((await f.stop(stopKey)).result).toMatchObject({
        outcome: 'no-active-turn',
      });
      expect(signals[1]?.aborted).toBe(false);
      expect(registry.resolve('review-2', true)).toBe(true);
    } finally {
      registry.cancel('review-2');
    }
    await expect(attempts[1]).resolves.toBe('done');
    await next;
    await vi.waitFor(() =>
      expect(
        f.store.listEventPayloads(threadId, ['turn.completed']),
      ).toHaveLength(1),
    );
    expect(grant).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
    expect(f.relayCalls()).toBe(2);
  },
);

test('an Assistant assigned its first engine never switches a reserved relay to it', async () => {
  const adoption = { connectionId: 'codex' };
  let looking = true;
  const settleBuiltinEngine = vi.fn(async () => {
    looking = false;
  });
  const f = await relay({
    assistantEngineState: () => ({
      undecided: looking,
      choice: looking ? undefined : adoption.connectionId,
      bound: looking ? undefined : adoption.connectionId,
      adoption: looking ? undefined : adoption,
      settings: { defaultModel: '' },
    }),
    settleBuiltinEngine,
  });
  await expect(f.sdk.continue('waiting-for-engine')).rejects.toMatchObject({
    code: 'agent_configuration_changed',
    failurePhase: 'refused',
    retryable: false,
  });
  expect(settleBuiltinEngine).toHaveBeenCalledOnce();
  expect(f.claim).not.toHaveBeenCalled();
  expect(f.createModel).not.toHaveBeenCalled();
  expect(f.streamText).not.toHaveBeenCalled();
  expect(f.store.listEventPayloads(threadId, ['turn.started'])).toEqual([]);
  await expect(f.sdk.continue('waiting-for-engine')).rejects.toMatchObject({
    code: 'client_turn_settled',
  });
  expect(f.relayCalls()).toBe(1);
});

test('a reload in the local relay gets only the time left by the outer start', async () => {
  let elapsed = 0;
  const now = Date.now;
  const f = await relay({
    active: true,
    agentConfigurationReload: () => new Promise<never>(() => {}),
  });
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + elapsed);
  f.beforeRelay(() => {
    elapsed = 25_001;
  });
  try {
    await expect(f.sdk.continue('spent-at-relay')).rejects.toMatchObject({
      code: 'agent_configuration_changed',
      failurePhase: 'refused',
      retryable: false,
    });
    expect(f.claim).not.toHaveBeenCalled();
    expect(f.streamText).not.toHaveBeenCalled();
    expect(f.relayCalls()).toBe(1);
  } finally {
    clock.mockRestore();
  }
});

test('the local relay proves a configuration refusal before preparing a message and keeps the settled key closed', async () => {
  const f = await relay({ active: true, reloading: true });
  await expect(f.sdk.continue('during-reload')).rejects.toMatchObject({
    code: 'agent_configuration_changed',
    kind: 'conflict',
    failurePhase: 'refused',
    retryable: false,
  });
  expect(f.responses).toEqual([
    {
      success: false,
      error:
        "Your agents changed just now, so this wasn't sent. Send it again.",
      code: 'agent_configuration_changed',
      failurePhase: 'refused',
    },
  ]);
  expect(f.claim).not.toHaveBeenCalled();
  expect(f.createModel).not.toHaveBeenCalled();
  expect(f.streamText).not.toHaveBeenCalled();
  expect(f.store.listEventPayloads(threadId, ['turn.started'])).toEqual([]);
  await f.restart();
  await expect(f.sdk.continue('during-reload')).rejects.toMatchObject({
    code: 'client_turn_settled',
  });
  expect(f.relayCalls()).toBe(1);
});

test.each([
  {
    active: true,
    modelOverride: true,
    changeConfigurationAtAdmission: true,
    producer: 'configuration changed after catalog admission',
  },
  {
    active: false,
    modelOverride: false,
    producer: 'persisted agent availability',
  },
])(
  '$producer proves a relayed refusal, settles the linked key, and never starts the model or claims the inner key',
  async (options) => {
    const f = await relay(options);
    await expect(f.sdk.continue('relay-key')).rejects.toMatchObject({
      status: 400,
      stationEnvelope: true,
      code: 'model_provider_ambiguous',
      failurePhase: 'refused',
      retryable: false,
    });
    expect(f.responses).toEqual([
      expect.objectContaining({
        success: false,
        code: 'model_provider_ambiguous',
        failurePhase: 'refused',
      }),
    ]);
    expect(f.claim).not.toHaveBeenCalled();
    expect(f.modelInventory).not.toHaveBeenCalled();
    expect(f.createModel).not.toHaveBeenCalled();
    expect(f.streamText).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(f.store.listEventPayloads(threadId, ['runtime.error'])).toEqual([
        expect.objectContaining({
          code: 'model_provider_ambiguous',
          failurePhase: 'refused',
        }),
      ]);
    });
    expect(f.store.listEventPayloads(threadId, ['turn.started'])).toEqual([]);
    await expect(f.send()).rejects.toMatchObject({
      code: 'client_turn_settled',
    });
    await f.restart();
    await expect(f.sdk.continue('relay-key')).rejects.toMatchObject({
      code: 'client_turn_settled',
    });
    expect(f.relayCalls()).toBe(1);
  },
);

test('a launch effect followed by the same diagnosis leaves the outer claim indeterminate', async () => {
  const f = await relay({ modelOverride: true, appDefault: 'first' });
  f.createModel.mockImplementationOnce(async () => {
    f.appConfig.defaultLLMProvider = undefined;
    throw new ManagedModelUnavailableError(
      'Scripted launch failed after effect',
      'model_provider_ambiguous',
    );
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(f.send()).rejects.toMatchObject({
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
  }
  expect(f.responses).toEqual([
    expect.objectContaining({ code: 'model_provider_ambiguous' }),
  ]);
  expect(f.responses[0]).not.toHaveProperty('failurePhase');
  expect(f.createModel).toHaveBeenCalledOnce();
  expect(f.claim).not.toHaveBeenCalled();
  expect(f.relayCalls()).toBe(1);
});

test.each([
  [
    'a remote or injected base',
    () => Response.json(marked, { status: 409 }),
    true,
  ],
  [
    'a legacy 409 without proof that nothing was sent',
    () =>
      Response.json(
        { success: false, error: 'Configuration changed' },
        { status: 409 },
      ),
    false,
  ],
  [
    'a configuration code from an injected base',
    () =>
      Response.json(
        { ...marked, code: 'agent_configuration_changed' },
        { status: 409 },
      ),
    true,
  ],
  [
    'an unmarked 500',
    () => Response.json({ error: 'Possible effect' }, { status: 500 }),
    false,
  ],
  [
    'a marked response with the wrong status',
    () => Response.json(marked, { status: 500 }),
    false,
  ],
  [
    'a marker with an unlisted code',
    () => Response.json({ ...marked, code: 'engine_crashed' }, { status: 409 }),
    false,
  ],
  ['invalid JSON', () => new Response('{"success":', { status: 409 }), false],
  [
    'an oversized body',
    () =>
      Response.json(
        { ...marked, error: 'x'.repeat(1_048_576) },
        { status: 409 },
      ),
    false,
  ],
  ['success without an event stream', () => Response.json(marked), false],
  [
    'an interrupted body containing a valid prefix',
    () => {
      const text = new TextEncoder().encode(JSON.stringify(marked));
      let reading = false;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (reading)
              controller.error(new Error('Scripted relay disconnected'));
            else {
              reading = true;
              controller.enqueue(text);
            }
          },
        }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      );
    },
    false,
  ],
  [
    'a redirect',
    () =>
      new Response(null, {
        status: 307,
        headers: { location: '/api/agents/redirected/chat' },
      }),
    false,
  ],
] as const)(
  '%s keeps the key indeterminate and does not relay twice',
  async (_name, script, injected) => {
    const f = await relay({ script, injected });
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(f.send()).rejects.toMatchObject({
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      });
    }
    expect(f.relayCalls()).toBe(1);
  },
);

test.each(['chat', 'continue'] as const)(
  '%s rejects an unavailable Agent before dispatch with the coded SDK refusal',
  async (route) => {
    const f = await relay({ catalogRefusal: true });
    await expect(f.sdk[route]('catalog-key')).rejects.toMatchObject({
      status: 400,
      stationEnvelope: true,
      kind: 'model_unavailable',
      message:
        'Couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
      code: 'model_provider_ambiguous',
      failurePhase: 'refused',
      retryable: false,
    });
    expect(f.relayCalls()).toBe(0);
    expect(f.claim).not.toHaveBeenCalled();
    expect(
      f.store.listEventPayloads(threadId, ['runtime.error', 'turn.started']),
    ).toEqual([]);
  },
);

test('a SQLite settlement failure keeps the invoking claim and emits no definitive diagnostic', async () => {
  const f = await relay({ modelOverride: true, active: true });
  const sqlite = new DatabaseSync(f.database);
  try {
    sqlite.exec(`CREATE TRIGGER refuse_settlement BEFORE UPDATE ON orchestration_turn_boundaries
      WHEN NEW.state = 'settled' BEGIN SELECT RAISE(ABORT, 'settlement unavailable'); END`);
    await expect(f.send()).rejects.toMatchObject({
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
    expect(f.responses).toEqual([
      expect.objectContaining({ failurePhase: 'refused' }),
    ]);
    expect(f.store.listEventPayloads(threadId, ['runtime.error'])).toEqual([]);
    expect(
      sqlite
        .prepare(
          "SELECT state FROM orchestration_turn_boundaries WHERE state = 'invoking'",
        )
        .all(),
    ).toHaveLength(1);
    sqlite.exec('DROP TRIGGER refuse_settlement');
    await expect(f.send()).rejects.toMatchObject({
      code: 'foreground_message_indeterminate',
    });
    expect(f.relayCalls()).toBe(1);
    expect(f.claim).not.toHaveBeenCalled();
  } finally {
    sqlite.close();
  }
});

test('a diagnostic observed early cannot retire the linked invoking boundary', async () => {
  const f = await relay({ modelOverride: true, active: true });
  const sqlite = new DatabaseSync(f.database);
  try {
    const authority = f.store.sessionTurnBoundaryAuthority();
    const read = sqlite.prepare(
      "SELECT invocation_id FROM orchestration_turn_boundaries WHERE state = 'invoking'",
    );
    let observed = false;
    f.beforeRelay(() => {
      const row = read.get();
      if (typeof row?.invocation_id !== 'string')
        throw new Error('Missing invoking boundary');
      expect(
        authority.observe({
          method: 'runtime.error',
          eventId: 'early-diagnostic',
          provider: 'station-agent',
          threadId,
          turnId: 'early-diagnostic-turn',
          invocationId: row.invocation_id,
          createdAt: new Date().toISOString(),
          severity: 'error',
          code: 'model_provider_ambiguous',
          kind: 'model_unavailable',
          retryable: false,
          failurePhase: 'refused',
          message: 'Early diagnostic',
        }),
      ).toEqual({ kind: 'applied' });
      expect(read.get()?.invocation_id).toBe(row.invocation_id);
      observed = true;
    });
    await expect(f.send()).rejects.toMatchObject({
      code: 'model_provider_ambiguous',
    });
    expect(observed).toBe(true);
    await expect(f.send()).rejects.toMatchObject({
      code: 'client_turn_settled',
    });
  } finally {
    sqlite.close();
  }
});

test('the real relay keeps a setup failure after SSE opens unconfirmed across restart', async () => {
  const f = await relay({ active: true, appDefault: 'first' });
  f.getMemory.mockImplementationOnce(() => {
    throw new Error('Synthetic setup failure before invoking the model');
  });

  await expect(f.sdk.continue('relay-key')).rejects.toMatchObject({
    code: 'foreground_message_indeterminate',
    outcome: 'indeterminate',
    stationEnvelope: true,
  });
  expect(f.claim).toHaveBeenCalledOnce();
  expect(f.streamText).not.toHaveBeenCalled();
  expect(f.store.listEventPayloads(threadId, ['turn.started'])).toEqual([]);
  await f.expectFinalizedOnce();
  await f.restart();
  await expect(f.sdk.continue('relay-key')).rejects.toMatchObject({
    status: 409,
    code: 'client_turn_in_flight',
    stationEnvelope: true,
  });
  expect(f.relayCalls()).toBe(1);
});

test('an invoked relay ending as aborted stays cancelled on retry', async () => {
  const f = await relay({ active: true, appDefault: 'first' });
  f.streamText.mockResolvedValueOnce({
    fullStream: (async function* () {
      yield { type: 'finish', finishReason: 'aborted' };
    })(),
  });
  const accepted = await f.sdk.continue('relay-key');
  await vi.waitFor(() =>
    expect(f.store.listEventPayloads(threadId, ['turn.aborted'])).toEqual([
      expect.objectContaining({
        turnId: accepted.providerTurnId,
        reason: 'cancelled',
      }),
    ]),
  );
  await f.expectFinalizedOnce();
  expect(await f.sdk.continue('relay-key')).toMatchObject({
    providerTurnId: accepted.providerTurnId,
  });
  expect(
    f.store.listEventPayloads(threadId, ['turn.completed', 'runtime.error']),
  ).toEqual([]);
  expect(f.streamText).toHaveBeenCalledOnce();
  expect(f.relayCalls()).toBe(1);
});

test('the real relay preserves acceptance when the invoked model stream subsequently fails', async () => {
  const f = await relay({ active: true, appDefault: 'first' });
  f.streamText.mockResolvedValueOnce({
    fullStream: (async function* () {
      yield { type: 'text-delta', text: 'Partial fixture answer' };
      throw new Error('Synthetic failure after model acceptance');
    })(),
  });

  const accepted = await f.sdk.continue('relay-key');
  expect(accepted).toMatchObject({
    conversationId,
    providerTurnId: expect.any(String),
  });
  expect(f.streamText).toHaveBeenCalledOnce();
  await vi.waitFor(() => {
    expect(f.store.listEventPayloads(threadId, ['runtime.error'])).toEqual([
      expect.objectContaining({ turnId: accepted.providerTurnId }),
    ]);
  });
  expect(f.store.listEventPayloads(threadId, ['turn.started'])).toEqual([
    expect.objectContaining({ turnId: accepted.providerTurnId }),
  ]);
  await f.expectFinalizedOnce();
  expect(await f.sdk.continue('relay-key')).toMatchObject({
    providerTurnId: accepted.providerTurnId,
  });
  expect(f.relayCalls()).toBe(1);
});

test.each([
  ['EOF', ': turn-key\n\n'],
  [
    'an explicit error',
    'data: {"type":"error","errorText":"Setup failed"}\n\n',
  ],
  ['a different turn', ': station-relay-invoked another-turn\n\n'],
])(
  'relay SSE with %s before matching invocation evidence is indeterminate',
  async (_case, body) => {
    const f = await relay({
      script: () =>
        new Response(body, {
          headers: { 'content-type': 'text/event-stream' },
        }),
    });
    await expect(f.sdk.continue('relay-key')).rejects.toMatchObject({
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
    expect(f.store.listEventPayloads(threadId, ['turn.started'])).toEqual([]);
    expect(f.relayCalls()).toBe(1);
  },
);

test('an open but silent relay stream never acknowledges model invocation', async () => {
  const f = await relay({
    script: () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(': turn-key\n\n'));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const timers = vi.spyOn(globalThis, 'setTimeout');
  try {
    const request = f.send().then(
      (receipt) => ({ receipt }),
      (error: unknown) => ({ error }),
    );
    await vi.waitFor(() =>
      expect(
        timers.mock.calls.some(
          ([, ms]) =>
            typeof ms === 'number' &&
            ms > STATION_AGENT_STREAM_STALL_TIMEOUT_MS / 2 &&
            ms <= STATION_AGENT_STREAM_STALL_TIMEOUT_MS,
        ),
      ).toBe(true),
    );
    await vi.advanceTimersByTimeAsync(STATION_AGENT_STREAM_STALL_TIMEOUT_MS);
    expect(await request).toMatchObject({
      error: {
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      },
    });
    expect(f.store.listEventPayloads(threadId, ['turn.started'])).toEqual([]);
  } finally {
    timers.mockRestore();
    vi.useRealTimers();
  }
});

test.each(['applied', 'unavailable'] as const)(
  'legacy retirement %s releases the key only after acknowledgment',
  async (legacyRetirement) => {
    let serveRefusal = true;
    const f = await relay({
      legacyRetirement,
      active: true,
      appDefault: 'first',
      script: () =>
        serveRefusal ? Response.json(marked, { status: 409 }) : undefined,
    });
    f.streamText.mockResolvedValue({
      fullStream: (async function* () {
        yield { type: 'text-delta', textDelta: 'Fixture answer' };
      })(),
    });
    if (legacyRetirement === 'applied') {
      await expect(f.send()).rejects.toMatchObject({
        code: 'model_provider_ambiguous',
        failurePhase: 'refused',
      });
      expect(
        f.store
          .createTurnDeduplicator()
          .inspect({ threadId, clientTurnId: 'relay-key' }),
      ).toMatchObject({ state: 'absent' });
      // Exercise the released key through the current acceptance boundary.
      f.restoreCurrentBoundary();
      serveRefusal = false;
      await expect(f.send()).resolves.toMatchObject({
        receipt: { status: 'accepted' },
      });
      await f.expectFinalizedOnce();
      expect(f.streamText).toHaveBeenCalledOnce();
      expect(f.relayCalls()).toBe(2);
    } else {
      await expect(f.send()).rejects.toMatchObject({
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      });
      await expect(f.send()).rejects.toMatchObject({
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      });
      expect(f.streamText).not.toHaveBeenCalled();
      expect(f.relayCalls()).toBe(1);
    }
  },
);

test('fixing saved provider configuration admits a new key without replaying the settled key', async () => {
  const f = await relay({ active: true, modelOverride: true });
  await expect(f.sdk.continue('relay-key')).rejects.toMatchObject({
    code: 'model_provider_ambiguous',
  });
  f.appConfig.defaultLLMProvider = 'first';
  await expect(f.sdk.continue('relay-key')).rejects.toMatchObject({
    code: 'client_turn_settled',
  });
  expect(f.relayCalls()).toBe(1);
  f.streamText.mockResolvedValueOnce({
    fullStream: (async function* () {
      yield {
        type: 'text-delta',
        textDelta: 'The fixture provider was selected.',
      };
    })(),
  });
  await expect(f.sdk.continue('new-key')).resolves.toMatchObject({
    conversationId,
  });
  await f.expectFinalizedOnce();
  expect(f.streamText).toHaveBeenCalledOnce();
  expect(f.createModel).toHaveBeenCalledWith(
    expect.objectContaining({
      execution: expect.objectContaining({ modelConnectionId: 'first' }),
    }),
    expect.anything(),
  );
  expect(f.relayCalls()).toBe(2);
});
