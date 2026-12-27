import { type RefObject, useLayoutEffect, useState } from 'react';
import type { RowLimit } from '../home-card-sizes';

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
  /** Rows it shows before its own "Show all". */
  usual: number;
  /** Rows to show; absent when the list has its usual room. */
  limit?: number;
  /** Its one row stands where a single line did. */
  tight: boolean;
  /** How many there are, when the heading leads to the rest. */
  rest?: number;
}

export function fitIn(
  count: number,
  room: number | undefined,
  opened: boolean,
  usual: number,
): Fit {
  // A list with room for more than its rows has its own way to the rest. When
  // one goes, the last alone is not shown in its place: it is the higher.
  const own = room !== undefined && room > usual + 1;
  if (room === undefined || (own ? count !== usual + 1 : count <= room))
    return { usual, tight: false };
  const shown = own ? usual : Math.max(room, 1);
  return {
    usual,
    limit: opened ? count : shown,
    tight: room === 0 && !opened,
    rest: count > shown ? count : undefined,
  };
}
