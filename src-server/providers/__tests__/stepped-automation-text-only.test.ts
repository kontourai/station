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
  type SteppedModelProvider,
} from '../stepped-automation.js';

type Chunk = { type: string; content?: string; finishReason?: string };

/** A model provider that records what each of its calls was handed. */
function recordingModel(chunks: () => AsyncIterable<Chunk>) {
  const calls: Record<string, unknown>[] = [];
  const llm = {
    listModelCatalog: vi.fn(async () => ({
      source: 'live',
      models: [{ id: 'model-a', name: 'Model A' }],
    })),
    healthCheck: vi.fn(async () => true),
    createStream: vi.fn((options: Record<string, unknown>) => {
      calls.push(options);
      return chunks();
    }),
  };
  return { calls, llm };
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

/**
 * An adapter whose own default client must never be asked, and the saved
 * provider one Session's stepped run is bound to.
 */
function boundAdapter(
  create: (typeof adapters)[number][1],
  chunks: () => AsyncIterable<Chunk> = answer,
) {
  const own = recordingModel(() => {
    throw new Error('The adapter’s own default client was asked.');
  });
  own.llm.listModelCatalog.mockRejectedValue(
    new Error('The adapter’s own default server was asked for its models.'),
  );
  own.llm.healthCheck.mockRejectedValue(
    new Error('The adapter’s own default server was asked for its health.'),
  );
  const saved = recordingModel(chunks);
  const adapter = create(own.llm);
  const bound: { current: SteppedModelProvider | undefined | Error } = {
    current: {
      llm: saved.llm as never,
      modelId: 'model-from-the-run',
      systemPrompt: 'You are the Agent.',
    },
  };
  adapter.configureSteppedModelProvider(async (threadId) => {
    if (threadId !== 'thread-stepped') return undefined;
    if (bound.current instanceof Error) throw bound.current;
    return bound.current;
  });
  return { adapter, own, saved, bound };
}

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
    'the %s adapter declares the ground and the saved provider types it answers from',
    (provider, create) => {
      const adapter = create(recordingModel(answer).llm);
      expect(adapter.metadata.steppedAutomation).toEqual({
        ground: 'text-only',
        modelProviderTypes: [provider],
      });
    },
  );

  test.each(adapters)(
    'a stepped run’s %s Session answers from its saved provider with a model, the messages and a signal: no tool list, and nothing of the Agent but its instructions',
    async (provider, create) => {
      const { adapter, own, saved } = boundAdapter(create);
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      // Ready without asking the adapter's own default server.
      await expect(
        adapter.getPrerequisites({ threadId: 'thread-stepped' }),
      ).resolves.toEqual([
        expect.objectContaining({ status: 'installed', category: 'required' }),
      ]);
      const session = await adapter.startSession({
        provider,
        threadId: 'thread-stepped',
        // The model the Agent's own engine would be asked for: the run's
        // binding decides, so this one is not looked up anywhere.
        modelId: 'a-model-the-default-server-does-not-have',
        // What a start may carry for an engine that can act: none of it is
        // read by this adapter.
        modelOptions: { systemPrompt: 'A prompt from the start input.' },
        agent: {
          slug: 'writer',
          toolServers: [{ id: 'station-control' }],
          skills: [{ name: 'deploy' }],
        } as never,
        metadata: { agentSlug: 'writer' },
      });
      expect(session.model).toBe('model-from-the-run');
      await runSteppedTurn('text-only', () =>
        adapter.sendTurn({
          threadId: 'thread-stepped',
          input: 'Summarise.',
          // A per-turn model is not looked up for a bound Session either.
          modelId: 'another-model',
        }),
      );
      await until(iterator, 'turn.completed');
      expect(saved.calls).toHaveLength(1);
      expect(Object.keys(saved.calls[0]!).sort()).toEqual([
        'messages',
        'model',
        'signal',
      ]);
      expect(saved.calls[0]).toMatchObject({
        model: 'model-from-the-run',
        messages: [
          { role: 'system', content: 'You are the Agent.' },
          { role: 'user', content: 'Summarise.' },
        ],
      });
      // The adapter's own default client and server were asked nothing.
      expect(own.calls).toEqual([]);
      expect(own.llm.listModelCatalog).not.toHaveBeenCalled();
      expect(own.llm.healthCheck).not.toHaveBeenCalled();
    },
  );

  test.each(adapters)(
    'a stepped turn on a %s Session bound to no saved provider is refused before any request',
    async (provider, create) => {
      const own = recordingModel(answer);
      const adapter = create(own.llm);
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      // No resolver at all, then one that knows no such Session.
      for (const configure of [false, true]) {
        if (configure)
          adapter.configureSteppedModelProvider(async () => undefined);
        const threadId = `thread-unbound-${configure}`;
        await adapter.startSession({ provider, threadId, modelId: 'model-a' });
        await runSteppedTurn('text-only', () =>
          adapter.sendTurn({ threadId, input: 'Go on.' }),
        ).catch(() => undefined);
        const failure = (await until(iterator, 'runtime.error')).at(-1);
        expect(failure).toMatchObject({
          code: STEP_ENGINE_UNSUPPORTED_CODE,
          message: expect.stringContaining(
            'not bound to a saved model provider',
          ),
        });
      }
      expect(own.calls).toEqual([]);
    },
  );

  test.each(adapters)(
    'a %s Session whose saved provider is no longer the one its run started on fails the turn; the default client is not a fallback',
    async (provider, create) => {
      const { adapter, own, saved, bound } = boundAdapter(create);
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider,
        threadId: 'thread-stepped',
        modelId: 'model-a',
      });
      bound.current = new SteppedEngineRefusedError(
        'the model provider it started on was changed, turned off or removed',
      );
      await runSteppedTurn('text-only', () =>
        adapter.sendTurn({ threadId: 'thread-stepped', input: 'Go on.' }),
      ).catch(() => undefined);
      const failure = (await until(iterator, 'runtime.error')).at(-1);
      expect(failure).toMatchObject({
        code: STEP_ENGINE_UNSUPPORTED_CODE,
        message: expect.stringContaining('changed, turned off or removed'),
      });
      expect(saved.calls).toEqual([]);
      expect(own.calls).toEqual([]);
    },
  );

  test.each(adapters)(
    'a %s Session that is no stepped run’s is served by the adapter’s own client, exactly as before',
    async (provider, create) => {
      const own = recordingModel(answer);
      const adapter = create(own.llm);
      const asked: string[] = [];
      adapter.configureSteppedModelProvider(async (threadId) => {
        asked.push(threadId);
        return undefined;
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider,
        threadId: 'thread-ordinary',
        modelId: 'model-a',
        modelOptions: { systemPrompt: 'A prompt from the start input.' },
      });
      await adapter.sendTurn({ threadId: 'thread-ordinary', input: 'Hello.' });
      await until(iterator, 'turn.completed');
      expect(own.calls).toHaveLength(1);
      expect(own.calls[0]).toMatchObject({
        model: 'model-a',
        messages: [
          { role: 'system', content: 'A prompt from the start input.' },
          { role: 'user', content: 'Hello.' },
        ],
      });
      expect(new Set(asked)).toEqual(new Set(['thread-ordinary']));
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
      const { adapter } = boundAdapter(create, () => {
        throw new SteppedEngineRefusedError(
          'a tool list reached the model call of an engine that may only answer in text',
        );
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        provider,
        threadId: 'thread-stepped',
        modelId: 'model-a',
      });
      await runSteppedTurn('text-only', () =>
        adapter.sendTurn({ threadId: 'thread-stepped', input: 'Go on.' }),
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
    const own = recordingModel(answer);
    const saved = recordingModel(answer);
    const adapter = new BedrockAdapter(
      { sendTurn: callback },
      {
        llm: own.llm as never,
        modelCatalog: { resolveModelId: async (id: string) => id },
      },
    );
    adapter.configureSteppedModelProvider(async (threadId) =>
      threadId === 'thread-stepped'
        ? { llm: saved.llm as never, modelId: 'model-a' }
        : undefined,
    );
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    // Not a stepped run's turn: as before.
    await adapter.startSession({
      provider: 'bedrock',
      threadId: 'thread-callback',
      modelId: 'model-a',
    });
    await adapter.sendTurn({ threadId: 'thread-callback', input: 'first' });
    await until(iterator, 'turn.completed');
    expect(callback).toHaveBeenCalledTimes(1);
    // A stepped run's turn: refused before the callback is called.
    await adapter.startSession({
      provider: 'bedrock',
      threadId: 'thread-stepped',
      modelId: 'model-a',
    });
    await runSteppedTurn('text-only', () =>
      adapter.sendTurn({ threadId: 'thread-stepped', input: 'second' }),
    ).catch(() => undefined);
    expect(callback).toHaveBeenCalledTimes(1);
    const failure = (await until(iterator, 'runtime.error')).at(-1);
    expect(failure.code).toBe(STEP_ENGINE_UNSUPPORTED_CODE);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(saved.calls).toHaveLength(0);
    expect(own.calls).toHaveLength(0);
  });
});
