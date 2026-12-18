import type { FOREGROUND_MESSAGE_INDETERMINATE_CODE } from '@kontourai/station-contracts/orchestration';
import { _getApiBase, _resolveAgent, getPluginHeaders } from './api-core';
import { StationHttpError } from './client/api-error-message';
import { rethrowDeadline } from './client/request-deadline';
import type { ChatAttachmentInput } from './query-domains/chatRuntimeTypes';
import { telemetry } from './telemetry';

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOperationResponse(value: unknown, defaultError: string): unknown {
  if (!isJsonRecord(value) || value.success !== true) {
    const message =
      isJsonRecord(value) &&
      typeof value.error === 'string' &&
      value.error.length > 0
        ? value.error
        : defaultError;
    throw new Error(message);
  }

  return value.response;
}

export class NativeInvocationIndeterminateError extends Error {
  readonly code:
    | 'native_invocation_indeterminate'
    | 'native_invocation_partial';
  readonly outcome = 'indeterminate' as const;
  readonly retryable = false as const;

  constructor(
    message: string,
    readonly runId?: string,
    readonly relatedRunIds: string[] = [],
    readonly structureOutcome?: 'not_started' | 'indeterminate',
    code:
      | 'native_invocation_indeterminate'
      | 'native_invocation_partial' = 'native_invocation_indeterminate',
  ) {
    super(message);
    this.name = 'NativeInvocationIndeterminateError';
    this.code = code;
  }
}

/** Complete non-OK HTTP envelopes remain ordinary SDK errors. */
const receivedInvokeResponseErrors = new WeakSet<Error>();

function receivedInvokeResponseError(message: string): Error {
  const error = new Error(message);
  receivedInvokeResponseErrors.add(error);
  return error;
}

function isReceivedInvokeResponseError(error: unknown): boolean {
  return error instanceof Error && receivedInvokeResponseErrors.has(error);
}

function nativeInvocationIndeterminate(
  value: unknown,
): NativeInvocationIndeterminateError | undefined {
  if (
    !isJsonRecord(value) ||
    (value.code !== 'native_invocation_indeterminate' &&
      value.code !== 'native_invocation_partial') ||
    value.outcome !== 'indeterminate'
  ) {
    return undefined;
  }
  const relatedRunIds = Array.isArray(value.relatedRunIds)
    ? value.relatedRunIds.filter(
        (runId): runId is string =>
          typeof runId === 'string' && runId.length > 0,
      )
    : [];
  return new NativeInvocationIndeterminateError(
    typeof value.error === 'string' && value.error.length > 0
      ? value.error
      : 'The provider invocation may have started. Do not retry automatically.',
    typeof value.runId === 'string' && value.runId.length > 0
      ? value.runId
      : undefined,
    relatedRunIds,
    value.structureOutcome === 'not_started' ||
      value.structureOutcome === 'indeterminate'
      ? value.structureOutcome
      : undefined,
    value.code,
  );
}

function isDefiniteNativeInvokeConflict(value: unknown): boolean {
  if (
    !isJsonRecord(value) ||
    value.success !== false ||
    typeof value.error !== 'string' ||
    value.error.length === 0
  ) {
    return false;
  }
  // Any remnant of the uncertainty envelope means a proxy may have removed
  // the facts needed to distinguish a definite conflict from provider work.
  return !(
    (typeof value.code === 'string' &&
      value.code.startsWith('native_invocation_')) ||
    'outcome' in value ||
    'runId' in value ||
    'relatedRunIds' in value ||
    'structureOutcome' in value
  );
}

async function requireInvokeResponse(
  response: Response,
  fallback: string,
): Promise<unknown> {
  if (!response.ok) {
    // A received non-OK status is definite even when a proxy stripped or
    // replaced the JSON body. Only the explicit 409 uncertainty envelope is
    // allowed to change that classification.
    let value: unknown;
    try {
      value = await response.json();
    } catch (error) {
      rethrowDeadline(error);
      if (response.status === 409) {
        throw new NativeInvocationIndeterminateError(
          'The provider invocation may have started. Do not retry automatically.',
        );
      }
      throw receivedInvokeResponseError(fallback);
    }
    const indeterminate =
      response.status === 409
        ? nativeInvocationIndeterminate(value)
        : undefined;
    if (indeterminate) throw indeterminate;
    if (response.status === 409 && !isDefiniteNativeInvokeConflict(value)) {
      // A 409 is shared by ordinary conflicts and post-boundary uncertainty.
      // Without a complete definite-conflict envelope, response loss cannot
      // prove no provider effect happened.
      throw new NativeInvocationIndeterminateError(
        'The provider invocation may have started. Do not retry automatically.',
      );
    }
    throw receivedInvokeResponseError(
      isJsonRecord(value) && typeof value.error === 'string'
        ? value.error
        : fallback,
    );
  }
  const value: unknown = await response.json();
  const indeterminate = nativeInvocationIndeterminate(value);
  if (indeterminate) throw indeterminate;
  if (!isJsonRecord(value) || value.success !== true) {
    throw new Error(`${fallback}: invalid response`);
  }
  return value;
}

async function readArrayResponse(
  response: Response,
  resource: string,
): Promise<any[]> {
  const value: unknown = await response.json();
  if (!Array.isArray(value)) {
    throw new Error(`Failed to fetch ${resource}: invalid response`);
  }
  return value;
}

/**
 * Options for {@link sendMessage}. `POST /agents/:slug/invoke` runs one
 * Station-engine turn with no conversation, so it takes only a model.
 */
export interface SendMessageOptions {
  model?: string;
}

/** What `POST /agents/:slug/invoke` returned for {@link sendMessage}. */
export interface SendMessageResult {
  /** The Agent's reply text. */
  text: string;
  /** The native invocation record; older servers omit it. */
  runId?: string;
}

/**
 * Options for {@link streamMessage}, mapped onto the
 * `POST /api/agents/:slug/chat` request.
 */
export interface StreamMessageOptions {
  model?: string;
  /** Continue this conversation; omit it to start a new one. */
  conversationId?: string;
  /** The conversation owner the route records; defaults to the signed-in user. */
  userId?: string;
  /** Files sent as file parts of the user message. */
  attachments?: ChatAttachmentInput[];
  /** Each reply text delta, in order. */
  onChunk?: (text: string) => void;
  /** Called once Station ended the turn, with the same value the call resolves to. */
  onComplete?: (result: StreamMessageResult) => void;
  /** Called once with the error the call rejects with. */
  onError?: (error: Error) => void;
}

/** What {@link streamMessage} observed on the chat stream. */
export interface StreamMessageResult {
  /** Every text delta, joined. */
  text: string;
  /** The conversation the turn ran in; set for a new conversation. */
  conversationId?: string;
  /** The turn key Station assigned (`X-Station-Client-Turn-Id`). */
  clientTurnId?: string;
  finishReason?: string;
}

/**
 * The chat stream failed after Station accepted the request: an `error`
 * frame, a malformed frame, or a body that ended before `[DONE]`.
 */
export class StreamMessageError extends Error {
  readonly code?: string;
  readonly statusCode?: number;

  constructor(
    message: string,
    details: { code?: string; statusCode?: number } = {},
  ) {
    super(message);
    this.name = 'StreamMessageError';
    this.code = details.code;
    this.statusCode = details.statusCode;
  }
}

export interface InvokeOptions {
  prompt: string;
  schema?: any;
  tools?: string[];
  maxSteps?: number;
  model?: string;
  structureModel?: string;
  system?: string;
}

/** Additive direct-invoke observation receipt; older servers omit `runId`. */
export interface InvokeRunReceipt<T = unknown> {
  response: T;
  runId?: string;
  relatedRunIds?: string[];
}

export async function createChatSession(
  _agentSlug: string,
  _sessionId: string,
  _title?: string,
): Promise<void> {
  throw new Error('createChatSession must be implemented by core app');
}

export async function sendMessage(
  agentSlug: string,
  content: string,
  options: SendMessageOptions = {},
): Promise<SendMessageResult> {
  const start = performance.now();
  let requestSubmitted = false;
  try {
    const apiBase = await _getApiBase();
    const resolvedAgent = _resolveAgent(agentSlug);
    requestSubmitted = true;
    const response = await fetch(
      `${apiBase}/agents/${encodeURIComponent(resolvedAgent)}/invoke`,
      {
        method: 'POST',
        headers: getPluginHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          input: content,
          ...(options.model ? { model: options.model } : {}),
        }),
      },
    );

    const envelope = await requireInvokeResponse(
      response,
      `Failed to send message: ${response.statusText}`,
    );
    if (!isJsonRecord(envelope) || typeof envelope.response !== 'string') {
      throw receivedInvokeResponseError(
        'Failed to send message: invalid response',
      );
    }
    const result: SendMessageResult = {
      text: envelope.response,
      ...(typeof envelope.runId === 'string' && envelope.runId.length > 0
        ? { runId: envelope.runId }
        : {}),
    };
    telemetry.track('sdk.sendMessage', {
      duration_ms: Math.round(performance.now() - start),
      status: 'ok',
    });
    return result;
  } catch (err) {
    telemetry.track('sdk.sendMessage', {
      duration_ms: Math.round(performance.now() - start),
      status: 'error',
    });
    if (
      err instanceof NativeInvocationIndeterminateError ||
      isReceivedInvokeResponseError(err)
    )
      throw err;
    // Same boundary as invokeAgent: once fetch was entered, a lost response
    // cannot prove the provider did not start.
    if (requestSubmitted) {
      throw new NativeInvocationIndeterminateError(
        'The invocation response was unavailable. The provider may have started; do not retry automatically.',
      );
    }
    throw err;
  }
}

/**
 * The `POST /api/agents/:slug/chat` body for one user turn: the same shape
 * `chatRuntimeStream`'s `buildConversationTurnPayload` sends. Restated, not
 * imported: the application shell loads this module, and importing chat code
 * here reorders the shell's entry chunk, which the Cold Home first-paint
 * check refuses even when no byte of code is added.
 */
function streamMessageBody(
  content: string,
  options: StreamMessageOptions,
): Record<string, unknown> {
  const attachments = options.attachments ?? [];
  const input =
    attachments.length === 0
      ? content
      : [
          {
            id: `msg-${Date.now()}`,
            role: 'user',
            parts: [
              ...(content ? [{ type: 'text', text: content }] : []),
              ...attachments.map((attachment) => ({
                type: 'file',
                url: attachment.data,
                mediaType: attachment.type,
              })),
            ],
          },
        ];
  return {
    input,
    options: {
      ...(options.userId ? { userId: options.userId } : {}),
      ...(options.conversationId
        ? { conversationId: options.conversationId }
        : {}),
      ...(options.model ? { model: options.model } : {}),
    },
  };
}

/**
 * The contract's indeterminate refusal code, spelled out but typed against
 * the contract constant so a change there fails typecheck. A value import
 * would make this lazy chunk request the constant from the entry chunk ahead
 * of the shell, renaming the entry chunk's exports, which the Cold Home
 * first-paint check refuses.
 */
const INDETERMINATE_CODE: typeof FOREGROUND_MESSAGE_INDETERMINATE_CODE =
  'foreground_message_indeterminate';

/**
 * The error for a refused chat request: a `StationHttpError` carrying the
 * route's message, `code`, `details` and, for a keyed turn the agent may
 * already have run (#3581), `outcome: 'indeterminate'`. Not `ChatHttpError`,
 * whose module this shell module must not import (see above); `ChatHttpError`
 * extends `StationHttpError`, so one catch handles both.
 */
async function streamMessageRefusal(
  response: Response,
): Promise<StationHttpError> {
  try {
    const body = (await response.json()) as {
      error?: unknown;
      code?: unknown;
      details?: unknown;
      outcome?: unknown;
    } | null;
    const serverMessage =
      body && typeof body.error === 'string' && body.error.length > 0
        ? body.error
        : undefined;
    const code =
      body && typeof body.code === 'string' && body.code.length > 0
        ? body.code
        : undefined;
    const error = new StationHttpError(response.status, serverMessage, {
      code,
      details: body?.details ?? undefined,
    });
    if (
      code === INDETERMINATE_CODE &&
      body?.outcome === 'indeterminate'
    )
      return Object.assign(error, { outcome: 'indeterminate' as const });
    return error;
  } catch (error) {
    rethrowDeadline(error);
    return new StationHttpError(response.status, undefined);
  }
}

/** One `data:` frame of the chat stream that this helper reads. */
type ChatStreamFrame = {
  type?: unknown;
  text?: unknown;
  conversationId?: unknown;
  finishReason?: unknown;
  errorText?: unknown;
  code?: unknown;
  statusCode?: unknown;
};

function readChatStreamFrame(data: string): ChatStreamFrame {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    throw new StreamMessageError('The message stream sent a malformed frame.');
  }
  if (!isJsonRecord(value)) {
    throw new StreamMessageError('The message stream sent a malformed frame.');
  }
  return value;
}

/** What the chat stream has said so far about the turn. */
type ChatStreamState = {
  text: string;
  conversationId?: string;
  finishReason?: string;
  // Station follows an `error` frame with `[DONE]`; reading on to it lets
  // the route settle its turn instead of seeing the connection dropped.
  turnError?: StreamMessageError;
};

function chatStreamFrameError(frame: ChatStreamFrame): StreamMessageError {
  return new StreamMessageError(
    typeof frame.errorText === 'string' && frame.errorText
      ? frame.errorText
      : 'The agent turn failed.',
    {
      ...(typeof frame.code === 'string' ? { code: frame.code } : {}),
      ...(typeof frame.statusCode === 'number'
        ? { statusCode: frame.statusCode }
        : {}),
    },
  );
}

function applyChatStreamFrame(
  state: ChatStreamState,
  frame: ChatStreamFrame,
  onChunk: StreamMessageOptions['onChunk'],
): void {
  if (state.turnError) return;
  if (frame.type === 'text-delta' && typeof frame.text === 'string') {
    state.text += frame.text;
    onChunk?.(frame.text);
  } else if (
    (frame.type === 'conversation-started' || frame.type === 'conversation') &&
    typeof frame.conversationId === 'string'
  ) {
    state.conversationId = frame.conversationId;
  } else if (
    frame.type === 'finish' &&
    typeof frame.finishReason === 'string'
  ) {
    state.finishReason = frame.finishReason;
  } else if (frame.type === 'error') {
    state.turnError = chatStreamFrameError(frame);
  }
}

/** Applies each `data:` frame until `[DONE]`; true once `[DONE]` arrived. */
function applyChatStreamLines(
  state: ChatStreamState,
  lines: string[],
  onChunk: StreamMessageOptions['onChunk'],
): boolean {
  for (const line of lines) {
    // Keepalive and turn-key comments are not `data:` frames.
    if (!line.startsWith('data: ')) continue;
    const data = line.slice(6);
    if (data === '[DONE]') return true;
    applyChatStreamFrame(state, readChatStreamFrame(data), onChunk);
  }
  return false;
}

/** Reads the chat stream to `[DONE]`, failing the turn it did not finish. */
async function readChatStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  state: ChatStreamState,
  onChunk: StreamMessageOptions['onChunk'],
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  let ended = false;
  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) {
        ended = true;
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      finished = applyChatStreamLines(state, lines, onChunk);
    }
  } finally {
    if (!finished && !ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (state.turnError) throw state.turnError;
  if (!finished) {
    throw new StreamMessageError(
      'The message stream ended before Station finished the turn.',
    );
  }
}

export async function streamMessage(
  agentSlug: string,
  content: string,
  options: StreamMessageOptions = {},
): Promise<StreamMessageResult> {
  const start = performance.now();
  try {
    const apiBase = await _getApiBase();
    const resolvedAgent = _resolveAgent(agentSlug);
    const response = await fetch(
      `${apiBase}/api/agents/${encodeURIComponent(resolvedAgent)}/chat`,
      {
        method: 'POST',
        headers: getPluginHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(streamMessageBody(content, options)),
      },
    );

    if (!response.ok) throw await streamMessageRefusal(response);

    const reader = response.body?.getReader();
    if (!reader) {
      throw new StreamMessageError('The message stream has no body.');
    }
    const state: ChatStreamState = {
      text: '',
      conversationId: options.conversationId,
    };
    await readChatStream(reader, state, options.onChunk);

    const clientTurnId = response.headers.get('X-Station-Client-Turn-Id');
    const result: StreamMessageResult = {
      text: state.text,
      ...(state.conversationId ? { conversationId: state.conversationId } : {}),
      ...(clientTurnId ? { clientTurnId } : {}),
      ...(state.finishReason ? { finishReason: state.finishReason } : {}),
    };
    telemetry.track('sdk.streamMessage', {
      duration_ms: Math.round(performance.now() - start),
      status: 'ok',
    });
    options.onComplete?.(result);
    return result;
  } catch (err) {
    telemetry.track('sdk.streamMessage', {
      duration_ms: Math.round(performance.now() - start),
      status: 'error',
    });
    const error = err instanceof Error ? err : new Error(String(err));
    options.onError?.(error);
    throw error;
  }
}

export async function invokeAgent(
  agentSlug: string,
  content: string,
  options: {
    model?: string;
    conversationId?: string;
    userId?: string;
    attachments?: Array<{
      type: string;
      content: string;
      mimeType?: string;
    }>;
    schema?: any;
  } = {},
): Promise<any> {
  const start = performance.now();
  let requestSubmitted = false;
  try {
    const apiBase = await _getApiBase();
    const resolvedAgent = _resolveAgent(agentSlug);
    requestSubmitted = true;
    const response = await fetch(
      `${apiBase}/agents/${encodeURIComponent(resolvedAgent)}/invoke`,
      {
        method: 'POST',
        headers: getPluginHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          input: content,
          schema: options.schema,
          options: {
            model: options.model,
            conversationId: options.conversationId,
            userId: options.userId,
          },
          attachments: options.attachments,
        }),
      },
    );

    const result = await requireInvokeResponse(
      response,
      `Failed to invoke agent: ${response.statusText}`,
    );
    telemetry.track('sdk.invokeAgent', {
      duration_ms: Math.round(performance.now() - start),
      status: 'ok',
    });
    return result;
  } catch (err) {
    telemetry.track('sdk.invokeAgent', {
      duration_ms: Math.round(performance.now() - start),
      status: 'error',
    });
    if (
      err instanceof NativeInvocationIndeterminateError ||
      isReceivedInvokeResponseError(err)
    )
      throw err;
    // Once fetch has been entered, a transport/JSON failure cannot prove the
    // server did not cross its provider boundary. There is no pre-existing
    // direct-invoke request identity to look up, so retain that limitation
    // rather than encouraging an automatic retry.
    if (requestSubmitted) {
      throw new NativeInvocationIndeterminateError(
        'The invocation response was unavailable. The provider may have started; do not retry automatically.',
      );
    }
    throw err;
  }
}

export async function callTool(
  agentSlug: string,
  toolName: string,
  toolArgs: any = {},
): Promise<any> {
  const start = performance.now();
  try {
    const apiBase = await _getApiBase();
    const resolvedAgent = _resolveAgent(agentSlug);
    const response = await fetch(
      `${apiBase}/agents/${encodeURIComponent(resolvedAgent)}/tools/${encodeURIComponent(toolName)}`,
      {
        method: 'POST',
        headers: getPluginHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(toolArgs),
      },
    );

    if (response.status === 404) {
      // The tool route only knows active agents. An installed agent without
      // a model can exist in the catalog and still get this response.
      const body: unknown = await response.json().catch(() => null);
      if (isJsonRecord(body) && body.error === 'Agent not found') {
        throw new Error(
          'This agent is unavailable. Check its setup in Agents.',
        );
      }
    }
    if (!response.ok) {
      throw new Error(`Tool call failed: ${response.statusText}`);
    }

    const data: unknown = await response.json();
    const toolResponse = readOperationResponse(data, 'Tool call failed');

    telemetry.track('sdk.callTool', {
      duration_ms: Math.round(performance.now() - start),
      status: 'ok',
    });
    return toolResponse;
  } catch (err) {
    telemetry.track('sdk.callTool', {
      duration_ms: Math.round(performance.now() - start),
      status: 'error',
    });
    throw err;
  }
}

export async function invoke(options: InvokeOptions): Promise<any> {
  return (await invokeWithRunReceipt(options)).response;
}

/**
 * New observation-aware companion to {@link invoke}. The original method
 * deliberately continues returning the raw response for extension version
 * compatibility; callers that need `/runs` correlation opt into this shape.
 */
export async function invokeWithRunReceipt(
  options: InvokeOptions,
): Promise<InvokeRunReceipt> {
  const start = performance.now();
  let requestSubmitted = false;
  try {
    const apiBase = await _getApiBase();
    requestSubmitted = true;
    const response = await fetch(`${apiBase}/invoke`, {
      method: 'POST',
      headers: getPluginHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(options),
    });

    const data = await requireInvokeResponse(
      response,
      `Failed to invoke: ${response.statusText}`,
    );
    if (!isJsonRecord(data) || data.success !== true) {
      readOperationResponse(data, 'Invoke failed');
      throw new Error('Invoke failed');
    }
    const invokeResponse: InvokeRunReceipt = {
      response: data.response,
      ...(typeof data.runId === 'string' && data.runId.length > 0
        ? { runId: data.runId }
        : {}),
      ...(Array.isArray(data.relatedRunIds) &&
      data.relatedRunIds.every(
        (runId): runId is string =>
          typeof runId === 'string' && runId.length > 0,
      )
        ? { relatedRunIds: data.relatedRunIds }
        : {}),
    };

    telemetry.track('sdk.invoke', {
      duration_ms: Math.round(performance.now() - start),
      status: 'ok',
    });
    return invokeResponse;
  } catch (err) {
    telemetry.track('sdk.invoke', {
      duration_ms: Math.round(performance.now() - start),
      status: 'error',
    });
    if (
      err instanceof NativeInvocationIndeterminateError ||
      isReceivedInvokeResponseError(err)
    )
      throw err;
    if (requestSubmitted) {
      throw new NativeInvocationIndeterminateError(
        'The invocation response was unavailable. The provider may have started; do not retry automatically.',
      );
    }
    throw err;
  }
}

export async function fetchAgents(): Promise<any[]> {
  const apiBase = await _getApiBase();
  const response = await fetch(`${apiBase}/agents`, {
    headers: getPluginHeaders(),
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch agents: ${response.statusText}`);
  }

  return readArrayResponse(response, 'agents');
}

export async function fetchConversations(agentSlug?: string): Promise<any[]> {
  const apiBase = await _getApiBase();
  const resolvedAgent = agentSlug ? _resolveAgent(agentSlug) : undefined;
  const url = resolvedAgent
    ? `${apiBase}/agents/${encodeURIComponent(resolvedAgent)}/conversations`
    : `${apiBase}/conversations`;

  const response = await fetch(url, {
    headers: getPluginHeaders(),
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch conversations: ${response.statusText}`);
  }

  return readArrayResponse(response, 'conversations');
}

export async function fetchConversationMessages(
  conversationId: string,
): Promise<any[]> {
  const apiBase = await _getApiBase();
  const response = await fetch(
    `${apiBase}/conversations/${conversationId}/messages`,
    { headers: getPluginHeaders() },
  );

  if (!response.ok) {
    throw new Error(`Failed to fetch messages: ${response.statusText}`);
  }

  return readArrayResponse(response, 'messages');
}

export async function fetchConfig(): Promise<any> {
  const apiBase = await _getApiBase();
  const response = await fetch(`${apiBase}/config/app`, {
    headers: getPluginHeaders(),
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch config: ${response.statusText}`);
  }

  return response.json();
}
