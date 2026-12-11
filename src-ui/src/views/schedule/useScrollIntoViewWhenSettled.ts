import { useEffect } from 'react';

/**
 * The surface every Station dialog and sheet draws (`ResponsiveDialogSurface`).
 * A closed one stays in the tree, hidden and `aria-hidden`, so only an open one
 * counts.
 */
const OVERLAY = '.responsive-surface-overlay:not([aria-hidden="true"])';

/** Frames to wait for a closing dialog to leave; a stuck one ends the wait. */
const MAX_FRAMES_FOR_DIALOG = 300;

/**
 * Brings the element with this id into view once the page has settled after a
 * dialog. The dialog that made a row closes on success, and closing it is not
 * instant: its overlay leaves the tree, then the opener takes focus back a
 * frame later, and that focus can scroll the page back to the opener. A scroll
 * made before then lands and is undone, which left a new row below the fold on
 * a phone. So the scroll waits for no dialog to be open, then for two frames
 * (the focus return), and only then moves the row into view.
 *
 * The opener keeps focus: the scroll never moves it.
 */
export function useScrollIntoViewWhenSettled(id: string | undefined): void {
  useEffect(() => {
    if (!id) return;
    let frame = 0;
    let waited = 0;
    let quiet = 0;
    const settle = () => {
      waited += 1;
      if (document.querySelector(OVERLAY) && waited < MAX_FRAMES_FOR_DIALOG) {
        quiet = 0;
      } else {
        quiet += 1;
        if (quiet >= 2) {
          document.getElementById(id)?.scrollIntoView?.({ block: 'nearest' });
          return;
        }
      }
      frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [id]);
}
