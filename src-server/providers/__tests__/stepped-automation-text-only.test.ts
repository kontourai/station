/**
 * #5869: the `text-only` ground for rules in steps, at the adapters that
 * declare it and at their model call. Which adapters declare a ground is
 * read from the adapters themselves; nothing here names an engine to the
 * code under test.
 */
import { resolveCredentialProfileApplicationCapability } from '@kontourai/station-contracts/connection-recovery';
import { describe, expect, test, vi } from 'vitest';
import type { ProviderAdapterShape } from '../adapter-shape.js';
import { BedrockAdapter } from '../adapters/bedrock-adapter.js';
import { OllamaAdapter } from '../adapters/ollama-adapter.js';
import {
  offersTools,
  runSteppedTurn,
  STEP_ENGINE_UNSUPPORTED_CODE,
  STEPPED_AUTOMATION_GROUND_LABELS,
  STEPPED_AUTOMATION_GROUNDS,
  SteppedEngineRefusedError,
} from '../stepped-automation.js';

type Chunk = { type: string; content?: string; finishReason?: string };

/** A model provider that records what each model call was handed. */
function recordingModel(chunks: () => AsyncIterable<Chunk>) {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    llm: {
      listModelCatalog: vi.fn(async () => ({
        source: 'live',
        models: [{ id: 'model-a', name: 'Model A' }],
      })),
      createStream: vi.fn((options: Record<string, unknown>) => {
        calls.push(options);
        return chunks();
      }),
    },
  };
}

async function* answer(): AsyncIterable<Chunk> {
  yield { type: 'text-delta', content: 'Here is the summary.' };
  yield { type: 'finish', finishReason: 'stop' };
}

/** Collects events until `method` arrives. */
async function until(
  iterator: AsyncIterator<{ method?: string }>,
  method: string,
) {
  const seen: any[] = [];
  for (let index = 0; index < 24; index += 1) {
    const next = await iterator.next();
    seen.push(next.value);
    if (next.value?.method === method) return seen;
  }
  throw new Error(
    `No ${method}; saw ${seen.map((event) => event?.method).join(', ')}`,
  );
}

const adapters = [
  [
    'ollama',
    (llm: unknown) => new OllamaAdapter('http://ollama.test', { llm } as never),
  ],
  [
    'bedrock',
    (llm: unknown) =>
      new BedrockAdapter(
        {},
        {
          llm: llm as never,
          modelCatalog: { resolveModelId: async (id: string) => id },
        },
      ),
  ],
] as const;

describe('the text-only ground', () => {
  test('every ground has its wording for a person', () => {
    for (const ground of STEPPED_AUTOMATION_GROUNDS)
      expect(STEPPED_AUTOMATION_GROUND_LABELS[ground]).toMatch(/\S/);
  });

  test('a tool list is an array or a record with at least one tool', () => {
    expect(offersTools(undefined)).toBe(false);
    expect(offersTools([])).toBe(false);
    expect(offersTools({})).toBe(false);
    expect(offersTools([{ name: 'shell' }])).toBe(true);
    expect(offersTools({ shell: {} })).toBe(true);
  });

  test.each(adapters)(
    'the %s adapter declares it, and hands its model call a model, the messages and a signal: no tool list',
    async (provider, create) => {
      const model = recordingModel(answer);
      const adapter = create(model.llm);
      expect(adapter.metadata.steppedAutomation).toEqual({
        ground: 'text-only',
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider,
        threadId: 'thread-text-only',
        modelId: 'model-a',
        // What a start may carry for an engine that can act: none of it is
        // read by this adapter.
        agent: {
          slug: 'writer',
          toolServers: [{ id: 'station-control' }],
          skills: [{ name: 'deploy' }],
        } as never,
        metadata: { agentSlug: 'writer' },
      });
      await runSteppedTurn('text-only', () =>
        adapter.sendTurn({ threadId: 'thread-text-only', input: 'Summarise.' }),
      );
      await until(iterator, 'turn.completed');
      expect(model.calls).toHaveLength(1);
      expect(Object.keys(model.calls[0]!).sort()).toEqual([
        'messages',
        'model',
        'signal',
      ]);
    },
  );

  test.each(adapters)(
    'the %s adapter declares no credential recovery, the one path that sends a turn to an adapter outside the service',
    (_provider, create) => {
      // `CredentialProfileRecovery.restartRecoverySession` calls
      // `adapter.sendTurn` itself, with no stepped-turn ground around it. It
      // runs only for an adapter that declares `restart_resume` recovery.
      const metadata: ProviderAdapterShape['metadata'] = create(
        recordingModel(answer).llm,
      ).metadata;
      expect(
        resolveCredentialProfileApplicationCapability(metadata.recovery),
      ).toBe('unsupported');
    },
  );

  test.each(adapters)(
    'a model call the guard refuses fails the %s turn with the reason a stepped run fails for',
    async (provider, create) => {
      // The guard's own error, thrown where the real model call throws it.
      const model = recordingModel(() => {
        throw new SteppedEngineRefusedError(
          'a tool list reached the model call of an engine that may only answer in text',
        );
      });
      const adapter = create(model.llm);
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider,
        threadId: 'thread-refused',
        modelId: 'model-a',
      });
      await runSteppedTurn('text-only', () =>
        adapter.sendTurn({ threadId: 'thread-refused', input: 'Go on.' }),
      ).catch(() => undefined);
      const failure = (await until(iterator, 'runtime.error')).at(-1);
      expect(failure).toMatchObject({
        method: 'runtime.error',
        code: STEP_ENGINE_UNSUPPORTED_CODE,
        message: expect.stringContaining('Nothing was sent.'),
      });
    },
  );

  test('an ordinary failure of a text-only turn carries no stepped reason', async () => {
    const model = recordingModel(() => {
      throw new Error('connection refused');
    });
    const adapter = adapters[0][1](model.llm);
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'ollama',
      threadId: 'thread-ordinary-failure',
      modelId: 'model-a',
    });
    await adapter
      .sendTurn({ threadId: 'thread-ordinary-failure', input: 'x' })
      .catch(() => undefined);
    const failure = (await until(iterator, 'runtime.error')).at(-1);
    expect(failure.code).toBeUndefined();
  });

  test('a stepped turn is never answered by a Bedrock callback in place of the model; any other turn still is', async () => {
    const callback = vi.fn(async () => ({ outputText: 'from the callback' }));
    const model = recordingModel(answer);
    const adapter = new BedrockAdapter(
      { sendTurn: callback },
      {
        llm: model.llm as never,
        modelCatalog: { resolveModelId: async (id: string) => id },
      },
    );
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      provider: 'bedrock',
      threadId: 'thread-callback',
      modelId: 'model-a',
    });
    // Not a stepped run's turn: as before.
    await adapter.sendTurn({ threadId: 'thread-callback', input: 'first' });
    await until(iterator, 'turn.completed');
    expect(callback).toHaveBeenCalledTimes(1);
    // A stepped run's turn: refused before the callback is called.
    await runSteppedTurn('text-only', () =>
      adapter.sendTurn({ threadId: 'thread-callback', input: 'second' }),
    ).catch(() => undefined);
    expect(callback).toHaveBeenCalledTimes(1);
    const failure = (await until(iterator, 'runtime.error')).at(-1);
    expect(failure.code).toBe(STEP_ENGINE_UNSUPPORTED_CODE);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(model.calls).toHaveLength(0);
  });
});
