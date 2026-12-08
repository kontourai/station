import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { afterEach, expect, test, vi } from 'vitest';
import { createVoltAgentManagedModel } from '../../frameworks/framework-model-factory.js';
import {
  modelConnectionBinding,
  modelGenerationIdentity,
  observeDirectModelIdentity,
} from '../../frameworks/model-generation-identity.js';
import {
  createAuthorizedTurnCorrelation,
  runWithAuthorizedTurnCorrelation,
} from '../authorized-turn-correlation.js';

function connection(id: string): ProviderConnectionConfig {
  return {
    id,
    type: 'openai-compat',
    name: id,
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl: `https://${id}.example/v1`, apiKey: `test-${id}` },
  };
}

afterEach(() => vi.unstubAllGlobals());

test.each([
  { enabled: true, status: 200, expected: ['primary'], acceptedId: 'primary' },
  {
    enabled: true,
    status: 429,
    expected: ['primary', 'backup', 'third'],
    acceptedId: 'third',
  },
  { enabled: true, status: 401, expected: ['primary'], acceptedId: undefined },
  { enabled: true, status: 504, expected: ['primary'], acceptedId: undefined },
  { enabled: false, status: 429, expected: ['primary'], acceptedId: undefined },
])(
  'provider call order and response provenance with preview=$enabled and status=$status',
  async ({ enabled, status, expected, acceptedId }) => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const id = new URL(input).hostname.split('.')[0]!;
      sent.push(id);
      if ((id === 'primary' && status !== 200) || id === 'backup')
        return Response.json(
          { error: { message: 'Request refused' } },
          { status: id === 'primary' ? status : 503 },
        );
      return new Response(
        'data: {"id":"c","created":0,"model":"shared-model","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const accepted = vi.fn();
    const primary = connection('primary');
    const model = observeDirectModelIdentity(
      createVoltAgentManagedModel({
        providerConnection: primary,
        modelId: 'shared-model',
        spec: {},
        appConfig: {},
        modelConnectionFailover: {
          enabled: () => enabled,
          candidates: async () => [
            { connection: connection('backup'), modelId: 'shared-model' },
            { connection: connection('third'), modelId: 'shared-model' },
          ],
          accepted,
        },
      }),
      modelConnectionBinding(primary, 'shared-model'),
    );
    const correlation = createAuthorizedTurnCorrelation({
      accountId: 'owner',
      sessionId: 'preview-session',
      clientTurnId: 'model-reroute',
    });
    const stream = runWithAuthorizedTurnCorrelation(correlation, async () =>
      model.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
      }),
    );
    if (acceptedId) {
      const result = await stream;
      const parts = [];
      for await (const part of result.stream) parts.push(part);
      expect(parts).toContainEqual(
        expect.objectContaining({ type: 'text-delta', delta: 'hello' }),
      );
      expect(
        modelGenerationIdentity(
          model,
          {
            agentSlug: 'test-agent',
            principalId: correlation.accountId,
            sessionId: correlation.sessionId,
            turnId: correlation.turnId,
          },
          { id: 'c', modelId: 'shared-model' },
        ),
      ).toMatchObject({
        modelIdentitySource: 'provider-response',
        connectionId: acceptedId,
        connectionConfigurationDigest: modelConnectionBinding(
          connection(acceptedId),
          'shared-model',
        ).configurationDigest,
      });
    } else {
      await expect(stream).rejects.toMatchObject({ statusCode: status });
    }
    if (acceptedId === 'third')
      expect(accepted).toHaveBeenCalledExactlyOnceWith(
        'primary',
        expect.objectContaining({
          connection: expect.objectContaining({ id: acceptedId }),
          modelId: 'shared-model',
        }),
      );
    else expect(accepted).not.toHaveBeenCalled();
    expect(sent).toEqual(expected);
  },
);
