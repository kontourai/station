/**
 * #6653: Station's stream event union (`IStreamChunk` in `runtime/types.ts`).
 *
 * Two halves. The type-level half is checked by `typecheck:server-tests`, not
 * by vitest: it pins the consumed-event inventory in both directions, proves
 * a consumer cannot read a field its variant does not declare, and proves the
 * AI SDK and VoltAgent part unions still enter the union unchanged (the check
 * the VoltAgent adapter's `stationStreamFromVoltAgent` applies at its cast).
 * The runtime half drives one event of every variant, and every pass-through
 * type, through the real `/chat` pipeline and SSE writer.
 */

import type { VoltAgentTextStreamPart } from '@voltagent/core';
import type { TextStreamPart, ToolSet } from 'ai';
import { describe, expect, test } from 'vitest';
import {
  createStreamingPipeline,
  streamErrorPartCause,
  writeSSEChunk,
} from '../../conversation/stream-orchestrator.js';
import {
  type IStreamChunk,
  PASSTHROUGH_STREAM_CHUNK_TYPES,
  type PassthroughStreamChunkType,
  type StationStreamEvent,
  type TextDeltaStreamEvent,
  type ToolResultStreamEvent,
  type UnmappedStreamParts,
} from '../../types.js';
import { toStream } from './helpers.js';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
function assertType<T extends true>(): T | undefined {
  return undefined;
}

/**
 * Every event type a Station consumer reads, and who produces it. `satisfies`
 * fails on a missing or an extra key, so this list and the union move
 * together.
 */
const CONSUMED_STREAM_EVENT_TYPES = {
  'text-start': 'engine',
  'text-delta': 'engine',
  'text-end': 'engine',
  'reasoning-start': 'engine',
  'reasoning-delta': 'engine',
  'reasoning-end': 'engine',
  'tool-call': 'engine',
  'tool-result': 'engine',
  'start-step': 'engine',
  'finish-step': 'engine',
  finish: 'engine',
  error: 'engine',
  usage: 'engine',
  'tool-approval-request': 'station',
  'mcp-elicitation-request': 'station',
} as const satisfies Record<StationStreamEvent['type'], 'engine' | 'station'>;

describe('stream event union: types', () => {
  test('the inventory names exactly the union', () => {
    assertType<
      Equal<
        keyof typeof CONSUMED_STREAM_EVENT_TYPES,
        StationStreamEvent['type']
      >
    >();
    // A typed event is never also a pass-through: narrowing on `type` must
    // reach the typed variant alone.
    assertType<
      Equal<
        Extract<StationStreamEvent['type'], PassthroughStreamChunkType>,
        never
      >
    >();
    expect(Object.keys(CONSUMED_STREAM_EVENT_TYPES)).toHaveLength(15);
  });

  test('a consumer reads only the fields a variant declares', () => {
    const read = (chunk: IStreamChunk) => {
      if (chunk.type === 'text-delta') {
        // @ts-expect-error AI SDK 4's `delta` is not a Station field.
        return chunk.delta;
      }
      if (chunk.type === 'tool-result') {
        // @ts-expect-error a tool result carries no `input`.
        return chunk.input;
      }
      return undefined;
    };
    assertType<Equal<TextDeltaStreamEvent['text'], string>>();
    assertType<Equal<ToolResultStreamEvent['error'], string | undefined>>();
    expect(read({ type: 'text-delta', text: 'x' })).toBeUndefined();
  });

  test('AI SDK and VoltAgent parts enter the union unchanged', () => {
    assertType<Equal<UnmappedStreamParts<TextStreamPart<ToolSet>>, never>>();
    assertType<Equal<UnmappedStreamParts<VoltAgentTextStreamPart>, never>>();
    // The check names a part whose shape drifted, and a part nobody listed.
    assertType<
      Equal<
        UnmappedStreamParts<
          { type: 'text-delta'; text: number } | { type: 'brand-new' }
        >,
        'text-delta' | 'brand-new'
      >
    >();
    expect(PASSTHROUGH_STREAM_CHUNK_TYPES).not.toContain('text-delta');
  });
});

/** One event of every typed variant, in an order an engine could emit. */
const typedEvents: IStreamChunk[] = [
  { type: 'start-step' },
  { type: 'text-start', id: 't1' },
  { type: 'text-delta', id: 't1', text: 'hello' },
  { type: 'text-end', id: 't1' },
  { type: 'reasoning-start', id: 'r1' },
  { type: 'reasoning-delta', id: 'r1', text: 'think' },
  { type: 'reasoning-end', id: 'r1' },
  {
    type: 'tool-call',
    toolCallId: 'call-1',
    toolName: 'files_read',
    input: { path: 'a' },
  },
  {
    type: 'tool-approval-request',
    approvalId: 'approval-1',
    allowedDecisions: [{ decision: 'cancel' }],
    toolName: 'files_read',
    toolArgs: { path: 'a' },
  },
  {
    type: 'mcp-elicitation-request',
    approvalId: 'elicitation-1',
    inputRequest: { fields: [] },
  },
  {
    type: 'tool-result',
    toolCallId: 'call-1',
    toolName: 'files_read',
    output: { ok: true },
  },
  { type: 'usage', promptTokens: 3, completionTokens: 4 },
  { type: 'finish-step' },
  { type: 'finish', finishReason: 'stop' },
];

/** One chunk of every pass-through type, with a field no consumer reads. */
const passthroughEvents: IStreamChunk[] = PASSTHROUGH_STREAM_CHUNK_TYPES.map(
  (type) => ({ type, opaque: `${type}-payload` }),
);

async function runChatPipeline(input: IStreamChunk[]) {
  const pipeline = createStreamingPipeline(
    new AbortController().signal,
    undefined,
    {
      slug: 'agent',
      conversationId: 'conversation',
      userId: 'user',
      traceId: 'trace',
    },
  );
  const frames: unknown[] = [];
  const writer = {
    write: async (data: string) => {
      frames.push(JSON.parse(data.slice('data: '.length)));
    },
  };
  for await (const chunk of pipeline.run(toStream(input))) {
    await writeSSEChunk(writer, chunk);
  }
  return { frames, results: await pipeline.finalize() };
}

describe('stream event union: the /chat pipeline', () => {
  test('every typed event is read by its consumer and reaches SSE', async () => {
    const { frames, results } = await runChatPipeline(typedEvents);
    const types = frames.map((frame) => (frame as { type: string }).type);
    // `error` is the one typed event SSE never carries; see below.
    expect(new Set(types)).toEqual(
      new Set(
        Object.keys(CONSUMED_STREAM_EVENT_TYPES).filter(
          (type) => type !== 'error',
        ),
      ),
    );
    expect(results.completion).toEqual({
      hasOutput: true,
      completionReason: 'stop',
      accumulatedText: 'hellothink',
    });
    expect(results.metadata).toEqual({
      textChunks: 1,
      reasoningBlocks: 1,
      toolCalls: 1,
      steps: 1,
    });
    expect(frames).toContainEqual(
      expect.objectContaining({
        type: 'tool-call',
        server: 'files',
        tool: 'read',
      }),
    );
  });

  test('an error event is the cause the route throws, never a frame', () => {
    const cause = new Error('provider failed');
    expect(streamErrorPartCause({ type: 'error', error: cause })).toBe(cause);
    for (const event of [...typedEvents, ...passthroughEvents])
      expect(streamErrorPartCause(event)).toBeUndefined();
  });

  test('pass-through events reach SSE unchanged', async () => {
    const { frames } = await runChatPipeline(passthroughEvents);
    expect(frames).toEqual(passthroughEvents);
  });
});
