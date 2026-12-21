import { useEffect } from 'react';

const OVERLAY = '.responsive-surface-overlay';
const OPEN_OVERLAY = `${OVERLAY}:not([aria-hidden="true"])`;
const MAX_FRAMES_FOR_FOCUS = 300;

/**
 * Keep the scroll pending while a dialog is open, even if the row arrives
 * early. Returning focus to the opener can undo an earlier scroll.
 */
export function useScrollIntoViewWhenSettled(id: string | undefined): void {
  useEffect(() => {
    if (!id) return;
    let frame: number | undefined;
    let framesSinceClose = 0;
    let quiet = 0;
    let sawDialog = Boolean(document.querySelector(OPEN_OVERLAY));
    const settle = () => {
      frame = undefined;
      const open = Boolean(document.querySelector(OPEN_OVERLAY));
      sawDialog ||= open;
      const row = document.getElementById(id);
      if (open || !row) {
        framesSinceClose = 0;
        quiet = 0;
        return;
      }
      const active = document.activeElement;
      const focusInSurface = Boolean(active?.closest(OVERLAY));
      const awaitingFocus =
        focusInSurface ||
        (sawDialog &&
          (!active ||
            active === document.body ||
            active === document.documentElement));
      framesSinceClose += 1;
      quiet = awaitingFocus ? 0 : quiet + 1;
      if (quiet >= 2 || framesSinceClose >= MAX_FRAMES_FOR_FOCUS) {
        observer.disconnect();
        row.scrollIntoView?.({ block: 'nearest' });
        return;
      }
      schedule();
    };
    const schedule = () => {
      frame ??= requestAnimationFrame(settle);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ['aria-hidden'],
    });
    schedule();
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [id]);
}
