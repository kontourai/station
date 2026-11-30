import { type RefObject, useEffect, useMemo, useRef } from 'react';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../../lib/startup-presentation';

/**
 * How many times the person has pressed the pointer or a key on the page. A
 * click on non-focusable content sends focus back to the page, where it reads
 * as unclaimed, so where focus is now cannot tell "nobody used the page" from
 * "somebody did and then clicked the heading". The count can: a link takes the
 * count when its page arrives and compares it when the run does. Presses while
 * the launch intro covers the app are not the person using the page.
 */
let presses = 0;
if (typeof document !== 'undefined') {
  const count = () => {
    if (!initialStartupIsActive()) presses += 1;
  };
  document.addEventListener('pointerdown', count, true);
  document.addEventListener('keydown', count, true);
}

/**
 * The press count as a page for `link` arrives, held for as long as the link
 * is the same. Pass it to every host of the link's focus, so one that mounts
 * after the person has used the page (the run table, which exists once there
 * are runs) still knows it.
 */
export function useLinkArrival(link: string | null | undefined): number {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new link is a new arrival
  return useMemo(() => presses, [link]);
}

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
 * (nowhere, or the route's own landmark) and the person has not used the page
 * since the link arrived: a click on non-focusable content sends focus back to
 * the page, which looks unclaimed, so any pointer press or key press counts as
 * the person taking over. A link whose first arrival found focus claimed never
 * applies later. A newer attempt that replaces the target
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
  arrivedAt?: number,
): void {
  const last = useRef<Applied | null>(null);
  // A host that mounts with the page has no earlier arrival to be told of.
  const ownArrival = useRef(presses);
  const arrival = arrivedAt ?? ownArrival.current;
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
          prior.applied &&
          presses === arrival &&
          (active === prior.row || replacedItself);
        last.current = { link, runId: targetId, row, applied: handoff };
        if (handoff) row.focus();
        return;
      }
      const apply = presses === arrival && focusIsUnclaimed();
      last.current = { link, runId: targetId, row, applied: apply };
      if (apply) row.focus();
    };
    if (initialStartupIsActive()) return afterInitialStartup(decide);
    decide();
  }, [link, targetId, rowRef, arrival]);
}
