import type { ConversationOpenResolution } from '@kontourai/station-contracts/orchestration';
import { parseConversationOpenResolution } from './client/conversation-open-parser';
import { authenticatedFetch, type ClientRequestOptions } from './client/http';
import { StationRequestTimeoutError } from './client/request-deadline';
import { resolveApiBase } from './query-core';

/**
 * Resolve an inventory selection before creating a local chat tab. The result
 * is total; callers render read-only recovery from its status rather than
 * guessing a Session from the selected Agent's provider.
 */
export async function resolveConversationOpen(
  conversationId: string,
  apiBase?: string,
  options?: Pick<ClientRequestOptions, 'signal' | 'timeoutMs' | 'requestScope'>,
): Promise<ConversationOpenResolution> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  let response: Response;
  try {
    response = await authenticatedFetch(
      `${resolvedApiBase}/api/conversations/${encodeURIComponent(conversationId)}/open`,
      options,
    );
  } catch (cause) {
    throw conversationOpenResolutionError('network', cause);
  }
  let result: { success?: unknown; data?: unknown; error?: unknown };
  try {
    result = (await response.json()) as typeof result;
  } catch (cause) {
    // A deadline mid-body is a network failure, as it is before the headers.
    if (cause instanceof StationRequestTimeoutError)
      throw conversationOpenResolutionError('network', cause);
    throw conversationOpenResolutionError('invalid-response', cause);
  }
  if (!response.ok || result.success !== true) {
    throw conversationOpenResolutionError(
      response.status === 404 ? 'not-found' : 'rejected',
      typeof result.error === 'string' ? result.error : undefined,
    );
  }
  if (!parseConversationOpenResolution(result.data)) {
    throw conversationOpenResolutionError('invalid-response');
  }
  return result.data;
}

/** A caller-visible open failure; never turn a transport/parser failure into an empty chat. */
export type ConversationOpenResolutionFailure = Error & {
  kind: 'network' | 'not-found' | 'rejected' | 'invalid-response';
  cause?: unknown;
};

function conversationOpenResolutionError(
  kind: ConversationOpenResolutionFailure['kind'],
  cause?: unknown,
): ConversationOpenResolutionFailure {
  const error = new Error(
    typeof cause === 'string'
      ? cause
      : `Conversation open resolution failed: ${kind}`,
  ) as ConversationOpenResolutionFailure;
  error.kind = kind;
  if (cause !== undefined && typeof cause !== 'string') error.cause = cause;
  return error;
}
