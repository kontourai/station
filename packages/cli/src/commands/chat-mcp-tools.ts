import type { ForegroundMessageReceipt } from '@kontourai/station-sdk/client';
import type { Tool } from '@modelcontextprotocol/server';
import { ProtocolError } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { ConversationTarget } from './conversation-mcp-targets.js';

export const id = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((value) => value !== '.' && value !== '..');
export const cursor = z.string().min(1).max(8192).optional();
export const limit = z.number().int().min(1).max(50).optional();
export const message = z.string().min(1).max(32000);
export const turnKey = z
  .string()
  .min(1)
  .max(128)
  .describe('A new unique key per message. Reuse only for an identical retry.');

export function turnIds(receipt: ForegroundMessageReceipt) {
  return { chatId: receipt.conversationId, turnId: receipt.providerTurnId };
}

export interface ChatRequestOptions {
  signal: AbortSignal;
  redirect: 'error';
  maxResponseBytes: number;
}

export type RegisterChatTool = <S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  run: (
    input: z.output<z.ZodObject<S>>,
    opts: ChatRequestOptions,
  ) => Promise<unknown>,
  write?: boolean,
  outputShape?: z.ZodRawShape,
) => void;

interface ChatTool {
  definition: Tool;
  run(args: unknown, signal: AbortSignal): Promise<unknown>;
}

export function chatRegistry(access: ConversationTarget['access']) {
  const tools = new Map<string, ChatTool>();
  const register: RegisterChatTool = (
    name,
    description,
    shape,
    run,
    write = false,
    outputShape = {},
  ) => {
    if (write && access !== 'control') return;
    const schema = z.strictObject(shape);
    const output = z.looseObject(outputShape);
    tools.set(name, {
      definition: {
        name,
        description,
        inputSchema: z.toJSONSchema(schema, {
          io: 'input',
        }) as Tool['inputSchema'],
        outputSchema: z.toJSONSchema(output) as Tool['outputSchema'],
        annotations: { readOnlyHint: !write },
      },
      async run(args, signal) {
        const result = schema.safeParse(args);
        if (!result.success)
          throw new ProtocolError(-32602, 'Invalid tool arguments');
        return run(result.data, {
          signal,
          redirect: 'error',
          maxResponseBytes: 2 * 1024 * 1024,
        });
      },
    });
  };
  return { tools, register };
}
