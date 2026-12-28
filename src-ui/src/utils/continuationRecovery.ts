import {
  CONTINUATION_UNCONFIRMED_CODE,
  isBlockedContinuation,
  unconfirmedStartMessage,
} from '@kontourai/station-contracts/orchestration';

/** A refusal of this request, never a transport failure or an unconfirmed send. */
export function continuationRecovery(
  error: unknown,
  targetAgent?: string,
  withMessage = false,
) {
  if (
    !error ||
    typeof error !== 'object' ||
    !('stationEnvelope' in error) ||
    error.stationEnvelope !== true ||
    !('code' in error) ||
    !('status' in error) ||
    (error.status !== 409 && error.status !== 400) ||
    ('outcome' in error && error.outcome === 'indeterminate')
  )
    return;
  if (!isBlockedContinuation(error.code)) return;
  return {
    role: 'system' as const,
    endsWhen: 'next-send' as const,
    sendFailure: true,
    continueInNewChat: { targetAgent },
    content:
      error.code === CONTINUATION_UNCONFIRMED_CODE
        ? unconfirmedStartMessage(withMessage)
        : targetAgent
          ? "This chat couldn't finish starting. To use another agent, continue in a new chat."
          : "This chat couldn't finish starting. To start fresh, continue in a new chat.",
  };
}
