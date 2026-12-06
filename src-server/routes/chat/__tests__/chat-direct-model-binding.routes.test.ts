/**
 * A direct per-Agent chat that names a model through the SDK's public `model`
 * argument carries no provider, the same shape the relay sends. An Agent on
 * Station's own engine that is bound to a model connection runs that turn on
 * its binding, by the same saved-binding rule the relay uses; an Agent with no
 * binding keeps the contract it has had.
 *
 * The request is the public SDK's own (`streamConversationTurn`), sent over
 * loopback HTTP to the real `/chat` route and the real `ProviderService`. Only
 * what runs AFTER the connection is chosen is replaced: the model override that
 * would build a model from it and the stream, and the override records which
 * connection it was handed. A request with no connection reaches the real
 * override, which is the refusal an unbound Agent gets.
 */

import { once } from 'node:events';
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { streamConversationTurn as StreamConversationTurn } from '../../../../packages/sdk/src/query-domains/chatRuntimeStream.js';
import { createLLMProvider } from '../../../providers/connection-factories.js';
import { ProviderService } from '../../../services/connections/provider-service.js';

vi.mock('../../../providers/connection-factories.js', () => ({
  createLLMProvider: vi.fn(),
}));

const handedConnections: Array<string | undefined> = [];

vi.mock('../chat-model-override.js', async (importActual) => {
  const actual =
    await importActual<typeof import('../chat-model-override.js')>();
  return {
    ...actual,
    resolveChatAgentModelOverride: vi.fn(async (input: any) => {
      if (!input.providerConnection)
        return actual.resolveChatAgentModelOverride(input);
      handedConnections.push(input.providerConnection.id);
      return { agent: input.agent, resolvedModelId: input.modelOverride };
    }),
  };
});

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

const { createChatRoutes } = await import('../chat.js');
const { streamConversationTurn } = await vi.importActual<{
  streamConversationTurn: typeof StreamConversationTurn;
}>('@kontourai/station-sdk');

const AGENT = 'bound-agent';
const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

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

/** The real route on loopback, and the SDK's own turn sender pointed at it. */
async function direct(options: {
  connections: ProviderConnectionConfig[];
  appDefault?: string;
  execution?: AgentSpec['execution'];
}) {
  const storage = {
    listProviderConnections: () => options.connections,
    getProject: vi.fn(() => undefined),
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
  const spec = {
    name: AGENT,
    prompt: '',
    ...(options.execution ? { execution: options.execution } : {}),
  } as AgentSpec;
  const routes = createChatRoutes({
    providerService,
    storageAdapter: storage,
    configLoader: {
      getLaunchabilityRevision: () => 0,
      getProjectHomeDir: () => '/tmp/station-test-home',
      loadAgent: async () => spec,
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
  } as any);
  const app = new Hono();
  app.route('/api/agents', routes);
  const server = createServer(getRequestListener(app.fetch));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('No fixture loopback port');
  const apiBase = `http://127.0.0.1:${address.port}`;

  return (turn: { model?: string; chatOptions?: Record<string, unknown> }) =>
    streamConversationTurn({
      apiBase,
      agentSlug: AGENT,
      content: 'hello',
      onStreamEvent: (_event: unknown, state: unknown) => state,
      ...turn,
    });
}

describe('a direct turn that names a model runs on the Agent’s bound model connection', () => {
  beforeEach(() => {
    handedConnections.length = 0;
    vi.mocked(createLLMProvider).mockReset();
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

  test('a bound Station-engine Agent answers on its binding, with no default set', async () => {
    const send = await direct({
      connections: two,
      execution: { modelConnectionId: 'conn-bound' },
    });

    await send({ model: 'shared-model' });

    expect(handedConnections).toEqual(['conn-bound']);
  });

  test('the binding wins over a Station default on another connection', async () => {
    const send = await direct({
      connections: two,
      appDefault: 'conn-other',
      execution: { modelConnectionId: 'conn-bound' },
    });

    await send({ model: 'shared-model' });

    expect(handedConnections).toEqual(['conn-bound']);
  });

  test('an Agent with no binding behaves as before: the model override is refused for want of a provider', async () => {
    const send = await direct({ connections: two, appDefault: 'conn-other' });

    await expect(send({ model: 'shared-model' })).rejects.toThrow(
      'A configured provider connection is required for model overrides.',
    );
    expect(handedConnections).toEqual([]);
  });

  test('an Agent bound to an engine keeps that engine’s own model selector', async () => {
    const send = await direct({
      connections: two,
      appDefault: 'conn-other',
      execution: {
        agentConnectionId: engineConnectionId('engine-1'),
        modelConnectionId: 'conn-bound',
      },
    });

    await expect(send({ model: 'shared-model' })).rejects.toThrow(
      'A configured provider connection is required for model overrides.',
    );
    expect(handedConnections).toEqual([]);
  });

  test('an explicit conversation provider and model keeps its own contract, whatever the Agent is bound to', async () => {
    const send = await direct({
      connections: two,
      execution: { modelConnectionId: 'conn-bound' },
    });

    await send({
      model: 'shared-model',
      chatOptions: {
        providerManagedFallback: true,
        providerId: 'conn-other',
        providerModel: 'shared-model',
      },
    });

    expect(handedConnections).toEqual(['conn-other']);
  });

  test.each([
    [
      'turned off',
      connection('conn-bound', ['shared-model'], { enabled: false }),
      "This Agent is set to use the provider 'Name of conn-bound', but that provider isn't available.",
    ],
    [
      'saved with no server URL',
      connection('conn-bound', ['shared-model'], {
        config: { baseUrl: '', models: ['shared-model'] },
      }),
      "This Agent is set to use the provider 'Name of conn-bound'. This connection has no server URL. Add one, turn the connection off, or delete it.",
    ],
  ])(
    'a binding that is %s is refused in the same fixed sentence the relay uses, never replaced by the default',
    async (_why, bound, sentence) => {
      const send = await direct({
        connections: [bound, connection('conn-other', ['shared-model'])],
        appDefault: 'conn-other',
        execution: { modelConnectionId: 'conn-bound' },
      });

      await expect(send({ model: 'shared-model' })).rejects.toThrow(sentence);
      expect(handedConnections).toEqual([]);
    },
  );
});
