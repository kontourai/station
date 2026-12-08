import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { afterEach, expect, test, vi } from 'vitest';
import { createVoltAgentManagedModel } from '../../frameworks/framework-model-factory.js';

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
  { enabled: true, status: 429, expected: ['primary', 'backup', 'third'] },
  { enabled: true, status: 401, expected: ['primary'] },
  { enabled: true, status: 504, expected: ['primary'] },
  { enabled: false, status: 429, expected: ['primary'] },
])(
  'provider call order with preview=$enabled and refusal=$status',
  async ({ enabled, status, expected }) => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const id = new URL(input).hostname.split('.')[0]!;
      sent.push(id);
      if (id === 'primary' || id === 'backup')
        return Response.json(
          { error: { message: 'Request refused' } },
          { status: id === 'primary' ? status : 503 },
        );
      return new Response(
        'data: {"id":"c","created":0,"model":"fallback-model","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const accepted = vi.fn();
    const model = createVoltAgentManagedModel({
      providerConnection: connection('primary'),
      modelId: 'primary-model',
      spec: {},
      appConfig: {},
      modelConnectionFailover: {
        enabled: () => enabled,
        candidates: async () => [
          { connection: connection('backup'), modelId: 'backup-model' },
          { connection: connection('third'), modelId: 'fallback-model' },
        ],
        accepted,
      },
    });
    const stream = model.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
    });
    if (expected.length > 1) {
      const result = await stream;
      const parts = [];
      for await (const part of result.stream) parts.push(part);
      expect(parts).toContainEqual(
        expect.objectContaining({ type: 'text-delta', delta: 'hello' }),
      );
      expect(accepted).toHaveBeenCalledExactlyOnceWith(
        'primary',
        expect.objectContaining({
          connection: expect.objectContaining({ id: 'third' }),
          modelId: 'fallback-model',
        }),
      );
    } else {
      await expect(stream).rejects.toMatchObject({ statusCode: status });
      expect(accepted).not.toHaveBeenCalled();
    }
    expect(sent).toEqual(expected);
  },
);
