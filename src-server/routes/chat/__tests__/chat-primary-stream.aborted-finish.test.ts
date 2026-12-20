import { Hono } from 'hono';
import { beforeEach, expect, it } from 'vitest';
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

async function runTurn(abortMidStream: boolean) {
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
  const agent: IAgent = {
    id: 'assistant',
    name: 'Assistant',
    model: { modelId: 'scripted' },
    getMemory: () => null,
    generateText: async () => ({ text: 'unused' }),
    streamText: async (_input, options) => ({
      fullStream: (async function* () {
        yield { type: 'text-start', id: 'a' };
        yield { type: 'text-delta', id: 'a', text: 'Section 1 of' };
        entered();
        await released;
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
    }),
  };
  const runtime = createChatRuntimeFixture(home, memory);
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
        clientTurnId: abortMidStream ? 'turn-aborted' : 'turn-complete',
      },
      injectContext: null,
      ragContext: null,
      agent,
      configurationLease: captureRuntimeConfigurationLease(runtime)!,
    }),
  );
  const response = await app.request('/chat', {
    method: 'POST',
    signal: client.signal,
  });
  const wire = response.text();
  await streaming;
  if (abortMidStream) client.abort('client disconnected');
  proceed();
  return frames(await wire);
}

it('a turn the route aborted ends with an aborted finish frame before [DONE]', async () => {
  const sent = await runTurn(true);
  expect(sent.at(-1)).toBe('[DONE]');
  expect(sent.at(-2)).toEqual({ type: 'finish', finishReason: 'aborted' });
});

it('a turn that ran to its end carries only its own finish', async () => {
  const sent = await runTurn(false);
  expect(sent.at(-1)).toBe('[DONE]');
  const finishes = sent.filter(
    (frame) => typeof frame === 'object' && frame.type === 'finish',
  );
  expect(finishes).toEqual([expect.objectContaining({ finishReason: 'stop' })]);
});
