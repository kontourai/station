/**
 * Sends a write and finds out how it ended, also when its answer gets lost or
 * is a long time coming.
 *
 * Nobody is asked to look: this reads the Station with growing pauses, and at
 * once when the connection, the page or the Station returns, until it knows.
 * It never claims more than it knows:
 *
 * - **Saved** needs a read that names the write's own effect.
 * - **Not saved** needs an answered read without that effect from a Station
 *   that was started after the write was sent (`restarted`): what had the
 *   write is gone. On the same running Station a missing effect proves
 *   nothing, however long it lasts, because a save can wait behind a long
 *   settings change such as a plugin install.
 * - A write is sent again only when the Station promised that sending it twice
 *   does it once (`resend`), and only for a few minutes after the person asked:
 *   a laptop that was closed in the evening must not carry out yesterday's
 *   press. From then on it only looks, and doing it again is the person's.
 *
 * A write that none of these can settle ends in `waited`: the person decides
 * whether they still want it. Reading goes on, so it can still turn out saved.
 */

/**
 * What a read found. `applied`: this write's own effect is there. `absent`: the
 * Station answered and it is not. `unknown`: the Station did not answer.
 * `untellable`: it answered, but no read can show this write's effect.
 * `not-applied`: the Station's own record says it did not happen, and that
 * nothing of it is still on its way.
 */
export type ReadBack =
  | 'applied'
  | 'absent'
  | 'unknown'
  | 'untellable'
  | 'not-applied';

export type SettleProgress =
  /**
   * Past the first moments: the control says so in words. `lost`: its request
   * ended without an answer, so nobody is known to be working on it.
   */
  | { kind: 'slow'; stationAway: boolean; lost: boolean }
  /** Nothing can settle it. `tellable`: whether a read could show the effect. */
  | { kind: 'waited'; tellable: boolean };

export type Settled<R> =
  | { kind: 'saved'; result: R | undefined }
  /** Proven: the Station that had the write is gone and it is not there. */
  | { kind: 'not-saved'; byRecord?: boolean }
  | { kind: 'refused'; error: unknown };

export interface SettleOptions<R> {
  write: () => Promise<R>;
  /**
   * `late`: it is too long ago to be sent again, so what this finds is what the
   * person is told.
   */
  read: (late: boolean) => Promise<ReadBack>;
  /** Sends the write again, while the Station promises that is safe. */
  resend?: () => Promise<R> | undefined;
  /** Whether `resend` would send it now. Without it: whenever there is one. */
  resends?: () => boolean;
  /** When the person asked for it, if that was before a reload. */
  askedAt?: number;
  /** Whether an error proves the Station refused the write. */
  isRefusal: (error: unknown, resent: boolean) => boolean;
  /** Whether the Station was started again after the write was sent. */
  restarted: () => Promise<boolean>;
  onProgress: (progress: SettleProgress) => void;
  /** Calls back when a new look is worth it at once; returns an unsubscribe. */
  onReturn: (look: () => void) => () => void;
  signal: AbortSignal;
  /**
   * The read looks at an engine's sign-in (`SIGN_IN_READS`), which can open a
   * Keychain question. It is then asked once when the answer got lost and once
   * for every return, never after a pause.
   */
  readsSignIn?: boolean;
  pausesMs?: readonly number[];
  readDeadlineMs?: number;
  slowAfterMs?: number;
  decideAfterMs?: number;
  resendForMs?: number;
}

/** About a second at first, half a minute in the end. */
const PAUSES_MS: readonly number[] = [
  300, 900, 2_000, 4_000, 8_000, 15_000, 30_000,
];
const READ_DEADLINE_MS = 8_000;
/** Before the one look at a sign-in after a lost answer. */
const SIGN_IN_LOOK_AFTER_MS = 2_000;
const SLOW_AFTER_MS = 4_000;
/** Longer than any plain save, shorter than anybody waits for one. */
const DECIDE_AFTER_MS = 120_000;
/** Longer than a restart or an update of the Station takes. */
const RESEND_FOR_MS = 5 * 60_000;
/** An open request this old is no longer expected to answer. */
const OPEN_REQUEST_MS = 60_000;

async function within<T>(
  promise: Promise<T>,
  deadlineMs: number,
  otherwise: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(otherwise), deadlineMs);
      }),
    ]);
  } catch {
    return otherwise;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves with how the write ended, or `undefined` once `signal` aborts. An
 * answer to the write itself is reported even after that.
 */
export async function settleWrite<R>({
  write,
  read,
  resend,
  resends = () => resend !== undefined,
  askedAt,
  isRefusal,
  restarted,
  onProgress,
  onReturn,
  signal,
  readsSignIn = false,
  pausesMs = PAUSES_MS,
  readDeadlineMs = READ_DEADLINE_MS,
  slowAfterMs = SLOW_AFTER_MS,
  decideAfterMs = DECIDE_AFTER_MS,
  resendForMs = RESEND_FOR_MS,
}: SettleOptions<R>): Promise<Settled<R> | undefined> {
  const began = Date.now();
  // The clock goes on while a computer sleeps, which is what matters here.
  const late = () => Date.now() - (askedAt ?? began) >= resendForMs;
  let wake: (() => void) | undefined;
  let returned = false;
  /** What a request of this write was told. It ends everything. */
  let said: Settled<R> | undefined;
  let tellSaid = () => {};
  const answer = new Promise<void>((resolve) => {
    tellSaid = resolve;
  });
  /** The request that is still open, first the write's own, then a resend. */
  let open: Promise<void> | undefined;
  const send = (request: Promise<R>, resent: boolean) => {
    const own = request
      .then(
        (result) => {
          said ??= { kind: 'saved', result };
        },
        (error: unknown) => {
          if (isRefusal(error, resent)) said ??= { kind: 'refused', error };
        },
      )
      .then(() => {
        if (open === own) open = undefined;
        if (said) tellSaid();
        // A lost answer is worth a look at once; a failed resend waits its turn.
        else if (resent) return;
        returned = true;
        wake?.();
      });
    open = own;
  };
  // One that throws before it is sent has failed like any other.
  send(new Promise<R>((resolve) => resolve(write())), false);
  const first = open;
  /** Whether the connection came back since: an open request may be dead. */
  let cameBack = false;
  const stopListening = onReturn(() => {
    cameBack = true;
    returned = true;
    wake?.();
  });
  const stop = () => wake?.();
  signal.addEventListener('abort', stop);
  let last: string | undefined;
  const tell = (progress: SettleProgress) => {
    const key = JSON.stringify(progress);
    if (key === last || signal.aborted) return;
    last = key;
    onProgress(progress);
  };
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      if (returned || said || signal.aborted) return resolve();
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      }
      wake = done;
    });

  const readNow = () =>
    Promise.race([
      within(read(late()), readDeadlineMs, 'unknown'),
      answer.then(() => 'unknown' as const),
    ]);

  try {
    // Most writes answer at once, and then there is nothing to find out.
    await pause(slowAfterMs);
    /** How long the Station has been answering without showing the effect. */
    let answeringSince: number | undefined;
    let gone = false;
    let sentAgain = false;
    let look = 0;
    /** What the last read said. Until there was one, the write is on its way. */
    let held: ReadBack = 'absent';
    while (!signal.aborted && !said) {
      // A return starts the pauses again: the answer is probably near.
      const due = returned || !readsSignIn;
      // There is only one look for the lost answer, so the Station gets a
      // moment to finish what it is saving.
      if (due && readsSignIn && !cameBack) {
        returned = false;
        await pause(SIGN_IN_LOOK_AFTER_MS);
        if (signal.aborted || said) break;
      }
      if (returned) look = 0;
      returned = false;
      // Without a new look, what the last one said stands until it is time for
      // the person to decide.
      let found: ReadBack = due
        ? await readNow()
        : Date.now() - began < decideAfterMs || open
          ? held
          : 'untellable';
      held = found;
      if (signal.aborted || said) break;

      if (
        found === 'absent' &&
        !gone &&
        (await within(restarted(), readDeadlineMs, false))
      ) {
        // What was sent went to a Station that is gone, open or not. Read
        // once more: the first read may have been older than the restart.
        gone = true;
        open = undefined;
        found = await readNow();
        held = found;
        if (signal.aborted || said) break;
      }

      // A write of several steps can show before it is done, so its own answer
      // comes first while the connection it was sent on may still bring it.
      if (
        found === 'applied' &&
        (!open || cameBack || Date.now() - began >= OPEN_REQUEST_MS)
      )
        return { kind: 'saved', result: undefined };
      // One that may be sent again is, below. One that was sent again may be
      // with the new Station, so its absence proves nothing.
      if (found === 'absent' && gone && !sentAgain && !resends())
        return { kind: 'not-saved' };
      if (found === 'not-applied' && !open)
        return { kind: 'not-saved', byRecord: true };

      const answered = found !== 'unknown';
      if (!answered) answeringSince = undefined;
      else answeringSince ??= Date.now();

      // While a request is open the Station is still at it.
      let lapsed = false;
      if (answered && found !== 'applied' && !open) {
        lapsed = late() && resends();
        const again = lapsed ? undefined : resend?.();
        if (again) {
          sentAgain = true;
          send(again, true);
        }
      }

      const waited =
        open !== first &&
        answeringSince !== undefined &&
        (lapsed ||
          found === 'untellable' ||
          Date.now() - answeringSince >= decideAfterMs);
      // One that is not looking any more must not say that it is.
      if (waited)
        tell({
          kind: 'waited',
          tellable: !readsSignIn && found !== 'untellable',
        });
      else if (Date.now() - began >= slowAfterMs)
        tell({ kind: 'slow', stationAway: !answered, lost: !open });
      let wait = pausesMs[Math.min(look, pausesMs.length - 1)] ?? 30_000;
      // It is said in time, not at the next look after it.
      const untilSlow = slowAfterMs - (Date.now() - began);
      if (!waited && untilSlow > 0 && untilSlow < wait) {
        await pause(untilSlow);
        if (!returned && !said)
          tell({ kind: 'slow', stationAway: !answered, lost: !open });
        wait -= untilSlow;
      }
      await pause(wait);
      look += 1;
    }
    if (!said) await open;
    return said;
  } finally {
    stopListening();
    signal.removeEventListener('abort', stop);
  }
}
