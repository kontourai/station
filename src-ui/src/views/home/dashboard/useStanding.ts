import { type RefObject, useLayoutEffect, useState } from 'react';
import { type RowLimit, rowsShown } from '../home-card-sizes';

export type LimitedList = 'needs' | 'working' | 'projects';

/**
 * For as long as one look at Home lasts: the Projects in the order they were
 * first shown in, and the lists somebody has opened.
 */
export function useStanding(look: number, order?: readonly string[]) {
  const [kept, setKept] = useState<{
    look: number;
    order?: readonly string[];
    opened: readonly LimitedList[];
  }>({ look, opened: [] });
  let stands: typeof kept = kept.look === look ? kept : { look, opened: [] };
  if (order && !stands.order) stands = { ...stands, order };
  if (stands !== kept) setKept(stands);
  return {
    order: stands.order,
    opened: (list: LimitedList) => stands.opened.includes(list),
    toggle: (list: LimitedList) =>
      setKept({
        ...stands,
        opened: stands.opened.includes(list)
          ? stands.opened.filter((one) => one !== list)
          : [...stands.opened, list],
      }),
  };
}

/** How many of the first lists stand side by side: one, two or three. */
export type BoardLayout = keyof RowLimit;

/** The widths are those in `HomeView.css`. */
export function useBoardLayout(board: RefObject<HTMLElement | null>) {
  const [layout, setLayout] = useState<BoardLayout>('narrow');
  useLayoutEffect(() => {
    const node = board.current;
    if (!node) return;
    const measure = () => {
      const rem =
        node.getBoundingClientRect().width /
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      setLayout(rem >= 98 ? 'full' : rem >= 46 ? 'wide' : 'narrow');
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [board]);
  return layout;
}

/** What a list of `count` rows shows in its room. */
export interface Fit {
  /** Rows to show. */
  limit: number;
  /** Its one row stands where a single line did. */
  tight: boolean;
  /** There are others, which the heading leads to. */
  more: boolean;
}

export function fitIn(
  count: number,
  room: number | undefined,
  opened: boolean,
  usual: number,
): Fit {
  // A list that had more rows than it shows has room for its usual number.
  const shown =
    room === undefined
      ? rowsShown(count, usual)
      : room > usual + 1
        ? usual
        : Math.max(room, 1);
  const more = count > shown;
  return {
    limit: more && !opened ? shown : count,
    tight: room === 0 && count > 0 && !opened,
    more,
  };
}
