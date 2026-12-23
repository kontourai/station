import { Agent } from '@voltagent/core';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import {
  replaceRuntimeTemplateVariables,
  stationTemplatePrompt,
} from '../../agents/runtime-template-variables.js';
import { runWithAuthorizedTurnCorrelation } from '../../conversation/authorized-turn-correlation.js';
import type { ModelGenerationObservation } from '../../types.js';
import { buildAiSdkLanguageModel } from '../framework-model-factory.js';
import { VoltAgentFramework } from '../voltagent-adapter.js';

const temp = trackTempDirs();
afterEach(() => vi.useRealTimers());

test.each([false, true])(
  'Station Agent sends stable OpenAI-compatible request bytes with tool folding %s',
  async (foldTools) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-02T03:04:05Z'));
    const storage = new FileMemoryAdapter({
      projectHomeDir: temp('station-agent-wire-'),
    });
    const bodies: string[] = [];
    const observations: ModelGenerationObservation[] = [];
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      expect(typeof init?.body).toBe('string');
      bodies.push(String(init?.body));
      const toolCall = bodies.length === 1;
      const firstDelta = toolCall
        ? {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'call_lookup',
                type: 'function',
                function: { name: 'lookup', arguments: '{"key":"alpha"}' },
              },
            ],
          }
        : { role: 'assistant', content: `Answer ${bodies.length - 1}` };
      const chunks = [firstDelta, {}].map(
        (delta, index) =>
          'data: ' +
          JSON.stringify({
            id: 'answer',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'wire-model',
            ...(index === 1 && {
              usage: {
                prompt_tokens: 110,
                completion_tokens: 5,
                ...(bodies.length >= 3 && {
                  prompt_tokens_details: {
                    cached_tokens: bodies.length === 3 ? 0 : 75,
                  },
                }),
              },
            }),
            choices: [
              {
                index: 0,
                delta,
                finish_reason:
                  index === 0 ? null : toolCall ? 'tool_calls' : 'stop',
              },
            ],
          }) +
          '\n\n',
      );
      return new Response(`${chunks.join('')}data: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    };
    const model = buildAiSdkLanguageModel({
      type: 'openai-compat',
      modelId: 'wire-model',
      baseUrl: 'http://127.0.0.1:9/v1',
      apiKey: 'fixture-key',
      fetch,
    });
    const instructions = 'Use {{iso_datetime}} for the current time.';
    const lookup = {
      name: 'lookup',
      description: 'Read a fixture key.',
      parameters: {
        type: 'object',
        properties: { key: { type: 'string' } },
        required: ['key'],
        additionalProperties: false,
      },
      execute: async ({ key }: { key: string }) => ({ found: key, count: 4 }),
    };
    const report = {
      name: 'z_report',
      description: 'Format a result.',
      parameters: {
        type: 'object',
        properties: { result: { type: 'string' } },
        required: ['result'],
        additionalProperties: false,
      },
      execute: async () => 'unused',
    };
    const send = async (
      text: string,
      brief: string | undefined,
      reversed = false,
    ) => {
      const agent = await new VoltAgentFramework({
        foldTools: () => foldTools,
        inspect: () => true,
      }).createTempAgent({
        purpose: 'agent-run',
        agentId: 'assistant',
        name: 'assistant',
        instructions,
        templatePrompt: stationTemplatePrompt(instructions, {}, (text) =>
          replaceRuntimeTemplateVariables(text, undefined),
        ),
        model,
        memoryAdapter: storage,
        hooks: {
          afterModelGeneration: async (observation) => {
            observations.push(observation);
          },
        },
        tools: reversed ? [lookup, report] : [report, lookup],
      });
      if (!('raw' in agent) || !(agent.raw instanceof Agent))
        throw new Error('Expected the registered Station Agent');
      const raw = agent.raw;
      return runWithAuthorizedTurnCorrelation(
        {
          accountId: 'owner',
          sessionId: 'chat',
          turnId: text,
          correlationId: 'wire-fixture',
        },
        async () => {
          const response = await raw.streamText(text, {
            userId: 'owner',
            conversationId: 'chat',
            ...(brief
              ? {
                  composeModelInput: (input: string) => `${brief}\n\n${input}`,
                }
              : {}),
          });
          for await (const chunk of response.fullStream) {
            if (chunk.type === 'error') throw chunk.error;
          }
          return response.text;
        },
      );
    };

    expect(await send('Look up alpha.', 'Brief one')).toBe('Answer 1');
    const firstTurn = await storage.getMessages('owner', 'chat');
    vi.setSystemTime(new Date('2026-01-02T03:04:06Z'));
    expect(await send('What did you find?', 'Brief two', true)).toBe(
      'Answer 2',
    );
    expect(await send('Say it again.', undefined)).toBe('Answer 3');

    expect(
      firstTurn.some(({ parts }) =>
        parts.some((part: { type: string }) => part.type === 'tool-lookup'),
      ),
    ).toBe(true);
    expect(
      (await storage.getMessages('owner', 'chat')).slice(0, firstTurn.length),
    ).toEqual(firstTurn);
    expect(bodies).toHaveLength(4);
    expect(
      observations.map(({ cacheReadInputTokens }) => cacheReadInputTokens),
    ).toEqual([undefined, undefined, 0, 75]);
    expect(observations[1]?.promptTokenBreakdown?.toolWork).toBeGreaterThan(0);
    expect(
      observations[2]?.promptTokenBreakdown?.memoryAndBrief,
    ).toBeGreaterThan(0);
    const afterFirst = JSON.parse(bodies[2] ?? '{}');
    const afterSecond = JSON.parse(bodies[3] ?? '{}');
    expect(JSON.stringify(afterSecond.messages.slice(0, -3))).toBe(
      JSON.stringify(afterFirst.messages.slice(0, -1)),
    );

    // #6883: a finished tool call is sent once, not once per stored step.
    for (const { messages } of [afterFirst, afterSecond]) {
      const sent = messages.flatMap(
        (message: { tool_calls?: { id: string }[] }) =>
          (message.tool_calls ?? []).map(({ id }) => id),
      );
      expect(sent).toEqual(foldTools ? [] : ['call_lookup']);
    }
    if (foldTools) {
      expect(
        afterFirst.messages.filter(
          (message: { content: unknown }) =>
            message.content === '[Tool lookup completed]',
        ),
      ).toHaveLength(1);
    }
    expect(bodies).toMatchSnapshot();
  },
);
