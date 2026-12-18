import { useEffect } from 'react';

/**
 * The surface every Station dialog and sheet draws (`ResponsiveDialogSurface`).
 * A closed one stays in the tree, hidden and `aria-hidden`, so only an open one
 * counts.
 */
const OVERLAY = '.responsive-surface-overlay:not([aria-hidden="true"])';

const MAX_FRAMES_FOR_DIALOG = 300;

/**
 * When the row arrives before close, the overlay can disappear a paint before
 * the dialog schedules focus restoration. While focus is on the body, the
 * opener can still scroll the list back to the top. Wait for focus to land
 * without taking it away from the opener.
 */
export function useScrollIntoViewWhenSettled(id: string | undefined): void {
  useEffect(() => {
    if (!id) return;
    let frame = 0;
    let waited = 0;
    let quiet = 0;
    let sawDialog = Boolean(document.querySelector(OVERLAY));
    const settle = () => {
      waited += 1;
      const open = Boolean(document.querySelector(OVERLAY));
      sawDialog ||= open;
      const active = document.activeElement;
      const awaitingFocus =
        sawDialog &&
        (!active ||
          active === document.body ||
          active === document.documentElement);
      quiet = open || awaitingFocus ? 0 : quiet + 1;
      if (quiet >= 2 || waited >= MAX_FRAMES_FOR_DIALOG) {
        document.getElementById(id)?.scrollIntoView?.({ block: 'nearest' });
        return;
      }
      frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [id]);
}
