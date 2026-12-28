/**
 * A write that tells the truth about how it ended, and finds that out itself.
 *
 * A write may say **Saved** only when Station proves this write landed, and
 * **Not saved** only when Station proves it did not. An answer can get lost
 * on the way (a timeout, a gateway error, a lost connection). Then the control
 * says **No answer yet** while `settleWrite` looks until it knows. A write that
 * only takes long says **Still saving…**. The person never has to press anything to learn it.
 *
 * - Proof it landed: the write answered, or a read named this write's own
 *   effect (`readBack` answers `applied`).
 * - Proof it was refused: a 4xx carrying the refusal marker (`persisted:
 *   false`), or a structured refusal the caller names in `refusal`. A status
 *   alone is never proof: the same 4xx can follow a write that landed, and a
 *   proxy answers 404 for a route that exists.
 * - Station sends a write again by itself only when it promised to answer a
 *   resend with the first result, also after a restart (`replayable`).
 * - What no read, restart or resend can settle ends in `waited`: a decision
 *   for the person ("Save again?"), not a check. Reading goes on meanwhile.
 * - Leaving the screen does not stop it. What then turns out not to be saved
 *   is told where the person is (`what` names it).
 * - The words of a message are never read to decide an outcome.
 *
 * `SettledOutcome` is the chip that shows the state beside the control.
 */

import { StationHttpError } from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useCallback, useEffect, useRef, useState } from 'react';
import { navigationStore } from '../contexts/navigation-store';
import {
  forgetInput,
  keepInput,
  readKeptInput,
} from '../lib/confirmed-writes/kept-input';
import { reportLeftBehind } from '../lib/confirmed-writes/left-behind';
import {
  type ReadBack,
  type SettleOptions,
  settleWrite,
} from '../lib/confirmed-writes/settle-write';
import {
  onStationReturn,
  watchForRestart,
} from '../lib/confirmed-writes/station-evidence';
import { errorText } from '../utils/errorText';

/** How a write stands. `refused` carries what the Station said. */
export type WriteState =
  | { kind: 'idle' }
  | {
      kind: 'saving';
      /** It takes longer than the first moments. */
      slow?: boolean;
      /** Its answer got lost and Station is finding out. */
      lost?: boolean;
      /** The Station does not answer at the moment. */
      stationAway?: boolean;
    }
  | { kind: 'saved' }
  | {
      kind: 'waited';
      /** False when no read can show this write's effect. */
      tellable: boolean;
    }
  | {
      kind: 'refused';
      said: string;
      /** Whether trying again can change the answer. */
      retryable: boolean;
      /** What to do instead when it cannot, as a chip and an action. */
      fix?: { chip: string; action: string };
    };

/** A refusal the caller knows the Station made before storing anything. */
interface Refusal {
  /** Replaces what the Station said in the hover, when it needs plain words. */
  said?: string;
  retryable?: boolean;
  fix?: { chip: string; action: string };
}

interface Options<I, R> {
  write: (input: I) => Promise<R>;
  /** Ask the Station, with a fresh read, whether `input`'s own effect is there. */
  readBack?: (
    input: I,
    /** Too long ago to be sent again: the person is told what this finds. */
    late: boolean,
  ) => Promise<ReadBack>;
  /** `readBack` looks at an engine's sign-in: see `settleWrite`. */
  readsSignIn?: boolean;
  /**
   * Station promised to answer this write sent again with the first result
   * (a request key on a Station that advertises replay). Station then sends it
   * again by itself when a read has not settled it. Never set it for a write
   * that could duplicate a paid or visible effect without that promise. A
   * function is asked at the moment of sending, with the input it would send,
   * for a promise that lapses (a key the Station only remembers for a window).
   */
  replayable?: boolean | ((input: I) => boolean);
  /**
   * False once another Station or person is on screen. It then stops without a
   * word: nothing more is sent, and what it finds is nobody's here.
   */
  isCurrent?: () => boolean;
  /** An error the route is known to raise before it stores anything. */
  refusal?: (error: unknown, input: I) => Refusal | undefined;
  /** Called once per attempt that ends saved, whether written or confirmed. */
  onSaved?: (result: R | undefined, input: I) => void;
  /**
   * Names the change for when the person has left the screen and it turns out
   * not to be saved, as the start of a sentence: "The new name for Billing".
   */
  what?: (input: I) => string;
  /** The verb after it: "saved" unless named ("installed", "deleted"). */
  verb?: string;
  /**
   * Keeps what was typed until the change is settled, also across a reload and
   * after leaving the screen. Leave it out until the form is ready to be
   * filled, and always for a form with a secret field.
   */
  keep?: {
    /** `keptInputKey(authority, 'agent', slug)`. */
    key: string;
    /** Fills the form again. Returns the input to go on with. */
    restore: (input: I) => I;
    /** Brings the form back on screen from a message somewhere else. */
    reopen?: () => void;
    /**
     * What a newly opened form is filled with. `anything` (the default) is for
     * a form that is always about the same thing, such as a Project's settings.
     * A form that starts something new each time takes only what was `not
     * saved`, and `nothing` when it opens with content of its own.
     */
    fillsWith?: 'anything' | 'not saved' | 'nothing';
  };
  /**
   * Other pauses and limits than `settleWrite` has: for tests, and for a write
   * that Station finishes at once, so the person need not wait long for a turn.
   */
  settle?: Partial<
    Pick<
      SettleOptions<R>,
      'pausesMs' | 'readDeadlineMs' | 'slowAfterMs' | 'decideAfterMs'
    >
  >;
  /** How long Saved stays before the chip goes (0 keeps it). Default 3 s. */
  clearSavedAfterMs?: number;
}

type WriteResult<R> =
  | { ok: true; result: R | undefined }
  | { ok: false; state: WriteState };

const IDLE: WriteState = { kind: 'idle' };
const SAVED_SHOWN_MS = 3_000;

/** Proven not to be there after the Station came back. */
const NOT_THERE: WriteState = {
  kind: 'refused',
  said: 'Station was restarted before this was saved.',
  retryable: true,
};

/** The Station's own record says so. */
const NOT_DONE: WriteState = {
  kind: 'refused',
  said: 'Station didn’t make this change.',
  retryable: true,
};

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

const returnTo = (path: string) => () => navigationStore.navigate(path);

export function useSettledWrite<I, R = unknown>(options: Options<I, R>) {
  const [state, setState] = useState<WriteState>(IDLE);
  const latest = useRef(options);
  latest.current = options;
  const lastInput = useRef<{ value: I } | null>(null);
  /** The attempt on screen. A newer one or a reset stops the older one. */
  const attempt = useRef<{
    stop: AbortController;
    /** The person closed the control or left the screen. */
    left: boolean;
    /** It ended without being saved, and the control says so. */
    ended?: boolean;
    /** Nothing can tell how it ended, and the control says so. */
    undecided?: boolean;
    keptAs?: string;
    /** Tells what this attempt kept from what a newer one keeps there. */
    id: string;
  } | null>(null);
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

  /** Without `resumedFrom` it is sent; with it, it goes on finding out. */
  const begin = useCallback(
    async (
      input: I,
      /**
       * After a reload, when the person asked for it: its answer went with the
       * page, so it is not sent at once.
       */
      resumedFrom?: number,
    ): Promise<WriteResult<R>> => {
      attempt.current?.stop.abort();
      // The callbacks of the screen that sent it, for after the person left.
      const at = latest.current;
      const current: NonNullable<typeof attempt.current> = {
        stop: new AbortController(),
        left: false,
        keptAs: at.keep?.key,
        id: randomCorrelationId(),
      };
      const own = current.stop;
      attempt.current = current;
      lastInput.current = { value: input };
      const { keptAs, id } = current;
      const askedAt = resumedFrom ?? Date.now();
      if (keptAs) keepInput(keptAs, { input, attempt: id, askedAt });
      const leftBehind = (proven: boolean) =>
        reportLeftBehind(at.what?.(input), {
          proven,
          verb: at.verb,
          reopen: keptAs ? (at.keep?.reopen ?? returnTo(path)) : undefined,
        });
      const path = window.location.pathname + window.location.search;
      /** Whether the control that sent it still shows it. */
      const here = () => mounted.current && !current.left;
      const options = () => (here() ? latest.current : at);
      const show = (next: WriteState) => {
        if (here() && !own.signal.aborted) setState(next);
      };
      const saved = (result: R | undefined): WriteResult<R> => {
        // A write that landed is reported even when the screen has moved on
        // (its caller still has to navigate or refresh).
        if (keptAs) forgetInput(keptAs, id);
        show({ kind: 'saved' });
        options().onSaved?.(result, input);
        return { ok: true, result };
      };
      const refusedAs = (error: unknown): WriteState | undefined => {
        const known =
          options().refusal?.(error, input) ??
          (refusedBeforeWriting(error) ? {} : undefined);
        return (
          known && {
            kind: 'refused',
            // The Station's own sentence when it refused before writing; a
            // failure it did not word is described, never echoed raw.
            said:
              known.said ??
              (refusedBeforeWriting(error) && error.message
                ? error.message
                : errorText(error)),
            // Without permission, or against a policy, it stays refused.
            retryable:
              known.retryable ??
              !(
                known.fix ||
                (error instanceof StationHttpError && error.status === 403)
              ),
            ...(known.fix ? { fix: known.fix } : {}),
          }
        );
      };
      const failed = (next: WriteState): WriteResult<R> => {
        if (own.signal.aborted) return { ok: false, state: IDLE };
        current.ended = true;
        if (
          keptAs &&
          next.kind === 'refused' &&
          readKeptInput(keptAs)?.attempt === id
        )
          keepInput(keptAs, {
            input,
            attempt: id,
            notSaved: { said: next.said, retryable: next.retryable },
          });
        if (here()) setState(next);
        else leftBehind(true);
        return { ok: false, state: next };
      };

      const promised = () => {
        if (at.isCurrent?.() === false) return false;
        const { replayable = false } = options();
        return typeof replayable === 'function'
          ? replayable(input)
          : replayable;
      };

      show({ kind: 'saving' });
      const settled = await settleWrite<R>({
        write: () =>
          resumedFrom !== undefined
            ? Promise.reject(
                new DOMException(
                  'Its answer went with the page.',
                  'AbortError',
                ),
              )
            : at.write(input),
        askedAt,
        read: async (late) => {
          // The person saw that nothing can tell, and went on.
          if ((current.undecided && !here()) || at.isCurrent?.() === false) {
            own.abort();
            return 'unknown';
          }
          return (await options().readBack?.(input, late)) ?? 'untellable';
        },
        resend: () => {
          return promised() ? options().write(input) : undefined;
        },
        resends: promised,
        // Refusing it the second time says nothing about the first: that one
        // may be why (a revision that has moved on). The reads tell.
        isRefusal: (error, resent) => !resent && refusedAs(error) !== undefined,
        restarted: watchForRestart(),
        onReturn: onStationReturn,
        onProgress: (progress) => {
          if (progress.kind === 'slow')
            show({
              kind: 'saving',
              slow: true,
              ...(progress.lost ? { lost: true } : {}),
              ...(progress.stationAway ? { stationAway: true } : {}),
            });
          else if (here()) {
            current.undecided = true;
            show(progress);
          } else {
            // Nobody is there to decide, so say it once and stop.
            leftBehind(false);
            own.abort();
          }
        },
        signal: own.signal,
        readsSignIn: at.readsSignIn,
        ...at.settle,
      });
      if (!settled) return { ok: false, state: IDLE };
      if (settled.kind === 'saved') return saved(settled.result);
      return failed(
        settled.kind === 'refused'
          ? (refusedAs(settled.error) ?? NOT_THERE)
          : settled.byRecord
            ? NOT_DONE
            : NOT_THERE,
      );
    },
    [],
  );

  const run = useCallback((input: I) => begin(input), [begin]);

  // A form that comes back with something unsettled is filled again and goes on
  // finding out. After the commit, so the form's own first effects are done.
  const keepKey = options.keep?.key;
  useEffect(() => {
    if (!keepKey) return;
    let gone = false;
    queueMicrotask(() => {
      const { keep } = latest.current;
      if (gone || attempt.current || keep?.key !== keepKey) return;
      const fills = keep.fillsWith ?? 'anything';
      const kept = readKeptInput<I>(keepKey);
      if (!kept || fills === 'nothing') return;
      if (fills === 'not saved' && !kept.notSaved) return;
      const input = keep.restore(kept.input);
      if (!kept.notSaved) {
        void begin(input, kept.askedAt ?? 0);
        return;
      }
      lastInput.current = { value: input };
      attempt.current = {
        stop: new AbortController(),
        left: false,
        ended: true,
        keptAs: keepKey,
        id: kept.attempt ?? randomCorrelationId(),
      };
      setState({ kind: 'refused', ...kept.notSaved });
    });
    return () => {
      gone = true;
    };
  }, [keepKey, begin]);

  /** Send the last input again: the person's own decision. */
  const retry = useCallback(async (): Promise<void> => {
    const last = lastInput.current;
    if (last) await run(last.value);
  }, [run]);

  /**
   * Puts the control back, for example when its dialog closes. A write on its
   * way goes on, as it does when the screen is left.
   */
  const reset = useCallback(() => {
    if (attempt.current) {
      attempt.current.left = true;
      // The person saw how it stands and put it away.
      if (
        (attempt.current.ended || attempt.current.undecided) &&
        attempt.current.keptAs
      )
        forgetInput(attempt.current.keptAs, attempt.current.id);
    }
    attempt.current = null;
    lastInput.current = null;
    setState(IDLE);
  }, []);

  return {
    state,
    pending: state.kind === 'saving',
    run,
    resume: begin,
    retry,
    reset,
  };
}
