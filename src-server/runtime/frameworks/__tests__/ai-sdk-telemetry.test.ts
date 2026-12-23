/**
 * #6820 (step 4f): the AI SDK engine's OpenTelemetry spans, through the real
 * `/chat` route. Managed policy decides whether any are recorded; when they
 * are, they nest under the turn's `station.chat` span and carry no prompt,
 * response, tool argument, tool result or tool error text. The spans'
 * attributes, events and status are read as recorded, not inferred from the
 * `recordInputs`/`recordOutputs` flags.
 */
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { MockLanguageModelV3 } from 'ai/test';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from 'vitest';
import {
  buildChatHarnessApp,
  createHarnessConversationStore,
} from '../../../__test-utils__/chat-primary-stream-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ChatTurnDedupStore } from '../../../routes/chat/chat-turn-dedup.js';
import { installManagedCapabilityLimits } from '../../../security/managed-capability-limits.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import type { ITool } from '../../types.js';
import { AiSdkFramework } from '../ai-sdk-adapter.js';

const makeTempDir = trackTempDirs();
const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({
  spanProcessors: [new SimpleSpanProcessor(exporter)],
});
const contextManager = new AsyncLocalStorageContextManager();

beforeAll(() => {
  // What Station's NodeSDK installs when an operator configures OTLP.
  context.setGlobalContextManager(contextManager.enable());
  trace.setGlobalTracerProvider(provider);
});
afterAll(() => {
  trace.disable();
  context.disable();
});

let eventStore: EventStore;
let dedupStore: ChatTurnDedupStore;
beforeEach(() => {
  eventStore = new EventStore(
    `${makeTempDir('station-ai-sdk-otel-')}/dedup.sqlite`,
  );
  dedupStore = new ChatTurnDedupStore(eventStore);
});
afterEach(() => {
  exporter.reset();
  installManagedCapabilityLimits(null);
  eventStore.close();
});

const CANARIES = [
  'PROMPT_CANARY',
  'TOOL_INPUT_CANARY',
  'TOOL_OUTPUT_CANARY',
  'TOOL_ERROR_CANARY',
  'RESPONSE_CANARY',
];

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};
const toolStep = (
  toolName: string,
  id: string,
): LanguageModelV3StreamPart[] => [
  { type: 'stream-start', warnings: [] },
  { type: 'response-metadata', id: `r-${id}`, modelId: 'scripted' },
  {
    type: 'tool-call',
    toolCallId: id,
    toolName,
    input: JSON.stringify({ note: 'TOOL_INPUT_CANARY' }),
  },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls', raw: 'tool_use' },
    usage,
  },
];
const answer: LanguageModelV3StreamPart[] = [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: 'RESPONSE_CANARY' },
  { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
];

/** One turn: a tool that succeeds, a tool that fails, then an answer. */
async function chatTurn() {
  const steps = [
    toolStep('probe', 'call-ok'),
    toolStep('broken', 'call-fail'),
    answer,
  ];
  let call = 0;
  const model = new MockLanguageModelV3({
    doStream: async () => {
      const parts = steps[call++] ?? answer;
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
  const tool = (name: string, execute: ITool['execute']): ITool => ({
    name,
    description: name,
    parameters: { type: 'object', properties: { note: { type: 'string' } } },
    execute,
  });
  const agent = await new AiSdkFramework().createTempAgent({
    purpose: 'agent-run',
    name: 'assistant',
    instructions: 'Use the tools.',
    model,
    tools: [
      tool('probe', async () => ({ value: 'TOOL_OUTPUT_CANARY' })),
      tool('broken', async () => {
        throw new Error('TOOL_ERROR_CANARY from a remote server');
      }),
    ],
    hooks: { beforeToolCall: async () => true },
  });
  const app = buildChatHarnessApp({
    agent: {
      getMemory: () => null,
      model: { modelId: 'scripted' },
      streamText: (input, options) => agent.streamText(input, options),
    },
    conversations: createHarnessConversationStore(),
    dedupStore,
    input: 'PROMPT_CANARY',
  });
  const response = await app.request('/chat', { method: 'POST' });
  const body = await response.text();
  expect(body).toContain('RESPONSE_CANARY');
  expect(call).toBe(3);
  return exporter.getFinishedSpans();
}

function parentId(span: ReadableSpan): string | undefined {
  return span.parentSpanContext?.spanId;
}

test('no AI SDK span is recorded while managed policy forbids telemetry', async () => {
  const parsed = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Acme',
    limits: { telemetry: false },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  installManagedCapabilityLimits({
    summary: summarizeManagedPolicy(parsed.document),
  });
  const spans = await chatTurn();
  expect(spans.map((span) => span.name)).toContain('station.chat');
  expect(spans.filter((span) => span.name.startsWith('ai.'))).toEqual([]);
});

test('allowed, the AI SDK spans nest under station.chat and carry no content', async () => {
  const spans = await chatTurn();
  const chat = spans.find((span) => span.name === 'station.chat');
  expect(chat).toBeDefined();
  const aiSpans = spans.filter((span) => span.name.startsWith('ai.'));
  const names = aiSpans.map((span) => span.name);
  expect(names).toContain('ai.streamText');
  expect(names).toContain('ai.streamText.doStream');
  expect(names.filter((name) => name === 'ai.toolCall')).toHaveLength(2);

  // Every AI SDK span descends from the turn's span.
  const byId = new Map(spans.map((span) => [span.spanContext().spanId, span]));
  for (const span of aiSpans) {
    let current: ReadableSpan | undefined = span;
    while (current && current !== chat)
      current = byId.get(parentId(current) ?? '');
    expect(current, `${span.name} is not under station.chat`).toBe(chat);
    expect(span.spanContext().traceId).toBe(chat!.spanContext().traceId);
  }

  // Nothing a span recorded carries content: attributes, events, status.
  const recorded = JSON.stringify(
    aiSpans.map((span) => ({
      name: span.name,
      attributes: span.attributes,
      events: span.events.map((event) => ({
        name: event.name,
        attributes: event.attributes,
      })),
      status: span.status,
    })),
  );
  for (const canary of CANARIES) expect(recorded).not.toContain(canary);

  // The failed tool is still visible as a failure, by name only.
  const failed = aiSpans.find(
    (span) =>
      span.name === 'ai.toolCall' &&
      span.attributes['ai.toolCall.name'] === 'broken',
  );
  expect(failed?.status.code).toBe(2);
  expect(failed?.status.message).toBeUndefined();
  expect(failed?.events.map((event) => event.attributes)).toEqual([
    { 'exception.type': 'Error' },
  ]);
});
