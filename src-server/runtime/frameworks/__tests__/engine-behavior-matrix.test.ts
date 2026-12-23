/**
 * The engine behavior matrix (#6820, design `docs/design/ai-sdk-engine.md`
 * §9.2): the framework-neutral behaviors every engine must share, run on
 * each engine in the registry (`__test-utils__/durable-engine-registry.ts`)
 * through its real tool loop against one scripted `LanguageModelV3`.
 *
 * Cases assert only on what the seam exposes: stream events, stored
 * messages, model requests and hook calls. A case an engine does not meet
 * yet is skipped for that engine alone, by name, with the issue that tracks
 * the gap (`DIVERGENCES`); nothing else is engine-specific here.
 */
import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3StreamPart,
} from '@ai-sdk/provider';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { jsonSchema } from 'ai';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type DurableEngine,
  durableEngines,
} from '../../../__test-utils__/durable-engine-registry.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { installManagedEngineLimits } from '../../../security/managed-engine-limits.js';
import { registerPostToolInbox } from '../../../services/orchestration/post-tool-inbox.js';
import { stationDenial } from '../../agents/denial-message.js';
import { runWithAuthorizedTurnCorrelation } from '../../conversation/authorized-turn-correlation.js';
import type {
  IAgent,
  IAgentHooks,
  InvocationContext,
  IStreamChunk,
  IStreamResult,
  ITool,
  ModelGenerationObservation,
} from '../../types.js';
import {
  GENERIC_TOOL_FAILURE_MESSAGE,
  TOOL_DENIED_FINISH_REASON,
} from '../../types.js';
import { VoltAgentFramework } from '../voltagent-adapter.js';

const makeTempDir = trackTempDirs();
afterEach(() => installManagedEngineLimits(null));

/**
 * Known gaps, by case and engine. Each entry names its tracking issue, and
 * the test is reported as skipped under that name.
 */
const STRANDS_GAPS = '#6828';
const DIVERGENCES: Readonly<Record<string, Readonly<Record<string, string>>>> =
  {
    'the authored input is stored before the model is called': {
      strands: STRANDS_GAPS,
    },
    'the stored turn is authored while the model reads the composed input': {
      strands: STRANDS_GAPS,
    },
    'maxSteps bounds the tool loop': { strands: STRANDS_GAPS },
    'usage is observed per model step and the turn is counted once': {
      strands: STRANDS_GAPS,
    },
    'structured output requires a schema and forwards output limits and cancellation':
      { strands: STRANDS_GAPS },
    'a denial ends the turn, which finishes as tool-denied': {
      strands: STRANDS_GAPS,
    },
    'a steer delivered after a tool result reaches the next model call and the next turn’s history, stored once':
      { strands: STRANDS_GAPS },
  };

const ENGINE = 'assistant';
const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};

const toolStep = (id: string): LanguageModelV3StreamPart[] => [
  { type: 'stream-start', warnings: [] },
  { type: 'response-metadata', id: `r-${id}`, modelId: 'scripted' },
  { type: 'tool-call', toolCallId: id, toolName: 'probe', input: '{}' },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls', raw: 'tool_use' },
    usage,
  },
];
const textStep = (text: string): LanguageModelV3StreamPart[] => [
  { type: 'stream-start', warnings: [] },
  { type: 'response-metadata', id: 'r-text', modelId: 'scripted' },
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
];

/**
 * A scripted model. By default it calls `probe` until the prompt carries as
 * many tool results as `toolSteps`, then answers `DONE`.
 */
function scriptedModel(
  options: {
    toolSteps?: number;
    beforeCall?: (call: LanguageModelV3CallOptions) => Promise<void>;
    /** A mid-turn steer: a user message that does not start a new turn. */
    steerText?: string;
  } = {},
) {
  const calls: LanguageModelV3CallOptions[] = [];
  const generateCalls: LanguageModelV3CallOptions[] = [];
  const toolSteps = options.toolSteps ?? 0;
  const model: LanguageModelV3 = {
    specificationVersion: 'v3',
    provider: 'scripted',
    modelId: 'scripted',
    supportedUrls: {},
    doGenerate: async (call) => {
      generateCalls.push(call);
      return {
        content: [{ type: 'text', text: '{"title":"Tour"}' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      };
    },
    doStream: async (call) => {
      calls.push(call);
      await options.beforeCall?.(call);
      // Each turn is scripted on its own: tool results after its last user
      // message, and its call ids named after that message.
      let lastUser = call.prompt.length - 1;
      const startsTurn = (index: number) =>
        call.prompt[index]?.role === 'user' &&
        !(
          options.steerText &&
          JSON.stringify(call.prompt[index]).includes(options.steerText)
        );
      while (lastUser >= 0 && !startsTurn(lastUser)) lastUser--;
      const results = call.prompt
        .slice(lastUser + 1)
        .filter((message) => message.role === 'tool').length;
      const conversation = JSON.stringify(call.prompt[lastUser] ?? '').includes(
        'SECOND',
      )
        ? 'second'
        : 'first';
      const parts =
        results < toolSteps && call.tools?.length
          ? toolStep(`${conversation}-${results}`)
          : textStep('DONE');
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
  return { model, calls, generateCalls };
}

function probe(execute: ITool['execute'] = async () => 'EFFECT'): ITool {
  return {
    name: 'probe',
    description: 'Probe',
    parameters: { type: 'object', properties: {} },
    execute,
  };
}

/**
 * Read a turn's stream to the end. A turn an engine aborts (VoltAgent on a
 * denial) rejects its result promises; a case that needs them awaits them
 * itself, so they are marked handled here.
 */
async function drain(result: IStreamResult) {
  for (const settled of [result.text, result.usage, result.finishReason])
    settled?.catch(() => {});
  const chunks: IStreamChunk[] = [];
  for await (const chunk of result.fullStream) chunks.push(chunk);
  return chunks;
}

function agentFor(
  engine: DurableEngine,
  model: LanguageModelV3,
  options: {
    purpose?: 'agent-run' | 'utility';
    tools?: ITool[];
    hooks?: IAgentHooks;
    memoryAdapter?: FileMemoryAdapter;
    maxSteps?: number;
  } = {},
): Promise<IAgent> {
  return engine.bind(model).createAgent({
    purpose: options.purpose ?? 'agent-run',
    agentId: ENGINE,
    name: ENGINE,
    instructions: 'Use probe when asked.',
    tools: options.tools ?? [],
    hooks: options.hooks,
    memoryAdapter: options.memoryAdapter,
    maxSteps: options.maxSteps,
  });
}

async function conversationStore(prefix: string) {
  const storage = new FileMemoryAdapter({
    projectHomeDir: makeTempDir(prefix),
  });
  await storage.createConversation({
    id: 'conversation',
    resourceId: ENGINE,
    userId: 'owner',
    title: 'Matrix',
    metadata: {},
  });
  return storage;
}

const turn = { userId: 'owner', conversationId: 'conversation' };

/** One matrix case on every engine, skipped by name where it diverges. */
function matrix(
  name: string,
  body: (engine: DurableEngine) => Promise<void>,
): void {
  describe(name, () => {
    for (const engine of durableEngines) {
      const divergence = DIVERGENCES[name]?.[engine.id];
      if (divergence)
        it.skip(`${engine.id} (known gap: ${divergence})`, () => {});
      else it(engine.id, () => body(engine));
    }
  });
}

matrix(
  'the authored input is stored before the model is called',
  async (engine) => {
    const storage = await conversationStore('station-matrix-order-');
    const storedAtCall: string[][] = [];
    const { model } = scriptedModel({
      beforeCall: async () => {
        const stored = await storage.getMessages('owner', 'conversation');
        storedAtCall.push(stored.map((message) => message.role));
      },
    });
    const agent = await agentFor(engine, model, { memoryAdapter: storage });
    const result = await agent.streamText('Remember the first question.', turn);
    await drain(result);
    await result.text;
    expect(storedAtCall[0]).toEqual(['user']);
    const stored = await storage.getMessages('owner', 'conversation');
    expect(stored.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
  },
);

matrix(
  'the stored turn is authored while the model reads the composed input',
  async (engine) => {
    const storage = await conversationStore('station-matrix-compose-');
    const { model, calls } = scriptedModel();
    const agent = await agentFor(engine, model, { memoryAdapter: storage });
    const result = await agent.streamText('Typed by the person.', {
      ...turn,
      composeModelInput: (input: unknown) => `TURN_CONTEXT\n\n${String(input)}`,
    });
    await drain(result);
    await result.text;
    expect(JSON.stringify(calls[0]?.prompt)).toContain('TURN_CONTEXT');
    const stored = await storage.getMessages('owner', 'conversation');
    expect(stored[0]?.parts).toEqual([
      { type: 'text', text: 'Typed by the person.' },
    ]);
    expect(JSON.stringify(stored)).not.toContain('TURN_CONTEXT');
  },
);

matrix('maxSteps bounds the tool loop', async (engine) => {
  const { model, calls } = scriptedModel({ toolSteps: 3 });
  let executions = 0;
  const agent = await agentFor(engine, model, {
    maxSteps: 2,
    tools: [probe(async () => ++executions)],
    hooks: { beforeToolCall: async () => true },
  });
  await drain(await agent.streamText('Keep probing.'));
  expect(calls).toHaveLength(2);
  expect(executions).toBe(2);
});

matrix(
  'usage is observed per model step and the turn is counted once',
  async (engine) => {
    const { model } = scriptedModel({ toolSteps: 1 });
    const observed: ModelGenerationObservation[] = [];
    const totals: unknown[] = [];
    const agent = await agentFor(engine, model, {
      tools: [probe()],
      hooks: {
        beforeToolCall: async () => true,
        afterModelGeneration: (observation) => {
          observed.push(observation);
        },
        afterInvocation: async (context) => {
          totals.push(context);
        },
      },
    });
    const result = await agent.streamText('Probe once.', turn);
    await drain(result);
    await result.text;
    expect(observed.map((step) => step.inputTokens)).toEqual([3, 3]);
    expect(totals).toEqual([
      expect.objectContaining({
        usage: expect.objectContaining({
          promptTokens: 6,
          completionTokens: 4,
        }),
        toolCallCount: 1,
      }),
    ]);
  },
);

matrix(
  'a Station agent run is refused before the model while the policy forbids it; a utility runs',
  async (engine) => {
    const parsed = parseManagedPolicyDocument({
      schemaVersion: 1,
      organization: 'Acme',
      limits: { engines: { allowed: ['claude'] } },
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    installManagedEngineLimits({
      document: parsed.document,
      summary: summarizeManagedPolicy(parsed.document),
    });
    const refused = /station-agent is not allowed/;
    const run = scriptedModel();
    const agent = await agentFor(engine, run.model);
    await expect(agent.streamText('hello')).rejects.toThrow(refused);
    await expect(agent.generateText('hello')).rejects.toThrow(refused);
    expect(run.calls).toHaveLength(0);
    expect(run.generateCalls).toHaveLength(0);
    const work = scriptedModel();
    const utility = await agentFor(engine, work.model, { purpose: 'utility' });
    await drain(await utility.streamText('hello'));
    expect(work.calls).toHaveLength(1);
  },
);

matrix(
  'structured output requires a schema and forwards output limits and cancellation',
  async (engine) => {
    const { model, calls, generateCalls } = scriptedModel();
    const agent = await agentFor(engine, model);
    await expect(agent.generateObject!('Title')).rejects.toThrow(
      'requires structuredOutputSchema',
    );
    const controller = new AbortController();
    const result = await agent.generateObject!('Title', {
      structuredOutputSchema: jsonSchema({
        type: 'object',
        additionalProperties: false,
        required: ['title'],
        properties: { title: { type: 'string' } },
      }),
      signal: controller.signal,
      maxOutputTokens: 77,
    });
    expect(result.object).toEqual({ title: 'Tour' });
    const request = generateCalls[0] ?? calls[0];
    expect(request).toMatchObject({ maxOutputTokens: 77 });
    controller.abort();
    expect(request?.abortSignal?.aborted).toBe(true);
  },
);

matrix(
  'every tool call is gated with its own call’s identity, even when calls interleave',
  async (engine) => {
    const { model } = scriptedModel({ toolSteps: 1 });
    const gated: Array<{ toolCallId: string; conversationId?: string }> = [];
    let executions = 0;
    const agent = await agentFor(engine, model, {
      tools: [probe(async () => ++executions)],
      hooks: {
        beforeToolCall: async (tool, invocation: InvocationContext) => {
          gated.push({
            toolCallId: tool.toolCallId,
            conversationId: invocation.conversationId,
          });
          return true;
        },
      },
    });
    // Both streams exist before either is read.
    const first = await agent.streamText('FIRST', {
      userId: 'owner',
      conversationId: 'first',
    });
    const second = await agent.streamText('SECOND', {
      userId: 'owner',
      conversationId: 'second',
    });
    await drain(second);
    await drain(first);
    expect(executions).toBe(2);
    // Each gated call carries the identity of the call that made it.
    expect(
      [...gated].sort((a, b) => a.toolCallId.localeCompare(b.toolCallId)),
    ).toEqual([
      { toolCallId: 'first-0', conversationId: 'first' },
      { toolCallId: 'second-0', conversationId: 'second' },
    ]);
  },
);

matrix(
  'a denial is redacted unless Station composed it, and carries its own badge',
  async (engine) => {
    const composed = stationDenial({
      toolName: 'probe',
      predicate: 'is blocked by a matrix policy.',
      policyDenied: true,
    });
    const denials = [
      composed,
      {
        allowed: false as const,
        reason: 'CANARY foreign text',
        policyDenied: true as const,
      },
    ];
    const results: Array<IStreamChunk | undefined> = [];
    let executions = 0;
    for (const denial of denials) {
      const { model } = scriptedModel({ toolSteps: 1 });
      const agent = await agentFor(engine, model, {
        tools: [probe(async () => ++executions)],
        hooks: { beforeToolCall: async () => denial },
      });
      const chunks = await drain(await agent.streamText('Probe.'));
      results.push(chunks.find((chunk) => chunk.type === 'tool-result'));
      expect(JSON.stringify(chunks)).not.toContain('CANARY');
    }
    expect(executions).toBe(0);
    expect(results).toEqual([
      expect.objectContaining({ error: composed.reason, policyDenied: true }),
      expect.objectContaining({
        error: GENERIC_TOOL_FAILURE_MESSAGE,
        policyDenied: true,
      }),
    ]);
  },
);

matrix(
  'a denial ends the turn, which finishes as tool-denied',
  async (engine) => {
    const { model, calls } = scriptedModel({ toolSteps: 1 });
    const agent = await agentFor(engine, model, {
      tools: [probe()],
      hooks: {
        beforeToolCall: async () =>
          stationDenial({ toolName: 'probe', predicate: 'is blocked.' }),
      },
    });
    const chunks = await drain(await agent.streamText('Probe.'));
    expect(calls).toHaveLength(1);
    expect(
      chunks.filter((chunk) => chunk.type === 'finish').at(-1),
    ).toMatchObject({ finishReason: TOOL_DENIED_FINISH_REASON });
  },
);

matrix(
  'a conversation the VoltAgent engine wrote reads back as history',
  async (engine) => {
    const storage = await conversationStore('station-matrix-readback-');
    const volt = scriptedModel({ toolSteps: 1 });
    const writer = await new VoltAgentFramework().createTempAgent({
      purpose: 'agent-run',
      agentId: ENGINE,
      name: ENGINE,
      instructions: 'Use probe when asked.',
      model: volt.model,
      tools: [probe(async () => ({ value: 'PRIOR_EFFECT' }))],
      hooks: { beforeToolCall: async () => true },
      memoryAdapter: storage,
    });
    const first = await writer.streamText('PRIOR_QUESTION', turn);
    await drain(first);
    await first.text;

    const { model, calls } = scriptedModel();
    const reader = await agentFor(engine, model, {
      memoryAdapter: storage,
      tools: [probe()],
      hooks: { beforeToolCall: async () => true },
    });
    const second = await reader.streamText('NEXT_QUESTION', turn);
    await drain(second);
    await second.text;
    const prompt = JSON.stringify(calls[0]?.prompt);
    for (const text of [
      'PRIOR_QUESTION',
      'PRIOR_EFFECT',
      'DONE',
      'NEXT_QUESTION',
    ])
      expect(prompt).toContain(text);
  },
);

matrix(
  'a steer delivered after a tool result reaches the next model call and the next turn’s history, stored once',
  async (engine) => {
    const storage = await conversationStore('station-matrix-steer-');
    const steer = 'STEER_TEXT from the person';
    const { model, calls } = scriptedModel({ toolSteps: 1, steerText: steer });
    const correlation = {
      accountId: 'owner',
      sessionId: 'conversation',
      turnId: 'turn-1',
      correlationId: 'matrix-steer',
    };
    let offered = false;
    const placed: string[] = [];
    // The post-tool inbox contract `thread-inbox.ts` implements: offer the
    // steer once, and on dispatch store it before marking it placed.
    const unregister = registerPostToolInbox({
      owns: (sessionId, turnId) =>
        sessionId === correlation.sessionId && turnId === correlation.turnId,
      deliver: (_sessionId, _turnId, inject) => {
        if (offered) return;
        offered = true;
        inject({
          key: 'steer-1',
          text: steer,
          canDispatch: () => true,
          onNotDispatched: () => {},
          onUnconfirmed: () => {},
          onDispatched: async (persistMemory) => {
            await persistMemory();
            placed.push('steer-1');
          },
        });
      },
    });
    try {
      const agent = await agentFor(engine, model, {
        memoryAdapter: storage,
        tools: [probe()],
        hooks: { beforeToolCall: async () => true },
      });
      await runWithAuthorizedTurnCorrelation(correlation, async () => {
        const result = await agent.streamText('FIRST_QUESTION', turn);
        await drain(result);
        await result.text;
      });
    } finally {
      unregister();
    }
    // (a) The model call after the tool result reads the steer.
    expect(JSON.stringify(calls[0]?.prompt)).not.toContain(steer);
    expect(JSON.stringify(calls[1]?.prompt)).toContain(steer);
    expect(placed).toEqual(['steer-1']);
    // (b) It is stored once, under its inbox identity.
    const stored = await storage.getMessages('owner', 'conversation');
    expect(
      stored.filter((message) => JSON.stringify(message).includes(steer)),
    ).toEqual([
      expect.objectContaining({
        id: 'inbox-steer:conversation:steer-1',
        role: 'user',
        parts: [{ type: 'text', text: steer }],
      }),
    ]);
    // (c) The next turn's history carries it.
    const next = scriptedModel();
    const reader = await agentFor(engine, next.model, {
      memoryAdapter: storage,
    });
    const second = await reader.streamText('NEXT_QUESTION', turn);
    await drain(second);
    await second.text;
    expect(JSON.stringify(next.calls[0]?.prompt)).toContain(steer);
  },
);

matrix(
  'after a turn with 12 tool calls, the next prompt has each call once and still has the question (#6883)',
  async (engine) => {
    const storage = await conversationStore('station-matrix-step-records-');
    const first = scriptedModel({ toolSteps: 12 });
    const writer = await agentFor(engine, first.model, {
      memoryAdapter: storage,
      maxSteps: 20,
      tools: [probe()],
      hooks: { beforeToolCall: async () => true },
    });
    const turn1 = await writer.streamText('THE_FIRST_QUESTION', turn);
    await drain(turn1);
    await turn1.text;
    expect(first.calls).toHaveLength(13);

    const { model, calls } = scriptedModel();
    const reader = await agentFor(engine, model, { memoryAdapter: storage });
    const turn2 = await reader.streamText('NEXT_QUESTION', turn);
    await drain(turn2);
    await turn2.text;
    const prompt = calls[0]?.prompt ?? [];
    const callIds = prompt.flatMap((message) =>
      Array.isArray(message.content)
        ? message.content.flatMap((part) =>
            part.type === 'tool-call' ? [part.toolCallId] : [],
          )
        : [],
    );
    expect(callIds).toEqual(
      Array.from({ length: 12 }, (_, index) => `first-${index}`),
    );
    expect(JSON.stringify(prompt)).toContain('THE_FIRST_QUESTION');
  },
);
