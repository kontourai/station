import { useEffect, useState } from 'react';
import type { WriteState } from '../hooks/useSettledWrite';
import type { AttachedNoticeMessage } from './state/AttachedNotice';

/** What Station does meanwhile, in a sentence. */
const WRITE_NEWS = {
  away: 'Station isn’t answering right now. This goes on when it does.',
  finding: 'Station is finding out how it ended.',
  looking: 'Station keeps looking and shows it here when it’s done.',
};

/** What a write is called, for the messages of a save, delete or install. */
export interface WriteWords {
  /** A finished write: Saved, Deleted, Installed. */
  done: string;
  /** While the write is on its way: Saving…, Deleting…. */
  pending: string;
  /** While the write takes long: Still saving…. */
  still: string;
  /** A write that did not happen: Not saved, Not deleted. */
  notDone: string;
  /** The person's decision to send it again: Save again. */
  again: string;
  /** What may have happened when nothing can tell: "It may have run." */
  maybe: string;
}

/**
 * The same news as an `AttachedNotice`, for a place without a line of its own:
 * it lies over what is there. The control keeps its label and its size.
 */
function writeNotice(
  state: WriteState,
  words: WriteWords,
  onDismiss?: () => void,
  /** What it was about, where the control no longer shows it. */
  about?: string,
): AttachedNoticeMessage | null {
  if (state.kind === 'saving')
    return {
      tone: 'info',
      text: state.lost
        ? 'No answer yet'
        : state.slow
          ? words.still
          : words.pending,
      detail: state.stationAway
        ? WRITE_NEWS.away
        : state.lost
          ? WRITE_NEWS.finding
          : undefined,
    };
  if (state.kind === 'waited')
    return {
      tone: 'warning',
      text: state.tellable ? `${words.notDone} yet` : 'No answer',
      detail: about
        ? `“${about}”`
        : state.tellable
          ? WRITE_NEWS.looking
          : `Station’s answer got lost. ${words.maybe}`,
      onDismiss,
    };
  if (state.kind === 'refused')
    return {
      tone: state.retryable ? 'warning' : 'danger',
      text: words.notDone,
      detail: state.said,
      onDismiss,
    };
  return null;
}

/** A quick answer should not flash a message over the control's hint. */
export function useWriteNotice(state: WriteState, words: WriteWords) {
  const [show, setShow] = useState(false);
  const saving = state.kind === 'saving';
  useEffect(() => {
    if (!saving) {
      setShow(false);
      return;
    }
    const timer = setTimeout(() => setShow(true), 400);
    return () => clearTimeout(timer);
  }, [saving]);
  return saving && !show && !state.slow ? null : writeNotice(state, words);
}
