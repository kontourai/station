import { isDeepStrictEqual } from 'node:util';
import { isWellFormedUnicode } from '@kontourai/station-contracts/task-graph';
import { generateText } from 'ai';
import { z } from 'zod/v3';
import { DEFAULT_OLLAMA_BASE_URL } from '../../constants.js';
import { readBoundedRequestBodyBytes } from '../../security/bounded-request-body.js';
import { createSharedOllamaModel } from './framework-model-factory.js';

export interface SharedOllamaInput {
  readonly modelId: string;
  readonly instructions: string;
  readonly messages: readonly { role: 'user' | 'assistant'; content: string }[];
  current(): boolean;
  readonly signal: AbortSignal;
}

const endpoint = `${DEFAULT_OLLAMA_BASE_URL}/v1/chat/completions`;
const maxTokens = 2048;
const maxMessages = 128;
const historyBytes = 96 * 1024;
const text = (bytes: number) =>
  z
    .string()
    .min(1)
    .max(bytes)
    .refine(
      (value) =>
        isWellFormedUnicode(value) && Buffer.byteLength(value) <= bytes,
    );
const approvedInput = z
  .object({
    modelId: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/)
      .refine((value) => !/[:-]cloud$/i.test(value)),
    instructions: text(32 * 1024),
    messages: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant']),
            content: text(historyBytes),
          })
          .strict(),
      )
      .min(1)
      .max(maxMessages),
  })
  .strict();
const completion = z.object({
  model: z.string(),
  choices: z.tuple([
    z.object({
      finish_reason: z.literal('stop'),
      message: z
        .object({
          role: z.literal('assistant'),
          content: text(16 * 1024),
          // Thinking models can include a separate private reasoning trace.
          // Validate its shape but never pass it to the SDK or room history.
          reasoning: z.string().optional(),
        })
        .strict(),
    }),
  ]),
});

function refuse(): never {
  throw new Error('Shared model request unavailable.');
}

function serializeTurn(value: Omit<SharedOllamaInput, 'signal' | 'current'>) {
  if (!Array.isArray(value.messages) || value.messages.length > maxMessages)
    refuse();
  const { modelId, instructions, messages } = approvedInput.parse(value);
  if (
    messages.at(-1)?.role !== 'user' ||
    messages.reduce(
      (bytes, entry) => bytes + Buffer.byteLength(entry.content),
      0,
    ) > historyBytes
  )
    refuse();

  // Pin the installed SDK's serialization, including every option. An SDK
  // upgrade changing this shape needs an explicit review before dispatch.
  const body = JSON.stringify({
    model: modelId,
    max_tokens: maxTokens,
    messages: [{ role: 'system', content: instructions }, ...messages],
  });
  if (Buffer.byteLength(body) > 192 * 1024) refuse();
  return { modelId, instructions, messages, body };
}

export function fitsSharedOllamaTurn(
  value: Omit<SharedOllamaInput, 'signal' | 'current'>,
): boolean {
  try {
    serializeTurn(value);
    return true;
  } catch {
    return false;
  }
}

/** Only the approved plain-text turn crosses this boundary. Failure never
 * returns an SDK error, partial output, or a retryable provider response. */
export async function generateSharedOllamaText(
  input: SharedOllamaInput,
  allowDispatch?: () => boolean,
): Promise<string | { kind: 'withheld' }> {
  let canSend = false;
  let withheld = false;
  try {
    const { current, signal, ...value } = input;
    if (signal.aborted || current() !== true) refuse();
    const { modelId, instructions, messages, body } = serializeTurn(value);
    const send = globalThis.fetch;
    let delivered: string | undefined;
    const guardedFetch: typeof fetch = async (url, init) => {
      if (!canSend) refuse();
      canSend = false;
      if (
        url !== endpoint ||
        init?.method !== 'POST' ||
        init.signal !== signal ||
        init.body !== body ||
        Object.keys(init).some(
          (key) => !['headers', 'method', 'signal', 'body'].includes(key),
        )
      )
        refuse();
      const headers = new Headers(init.headers);
      if (
        headers.get('content-type') !== 'application/json' ||
        [...headers.keys()].some(
          (key) => key !== 'content-type' && key !== 'user-agent',
        )
      )
        refuse();

      // SDK argument preparation has completed. No awaited work, inherited
      // headers, redirects or mutable request options after the live check.
      if (
        model.provider !== 'ollama.chat' ||
        model.modelId !== modelId ||
        input.signal !== signal ||
        input.modelId !== modelId ||
        input.instructions !== instructions ||
        !isDeepStrictEqual(input.messages, messages) ||
        current() !== true ||
        signal.aborted
      )
        refuse();
      // Only this single-use, pre-fetch refusal proves no request escaped.
      // Never infer that from an SDK error, timeout or missing response.
      if (allowDispatch && allowDispatch() !== true) {
        withheld = true;
        refuse();
      }
      const response = await send(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal,
        redirect: 'error',
        credentials: 'omit',
      });
      if (
        response.status !== 200 ||
        response.redirected ||
        (response.url && response.url !== endpoint)
      ) {
        await response.body?.cancel();
        // Preserve a failed HTTP status for the SDK's retry policy without
        // passing through provider error text, destinations or credentials.
        if (response.status >= 400)
          return new Response(null, { status: response.status });
        refuse();
      }
      const read = await readBoundedRequestBodyBytes(
        response,
        128 * 1024,
        signal,
      );
      if (read.status !== 'ok') refuse();
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes);
      const parsed = completion.parse(JSON.parse(raw));
      if (parsed.model !== modelId) refuse();
      delivered = parsed.choices[0].message.content;
      return Response.json({
        model: modelId,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: delivered },
          },
        ],
      });
    };

    const model = createSharedOllamaModel(modelId, guardedFetch);
    if (model.provider !== 'ollama.chat' || model.modelId !== modelId) refuse();
    canSend = true;
    const result = await generateText({
      model,
      system: instructions,
      messages,
      abortSignal: signal,
      maxRetries: 0,
      maxOutputTokens: maxTokens,
    });
    if (
      !delivered ||
      result.finishReason !== 'stop' ||
      result.content.length !== 1 ||
      result.content[0]?.type !== 'text' ||
      result.text !== delivered ||
      signal.aborted ||
      current() !== true
    )
      refuse();
    return delivered;
  } catch {
    if (withheld) return { kind: 'withheld' };
    refuse();
  } finally {
    canSend = false;
  }
}

/** Inspect the same loopback server as dispatch. Do not load a model, follow
 * redirects or count an Ollama cloud entry as installed local compute. */
export async function installedSharedOllamaModels(
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  return new Set((await installedLocalOllamaInventory(signal)).keys());
}

/** Bind local runs to the reported artifact as well as the user-facing tag. */
export async function installedLocalOllamaInventory(signal: AbortSignal) {
  const empty = new Map<string, string>();
  try {
    const url = `${DEFAULT_OLLAMA_BASE_URL}/api/tags`;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      signal: bounded,
    });
    if (
      !response.ok ||
      response.redirected ||
      (response.url && response.url !== url)
    ) {
      await response.body?.cancel();
      return empty;
    }
    const read = await readBoundedRequestBodyBytes(
      response,
      512 * 1024,
      bounded,
    );
    if (read.status !== 'ok' || bounded.aborted) return empty;
    const result = z
      .object({
        models: z
          .array(
            z.object({
              name: z.string(),
              model: z.string(),
              size: z.number().positive(),
              digest: z.unknown().optional(),
              remote_host: z.unknown().optional(),
              remote_model: z.unknown().optional(),
            }),
          )
          .max(1024),
      })
      .parse(
        JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(read.bytes),
        ),
      );
    // Never treat a conflicting pair of local and remote rows as local.
    const seen = new Set<string>();
    const duplicate = new Set<string>();
    for (const { name } of result.models) {
      if (seen.has(name)) duplicate.add(name);
      seen.add(name);
    }
    return new Map(
      result.models
        .filter(
          (entry) =>
            !duplicate.has(entry.name) &&
            entry.name === entry.model &&
            entry.remote_host === undefined &&
            entry.remote_model === undefined &&
            !/[:-]cloud$/i.test(entry.name),
        )
        .map(
          (entry) =>
            [
              entry.name,
              typeof entry.digest === 'string' ? entry.digest : '',
            ] as const,
        ),
    );
  } catch {
    return empty;
  }
}
