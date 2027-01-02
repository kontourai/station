import { type RefObject, useLayoutEffect, useState } from 'react';
import { DASHBOARD_DAYS } from './home-dashboard-model';

const HALF = 7;
/** Below this the bars stand beside the name (`HomeBoard.css`). */
const COLUMNS_REM = 46;
/** What stands before a name and between it and the bars. */
const BESIDE_REM = 2 + 0.75 + 0.75;

/**
 * How many days of bars a row has room for beside its Project's whole name:
 * all, the newest seven, or none. The name says which Project it is; the bars
 * only add to it.
 */
export function daysThatFit(name: number, room: number, rem: number): number {
  const left = room - name - BESIDE_REM * rem;
  if (left >= 7 * rem) return DASHBOARD_DAYS;
  return left >= 3.5 * rem ? HALF : 0;
}

/** The days each row of `list` has room for, by Project. */
export function useBarDays(
  list: RefObject<HTMLElement | null>,
  slugs: string,
): (slug: string) => number {
  const [short, setShort] = useState<Readonly<Record<string, number>>>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: other Projects are other rows to measure
  useLayoutEffect(() => {
    const node = list.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const titles = [
      ...node.querySelectorAll<HTMLElement>('[data-project-name]'),
    ];
    const measure = () => {
      const rem = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      const next: Record<string, number> = {};
      if (node.clientWidth && node.clientWidth < COLUMNS_REM * rem)
        for (const title of titles) {
          const days = daysThatFit(
            title.scrollWidth,
            node.clientWidth - 2 * rem,
            rem,
          );
          if (days < DASHBOARD_DAYS)
            next[title.dataset.projectName as string] = days;
        }
      setShort((before) =>
        JSON.stringify(before) === JSON.stringify(next) ? before : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const one of [node, ...titles]) observer.observe(one);
    return () => observer.disconnect();
  }, [list, slugs]);
  return (slug) => short[slug] ?? DASHBOARD_DAYS;
}
