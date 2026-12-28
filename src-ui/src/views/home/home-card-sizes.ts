import type { CSSProperties } from 'react';

/** Home's two charts, in their order on the page. */
export const HOME_CHARTS = ['tokens', 'automations'] as const;
export type HomeChart = (typeof HOME_CHARTS)[number];

/** Rows a list on Home shows before its "Show all". */
export const HOME_LIST_ROWS = 5;
/** Finished chats Home names; the Inbox has the rest. */
export const HOME_FINISHED_ROWS = 3;

/** The same by the width of the page, whose steps are in `HomeView.css`. */
export interface RowLimit {
  /** One list under the other. */
  narrow: number;
  /** Two beside each other. */
  wide: number;
  /** Three beside each other. */
  full: number;
}
const everywhere = (rows: number): RowLimit => ({
  narrow: rows,
  wide: rows,
  full: rows,
});
/** So the Projects and the figures are in sight as well. */
export const HOME_NEEDS_ROWS: RowLimit = { narrow: 3, wide: 4, full: 4 };
export const HOME_WORKING_ROWS = everywhere(3);
export const HOME_PROJECT_ROWS = everywhere(HOME_LIST_ROWS);

/** One row alone is shown: a "Show all" for it says less than the row. */
export const rowsShown = (count: number, limit: number) =>
  count <= limit + 1 ? count : limit;

/** In rows: a line about another Station, and a heading between two lists. */
const LINE = 1 / 2;
const HEADING = 1.15;
const height = (count: number, limit: number) =>
  Math.max(1, rowsShown(count, limit));

/**
 * Beside what needs the person, finished work stands under what is running.
 * It gets the rows that fit there, so it does not push the Projects down.
 */
export function finishedLimit({
  needs,
  elsewhere,
  working,
}: {
  needs: number;
  elsewhere: number;
  working: number;
}): RowLimit {
  const room =
    height(needs, HOME_NEEDS_ROWS.wide) +
    elsewhere * LINE -
    height(working, HOME_WORKING_ROWS.wide) -
    HEADING;
  return {
    narrow: HOME_FINISHED_ROWS,
    wide: Math.min(HOME_FINISHED_ROWS, Math.max(1, Math.floor(room))),
    full: HOME_FINISHED_ROWS,
  };
}

/**
 * Rows of what needs the person that stand beside the two other lists, without
 * making the page longer: also when nobody knew how many there would be.
 */
export function needsBeside(rooms: {
  elsewhere: number;
  working: number;
  finished: number;
  needs: number;
}): number {
  const beside =
    height(rooms.working, HOME_WORKING_ROWS.wide) +
    HEADING +
    height(rooms.finished, finishedLimit(rooms).wide) -
    rooms.elsewhere * LINE;
  return Math.min(HOME_NEEDS_ROWS.wide, Math.floor(beside));
}

/** The height of so many rows, at every width, before anything is measured. */
export function roomFor(rows: number, limit: RowLimit) {
  return {
    '--rows-narrow': rowsShown(rows, limit.narrow),
    '--rows-wide': rowsShown(rows, limit.wide),
    '--rows-full': rowsShown(rows, limit.full),
  } as CSSProperties;
}

/** What Home held last time that it cannot know before its reads answer. */
export interface HomeCardSizes {
  /** The charts with figures. */
  charts: readonly HomeChart[];
  /** How many things waited: some are only known once every read answers. */
  needs: number;
  /** The rows of the other lists, for when their reads are late. */
  working: number;
  finished: number;
  projects: number;
  /** Whether chats of no Project had a row (0 or 1). */
  loose: number;
  /** Lines about chats that waited on other Stations. */
  elsewhere: number;
  /** Whether the person has had a chat of their own (0 or 1). */
  chats: number;
  /** When it was last known what had finished, epoch ms; 0 for never. */
  seenAt: number;
}

const key = (apiBase: string) => `station.home-card-sizes.v1:${apiBase}`;

/**
 * What the page held last time, on this device and for this Station, so the
 * first paint gives each part the height it will need. Only a guess at a
 * size, and it says nothing about the work, so it does not wait for the
 * Station to say who is asking. With no record, or one that cannot be read,
 * every part starts short.
 */
export function readCardSizes(apiBase: string | undefined): HomeCardSizes {
  let kept: {
    charts?: unknown;
    needs?: unknown;
    working?: unknown;
    finished?: unknown;
    projects?: unknown;
    loose?: unknown;
    elsewhere?: unknown;
    chats?: unknown;
    seenAt?: unknown;
  } | null = null;
  try {
    kept = JSON.parse(localStorage.getItem(key(apiBase ?? '')) ?? 'null');
  } catch {
    // Start short.
  }
  const { charts, needs, working, finished, projects, loose } = kept ?? {};
  const { elsewhere, chats, seenAt } = kept ?? {};
  const count = (value: unknown) =>
    typeof value === 'number' && value > 0 && value < 1000
      ? Math.floor(value)
      : 0;
  return {
    charts: HOME_CHARTS.filter(
      (chart) => Array.isArray(charts) && charts.includes(chart),
    ),
    needs: count(needs),
    working: count(working),
    finished: count(finished),
    projects: count(projects),
    loose: count(loose),
    elsewhere: count(elsewhere),
    // A record from before this was kept is that of somebody who isn't new.
    chats: seenAt && chats === undefined ? 1 : count(chats),
    seenAt: typeof seenAt === 'number' && seenAt > 0 ? seenAt : 0,
  };
}

/**
 * Whether this Station had a Project or a chat here last time, so this is no
 * first visit. It says nothing about what is there now.
 */
export const hadWork = (sizes: HomeCardSizes) =>
  sizes.projects + sizes.loose + sizes.needs + sizes.working + sizes.finished >
  0;

/** Forgets the counts of a Station that turned out to be empty. */
export function clearCardSizes(apiBase: string | undefined): void {
  writeCardSizes(apiBase, {
    charts: [],
    needs: 0,
    working: 0,
    finished: 0,
    projects: 0,
    loose: 0,
    elsewhere: 0,
    seenAt: 0,
  });
}

/** Keeps what changed beside what was there. */
export function writeCardSizes(
  apiBase: string | undefined,
  sizes: Partial<HomeCardSizes>,
): void {
  try {
    localStorage.setItem(
      key(apiBase ?? ''),
      JSON.stringify({ ...readCardSizes(apiBase), ...sizes }),
    );
  } catch {
    // The next visit starts short and grows once.
  }
}
