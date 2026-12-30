import type { ConnectionSmokeFailureReason } from '@kontourai/station-contracts/tool';

const ANSWER = 'STATION_SMOKE_OK';

/** The one message a check sends. */
export const ENGINE_CHECK_REQUEST = `Reply with exactly ${ANSWER}. Do not call tools or modify anything.`;

/** An error or a limit notice can quote the message, and so can an echo. */
const NOT_AN_ANSWER =
  /\b(?:reply|respond|answer) with\b|\bexactly\b|\bdo not\b|\bsmoke\b|\b(?:error|fail\w*|invalid|refus\w*|unable|cannot|can.?t|could.?n.?t|limit|quota|sign in|log ?in|unauthori[sz]ed|denied|unknown|unsupported)\b/i;
const LONGEST_ANSWER = 120;

/**
 * Whether the engine got the message and answered it: the word alone, whatever
 * is wrapped around it, or in one short sentence that is not the message
 * itself. Everything else proves only that something came back.
 */
export function answersEngineCheck(answer: string): boolean {
  const words = answer
    .replace(/^```\w*|```$/gm, ' ')
    .replace(/[^\p{L}\p{N}_]+/gu, ' ')
    .trim();
  if (words === ANSWER) return true;
  const text = answer.trim();
  return (
    text.length <= LONGEST_ANSWER &&
    !text.includes('\n') &&
    !/[.!?]\s+\S/.test(text) &&
    words.split(' ').includes(ANSWER) &&
    !NOT_AN_ANSWER.test(text.replace(ANSWER, ''))
  );
}

export interface EngineCheckFailure {
  reasonCode: ConnectionSmokeFailureReason;
  /** `auth` or `limit`: the engine said it, so its own words stay out. */
  cause?: 'auth' | 'limit';
  timeoutMs?: number;
  /** The engine never took the message. */
  notTaken?: true;
  /** Why the check failed before its test chat could not be closed. */
  first?: EngineCheckFailure;
}

/** What a person reads about a failed check; the raw text is only in Details. */
export function engineCheckFailureWords(
  engine: string,
  failure: EngineCheckFailure,
): string {
  switch (failure.reasonCode) {
    case 'unexpected-response':
      return `${engine} answered, but not the way Station expected. It may still work. Check again, or start a chat with it.`;
    case 'empty-response':
      return `${engine} sent an empty answer. Choose another model under Models, or check again.`;
    case 'timeout':
      return `${engine} didn't answer within ${Math.round((failure.timeoutMs ?? 45_000) / 1000)} seconds. Check again; the first start can take longer.`;
    case 'start-failed':
    case 'turn-failed':
      if (failure.cause === 'auth')
        return `${engine} needs you to sign in. Sign in, then check again.`;
      if (failure.cause === 'limit')
        return `${engine} has reached its usage limit. Check again once it is available.`;
      if (failure.notTaken)
        return `${engine} didn't take the message. Check again.`;
      return failure.reasonCode === 'start-failed'
        ? `${engine} didn't start. Look at its settings under Advanced, then check again.`
        : `${engine} couldn't answer. Check again, or look at its settings under Advanced.`;
    case 'cancelled':
      return `The check was stopped before ${engine} answered. Check again.`;
    case 'cleanup-failed':
      return failure.first
        ? engineCheckFailureWords(engine, failure.first)
        : `${engine} answered, but the test chat didn't close properly. Chats still work.`;
    case 'disabled':
      return `${engine} is turned off. Turn it on, then check again.`;
    case 'missing-prerequisites':
      return `${engine} isn't set up yet. Finish its setup, then check again.`;
    case 'unsupported-runtime':
      return `Station can't check ${engine} this way. Start a chat with it to try it.`;
    case 'unknown':
      return `The check didn't work, so it says nothing about ${engine}. Check again.`;
  }
}
