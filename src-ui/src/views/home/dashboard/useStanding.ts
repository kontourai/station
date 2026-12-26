import { type RefObject, useEffect, useLayoutEffect, useState } from 'react';
import { HOME_FINISHED_ROWS, HOME_LIST_ROWS } from '../home-card-sizes';

/** How many rows each part above the Projects has room for. */
export interface Rooms {
  needs: number;
  /** Lines about other Stations, under what needs the person. */
  elsewhere: number;
  working: number;
  finished: number;
}
export type LimitedList = 'needs' | 'working' | 'projects';

interface Stands {
  scope: string;
  rooms?: Rooms;
  /** The Projects in the order they were first read in, and how many rows. */
  projects?: { order: readonly string[]; rows: number };
  opened: readonly LimitedList[];
}

/**
 * Nothing comes in above what a person can already read or press. Home's
 * answers arrive in any order, so once something further down can be read,
 * every part above it keeps the room it has then: what comes later shows in
 * that room or, without one, at the end of the page. The Projects stay in the
 * order they were first shown in. Each part takes its usual place and size at
 * the next look: on opening Home again, or on coming back to its window.
 */
export function useStanding({
  scope,
  below,
  rooms,
  projects,
}: {
  scope: string;
  /** Something under the first lists can be read. */
  below: boolean;
  rooms: Rooms;
  /** Absent until the Projects can be read. */
  projects?: { order: readonly string[]; rows: number };
}) {
  const [kept, setKept] = useState<Stands>();
  let stands: Stands = kept?.scope === scope ? kept : { scope, opened: [] };
  if (below && !stands.rooms) stands = { ...stands, rooms };
  if (projects && !stands.projects) stands = { ...stands, projects };
  if (stands !== kept && (stands.rooms || stands.projects)) setKept(stands);
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === 'visible') setKept(undefined);
    };
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  return {
    rooms: stands.rooms,
    projects: stands.projects,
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

/** Lists that stand beside each other, from the widths in `HomeView.css`. */
export type BoardLayout = 'one' | 'two' | 'three';

/** How many of the first lists stand side by side in `board`. */
export function useBoardLayout(board: RefObject<HTMLElement | null>) {
  const [layout, setLayout] = useState<BoardLayout>('one');
  useLayoutEffect(() => {
    const node = board.current;
    if (!node) return;
    const measure = () => {
      const rem =
        node.getBoundingClientRect().width /
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      setLayout(rem >= 98 ? 'three' : rem >= 46 ? 'two' : 'one');
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [board]);
  return layout;
}

/** Lists side by side have the room of the longest of them. */
export function roomsBeside(rooms: Rooms, layout: BoardLayout): Rooms {
  if (layout === 'one') return rooms;
  const { needs, working, finished } = rooms;
  const longest = Math.max(
    needs,
    working,
    layout === 'three' ? finished : 0,
    1,
  );
  return {
    ...rooms,
    needs: longest,
    working: longest,
    // Its own rows stand beside each other, or it stands beside those two.
    finished:
      finished &&
      (layout === 'two'
        ? HOME_FINISHED_ROWS
        : Math.min(HOME_FINISHED_ROWS, longest)),
  };
}

/** What a list of `count` rows shows in its room. */
export interface Fit {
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
): Fit {
  // A list with room for more than its rows has its own way to the rest.
  if (room === undefined || count <= room || room > HOME_LIST_ROWS)
    return { tight: false };
  const shown = Math.max(room, 1);
  return {
    limit: opened ? count : shown,
    tight: room === 0 && !opened,
    rest: count > shown ? count : undefined,
  };
}
