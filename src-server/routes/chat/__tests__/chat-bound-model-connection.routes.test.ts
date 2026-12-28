/**
 * An Agent that runs on Station's own engine and is bound to a model
 * connection (`execution.modelConnectionId`) runs its relayed turns on that
 * connection.
 *
 * The relay names a model and no connection, so which paid connection runs the
 * turn is decided on the server. Everything that decides it is real here: the
 * Station-agent adapter builds the relay request, the real `/chat` route
 * receives it with Station's internal token, the real request preparation and
 * the real `ProviderService` choose the connection, and the same shared
 * classifier readiness uses reads the Agent's binding. Only what runs AFTER the
 * choice is replaced: the model override that would build a model from the
 * chosen connection and the stream, and both record which connection they were
 * handed. No model is called.
 */

import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { SendTurnRefusedError } from '../../../providers/adapter-shape.js';
import { StationAgentAdapter } from '../../../providers/adapters/station-agent-adapter.js';
import { createLLMProvider } from '../../../providers/connection-factories.js';
import { ApprovalRegistry } from '../../../services/approvals/approval-registry.js';
import { ProviderService } from '../../../services/connections/provider-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';

vi.mock('../../../providers/connection-factories.js', () => ({
  createLLMProvider: vi.fn(),
}));

/** What the override step is handed: the connection a turn will run on. */
const handedConnections: Array<{
  providerConnection: ProviderConnectionConfig | null | undefined;
  modelOverride: string | undefined;
}> = [];

vi.mock('../chat-model-override.js', () => ({
  resolveChatAgentModelOverride: vi.fn(async (input: any) => {
    handedConnections.push({
      providerConnection: input.providerConnection,
      modelOverride: input.modelOverride,
    });
    return { agent: input.agent, resolvedModelId: input.modelOverride };
  }),
}));

vi.mock('../chat-primary-stream.js', () => ({
  logDebugChatImages: vi.fn(),
  streamPrimaryAgentChat: vi.fn(
    () =>
      new Response(
        `data: ${JSON.stringify({ type: 'finish', finishReason: 'stop' })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
  ),
}));

const { agentBoundModelConnectionId, createChatRoutes } = await import(
  '../chat.js'
);

const AGENT = 'bound-agent';

function connection(
  id: string,
  models: string[],
  overrides: Partial<ProviderConnectionConfig> = {},
): ProviderConnectionConfig {
  return {
    id,
    name: `Name of ${id}`,
    type: 'openai-compat',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl: `http://models.example/${id}/v1`, models },
    ...overrides,
  };
}

/**
 * The relay, composed as production composes it: the adapter's own fetch is
 * pointed at the real chat routes in-process.
 */
function relay(options: {
  connections: ProviderConnectionConfig[];
  appDefault?: string;
  execution?: AgentSpec['execution'];
  projectDefault?: { providerId: string; model: string };
  /** The Project the Session belongs to; the relay forwards its slug. */
  projectSlug?: string;
  extraConnections?: ProviderConnectionConfig[];
  /** As this Station runs it: its own engine, in its own process. */
  ownRuntime?: boolean;
}) {
  const storage = {
    listProviderConnections: () => [
      ...options.connections,
      ...(options.extraConnections ?? []),
    ],
    getProject: vi.fn(() =>
      options.projectDefault
        ? {
            defaultProviderId: options.projectDefault.providerId,
            defaultModel: options.projectDefault.model,
          }
        : undefined,
    ),
  } as any;
  const providerService = new ProviderService(
    storage,
    async () =>
      ({
        ...(options.appDefault
          ? { defaultLLMProvider: options.appDefault }
          : {}),
      }) as AppConfig,
  );
  const spec: AgentSpec = {
    name: AGENT,
    prompt: '',
    ...(options.execution ? { execution: options.execution } : {}),
  } as AgentSpec;
  const context = {
    providerService,
    storageAdapter: storage,
    configLoader: {
      getLaunchabilityRevision: () => 0,
      getProjectHomeDir: () => '/tmp/station-test-home',
    },
    getAgentConfigurationRevision: () => 0,
    appConfig: {},
    knowledgeService: {
      getInjectContext: vi.fn(async () => null),
      getRAGContextDetailed: vi.fn(async () => null),
    },
    feedbackService: { getBehaviorGuidelinesDetailed: vi.fn(() => null) },
    activeAgents: new Map([[AGENT, { instructions: '' }]]),
    agentSpecs: new Map([[AGENT, spec]]),
    memoryAdapters: new Map(),
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  } as any;
  const app = createChatRoutes(context);

  const eventBus = new EventBus();
  const toRoute = (async (url, init) =>
    app.request(
      String(url).replace('http://127.0.0.1:3141/api/agents', ''),
      init,
    )) as typeof fetch;
  const adapterOptions = {
    hasAgent: () => true,
    eventBus,
    approvalRegistry: new ApprovalRegistry(
      { info: vi.fn(), warn: vi.fn() },
      { eventBus },
    ),
  };
  if (options.ownRuntime) vi.stubGlobal('fetch', toRoute);
  const adapter = options.ownRuntime
    ? StationAgentAdapter.forLocalRuntime(3141, adapterOptions)
    : new StationAgentAdapter({
        ...adapterOptions,
        apiBase: 'http://127.0.0.1:3141',
        fetch: toRoute,
      });
  void adapter.streamEvents()[Symbol.asyncIterator]();

  const start = async () => {
    const threadId = `thread-${Math.random().toString(36).slice(2)}`;
    await adapter.startSession({
      threadId,
      provider: 'station-agent',
      metadata: {
        agentId: AGENT,
        ...(options.projectSlug ? { projectSlug: options.projectSlug } : {}),
      },
    });
    return threadId;
  };
  const send = async (modelId: string | undefined, chat?: string) =>
    adapter.sendTurn({
      threadId: chat ?? (await start()),
      input: 'hello',
      ...(modelId ? { modelId } : {}),
    });
  return Object.assign(send, {
    start,
    /** The connection a waiting message asks for its model, before it goes. */
    asksBeforeSending: async () =>
      providerService.connectionForModelOverride({
        projectSlug: options.projectSlug,
        agentModelConnectionId: await agentBoundModelConnectionId(
          context,
          AGENT,
          undefined,
        ),
      }),
  });
}

describe('a relayed turn runs on the Agent’s bound model connection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    handedConnections.length = 0;
    vi.mocked(createLLMProvider).mockReset();
    // Each connection offers exactly the models its record lists.
    vi.mocked(createLLMProvider).mockImplementation(
      (conn: ProviderConnectionConfig) =>
        ({
          listModels: async () =>
            ((conn.config.models as string[]) ?? []).map((id) => ({
              id,
              name: id,
            })),
        }) as any,
    );
  });

  const two = [
    connection('conn-bound', ['shared-model']),
    connection('conn-other', ['shared-model']),
  ];

  test('several connections on, no Station default, Agent bound: the turn starts and runs on the binding', async () => {
    const send = relay({
      connections: two,
      execution: { modelConnectionId: 'conn-bound' },
    });

    await send('shared-model');

    expect(handedConnections).toHaveLength(1);
    expect(handedConnections[0].providerConnection?.id).toBe('conn-bound');
    expect(handedConnections[0].modelOverride).toBe('shared-model');
  });

  test('a Station default and a Project default on another connection: the Agent’s binding still wins', async () => {
    const send = relay({
      connections: two,
      appDefault: 'conn-other',
      projectDefault: { providerId: 'conn-other', model: 'shared-model' },
      projectSlug: 'project-a',
      execution: { modelConnectionId: 'conn-bound' },
    });

    await send('shared-model');

    // The Project is on the Session and has a default on another connection;
    // the binding is what decides.
    expect(handedConnections.map((h) => h.providerConnection?.id)).toEqual([
      'conn-bound',
    ]);
  });

  test('the same Project default decides for an Agent with no binding', async () => {
    const send = relay({
      connections: two,
      appDefault: 'conn-other',
      projectDefault: { providerId: 'conn-project', model: 'shared-model' },
      projectSlug: 'project-a',
      // conn-project must exist for the default to resolve.
      extraConnections: [connection('conn-project', ['shared-model'])],
    });

    await send('shared-model');

    expect(handedConnections.map((h) => h.providerConnection?.id)).toEqual([
      'conn-project',
    ]);
  });

  test('an Agent with no binding behaves as before: the Station default decides', async () => {
    const send = relay({ connections: two, appDefault: 'conn-other' });

    await send('shared-model');

    expect(handedConnections.map((h) => h.providerConnection?.id)).toEqual([
      'conn-other',
    ]);
  });

  test('an unbound Agent with several connections and no default still stops for the application default', async () => {
    const send = relay({ connections: two });

    await expect(send('shared-model')).rejects.toThrow(
      /Multiple enabled LLM provider connections require an application default\./,
    );
    expect(handedConnections).toHaveLength(0);
  });

  test.each([
    [
      'turned off',
      connection('conn-bound', ['shared-model'], { enabled: false }),
    ],
    [
      'not a chat connection',
      connection('conn-bound', [], { capabilities: ['embedding'] }),
    ],
  ])(
    'a binding to a connection that is %s is refused in words that name the binding, never replaced by the default',
    async (_why, bound) => {
      const send = relay({
        connections: [bound, connection('conn-other', ['shared-model'])],
        appDefault: 'conn-other',
        execution: { modelConnectionId: 'conn-bound' },
      });

      await expect(send('shared-model')).rejects.toThrow(
        "This Agent is set to use the provider 'Name of conn-bound', but that provider isn't available.",
      );
      expect(handedConnections).toHaveLength(0);
    },
  );

  test('a binding to a connection that no longer exists is refused naming the binding, never replaced by the default', async () => {
    const send = relay({
      connections: [connection('conn-other', ['shared-model'])],
      appDefault: 'conn-other',
      execution: { modelConnectionId: 'conn-gone' },
    });

    await expect(send('shared-model')).rejects.toThrow(
      "This Agent is set to use the provider 'conn-gone', but that provider isn't available.",
    );
    expect(handedConnections).toHaveLength(0);
  });

  test('a binding to a connection with no server URL is refused with that reason, never replaced by the default', async () => {
    const send = relay({
      connections: [
        connection('conn-bound', ['shared-model'], {
          config: { baseUrl: '', models: ['shared-model'] },
        }),
        connection('conn-other', ['shared-model']),
      ],
      appDefault: 'conn-other',
      execution: { modelConnectionId: 'conn-bound' },
    });

    await expect(send('shared-model')).rejects.toThrow(
      "This Agent is set to use the provider 'Name of conn-bound'. This connection has no server URL.",
    );
    expect(handedConnections).toHaveLength(0);
  });

  test('a model the bound connection does not offer is refused on the bound connection, not found on another', async () => {
    const send = relay({
      connections: [
        connection('conn-bound', ['bound-only-model']),
        connection('conn-other', ['other-only-model']),
      ],
      appDefault: 'conn-other',
      execution: { modelConnectionId: 'conn-bound' },
    });

    await expect(send('other-only-model')).rejects.toThrow(
      "Model 'other-only-model' is not available on provider connection 'Name of conn-bound'.",
    );
    expect(handedConnections).toHaveLength(0);
  });

  test.each([
    ['the Agent’s own', { execution: { modelConnectionId: 'conn-bound' } }],
    ['the Station default', { appDefault: 'conn-other' }],
    [
      'the Project default',
      {
        projectSlug: 'atlas',
        appDefault: 'conn-other',
        projectDefault: { providerId: 'conn-bound', model: 'shared-model' },
      },
    ],
  ])(
    'a waiting message asks the connection it is then sent on: %s',
    async (_name, options) => {
      const send = relay({ connections: two, ...options });
      const asked = await send.asksBeforeSending();
      await send('shared-model');
      expect(handedConnections.at(-1)?.providerConnection?.id).toBe(asked);
    },
  );

  test('an Agent moved to another connection after the chat began: both follow it', async () => {
    const execution = { modelConnectionId: 'conn-bound' };
    const send = relay({ connections: two, execution });
    const chat = await send.start();
    await expect(send.asksBeforeSending()).resolves.toBe('conn-bound');

    execution.modelConnectionId = 'conn-other';

    await expect(send.asksBeforeSending()).resolves.toBe('conn-other');
    await send('shared-model', chat);
    expect(handedConnections.map((one) => one.providerConnection?.id)).toEqual([
      'conn-other',
    ]);
  });

  test('Station’s own engine says that a refused model means nothing was sent', async () => {
    const send = relay({
      connections: [connection('conn-bound', ['bound-only-model'])],
      execution: { modelConnectionId: 'conn-bound' },
      ownRuntime: true,
    });
    const refused = await send('gone-model').then(
      () => undefined,
      (error: unknown) => error,
    );
    // Only a refusal of this kind keeps Station from saying that the message
    // may have reached the agent.
    expect(refused).toBeInstanceOf(SendTurnRefusedError);
    expect(refused).toMatchObject({
      kind: 'model_unavailable',
      code: 'provider_model_unavailable',
      message: expect.stringContaining(
        "Model 'gone-model' is not available on provider connection 'Name of conn-bound'.",
      ),
    });
    expect(handedConnections).toHaveLength(0);
  });

  test('a turn that names no model is not a model override and is untouched', async () => {
    const send = relay({
      connections: two,
      execution: { modelConnectionId: 'conn-bound' },
    });

    await send(undefined);

    // No model was overridden, so no connection was chosen for one: the Agent
    // keeps the model it was built with.
    expect(handedConnections).toEqual([
      { providerConnection: null, modelOverride: undefined },
    ]);
  });
});
