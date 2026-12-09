import {
  type ConversationInboxQueuedReceipt,
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
  type ForegroundMessageIndeterminate,
} from '@kontourai/station-contracts/orchestration';
import { StationHttpError } from './api-error-message';
import { ChatHttpError } from './chatHttpError';

/** Typed foreground refusal: inspect the returned session; do not retry start. */
export class ForegroundMessageIndeterminateError extends ChatHttpError {
  override readonly code = FOREGROUND_MESSAGE_INDETERMINATE_CODE;
  readonly outcome = 'indeterminate' as const;
  readonly detail: ForegroundMessageIndeterminate;

  /**
   * The client builds it from the envelope helper's error (#2708), keeping
   * status, `details` and `Retry-After`; Station's server code keeps the
   * positional form.
   */
  constructor(
    failure: StationHttpError,
    detail: ForegroundMessageIndeterminate,
  );
  constructor(
    status: number,
    message: string,
    detail: ForegroundMessageIndeterminate,
  );
  constructor(
    first: number | StationHttpError,
    second: string | ForegroundMessageIndeterminate,
    third?: ForegroundMessageIndeterminate,
  ) {
    super(
      typeof first === 'number'
        ? new StationHttpError(first, second as string, {
            code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
          })
        : first,
      // Only Station's own answer names this outcome with its detail.
      true,
    );
    this.detail = (
      typeof first === 'number' ? third : second
    ) as ForegroundMessageIndeterminate;
    this.name = 'ForegroundMessageIndeterminateError';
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

/** Station retained this message in its FIFO inbox; no provider turn is accepted yet. */
export class ForegroundMessageQueuedError extends Error {
  readonly status = 202;
  readonly outcome = 'queued';
  constructor(readonly receipt: ConversationInboxQueuedReceipt) {
    super('This message is already waiting in the conversation inbox.');
    this.name = 'ForegroundMessageQueuedError';
  }
}
