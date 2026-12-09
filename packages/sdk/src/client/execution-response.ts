import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  type ConversationInboxQueuedReceipt,
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  type ForegroundMessageIndeterminate,
} from '@kontourai/station-contracts/orchestration';
import { parsePeerChatTargetRefusal } from '@kontourai/station-contracts/peer-chat';
import { CLIENT_TURN_IN_FLIGHT_CODE } from '@kontourai/station-contracts/provider';
import { envelopeError, readEnvelopeFailure } from './api-error-message';
import { ChatHttpError } from './chatHttpError';
import type { ForegroundMessageReceipt } from './execution';
import {
  ForegroundMessageIndeterminateError,
  ForegroundMessageQueuedError,
  providerTurnIdentityUnavailable,
} from './execution-errors';
import type { ClientRequestOptions } from './http';
import { hasStationEnvelopeMarker, isStationAnswer } from './station-envelope';

/** A refused execution request, marked with whether Station answered it. */
export function executionRefusal(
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
  const failure = envelopeError(response, body, fallback);
  const needsMarker =
    failure.code === MODEL_PROVIDER_AMBIGUOUS_CODE ||
    failure.code === CLIENT_TURN_IN_FLIGHT_CODE;
  const stationEnvelope = relay
    ? !!observation ||
      (hasStationEnvelopeMarker(response) &&
        [401, 403].includes(response.status))
    : isStationAnswer(response, body) &&
      (!needsMarker ||
        (!response.redirected &&
          hasStationEnvelopeMarker(response) &&
          typeof body === 'object' &&
          body !== null &&
          'success' in body &&
          body.success === false &&
          !('outcome' in body)));
  return new ChatHttpError(failure, stationEnvelope);
}

type ForegroundRefusalBody = {
  code?: string;
  outcome?: unknown;
  receipt?: unknown;
  receiptStatus?: unknown;
  session?: unknown;
};

function indeterminateDetail(
  result: ForegroundRefusalBody,
): ForegroundMessageIndeterminate | null {
  if (
    result.code !== FOREGROUND_MESSAGE_INDETERMINATE_CODE ||
    result.outcome !== 'indeterminate' ||
    result.receiptStatus !== 'unavailable' ||
    typeof result.receipt !== 'object' ||
    result.receipt === null ||
    typeof result.session !== 'object' ||
    result.session === null
  ) {
    return null;
  }
  return {
    code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
    outcome: 'indeterminate',
    receipt: result.receipt as ForegroundMessageIndeterminate['receipt'],
    receiptStatus: 'unavailable',
    session: result.session as ForegroundMessageIndeterminate['session'],
  };
}

function rejectForegroundReceipt(
  response: Response,
  result: ForegroundRefusalBody,
  binding?: Parameters<typeof executionRefusal>[3],
): never {
  const detail = indeterminateDetail(result);
  if (detail) {
    throw new ForegroundMessageIndeterminateError(
      envelopeError(
        response,
        result,
        'Foreground session start is indeterminate.',
      ),
      detail,
    );
  }
  if (
    result.code === FOREGROUND_MESSAGE_INDETERMINATE_CODE &&
    result.outcome === 'indeterminate'
  ) {
    const failure = readEnvelopeFailure(
      response,
      result,
      'Foreground message may have started.',
    );
    throw providerTurnIdentityUnavailable(failure.message);
  }
  const failed = `Execution API error: ${response.status}`;
  throw executionRefusal(response, result, failed, binding);
}

export function readExecutionReceipt(
  response: Response,
  result: ForegroundRefusalBody & {
    success: boolean;
    data?: ForegroundMessageReceipt | ConversationInboxQueuedReceipt;
  },
  binding?: {
    apiBase: string;
    mutationKey?: string;
    opts?: ClientRequestOptions;
  },
): ForegroundMessageReceipt {
  if (!response.ok || !result.success || !result.data) {
    return rejectForegroundReceipt(response, result, binding);
  }
  if (
    response.status === 202 &&
    'outcome' in result.data &&
    result.data.outcome === 'queued' &&
    typeof result.data.conversationId === 'string' &&
    typeof result.data.clientTurnId === 'string' &&
    result.data.entry?.conversationId === result.data.conversationId &&
    result.data.entry.clientTurnId === result.data.clientTurnId
  )
    throw new ForegroundMessageQueuedError(result.data);
  if (
    !('providerTurnId' in result.data) ||
    typeof result.data.providerTurnId !== 'string' ||
    !result.data.providerTurnId
  ) {
    // A response can only be an accepted foreground receipt when it carries
    // the exact provider turn terminal correlation. Treat an older/broken
    // peer response as possible-effect rather than allowing a queue Adapter
    // to settle it by session identity.
    throw providerTurnIdentityUnavailable(
      'Foreground message may have started but the provider turn id is unavailable.',
    );
  }
  return result.data;
}
