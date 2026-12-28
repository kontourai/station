import { useEffect, useState } from 'react';
import type { WriteState } from '../hooks/useSettledWrite';
import { WRITE_NEWS, type WriteWords } from './SettledOutcome';
import type { AttachedNoticeMessage } from './state/AttachedNotice';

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
      text: state.slow ? words.still : words.pending,
      detail: state.stationAway ? WRITE_NEWS.away : undefined,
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
