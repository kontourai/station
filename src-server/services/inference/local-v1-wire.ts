import { z } from 'zod';
import type {
  LLMMessage,
  LLMStreamChunk,
} from '../../providers/llm/model-provider-types.js';

export type GatewayProtocol = 'openai' | 'anthropic';
type Usage = NonNullable<LLMStreamChunk['usage']>;

const textBlock = z
  .object({ type: z.literal('text'), text: z.string() })
  .strict();
const text = z.union([z.string(), z.array(textBlock).min(1).max(128)]);
const options = {
  model: z.string().min(1).max(512),
  stream: z.boolean().optional(),
  temperature: z.number().min(0).max(2).optional(),
};
const tokenLimit = z.number().int().min(1).max(32_768);
const openAiRequest = z
  .object({
    ...options,
    messages: z
      .array(
        z
          .object({
            role: z.enum(['system', 'developer', 'user', 'assistant']),
            content: text,
          })
          .strict(),
      )
      .min(1)
      .max(256),
    max_tokens: tokenLimit.optional(),
    max_completion_tokens: tokenLimit.optional(),
    n: z.literal(1).optional(),
    stream_options: z
      .object({ include_usage: z.boolean() })
      .strict()
      .optional(),
  })
  .strict();
const anthropicRequest = z
  .object({
    ...options,
    temperature: z.number().min(0).max(1).optional(),
    messages: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant']),
            content: text,
          })
          .strict(),
      )
      .min(1)
      .max(256),
    system: text.optional(),
    max_tokens: tokenLimit,
  })
  .strict();

function flatten(value: z.infer<typeof text>): string {
  return typeof value === 'string'
    ? value
    : value.map(({ text }) => text).join('');
}

export type GatewayRequest = {
  model: string;
  messages: LLMMessage[];
  stream: boolean;
  includeUsage: boolean;
  maxTokens: number;
  temperature?: number;
};

export function parseGatewayRequest(
  protocol: GatewayProtocol,
  input: unknown,
): GatewayRequest | undefined {
  if (protocol === 'openai') {
    const request = openAiRequest.safeParse(input);
    if (!request.success) return undefined;
    const data = request.data;
    if (
      data.max_tokens !== undefined &&
      data.max_completion_tokens !== undefined
    )
      return undefined;
    return {
      model: data.model,
      messages: data.messages.map(({ role, content }) => ({
        role: role === 'developer' ? 'system' : role,
        content: flatten(content),
      })),
      stream: data.stream === true,
      includeUsage: data.stream_options?.include_usage === true,
      maxTokens: data.max_completion_tokens ?? data.max_tokens ?? 4096,
      temperature: data.temperature,
    };
  }
  const request = anthropicRequest.safeParse(input);
  if (!request.success) return undefined;
  const data = request.data;
  return {
    model: data.model,
    messages: [
      ...(data.system === undefined
        ? []
        : [{ role: 'system' as const, content: flatten(data.system) }]),
      ...data.messages.map(({ role, content }) => ({
        role,
        content: flatten(content),
      })),
    ],
    stream: data.stream === true,
    includeUsage: true,
    maxTokens: data.max_tokens,
    temperature: data.temperature,
  };
}

type GatewayIdentity = { id: string; model: string; created: number };
export type GatewayFinish = { reason?: string; usage?: Usage };
type Frame = { data: string; event?: string };

function anthropicUsage(usage: Usage | undefined) {
  return {
    input_tokens: usage?.inputTokens ?? null,
    output_tokens: usage?.outputTokens ?? null,
  };
}

function openAiUsage(usage: Usage | undefined) {
  return {
    prompt_tokens: usage?.inputTokens ?? null,
    completion_tokens: usage?.outputTokens ?? null,
    total_tokens: usage?.totalTokens ?? null,
  };
}

function stopReason(protocol: GatewayProtocol, reason: string | undefined) {
  if (reason === 'length')
    return protocol === 'openai' ? 'length' : 'max_tokens';
  if (reason === 'stop') return protocol === 'openai' ? 'stop' : 'end_turn';
  if (protocol === 'openai' && reason === 'content-filter')
    return 'content_filter';
  return null;
}

function anthropicMessage(
  identity: GatewayIdentity,
  content: string | undefined,
  finish?: GatewayFinish,
) {
  return {
    id: identity.id,
    model: identity.model,
    type: 'message',
    role: 'assistant',
    content: content === undefined ? [] : [{ type: 'text', text: content }],
    stop_reason: stopReason('anthropic', finish?.reason),
    stop_sequence: null,
    usage: anthropicUsage(finish?.usage),
  };
}

export function gatewayResponse(
  protocol: GatewayProtocol,
  identity: GatewayIdentity,
  content: string,
  finish: GatewayFinish,
) {
  if (protocol === 'anthropic')
    return anthropicMessage(identity, content, finish);
  return {
    ...identity,
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: stopReason(protocol, finish.reason),
      },
    ],
    usage: finish.usage ? openAiUsage(finish.usage) : null,
  };
}

function anthropicFrame(
  event: string,
  fields: Record<string, unknown> = {},
): Frame {
  return { event, data: JSON.stringify({ type: event, ...fields }) };
}

function openAiFrame(
  identity: GatewayIdentity,
  delta: Record<string, unknown>,
  finishReason: string | null = null,
): Frame {
  return {
    data: JSON.stringify({
      ...identity,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    }),
  };
}

export function gatewayStart(
  protocol: GatewayProtocol,
  identity: GatewayIdentity,
): Frame[] {
  if (protocol === 'openai')
    return [openAiFrame(identity, { role: 'assistant' })];
  return [
    anthropicFrame('message_start', {
      message: anthropicMessage(identity, undefined),
    }),
    anthropicFrame('content_block_start', {
      index: 0,
      content_block: { type: 'text', text: '' },
    }),
  ];
}

export function gatewayDelta(
  protocol: GatewayProtocol,
  identity: GatewayIdentity,
  text: string,
): Frame {
  return protocol === 'openai'
    ? openAiFrame(identity, { content: text })
    : anthropicFrame('content_block_delta', {
        index: 0,
        delta: { type: 'text_delta', text },
      });
}

export function gatewayEnd(
  protocol: GatewayProtocol,
  identity: GatewayIdentity,
  finish: GatewayFinish,
  includeUsage: boolean,
): Frame[] {
  if (protocol === 'openai')
    return [
      openAiFrame(identity, {}, stopReason(protocol, finish.reason)),
      ...(includeUsage
        ? [
            {
              data: JSON.stringify({
                ...identity,
                object: 'chat.completion.chunk',
                choices: [],
                usage: finish.usage ? openAiUsage(finish.usage) : null,
              }),
            },
          ]
        : []),
      { data: '[DONE]' },
    ];
  return [
    anthropicFrame('content_block_stop', { index: 0 }),
    anthropicFrame('message_delta', {
      delta: {
        stop_reason: stopReason(protocol, finish.reason),
        stop_sequence: null,
      },
      usage: anthropicUsage(finish.usage),
    }),
    anthropicFrame('message_stop'),
  ];
}

export function gatewayError(
  protocol: GatewayProtocol,
  type: string,
  message: string,
) {
  const error = { type, message };
  return protocol === 'anthropic' ? { type: 'error', error } : { error };
}
