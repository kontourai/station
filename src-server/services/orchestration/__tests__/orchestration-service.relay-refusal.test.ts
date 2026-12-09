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
import { StationAgentAdapter } from '../../../providers/adapters/station-agent-adapter.js';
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
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const makeTempDir = trackTempDirs();
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

const agentId = 'relay-agent';
const threadId = 'relay-session';
const owner = 'relay-owner';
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
    modelOverride?: boolean;
    injected?: boolean;
    appDefault?: string;
    catalogRefusal?: boolean;
    script?: () => Response;
  } = {},
) {
  const root = makeTempDir('station-relay-refusal-');
  const database = join(root, 'events.sqlite');
  let store = new EventStore(database);
  const appConfig: AppConfig = {
    defaultModel: '',
    invokeModel: '',
    structureModel: '',
    defaultLLMProvider: input.appDefault,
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
  const responses: unknown[] = [];
  const app = new Hono();
  let outer = new Hono();
  app.all('/api/orchestration/*', (c) => outer.fetch(c.req.raw));
  const ctx = {
    get orchestrationEventStore() {
      return store;
    },
    appConfig,
    providerService,
    logger,
    getAgentConfigurationRevision: () => 0,
    configLoader: {
      loadAgent: async () => spec,
      getProjectHomeDir: () => root,
      getLaunchabilityRevision: () => 0,
    },
    framework: { createModel },
    storageAdapter: storage,
    agentSpecs: new Map([[agentId, spec]]),
    activeAgents: input.active
      ? new Map([[agentId, { streamText }]])
      : new Map(),
    knowledgeService: {
      getInjectContext: async () => null,
      getRAGContextDetailed: async () => null,
    },
    feedbackService: { getBehaviorGuidelinesDetailed: () => null },
    memoryAdapters: new Map(),
  };
  let relayCalls = 0;
  let beforeRelay: (() => void) | undefined;
  app.use('/api/agents/*', async (c, next) => {
    relayCalls++;
    beforeRelay?.();
    if (input.script) return input.script();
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
  const makeService = () => {
    const eventBus = new EventBus();
    const options = {
      eventBus,
      approvalRegistry: new ApprovalRegistry(logger, { eventBus }),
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
      getAgent: async () => ({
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
      }),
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
    createModel,
    streamText,
    claim,
    modelInventory,
    appConfig,
    spec,
    store,
    database,
    relayCalls: () => relayCalls,
    beforeRelay: (callback: () => void) => {
      beforeRelay = callback;
    },
    sdk,
    send: (clientTurnId = 'relay-key') =>
      service
        .dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: {
              threadId,
              clientTurnId,
              input: 'hello',
              ...(input.modelOverride ? { modelId: model } : {}),
            },
          },
          { userId: owner },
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

test.each([
  { active: true, modelOverride: true, producer: 'configuration selection' },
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
