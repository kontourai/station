import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRETEND_MODEL, pretendProvider } from '../lib/pretend-provider.mjs';

/**
 * The real broker of a repair in front of the provider the qualifications
 * pretend. The package ships no types for it; these are the parts used here.
 */
const { startProviderProxy } = await vi.importActual<{
  startProviderProxy(options: {
    apiKey: string;
    model: string;
    reasoningEffort: string;
    maxRequests: number;
    bindHost: string;
    fetchImpl: typeof fetch;
  }): Promise<{ baseUrl: string; capability: string; close(): Promise<void> }>;
}>('@kontourai/flow-agents/provider-broker');
const closes: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closes.splice(0)) await close();
});

async function brokerWith(options: { credential?: string; heard?: number[] }) {
  const broker = await startProviderProxy({
    apiKey: 'pretend-key',
    model: PRETEND_MODEL,
    reasoningEffort: 'medium',
    maxRequests: 4,
    bindHost: '127.0.0.1',
    fetchImpl: pretendProvider({
      credential: options.credential ?? 'pretend-key',
      shell: 'echo after > repair.txt',
      say: 'Done.',
      onRequest: (number) => {
        options.heard?.push(number);
      },
    }),
  });
  closes.push(() => broker.close());
  return async (body: object) => {
    const response = await fetch(
      `${broker.baseUrl.replace('host.docker.internal', '127.0.0.1')}/responses`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${broker.capability}` },
        body: JSON.stringify({
          model: PRETEND_MODEL,
          reasoning: { effort: 'medium' },
          ...body,
        }),
      },
    );
    const events = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)));
    return {
      status: response.status,
      item: events.find(({ type }) => type === 'response.output_item.done')
        ?.item,
      end: events.at(-1),
    };
  };
}

describe('pretendProvider', () => {
  it.each([
    [
      'exec_command',
      { cmd: 'echo after > repair.txt', max_output_tokens: 256 },
    ],
    ['shell_command', { command: 'echo after > repair.txt' }],
    ['shell', { command: ['sh', '-c', 'echo after > repair.txt'] }],
  ])(
    'has the worker run one command with %s and then finish',
    async (name, args) => {
      const heard: number[] = [];
      const ask = await brokerWith({ heard });
      const first = await ask({
        tools: [{ type: 'function', name }],
        input: [],
      });
      expect(first.item).toMatchObject({ type: 'function_call', name });
      expect(JSON.parse(first.item.arguments)).toEqual(args);
      const second = await ask({ input: [{ type: 'function_call_output' }] });
      expect(second.item.content).toEqual([
        { type: 'output_text', text: 'Done.', annotations: [] },
      ]);
      expect(second.end).toMatchObject({
        type: 'response.completed',
        response: { status: 'completed', usage: { total_tokens: 2 } },
      });
      expect(heard).toEqual([1, 2]);
    },
  );

  it('refuses a third request, a finish without a result, and another key', async () => {
    const tools = [{ type: 'function', name: 'shell' }];
    const input = [{ type: 'function_call_output' }];
    const full = await brokerWith({});
    await full({ tools, input: [] });
    await full({ input });
    expect((await full({ input })).status).toBe(502);
    const early = await brokerWith({});
    await early({ tools, input: [] });
    expect((await early({ input: [] })).status).toBe(502);
    const other = await brokerWith({ credential: 'another-key' });
    expect((await other({ tools, input: [] })).status).toBe(502);
  });
});
