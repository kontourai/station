import { sendingHeld, subscribeAccessDoubt } from '../lib/accessDoubt';
import { LONGEST_WAIT_MS } from '../lib/queryDefaults';
import { mayReachStation } from '../lib/stationOnline';

/** After this long without an answer, nothing goes out by itself any more. */
export const GIVE_UP_AFTER_MS = LONGEST_WAIT_MS;
/** Waits between the tries; the last one repeats. */
const TRY_AGAIN_AFTER_MS = [1_000, 3_000, 8_000, 20_000, 30_000];

export type Answered<T> =
  /** `first`: to the first try, so a no means that nothing ever arrived. */
  | { kind: 'answered'; value: T; first: boolean }
  | { kind: 'refused'; error: unknown; first: boolean }
  | { kind: 'unanswered'; lastError?: unknown };

/** `untilSamePerson`: also ends when it turns out who is here has not changed. */
export const pause = (ms: number, stop: AbortSignal, untilSamePerson = false) =>
  new Promise<void>((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', done);
      stop.removeEventListener('abort', done);
      stopListening();
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    window.addEventListener('online', done);
    stop.addEventListener('abort', done);
    const stopListening = subscribeAccessDoubt(() => {
      if (untilSamePerson && !sendingHeld()) done();
    });
  });

/**
 * Sends something Station recognises when it comes twice (its own number goes
 * with it), again and again until Station answers.
 *
 * It ends without an answer when `stop` fires, when `stillMeant` turns false,
 * and after ten minutes: a phone that wakes up hours later must not send an
 * old message by itself. The time is read again right before each try, because
 * a sleeping device's timers fire late.
 */
export async function untilAnswered<T>({
  send,
  isRefusal,
  stillMeant,
  stop,
  answerWithinMs,
  since = Date.now(),
}: {
  send: () => Promise<T>;
  /** `first`: nothing went out before the try this error belongs to. */
  isRefusal: (error: unknown, first: boolean) => boolean;
  stillMeant: () => boolean;
  stop: AbortSignal;
  /** How long one try may take before the next one starts. */
  answerWithinMs: number;
  /** The press on Send, when something else had to be done before. */
  since?: number;
}): Promise<Answered<T>> {
  const inTime = () => Date.now() - since < GIVE_UP_AFTER_MS;
  let sent = 0;
  let lastError: unknown;
  for (let round = 0; !stop.aborted && stillMeant() && inTime(); round += 1) {
    // Offline, a try would wait in the background and go out whenever the
    // connection returns, however late. While it is open who is here, it would
    // go out under somebody else's name.
    if (mayReachStation() && !sendingHeld()) {
      const patience = new AbortController();
      stop.addEventListener('abort', () => patience.abort(), {
        signal: patience.signal,
      });
      sent += 1;
      const outcome = await Promise.race([
        send().then(
          (value) => ({ kind: 'answered', value }) as const,
          (error: unknown) => ({ kind: 'failed', error }) as const,
        ),
        pause(answerWithinMs, patience.signal).then(
          () => ({ kind: 'silent' }) as const,
        ),
      ]);
      patience.abort();
      if (outcome.kind === 'answered') return { ...outcome, first: sent === 1 };
      if (outcome.kind === 'failed' && isRefusal(outcome.error, sent === 1))
        return { kind: 'refused', error: outcome.error, first: sent === 1 };
      if (outcome.kind === 'failed') lastError = outcome.error;
      if (stop.aborted) break;
    }
    await pause(
      TRY_AGAIN_AFTER_MS[Math.min(round, TRY_AGAIN_AFTER_MS.length - 1)],
      stop,
      true,
    );
  }
  return lastError === undefined
    ? { kind: 'unanswered' }
    : { kind: 'unanswered', lastError };
}
