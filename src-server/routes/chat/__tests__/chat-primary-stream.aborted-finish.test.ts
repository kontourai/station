import { Hono } from 'hono';
import { beforeEach, expect, it, vi } from 'vitest';
import { createChatRuntimeFixture } from '../../../__test-utils__/chat-runtime-fixture.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { captureRuntimeConfigurationLease } from '../../../runtime/plugins/runtime-configuration-lease.js';
import type { IAgent } from '../../../runtime/types.js';
import { resetFixtureSqliteSynchronousForTest } from '../../../utils/sqlite-fixture-durability.js';
import { streamPrimaryAgentChat } from '../chat-primary-stream.js';

/**
 * #6294: when /chat aborts a turn itself (its caller went away, or a Station
 * drain or restart cut the model off), the model stream can simply stop with
 * no finish part, and the route still writes [DONE]. The Station engine
 * relays that stream into a Session, so the route marks how it ended: an
 * `aborted` finish frame before [DONE]. Without it, a restart-cut turn read
 * as completed to `station sessions wait` and the Session digest.
 */

const temp = trackTempDirs();
beforeEach(() => resetFixtureSqliteSynchronousForTest());

function frames(wire: string) {
  return wire
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => line.slice(6))
    .map((data) => (data === '[DONE]' ? data : JSON.parse(data)));
}

async function runTurn(
  stop: 'opening' | 'streaming' | 'late chunk' | 'abort error' | 'never',
  closeFails = false,
  relayTurnId?: string,
) {
  const home = temp('chat-aborted-finish-');
  const memory = new FileMemoryAdapter({ projectHomeDir: home });
  await memory.createConversation({
    id: 'conversation',
    resourceId: 'assistant',
    userId: 'owner',
    title: 'Aborted finish',
    metadata: {},
  });
  let entered!: () => void;
  const streaming = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let proceed!: () => void;
  const released = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  const pull = vi.fn(async () => ({ done: true as const, value: undefined }));
  const close = vi.fn(async () => ({ done: true as const, value: undefined }));
  if (closeFails) close.mockRejectedValueOnce(new Error('close failed'));
  const agent: IAgent = {
    id: 'assistant',
    name: 'Assistant',
    model: { modelId: 'scripted' },
    getMemory: () => null,
    generateText: async () => ({ text: 'unused' }),
    streamText: async (_input, options) => {
      if (stop === 'opening') {
        entered();
        await released;
        expect(options.abortSignal.aborted).toBe(true);
        return {
          fullStream: {
            [Symbol.asyncIterator]: () => ({ next: pull, return: close }),
          },
          text: Promise.reject(new Error('late text')),
          usage: Promise.resolve({
            promptTokens: 90,
            completionTokens: 10,
            totalTokens: 100,
          }),
          finishReason: Promise.reject(new Error('late finish')),
        };
      }
      return {
        fullStream: (async function* () {
          yield { type: 'text-start', id: 'a' };
          yield { type: 'text-delta', id: 'a', text: 'Section 1 of' };
          entered();
          await released;
          if (stop === 'late chunk')
            yield { type: 'text-delta', id: 'a', text: 'Late answer' };
          if (stop === 'abort error')
            throw new DOMException('The call was aborted.', 'AbortError');
          // A model SDK cut off by its abort signal stops yielding: no finish.
          if (options.abortSignal?.aborted) return;
          yield { type: 'text-end', id: 'a' };
          yield { type: 'finish', finishReason: 'stop' };
        })(),
        text: Promise.resolve('Section 1 of'),
        usage: Promise.resolve({
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
        }),
        finishReason: Promise.resolve('stop'),
      };
    },
  };
  const invoke = vi.spyOn(agent, 'streamText');
  const runtime = createChatRuntimeFixture(home, memory);
  const complete = vi.spyOn(runtime.monitoringEmitter!, 'emitAgentComplete');
  const client = new AbortController();
  const app = new Hono();
  app.post('/chat', (c) =>
    streamPrimaryAgentChat({
      c,
      ctx: runtime,
      slug: 'assistant',
      plugin: '',
      input: 'hello',
      restOptions: {
        conversationId: 'conversation',
        userId: 'owner',
        clientTurnId: `turn-${stop}`,
      },
      injectContext: null,
      ragContext: null,
      agent,
      ...(relayTurnId ? { relayTurnId } : {}),
      configurationLease: captureRuntimeConfigurationLease(runtime)!,
    }),
  );
  const response = await app.request('/chat', {
    method: 'POST',
    signal: client.signal,
  });
  const wire = response.text();
  await streaming;
  if (stop !== 'never') client.abort('client disconnected');
  proceed();
  const body = await wire;
  const sent = frames(body);
  expect(invoke).toHaveBeenCalledOnce();
  if (stop === 'late chunk' || stop === 'abort error') {
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0]?.[0]).toMatchObject({ reason: 'aborted' });
    const stored = await memory.getMessages('owner', 'conversation');
    expect(JSON.stringify(stored)).not.toContain('[CHAT_ERROR]');
  }
  if (stop === 'opening') {
    const markers = body.match(/^: station-relay-invoked .+$/gm) ?? [];
    expect(markers).toEqual(
      relayTurnId ? [`: station-relay-invoked ${relayTurnId}`] : [],
    );
    if (relayTurnId) {
      expect(body.indexOf(': station-relay-invoked')).toBeLessThan(
        body.indexOf('data: '),
      );
    }
    expect(pull).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0]?.[0]).toMatchObject({
      reason: 'aborted',
      usage: undefined,
    });
  }
  return sent;
}

it('a turn the route aborted ends with an aborted finish frame before [DONE]', async () => {
  const sent = await runTurn('streaming');
  expect(sent.at(-1)).toBe('[DONE]');
  expect(sent.at(-2)).toEqual({ type: 'finish', finishReason: 'aborted' });
});

it.each(['late chunk', 'abort error'] as const)(
  'Stop during output ends once with no failure marker despite a %s',
  async (stage) => {
    const sent = await runTurn(stage);
    expect(sent.filter((frame) => frame.type === 'text-delta')).toEqual([
      expect.objectContaining({ text: 'Section 1 of' }),
    ]);
    expect(
      sent.filter((frame) => ['error', 'finish'].includes(frame.type)),
    ).toEqual([{ type: 'finish', finishReason: 'aborted' }]);
    expect(sent.at(-1)).toBe('[DONE]');
  },
);

it('a turn that ran to its end carries only its own finish', async () => {
  const sent = await runTurn('never');
  expect(sent.at(-1)).toBe('[DONE]');
  const finishes = sent.filter(
    (frame) => typeof frame === 'object' && frame.type === 'finish',
  );
  expect(finishes).toEqual([expect.objectContaining({ finishReason: 'stop' })]);
});

it.each([
  [false, undefined],
  [true, undefined],
  [false, 'late-turn'],
  [true, 'late-turn'],
] as const)(
  'a stream opening after Stop is closed without consuming or billing it (close fails %s, relay %s)',
  async (closeFails, relayTurnId) => {
    expect(await runTurn('opening', closeFails, relayTurnId)).toEqual([
      { type: 'finish', finishReason: 'aborted' },
      '[DONE]',
    ]);
  },
);
