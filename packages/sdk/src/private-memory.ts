import {
  CHAT_MEMORY_MODES,
  type ChatMemoryMode,
  type ChatMemorySettings,
  type MemoryBrief,
  type MemoryDecisionRequest,
  type MemoryDecisionResult,
  type MemoryDeletionPreview,
  type MemoryDraftRequest,
  type MemoryMeasurement,
  type MemoryQueue,
  type MemoryRecall,
} from '@kontourai/station-contracts/knowledge-memory';
import { hasCapability } from './capability.js';
import { getJson, mutateJson } from './client/http.js';
import { fetchPublicStationCapabilities } from './client/publicStationCapabilities.js';
import { rethrowDeadline } from './client/request-deadline.js';
import type { ApiRequestScope } from './query-core';

/**
 * Review, recall and brief a person's private memory
 * (`/api/knowledge/memory/*`, behind the default-off `privateMemory` setting).
 *
 * This is the public client: it speaks the HTTP routes and nothing else, and
 * never reaches the host's memory-root manager. The host decides who is
 * reviewing; a decision request carries no reviewer and no reviewer kind.
 */
export type PrivateMemoryHostSupport = 'supported' | 'unsupported' | 'unknown';

/**
 * - `supported`: the host advertises review.
 * - `unsupported`: it answered without the flag. It predates review or is a
 *   deployment that never serves it, so a call would 404 like a refusal.
 * - `unknown`: the handshake could not be read; a call reports for itself.
 */
export async function privateMemoryHostSupport(
  apiBase: string,
): Promise<PrivateMemoryHostSupport> {
  const handshake = await fetchPublicStationCapabilities(apiBase);
  if (!handshake) return 'unknown';
  return hasCapability(handshake, 'privateMemoryReview')
    ? 'supported'
    : 'unsupported';
}

export type PrivateMemoryFailure =
  /** The preview is off, there is no memory yet, or you may not read it. */
  | 'not-available'
  /** The request itself was refused as malformed. */
  | 'invalid'
  | 'unavailable';

export class PrivateMemoryRequestError extends Error {
  constructor(
    readonly failure: PrivateMemoryFailure,
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'PrivateMemoryRequestError';
  }
}

interface ClientOptions {
  apiBase: string;
  requestScope?: ApiRequestScope;
}

async function read<T>(
  response: Response,
  confirm?: (data: T) => boolean,
): Promise<T> {
  if (response.ok) {
    const body = (await response.json()) as { success?: boolean; data: T };
    if (confirm && (body?.success !== true || !confirm(body.data))) {
      throw new PrivateMemoryRequestError(
        'unavailable',
        response.status,
        'Station could not confirm the private memory change.',
      );
    }
    return body.data;
  }
  let message = 'Private memory is unavailable.';
  let code: string | undefined;
  try {
    const body = (await response.json()) as {
      success?: unknown;
      error?: unknown;
      code?: unknown;
    };
    if (typeof body.error === 'string') message = body.error;
    if (body.success === false && typeof body.code === 'string')
      code = body.code;
  } catch (error) {
    // A deadline is not "no message"; anything else keeps the generic one.
    rethrowDeadline(error);
  }
  throw new PrivateMemoryRequestError(
    response.status === 400 || response.status === 413
      ? 'invalid'
      : response.status === 403 || response.status === 404
        ? 'not-available'
        : 'unavailable',
    response.status,
    message,
    code,
  );
}

const titles = (value: unknown) =>
  Array.isArray(value) && value.every((title) => typeof title === 'string');

async function readChatMode(
  response: Response,
  expected?: ChatMemoryMode,
): Promise<ChatMemorySettings> {
  const data = await read<ChatMemorySettings>(response);
  if (
    !CHAT_MEMORY_MODES.includes(data?.mode) ||
    (expected && data.mode !== expected)
  ) {
    throw new PrivateMemoryRequestError(
      'unavailable',
      response.status,
      'Station could not confirm the private memory setting.',
    );
  }
  return { mode: data.mode };
}

export function createPrivateMemoryClient(options: ClientOptions) {
  const base = `${options.apiBase}/api/knowledge/memory`;
  const request = (signal?: AbortSignal) => ({
    ...(options.requestScope ? { requestScope: options.requestScope } : {}),
    ...(signal ? { signal } : {}),
  });
  const chat = (conversationId: string) =>
    `${base}/chats/${encodeURIComponent(conversationId)}`;
  const proposal = (id: string) =>
    `${base}/proposals/${encodeURIComponent(id)}`;
  return {
    /** Stage an operator statement for review. Keep requestKey stable until the draft changes. */
    propose: async (input: MemoryDraftRequest, signal?: AbortSignal) =>
      read<{ id: string }>(
        await mutateJson(`${base}/proposals`, 'POST', request(signal), input),
      ),
    /** Probe only on opening the picker. A partial or older host cannot honor every choice. */
    chatModes: async (signal?: AbortSignal) => {
      const data = await read<{ modes: ChatMemoryMode[] }>(
        await getJson(`${base}/chat-modes`, request(signal)),
      );
      if (
        !Array.isArray(data?.modes) ||
        !CHAT_MEMORY_MODES.every((mode) => data.modes.includes(mode))
      )
        throw new PrivateMemoryRequestError(
          'not-available',
          404,
          'Private memory choices are not supported here.',
        );
      return data.modes;
    },
    /** Private memory setting for this recorded chat, independent of chat history. */
    chatMode: async (conversationId: string, signal?: AbortSignal) =>
      readChatMode(await getJson(chat(conversationId), request(signal))),
    setChatMode: async (
      conversationId: string,
      mode: ChatMemoryMode,
      signal?: AbortSignal,
    ) =>
      readChatMode(
        await mutateJson(chat(conversationId), 'PUT', request(signal), {
          mode,
        }),
        mode,
      ),
    /** Routed changes waiting for a person, and decided ones, with their evidence. */
    queue: async (signal?: AbortSignal) =>
      read<MemoryQueue>(await getJson(`${base}/queue`, request(signal))),
    /** Marks that you opened an item, so its review time is measured. */
    open: async (itemId: string, signal?: AbortSignal) =>
      read<{ itemId: string }>(
        await mutateJson(
          `${base}/queue/${encodeURIComponent(itemId)}/open`,
          'POST',
          request(signal),
          {},
        ),
      ),
    decide: async (
      itemId: string,
      decision: MemoryDecisionRequest & { requestKey?: string },
      signal?: AbortSignal,
    ) =>
      read<MemoryDecisionResult>(
        await mutateJson(
          `${base}/queue/${encodeURIComponent(itemId)}/decision`,
          'POST',
          request(signal),
          decision,
        ),
      ),
    recall: async (query: string, limit?: number, signal?: AbortSignal) => {
      const params = new URLSearchParams({ q: query });
      if (limit) params.set('limit', String(limit));
      return read<MemoryRecall>(
        await getJson(`${base}/recall?${params}`, request(signal)),
      );
    },
    /** What deleting this memory does. Ask it right before the question. */
    deletion: async (proposalId: string, signal?: AbortSignal) =>
      read<MemoryDeletionPreview>(
        await getJson(`${proposal(proposalId)}/deletion`, request(signal)),
        (data) =>
          typeof data?.title === 'string' &&
          typeof data.revision === 'string' &&
          data.revision.length > 0 &&
          titles(data.alsoDeleted) &&
          titles(data.kept),
      ),
    /**
     * Removes the selected private memory from Station. With `cleaned: false`,
     * file cleanup is pending. On 409 with `memory_changed`, show a new
     * preview. If confirmation is lost, retry with the same revision.
     */
    remove: async (
      proposalId: string,
      revision: string,
      signal?: AbortSignal,
    ) =>
      read<{ cleaned: boolean }>(
        await mutateJson(
          `${proposal(proposalId)}?${new URLSearchParams({ revision })}`,
          'DELETE',
          request(signal),
        ),
        (data) => typeof data?.cleaned === 'boolean',
      ),
    brief: async (signal?: AbortSignal) =>
      read<MemoryBrief>(await getJson(`${base}/brief`, request(signal))),
    /** The per-run record the evals lane scores. */
    measurement: async (signal?: AbortSignal) =>
      read<MemoryMeasurement>(
        await getJson(`${base}/measurement`, request(signal)),
      ),
  };
}

export type PrivateMemoryClient = ReturnType<typeof createPrivateMemoryClient>;
