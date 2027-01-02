import { ENGINE_SIGN_IN_ANSWER_CODES } from '@kontourai/station-contracts/engine-sign-in';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { describeWriteFailure } from '../../utils/stationFailure';

/** Why a sign-in request failed: Station's own answer, or what this page knows. */
export function describeEngineSignInFailure(error: unknown): string {
  return error instanceof StationHttpError &&
    error.code !== undefined &&
    ENGINE_SIGN_IN_ANSWER_CODES.includes(error.code)
    ? error.message
    : describeWriteFailure(error);
}

/** The engine whose running sign-in is in the way, when Station named one. */
export function signInRunningAt(error: unknown): string | undefined {
  if (!(error instanceof StationHttpError)) return undefined;
  const data = error.data as
    | { runningAt?: { connectionId?: unknown } }
    | undefined;
  const id = data?.runningAt?.connectionId;
  return typeof id === 'string' ? id : undefined;
}
