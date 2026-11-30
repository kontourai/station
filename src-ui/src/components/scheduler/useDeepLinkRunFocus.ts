import { type RefObject, useEffect, useRef } from 'react';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../../lib/startup-presentation';

/** Where focus rests before anyone has put it anywhere: the page's own. */
function focusIsUnclaimed(): boolean {
  const active = document.activeElement;
  return (
    !active ||
    active === document.body ||
    active === document.documentElement ||
    // The route's own landmark: where "Skip to content" and a navigation leave it.
    active.id === 'station-main'
  );
}

interface Applied {
  link: string;
  runId: string;
  row: HTMLElement;
  /** Whether this link's focus was actually put on that row. */
  applied: boolean;
}

/**
 * Takes a deep link's focus to the run it names, once.
 *
 * The run can arrive after the page has been used: a read still on the wire
 * when the person starts tabbing must not pull focus back to a row. So the
 * link's focus is applied only while focus is still where the page put it
 * (nowhere, or the route's own landmark), and a link whose first arrival found
 * focus claimed never applies later. A newer attempt that replaces the target
 * takes focus from the row it replaced only while that row still holds it, or
 * lost it by being replaced; focus on a control inside the old row, or
 * anywhere else, stays where the person put it.
 *
 * While the launch intro covers the app (inert, so focus would be lost) the
 * decision waits for it to finish.
 */
export function useDeepLinkRunFocus(
  link: string | null | undefined,
  targetId: string | undefined,
  rowRef: RefObject<HTMLElement | null>,
): void {
  const last = useRef<Applied | null>(null);
  useEffect(() => {
    if (!link || !targetId) return;
    const decide = () => {
      const row = rowRef.current;
      if (!row) return;
      const prior = last.current;
      if (prior?.link === link) {
        if (prior.runId === targetId) return;
        const active = document.activeElement;
        const replacedItself =
          (!active || active === document.body) &&
          (!prior.row.isConnected || !prior.row.hasAttribute('tabindex'));
        const handoff =
          prior.applied && (active === prior.row || replacedItself);
        last.current = { link, runId: targetId, row, applied: handoff };
        if (handoff) row.focus();
        return;
      }
      const apply = focusIsUnclaimed();
      last.current = { link, runId: targetId, row, applied: apply };
      if (apply) row.focus();
    };
    if (initialStartupIsActive()) return afterInitialStartup(decide);
    decide();
  }, [link, targetId, rowRef]);
}
