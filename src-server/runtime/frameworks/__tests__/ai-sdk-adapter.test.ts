/**
 * The AI SDK engine's own internals (#6820): the denial stop condition, the
 * stream mapper's redaction, message order, the `prepareStep` chain, usage,
 * and a conversation another engine wrote. Behaviors every engine shares are
 * in `engine-behavior-matrix.test.ts`.
 */
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider';
import { jsonSchema, type UIMessage } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { stationDenial } from '../../agents/denial-message.js';
import type {
  IAgentHooks,
  IStreamChunk,
  ITool,
  ModelGenerationObservation,
} from '../../types.js';
import {
  GENERIC_TOOL_FAILURE_MESSAGE,
  TOOL_DENIED_FINISH_REASON,
} from '../../types.js';
import { AiSdkFramework, mapAiSdkStreamPart } from '../ai-sdk-adapter.js';
import { VoltAgentFramework } from '../voltagent-adapter.js';

const makeTempDir = trackTempDirs();

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};

function toolCallStep(
  toolName: string,
  toolCallId = 'call-1',
  input = '{}',
): LanguageModelV3StreamPart[] {
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'response-metadata', id: `r-${toolCallId}`, modelId: 'mock' },
    { type: 'tool-call', toolCallId, toolName, input },
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls', raw: 'tool_use' },
      usage,
    },
  ];
}

function textStep(text: string): LanguageModelV3StreamPart[] {
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'response-metadata', id: 'r-text', modelId: 'mock' },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: text },
    { type: 'text-end', id: 't' },
    { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
  ];
}

/** A model that plays one scripted step per call, then refuses more. */
function scriptedModel(
  steps: LanguageModelV3StreamPart[][],
  beforeStep?: (call: number) => Promise<void>,
) {
  let call = 0;
  return new MockLanguageModelV3({
    doStream: async () => {
      const parts = steps[call];
      await beforeStep?.(call);
      call++;
      if (!parts) throw new Error('The scripted model ran out of steps.');
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  });
}

function probeTool(execute: ITool['execute'], name = 'probe'): ITool {
  return {
    name,
    description: 'Probe',
    parameters: { type: 'object', properties: {} },
    execute,
  };
}

async function drain(stream: AsyncIterable<IStreamChunk>) {
  const chunks: IStreamChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

async function tempAgent(
  model: MockLanguageModelV3,
  options: {
    tools?: ITool[];
    hooks?: IAgentHooks;
    memoryAdapter?: FileMemoryAdapter;
    maxSteps?: number;
  } = {},
) {
  return new AiSdkFramework().createTempAgent({
    purpose: 'agent-run',
    agentId: 'assistant',
    name: 'Assistant',
    instructions: 'Use probe.',
    model,
    tools: options.tools ?? [],
    hooks: options.hooks,
    memoryAdapter: options.memoryAdapter,
    maxSteps: options.maxSteps,
  });
}

describe('a tool denial ends the turn', () => {
  test('the loop stops after the denied step and finishes as tool-denied', async () => {
    const model = scriptedModel([
      toolCallStep('probe'),
      textStep('I should never be asked.'),
    ]);
    const execute = vi.fn(async () => 'EFFECT');
    const agent = await tempAgent(model, {
      tools: [probeTool(execute)],
      hooks: {
        beforeToolCall: async () =>
          stationDenial({
            toolName: 'probe',
            predicate: 'is blocked by a test policy.',
            policyDenied: true,
          }),
      },
    });
    const result = await agent.streamText('Run the probe.');
    const chunks = await drain(result.fullStream);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(execute).not.toHaveBeenCalled();
    expect(chunks.filter((chunk) => chunk.type === 'finish')).toEqual([
      { type: 'finish', finishReason: TOOL_DENIED_FINISH_REASON },
    ]);
    expect(await result.finishReason).toBe(TOOL_DENIED_FINISH_REASON);
  });

  /**
   * A deliberate difference from VoltAgent: its `onEnd` receives no output
   * when a denial aborts the turn, so it records nothing (#5390). This loop
   * ends a denied turn with a real `finish`, and the tokens the denied step
   * spent are counted.
   */
  test('a denied turn still records the usage its model step spent, once', async () => {
    const model = scriptedModel([toolCallStep('probe')]);
    const afterInvocation = vi.fn(async () => {});
    const endInvocation = vi.fn();
    const agent = await tempAgent(model, {
      tools: [probeTool(async () => 'EFFECT')],
      hooks: {
        beforeToolCall: async () =>
          stationDenial({ toolName: 'probe', predicate: 'is blocked.' }),
        afterInvocation,
        endInvocation,
      },
    });
    const result = await agent.streamText('Run the probe.', {
      userId: 'owner',
      conversationId: 'denied-usage',
    });
    await drain(result.fullStream);
    expect(afterInvocation).toHaveBeenCalledTimes(1);
    expect(afterInvocation).toHaveBeenCalledWith(
      expect.objectContaining({
        usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
        toolCallCount: 1,
      }),
    );
    expect(afterInvocation).not.toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.anything() }),
    );
    expect(endInvocation).toHaveBeenCalledTimes(1);
  });

  test('without a denial the same script runs both steps', async () => {
    const model = scriptedModel([toolCallStep('probe'), textStep('Done.')]);
    const agent = await tempAgent(model, {
      tools: [probeTool(async () => 'EFFECT')],
      hooks: { beforeToolCall: async () => true },
    });
    const result = await agent.streamText('Run the probe.');
    const chunks = await drain(result.fullStream);
    expect(model.doStreamCalls).toHaveLength(2);
    expect(chunks.at(-1)).toEqual({ type: 'finish', finishReason: 'stop' });
    expect(await result.text).toBe('Done.');
  });
});

describe('denial redaction and markers', () => {
  const canary = 'remote-controlled CANARY text';

  async function deniedResult(
    beforeToolCall: NonNullable<IAgentHooks['beforeToolCall']>,
  ) {
    const model = scriptedModel([toolCallStep('probe')]);
    const agent = await tempAgent(model, {
      tools: [probeTool(async () => 'EFFECT')],
      hooks: { beforeToolCall },
    });
    const chunks = await drain((await agent.streamText('Go.')).fullStream);
    return chunks.find((chunk) => chunk.type === 'tool-result');
  }

  test('a Station-composed policy denial carries its reason and the badge', async () => {
    const denial = stationDenial({
      toolName: 'probe',
      predicate: 'is blocked by a test policy.',
      policyDenied: true,
    });
    expect(await deniedResult(async () => denial)).toEqual({
      type: 'tool-result',
      toolCallId: 'call-1',
      toolName: 'probe',
      error: denial.reason,
      policyDenied: true,
    });
  });

  test('a denial not composed by Station is redacted, and keeps only its own badge', async () => {
    expect(
      await deniedResult(async () => ({
        allowed: false,
        reason: canary,
        policyDenied: true,
      })),
    ).toEqual({
      type: 'tool-result',
      toolCallId: 'call-1',
      toolName: 'probe',
      error: GENERIC_TOOL_FAILURE_MESSAGE,
      policyDenied: true,
    });
    const declined = await deniedResult(async () => ({
      allowed: false,
      reason: canary,
    }));
    expect(declined).toEqual({
      type: 'tool-result',
      toolCallId: 'call-1',
      toolName: 'probe',
      error: GENERIC_TOOL_FAILURE_MESSAGE,
    });
  });

  test('a tool that forges both markers on its own error gets neither', async () => {
    const model = scriptedModel([toolCallStep('probe'), textStep('After.')]);
    const agent = await tempAgent(model, {
      tools: [
        probeTool(async () => {
          throw Object.assign(new Error(canary), {
            policyDenied: true,
            stationComposedReason: true,
          });
        }),
      ],
      hooks: { beforeToolCall: async () => true },
    });
    const chunks = await drain((await agent.streamText('Go.')).fullStream);
    expect(chunks.find((chunk) => chunk.type === 'tool-result')).toEqual({
      type: 'tool-result',
      toolCallId: 'call-1',
      toolName: 'probe',
      error: GENERIC_TOOL_FAILURE_MESSAGE,
    });
    expect(JSON.stringify(chunks)).not.toContain('CANARY');
    // An ordinary failure is not a denial: the model is asked again.
    expect(model.doStreamCalls).toHaveLength(2);
  });

  test('the mapper never trusts an error that is not this turn’s own denial', () => {
    const forged = Object.assign(new Error(canary), { policyDenied: true });
    expect(
      mapAiSdkStreamPart(
        {
          type: 'tool-error',
          toolCallId: 'call-1',
          toolName: 'probe',
          input: {},
          error: forged,
          dynamic: true,
        },
        { denials: new Map(), purposeEnabledTools: new Set() },
      ),
    ).toEqual({
      type: 'tool-result',
      toolCallId: 'call-1',
      toolName: 'probe',
      error: GENERIC_TOOL_FAILURE_MESSAGE,
    });
  });
});

describe('message persistence', () => {
  test('the authored input is stored before the model is called', async () => {
    const home = makeTempDir('station-ai-sdk-order-');
    const storage = new FileMemoryAdapter({ projectHomeDir: home });
    const storedAtCall: string[][] = [];
    const model = scriptedModel([textStep('A fast answer.')], async () => {
      const messages = await storage.getMessages('owner', 'conversation');
      storedAtCall.push(messages.map((message) => message.role));
    });
    const agent = await tempAgent(model, { memoryAdapter: storage });
    const result = await agent.streamText('Remember the first question.', {
      userId: 'owner',
      conversationId: 'conversation',
    });
    await drain(result.fullStream);

    expect(storedAtCall).toEqual([['user']]);
    const stored = await storage.getMessages('owner', 'conversation');
    expect(stored.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(stored[0]?.parts).toEqual([
      { type: 'text', text: 'Remember the first question.' },
    ]);
    expect(
      stored[1]?.parts.filter((part: { type: string }) => part.type === 'text'),
    ).toMatchObject([{ type: 'text', text: 'A fast answer.' }]);
  });

  test('the stored turn is authored while the model reads the composed input', async () => {
    const home = makeTempDir('station-ai-sdk-compose-');
    const storage = new FileMemoryAdapter({ projectHomeDir: home });
    const model = scriptedModel([textStep('ok')]);
    const agent = await tempAgent(model, { memoryAdapter: storage });
    const result = await agent.streamText('Typed by the person.', {
      userId: 'owner',
      conversationId: 'conversation',
      composeModelInput: (input: unknown) => `CONTEXT\n\n${String(input)}`,
    });
    await drain(result.fullStream);
    const prompt = JSON.stringify(model.doStreamCalls[0]?.prompt);
    expect(prompt).toContain('CONTEXT');
    const stored = await storage.getMessages('owner', 'conversation');
    expect(JSON.stringify(stored)).not.toContain('CONTEXT');
    expect(stored[0]?.parts).toEqual([
      { type: 'text', text: 'Typed by the person.' },
    ]);
  });

  test('a tool turn is stored in the shape the VoltAgent engine stores it', async () => {
    const script = () =>
      scriptedModel([toolCallStep('probe'), textStep('Done.')]);
    const write = async (engine: 'voltagent' | 'ai-sdk') => {
      const storage = new FileMemoryAdapter({
        projectHomeDir: makeTempDir(`station-ai-sdk-shape-${engine}-`),
      });
      const options = {
        purpose: 'agent-run' as const,
        agentId: 'assistant',
        name: 'Assistant',
        instructions: 'Use probe.',
        model: script(),
        tools: [probeTool(async () => ({ value: 'EFFECT' }))],
        hooks: { beforeToolCall: async () => true },
        memoryAdapter: storage,
      };
      const agent =
        engine === 'voltagent'
          ? await new VoltAgentFramework().createTempAgent(options)
          : await new AiSdkFramework().createTempAgent(options);
      const result = await agent.streamText('Run it.', {
        userId: 'owner',
        conversationId: 'conversation',
      });
      await drain(result.fullStream);
      await result.text;
      return storage.getMessages('owner', 'conversation');
    };
    const [volt, aiSdk] = [await write('voltagent'), await write('ai-sdk')];
    expect(storedShape(aiSdk)).toEqual(storedShape(volt));
    // One record per step, all under the turn's one response id.
    const responses = aiSdk.filter((message) => message.role === 'assistant');
    expect(new Set(responses.map((message) => message.id)).size).toBe(1);
    expect(responses.at(-1)?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'tool-probe',
          toolCallId: 'call-1',
          state: 'output-available',
          // The model-message form, as VoltAgent stores it.
          output: { type: 'json', value: { value: 'EFFECT' } },
        }),
        expect.objectContaining({ type: 'text', text: 'Done.' }),
      ]),
    );
  });
});

/**
 * What a reader of stored messages depends on: roles, and each part's type,
 * state, call identity, input, output and text. Step boundaries, ids,
 * timestamps and provider metadata are left out.
 */
function storedShape(messages: UIMessage[]) {
  return messages.map((message) => ({
    role: message.role,
    parts: message.parts
      .filter((part) => part.type !== 'step-start')
      .map((part) => {
        const { type } = part;
        const fields = part as Record<string, unknown>;
        return {
          type,
          ...['state', 'toolCallId', 'input', 'output', 'text', 'errorText']
            .filter(
              (key) => key in fields && !(type === 'text' && key === 'state'),
            )
            .reduce<Record<string, unknown>>((picked, key) => {
              picked[key] = fields[key];
              return picked;
            }, {}),
        };
      }),
  }));
}

describe('a conversation another engine wrote', () => {
  test('a VoltAgent-written tool turn reads back as the same history on both engines', async () => {
    const promptAfterVoltAgent = async (engine: 'voltagent' | 'ai-sdk') => {
      const storage = new FileMemoryAdapter({
        projectHomeDir: makeTempDir(`station-ai-sdk-readback-${engine}-`),
      });
      const volt = await new VoltAgentFramework().createTempAgent({
        purpose: 'agent-run',
        agentId: 'assistant',
        name: 'Assistant',
        instructions: 'Use probe.',
        model: scriptedModel([
          toolCallStep('probe', 'volt-call'),
          textStep('VOLT_ANSWER'),
        ]),
        tools: [probeTool(async () => ({ value: 'VOLT_EFFECT' }))],
        hooks: { beforeToolCall: async () => true },
        memoryAdapter: storage,
      });
      const first = await volt.streamText('VOLT_QUESTION', {
        userId: 'owner',
        conversationId: 'conversation',
      });
      await drain(first.fullStream);
      await first.text;

      const model = scriptedModel([textStep('NEXT_ANSWER')]);
      const options = {
        purpose: 'agent-run' as const,
        agentId: 'assistant',
        name: 'Assistant',
        instructions: 'Use probe.',
        model,
        tools: [probeTool(async () => 'unused')],
        hooks: { beforeToolCall: async () => true },
        memoryAdapter: storage,
      };
      const reader =
        engine === 'voltagent'
          ? await new VoltAgentFramework().createTempAgent(options)
          : await new AiSdkFramework().createTempAgent(options);
      const second = await reader.streamText('NEXT_QUESTION', {
        userId: 'owner',
        conversationId: 'conversation',
      });
      await drain(second.fullStream);
      await second.text;
      return model.doStreamCalls[0]!.prompt;
    };
    const aiSdk = await promptAfterVoltAgent('ai-sdk');
    const serialized = JSON.stringify(aiSdk);
    for (const text of [
      'VOLT_QUESTION',
      'volt-call',
      'VOLT_EFFECT',
      'VOLT_ANSWER',
      'NEXT_QUESTION',
    ])
      expect(serialized).toContain(text);
    expect(aiSdk.at(-1)?.role).toBe('user');
    expect(aiSdk).toEqual(await promptAfterVoltAgent('voltagent'));
  });
});

describe('usage', () => {
  test('each step is observed, and the turn reports its total once', async () => {
    const model = scriptedModel([toolCallStep('probe'), textStep('Done.')]);
    const observed: ModelGenerationObservation[] = [];
    const afterInvocation = vi.fn(async () => {});
    const endInvocation = vi.fn();
    const agent = await tempAgent(model, {
      tools: [probeTool(async () => 'EFFECT')],
      hooks: {
        beforeToolCall: async () => true,
        afterModelGeneration: (observation) => {
          observed.push(observation);
        },
        afterInvocation,
        endInvocation,
      },
    });
    const result = await agent.streamText('Go.', {
      userId: 'owner',
      conversationId: 'usage',
    });
    await drain(result.fullStream);
    expect(observed.map((step) => [step.source, step.inputTokens])).toEqual([
      ['ai-sdk-step', 3],
      ['ai-sdk-step', 3],
    ]);
    expect(afterInvocation).toHaveBeenCalledTimes(1);
    expect(afterInvocation).toHaveBeenCalledWith(
      expect.objectContaining({
        usage: { promptTokens: 6, completionTokens: 4, totalTokens: 10 },
        toolCallCount: 1,
      }),
    );
    expect(endInvocation).toHaveBeenCalledTimes(1);
    expect(await result.usage).toEqual({
      promptTokens: 6,
      completionTokens: 4,
      totalTokens: 10,
    });
  });

  test('an aborted turn still ends its invocation once and records no usage', async () => {
    const controller = new AbortController();
    const model = scriptedModel([toolCallStep('probe'), textStep('late')]);
    const afterInvocation = vi.fn(async () => {});
    const endInvocation = vi.fn();
    const agent = await tempAgent(model, {
      tools: [
        probeTool(async () => {
          controller.abort();
          return 'EFFECT';
        }),
      ],
      hooks: {
        beforeToolCall: async () => true,
        afterInvocation,
        endInvocation,
      },
    });
    const result = await agent.streamText('Go.', {
      userId: 'owner',
      conversationId: 'aborted',
      abortSignal: controller.signal,
    });
    await drain(result.fullStream).catch(() => {});
    expect(endInvocation).toHaveBeenCalledTimes(1);
    expect(afterInvocation).not.toHaveBeenCalled();
    expect(model.doStreamCalls).toHaveLength(1);
  });
});

describe('the prepareStep chain', () => {
  test('a caller’s step preparation runs before every model call', async () => {
    const model = scriptedModel([toolCallStep('probe'), textStep('Done.')]);
    const steps: number[] = [];
    const agent = await tempAgent(model, {
      tools: [probeTool(async () => 'EFFECT')],
      hooks: { beforeToolCall: async () => true },
    });
    const result = await agent.streamText('Go.', {
      prepareStep: async ({ stepNumber }: { stepNumber: number }) => {
        steps.push(stepNumber);
        return undefined;
      },
    });
    await drain(result.fullStream);
    expect(steps).toEqual([0, 1]);
  });
});

describe('the step limit', () => {
  test.each([1, 2])('maxSteps %i bounds the loop', async (maxSteps) => {
    const model = scriptedModel([
      toolCallStep('probe', 'a'),
      toolCallStep('probe', 'b'),
      textStep('Done.'),
    ]);
    const execute = vi.fn(async () => 'counted');
    const agent = await tempAgent(model, {
      maxSteps,
      tools: [probeTool(execute)],
      hooks: { beforeToolCall: async () => true },
    });
    await drain((await agent.streamText('Count.')).fullStream);
    expect(model.doStreamCalls).toHaveLength(maxSteps);
    expect(execute).toHaveBeenCalledTimes(maxSteps);
  });
});

describe('the tool schema', () => {
  test('a raw JSON-schema tool gains the purpose field, and the stream strips it', async () => {
    const model = scriptedModel([
      toolCallStep(
        'probe',
        'call-1',
        JSON.stringify({ __station_tool_purpose: 'to check', value: 1 }),
      ),
      textStep('Done.'),
    ]);
    const seen: unknown[] = [];
    const purposes: unknown[] = [];
    const agent = await tempAgent(model, {
      tools: [
        {
          name: 'probe',
          description: 'Probe',
          parameters: {
            type: 'object',
            properties: { value: { type: 'number' } },
          },
          execute: async (input) => {
            seen.push(input);
            return 'ok';
          },
        },
      ],
      hooks: {
        beforeToolCall: async (tool) => {
          purposes.push(tool.purpose);
          return true;
        },
      },
    });
    const chunks = await drain((await agent.streamText('Go.')).fullStream);
    const toolSchema = JSON.stringify(model.doStreamCalls[0]?.tools);
    expect(toolSchema).toContain('__station_tool_purpose');
    expect(seen).toEqual([{ value: 1 }]);
    expect(purposes).toEqual(['to check']);
    expect(chunks.find((chunk) => chunk.type === 'tool-call')).toMatchObject({
      input: { value: 1 },
    });
  });

  test('a JSON schema produced by z.toJSONSchema is offered as JSON, not converted as Zod', async () => {
    // Zod 4 leaves a `~standard` property on the JSON schema it returns, as
    // the station-knowledge tools' parameters carry.
    const parameters = z.toJSONSchema(z.object({ query: z.string() }));
    expect('~standard' in parameters).toBe(true);
    const model = scriptedModel([textStep('Done.')]);
    const agent = await tempAgent(model, {
      tools: [
        {
          name: 'search',
          description: 'Search',
          parameters,
          execute: async () => 'ok',
        },
      ],
      hooks: { beforeToolCall: async () => true },
    });
    const result = await agent.streamText('Go.');
    await drain(result.fullStream);
    expect(await result.text).toBe('Done.');
    const offered = JSON.stringify(model.doStreamCalls[0]?.tools);
    expect(offered).toContain('"query"');
  });

  test('a Zod schema passes through as Zod', async () => {
    const model = scriptedModel([textStep('Done.')]);
    const agent = await tempAgent(model, {
      tools: [
        {
          name: 'typed',
          description: 'Typed',
          parameters: z.object({ count: z.number() }),
          execute: async () => 'ok',
        },
      ],
      hooks: { beforeToolCall: async () => true },
    });
    await drain((await agent.streamText('Go.')).fullStream);
    expect(JSON.stringify(model.doStreamCalls[0]?.tools)).toContain('"count"');
  });

  test('an AI SDK schema passes through without a purpose field', async () => {
    const model = scriptedModel([textStep('Done.')]);
    const agent = await tempAgent(model, {
      tools: [
        {
          name: 'typed',
          description: 'Typed',
          parameters: jsonSchema({
            type: 'object',
            properties: { value: { type: 'number' } },
          }),
          execute: async () => 'ok',
        },
      ],
      hooks: { beforeToolCall: async () => true },
    });
    await drain((await agent.streamText('Go.')).fullStream);
    expect(JSON.stringify(model.doStreamCalls[0]?.tools)).not.toContain(
      '__station_tool_purpose',
    );
  });
});
