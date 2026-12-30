/**
 * A write that tells the truth about how it ended.
 *
 * A write may say **Saved** only when Station proves this write landed, and
 * **Not saved** only when Station proves this write was refused. Anything else
 * is **Couldn't confirm**: a timeout, a gateway error, a lost connection or an
 * answer that cannot be read leaves the outcome unknown, and an unknown
 * outcome is the one that duplicates records and double-spends runs when a
 * screen invites a blind retry.
 *
 * - Proof it landed: the write answered, or a read named this write's own
 *   effect (`readBack` answers `applied`). A read that merely lacks the effect
 *   (`absent`) proves nothing: the write may still be finishing, or the read
 *   may be stale.
 * - Proof it was refused: an answer carrying the refusal marker (`persisted:
 *   false`), or a structured refusal the caller names in `refusal`. A status
 *   alone is never proof: the same 4xx can follow a write that landed, and a
 *   proxy answers 404 for a route that exists.
 * - **Check** reads again. It sends the write again only when the caller says
 *   Station promised to answer a resend with the first result (`replayable`,
 *   a request key on a Station that advertises replay). Otherwise it stays at
 *   Couldn't confirm until a read settles it.
 * - Every read has its own deadline, and an answer that arrives after the
 *   person left, or after a newer attempt began, changes nothing.
 * - The words of a message are never read to decide an outcome.
 *
 * `WriteOutcome` is the chip that shows the state beside the control.
 */

import { StationHttpError } from '@kontourai/station-sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../utils/errorText';

/** How a write stands. `refused` carries what the Station said. */
export type WriteState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  /** Reading the Station to learn whether the write landed. */
  | { kind: 'checking' }
  | { kind: 'saved' }
  | {
      kind: 'unconfirmed';
      /** The last read answered and showed no sign of the write. */
      foundNothing?: boolean;
    }
  | {
      kind: 'refused';
      said: string;
      /** The same in the few words a card has room for. */
      brief?: string;
      /** Whether trying again can change the answer. */
      retryable: boolean;
      /** What to do instead when it cannot, as a chip and an action. */
      fix?: { chip: string; action: string };
    };

/**
 * What a read of the Station found. `applied`: this write's own effect is
 * there. `absent`: the read answered and the effect is not there (which may
 * be too early or stale). `unknown`: the read did not answer.
 */
type ReadBack = 'applied' | 'absent' | 'unknown';

/** A refusal the caller knows the Station made before storing anything. */
interface Refusal {
  /** Replaces what the Station said in the hover, when it needs plain words. */
  said?: string;
  brief?: string;
  retryable?: boolean;
  fix?: { chip: string; action: string };
}

interface Options<I, R> {
  write: (input: I) => Promise<R>;
  /** Ask the Station, with a fresh read, whether `input`'s own effect is there. */
  readBack?: (input: I) => Promise<ReadBack>;
  /**
   * Station promised to answer this write sent again with the first result
   * (a request key on a Station that advertises replay). Check then sends it
   * again when a read has not settled it. Never set it for a write that could
   * duplicate a paid or visible effect without that promise. A function is
   * asked at the moment of Check, with the input it would send, for a promise
   * that lapses (a key the Station only remembers for a window).
   */
  replayable?: boolean | ((input: I) => boolean);
  /** An error the route is known to raise before it stores anything. */
  refusal?: (error: unknown, input: I) => Refusal | undefined;
  /** Called once per attempt that ends saved, whether written or confirmed. */
  onSaved?: (result: R | undefined, input: I) => void;
  /** Waits between the reads after an unknown outcome. */
  rereadDelaysMs?: readonly number[];
  /** How long one read may take before it counts as unanswered. */
  readDeadlineMs?: number;
  /** How long Saved stays before the chip goes (0 keeps it). Default 3 s. */
  clearSavedAfterMs?: number;
}

type WriteResult<R> =
  | { ok: true; result: R | undefined }
  | { ok: false; state: WriteState };

const IDLE: WriteState = { kind: 'idle' };
const REREAD_DELAYS_MS: readonly number[] = [300, 900];
const READ_DEADLINE_MS = 8_000;
const SAVED_SHOWN_MS = 3_000;

/** What a read that did not end Saved leaves: found nothing, or could not tell. */
function unconfirmed(found: ReadBack): WriteState {
  return found === 'absent'
    ? { kind: 'unconfirmed', foundNothing: true }
    : { kind: 'unconfirmed' };
}

/**
 * Whether the Station said, in its own answer, that it refused the write
 * before storing anything. The SDK keeps the marker on the error it throws.
 */
function refusedBeforeWriting(error: unknown): error is StationHttpError {
  return error instanceof StationHttpError && error.persisted === false;
}

export function useConfirmedWrite<I, R = unknown>(options: Options<I, R>) {
  const [state, setState] = useState<WriteState>(IDLE);
  const latest = useRef(options);
  latest.current = options;
  const lastInput = useRef<{ value: I } | null>(null);
  const attempt = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Saved is a moment, not a place: it goes after a few seconds.
  const clearAfter = options.clearSavedAfterMs ?? SAVED_SHOWN_MS;
  useEffect(() => {
    if (state.kind !== 'saved' || clearAfter <= 0) return;
    const timer = setTimeout(() => setState(IDLE), clearAfter);
    return () => clearTimeout(timer);
  }, [state.kind, clearAfter]);

  const current = useCallback(
    (generation: number) => mounted.current && attempt.current === generation,
    [],
  );

  const finishSaved = useCallback((result: R | undefined, input: I) => {
    setState({ kind: 'saved' });
    latest.current.onSaved?.(result, input);
  }, []);

  /** One read, held to its own deadline: a read that hangs did not answer. */
  const read = useCallback(async (input: I): Promise<ReadBack> => {
    const { readBack, readDeadlineMs = READ_DEADLINE_MS } = latest.current;
    if (!readBack) return 'unknown';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        readBack(input),
        new Promise<ReadBack>((resolve) => {
          timer = setTimeout(() => resolve('unknown'), readDeadlineMs);
        }),
      ]);
      return answer === 'applied' || answer === 'absent' ? answer : 'unknown';
    } catch {
      return 'unknown';
    } finally {
      clearTimeout(timer);
    }
  }, []);

  /** Ask a few times, because the Station may still be finishing the write. */
  const reread = useCallback(
    async (input: I, generation: number): Promise<ReadBack> => {
      const { rereadDelaysMs = REREAD_DELAYS_MS } = latest.current;
      let found: ReadBack = 'unknown';
      for (let index = 0; index <= rereadDelaysMs.length; index += 1) {
        if (index > 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, rereadDelaysMs[index - 1]),
          );
        }
        if (!current(generation)) return 'unknown';
        const answer = await read(input);
        // Having seen the effect once is final; a later failed read does not
        // take it back, and an answered read is better than none.
        if (answer === 'applied') return answer;
        if (answer === 'absent') found = 'absent';
      }
      return found;
    },
    [current, read],
  );

  const run = useCallback(
    async (input: I): Promise<WriteResult<R>> => {
      attempt.current += 1;
      const generation = attempt.current;
      lastInput.current = { value: input };
      setState({ kind: 'saving' });
      try {
        const result = await latest.current.write(input);
        // A write that landed is reported even when the screen has moved on
        // (its caller still has to navigate or refresh); only this hook's own
        // state is left alone then.
        if (current(generation)) setState({ kind: 'saved' });
        latest.current.onSaved?.(result, input);
        return { ok: true, result };
      } catch (error) {
        if (!current(generation)) return { ok: false, state: IDLE };
        const known =
          latest.current.refusal?.(error, input) ??
          (refusedBeforeWriting(error) ? { retryable: true } : undefined);
        if (known) {
          const next: WriteState = {
            kind: 'refused',
            // The Station's own sentence when it refused before writing; a
            // failure it did not word is described, never echoed raw.
            said:
              known.said ??
              (refusedBeforeWriting(error) && error.message
                ? error.message
                : errorText(error)),
            ...(known.brief ? { brief: known.brief } : {}),
            retryable: known.retryable ?? !known.fix,
            ...(known.fix ? { fix: known.fix } : {}),
          };
          setState(next);
          return { ok: false, state: next };
        }
        // Anything else may have landed before the answer was lost.
        setState({ kind: 'checking' });
        const found = await reread(input, generation);
        if (!current(generation)) return { ok: false, state: IDLE };
        if (found === 'applied') {
          finishSaved(undefined, input);
          return { ok: true, result: undefined };
        }
        const next = unconfirmed(found);
        setState(next);
        return { ok: false, state: next };
      }
    },
    [current, finishSaved, reread],
  );

  /**
   * The person's own Check after an unknown outcome. A read that names the
   * write's effect ends it saved. One that does not leaves it unconfirmed;
   * only a write Station promised to replay is sent again.
   */
  const check = useCallback(async (): Promise<void> => {
    const last = lastInput.current;
    if (!last) return;
    attempt.current += 1;
    const generation = attempt.current;
    setState({ kind: 'checking' });
    const found = await read(last.value);
    if (!current(generation)) return;
    if (found === 'applied') {
      finishSaved(undefined, last.value);
      return;
    }
    const replayable = latest.current.replayable;
    if (
      typeof replayable === 'function' ? replayable(last.value) : replayable
    ) {
      await run(last.value);
      return;
    }
    setState(unconfirmed(found));
  }, [current, finishSaved, read, run]);

  /** Send the last input again (only after a refusal a retry can change). */
  const retry = useCallback(async (): Promise<void> => {
    const last = lastInput.current;
    if (last) await run(last.value);
  }, [run]);

  const reset = useCallback(() => {
    attempt.current += 1;
    lastInput.current = null;
    setState(IDLE);
  }, []);

  return {
    state,
    pending: state.kind === 'saving' || state.kind === 'checking',
    run,
    check,
    retry,
    reset,
  };
}
