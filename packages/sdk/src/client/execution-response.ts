import { FOREGROUND_MESSAGE_INDETERMINATE_CODE } from '@kontourai/station-contracts/orchestration';
import { parsePeerChatTargetRefusal } from '@kontourai/station-contracts/peer-chat';
import { envelopeError } from './api-error-message';
import { ChatHttpError } from './chatHttpError';
import type { ClientRequestOptions } from './http';
import { rethrowDeadline } from './request-deadline';
import { hasStationEnvelopeMarker, isStationAnswer } from './station-envelope';

/** A refused execution request, marked with whether Station answered it. */
export function chatRefusal(
  response: Response,
  body: unknown,
  fallback: string,
  binding?: {
    apiBase: string;
    mutationKey?: string;
    opts?: ClientRequestOptions;
  },
): ChatHttpError {
  const relay =
    binding &&
    /\/api\/environments\/peers\/([^/]+)\/chat-api$/.exec(binding.apiBase);
  const observation =
    relay &&
    binding?.opts?.requestScope &&
    response.status === 424 &&
    hasStationEnvelopeMarker(response)
      ? parsePeerChatTargetRefusal(body, {
          environmentId: decodeURIComponent(relay[1]!),
          mutationKey: binding.mutationKey,
        })
      : null;
  const stationEnvelope = relay
    ? !!observation ||
      (hasStationEnvelopeMarker(response) &&
        [401, 403].includes(response.status))
    : isStationAnswer(response, body);
  return new ChatHttpError(
    envelopeError(response, body, fallback),
    stationEnvelope,
  );
}

/**
 * The parsed body. A failure whose body is not JSON (a proxy's HTML 502)
 * throws a `ChatHttpError` with the status it arrived under (#2708); an
 * unreadable 2xx is a protocol failure and rethrows the parse error.
 */
export async function readExecutionBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    rethrowDeadline(error);
    if (!response.ok) {
      const failed = `Execution API error: ${response.status}`;
      throw chatRefusal(response, undefined, failed);
    }
    throw error;
  }
}

export function providerTurnIdentityUnavailable(
  message: string,
): ChatHttpError & {
  outcome: 'indeterminate';
} {
  const error = new ChatHttpError(
    409,
    message,
    FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  ) as ChatHttpError & { outcome: 'indeterminate' };
  error.outcome = 'indeterminate';
  return error;
}
