/**
 * A write that tells the truth about how it ended.
 *
 * A save can end four ways, and a screen must not blur them: it was saved, the
 * Station said it saved nothing, the Station said "no" and a retry cannot
 * change that, or the answer never came (a timeout, a gateway error, a lost
 * connection), which leaves the outcome unknown. The unknown case is the one
 * that duplicates records and double-spends runs when a screen invites a blind
 * retry, so it is checked first: the hook asks the Station whether the write
 * landed (`readBack`) a few times, and only a person's own Check settles what
 * that cannot.
 *
 * - Only the Station's own refusal (`persisted: false` on a 4xx) is evidence
 *   that nothing was written. A status alone is not: the same 4xx can follow a
 *   write that landed. A caller that knows its route refuses before it writes
 *   says so in `refusal`, and may name a fix a retry cannot replace.
 * - An answer that arrives after the person left, or after a newer attempt
 *   began, changes nothing.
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
  | { kind: 'saved' }
  | { kind: 'unconfirmed' }
  | {
      kind: 'refused';
      said: string;
      /** Whether trying again can change the answer. */
      retryable: boolean;
      /** What to do instead when it cannot, as a chip and an action. */
      fix?: { chip: string; action: string };
    };

/** What asking the Station whether a write landed found. */
type Confirmation = 'applied' | 'not-applied' | 'unknown';

/** A refusal the caller knows is final or fixable: nothing was stored. */
interface Refusal {
  /** Replaces what the Station said in the hover, when it needs plain words. */
  said?: string;
  retryable?: boolean;
  fix?: { chip: string; action: string };
}

interface Options<I, R> {
  write: (input: I) => Promise<R>;
  /**
   * Ask the Station, with a fresh read, whether `input` landed. Only
   * `applied` is believed: a write may still be finishing when a read finds
   * nothing.
   */
  readBack?: (input: I) => Promise<Confirmation>;
  /**
   * The write itself is safe to send again (a request key, or setting a value
   * that is already set). Check then sends it again when there is no `readBack`
   * or the read could not tell.
   */
  idempotent?: boolean;
  /** An error the route is known to raise before it stores anything. */
  refusal?: (error: unknown) => Refusal | undefined;
  /** Called once per attempt that ends saved, whether written or confirmed. */
  onSaved?: (result: R | undefined, input: I) => void;
  /** Waits between the re-reads after an unknown outcome. */
  rereadDelaysMs?: readonly number[];
}

type WriteResult<R> =
  | { ok: true; result: R | undefined }
  | { ok: false; state: WriteState };

const IDLE: WriteState = { kind: 'idle' };
const REREAD_DELAYS_MS: readonly number[] = [300, 900];
const NOT_FOUND = 'Station found nothing saved.';

/**
 * Whether the Station said, in its own answer, that it refused the write
 * before storing anything. The SDK keeps the marker on the error it throws.
 */
function refusedBeforeWriting(error: unknown): error is StationHttpError {
  return (
    error instanceof StationHttpError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.persisted === false
  );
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

  const current = useCallback(
    (generation: number) => mounted.current && attempt.current === generation,
    [],
  );

  const finishSaved = useCallback((result: R | undefined, input: I) => {
    setState({ kind: 'saved' });
    latest.current.onSaved?.(result, input);
  }, []);

  /** Ask a few times, because the Station may still be finishing the write. */
  const reread = useCallback(
    async (input: I, generation: number): Promise<Confirmation> => {
      const { readBack, rereadDelaysMs = REREAD_DELAYS_MS } = latest.current;
      if (!readBack) return 'unknown';
      let found: Confirmation = 'unknown';
      for (let index = 0; index <= rereadDelaysMs.length; index += 1) {
        if (index > 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, rereadDelaysMs[index - 1]),
          );
        }
        if (!current(generation)) return 'unknown';
        try {
          found = await readBack(input);
        } catch {
          found = 'unknown';
        }
        if (found === 'applied') return found;
      }
      return found;
    },
    [current],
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
          latest.current.refusal?.(error) ??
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
            retryable: known.retryable ?? !known.fix,
            ...(known.fix ? { fix: known.fix } : {}),
          };
          setState(next);
          return { ok: false, state: next };
        }
        // Anything else may have landed before the answer was lost.
        if ((await reread(input, generation)) === 'applied') {
          if (!current(generation)) return { ok: false, state: IDLE };
          finishSaved(undefined, input);
          return { ok: true, result: undefined };
        }
        if (!current(generation)) return { ok: false, state: IDLE };
        const next: WriteState = { kind: 'unconfirmed' };
        setState(next);
        return { ok: false, state: next };
      }
    },
    [current, finishSaved, reread],
  );

  /**
   * The person's own Check after an unknown outcome. A fresh read that finds
   * the write ends it saved. One that finds nothing says so, and a retry is
   * then offered; where the write is safe to send again, Check sends it.
   */
  const check = useCallback(async (): Promise<void> => {
    const last = lastInput.current;
    if (!last) return;
    const { readBack, idempotent } = latest.current;
    if (!readBack) {
      if (idempotent) await run(last.value);
      return;
    }
    attempt.current += 1;
    const generation = attempt.current;
    setState({ kind: 'saving' });
    let found: Confirmation;
    try {
      found = await readBack(last.value);
    } catch {
      found = 'unknown';
    }
    if (!current(generation)) return;
    if (found === 'applied') finishSaved(undefined, last.value);
    else if (found === 'not-applied')
      setState({ kind: 'refused', said: NOT_FOUND, retryable: true });
    // The read could not tell. A write that is safe to send again is sent.
    else if (idempotent) await run(last.value);
    else setState({ kind: 'unconfirmed' });
  }, [current, finishSaved, run]);

  /** Send the last input again (after a refusal a retry can change). */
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
    pending: state.kind === 'saving',
    run,
    check,
    retry,
    reset,
  };
}
