/**
 * #6883: a turn's response is stored once per step. On every engine, the next
 * turn's prompt carries each finished tool call once and still has the
 * question that started them.
 */
import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3StreamPart,
} from '@ai-sdk/provider';
import { expect, test } from 'vitest';
import {
  type DurableEngine,
  durableEngines,
} from '../../../__test-utils__/durable-engine-registry.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';

const makeTempDir = trackTempDirs();
const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};

/** Calls `probe` once per step for `toolSteps` steps, then answers. */
function scriptedModel(toolSteps: number) {
  const calls: LanguageModelV3CallOptions[] = [];
  const model: LanguageModelV3 = {
    specificationVersion: 'v3',
    provider: 'scripted',
    modelId: 'scripted',
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error('This model only streams.');
    },
    doStream: async (call) => {
      const step = calls.push(call) - 1;
      const parts: LanguageModelV3StreamPart[] =
        step < toolSteps
          ? [
              {
                type: 'tool-call',
                toolCallId: `call-${step}`,
                toolName: 'probe',
                input: '{}',
              },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool_use' },
                usage,
              },
            ]
          : [
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: 'DONE' },
              { type: 'text-end', id: 't' },
              {
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage,
              },
            ];
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
  return { model, calls };
}

async function run(
  engine: DurableEngine,
  storage: FileMemoryAdapter,
  message: string,
  toolSteps: number,
) {
  const { model, calls } = scriptedModel(toolSteps);
  const agent = await engine.bind(model).createAgent({
    purpose: 'agent-run',
    agentId: 'assistant',
    name: 'assistant',
    instructions: 'Use probe when asked.',
    maxSteps: 20,
    memoryAdapter: storage,
    hooks: { beforeToolCall: async () => true },
    tools: [
      {
        name: 'probe',
        description: 'Probe',
        parameters: { type: 'object', properties: {} },
        execute: async () => 'EFFECT',
      },
    ],
  });
  const result = await agent.streamText(message, {
    userId: 'owner',
    conversationId: 'conversation',
  });
  for await (const _chunk of result.fullStream) {
    // Read to the end, so the turn is stored.
  }
  await result.text;
  return calls;
}

test.each(durableEngines.map((engine) => [engine.id, engine] as const))(
  '%s: after 12 tool calls, the next prompt has each once and still has the question',
  async (_id, engine) => {
    const storage = new FileMemoryAdapter({
      projectHomeDir: makeTempDir('station-engine-step-records-'),
    });
    await storage.createConversation({
      id: 'conversation',
      resourceId: 'assistant',
      userId: 'owner',
      title: 'Step records',
      metadata: {},
    });
    expect(await run(engine, storage, 'THE_FIRST_QUESTION', 12)).toHaveLength(
      13,
    );
    const [next] = await run(engine, storage, 'NEXT_QUESTION', 0);
    const sent = (next?.prompt ?? []).flatMap((message) =>
      Array.isArray(message.content)
        ? message.content.flatMap((part) =>
            part.type === 'tool-call' ? [part.toolCallId] : [],
          )
        : [],
    );
    expect(sent).toEqual(
      Array.from({ length: 12 }, (_, index) => `call-${index}`),
    );
    expect(JSON.stringify(next?.prompt)).toContain('THE_FIRST_QUESTION');
  },
);
