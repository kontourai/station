import { useEffect, useState } from 'react';
import { type HomeCardSizes, hadWork } from './home-card-sizes';

/** How many rows each part of Home has room for. */
export interface Rooms {
  needs: number;
  /** Lines about other Stations, under what needs the person. */
  elsewhere: number;
  working: number;
  finished: number;
  /** Absent while nobody knows; what is below the Projects then waits. */
  projects?: number;
}
export interface HomeRooms {
  /** Which look this is: a new one may give every part another room. */
  look: number;
  /** Absent until Home is drawn. */
  rooms?: Rooms;
  /** Takes the rooms, for this look or as the next one. */
  settle: (rooms: Rooms, next?: boolean) => void;
}

/** Longer than this Home does not wait for its answers before it is drawn. */
const DRAWN_BY_MS = 1_000;

/**
 * Once a part of Home is drawn, nothing that comes later moves it. So Home
 * waits for its answers for a moment, and is then drawn with the rooms it knows
 * or, on a slow line, with those of last time. They stay until the next look:
 * on opening Home again, or on coming back to its window.
 */
export function useHomeRooms(scope: string, known: Rooms): HomeRooms {
  const [kept, setKept] = useState<{
    scope: string;
    look: number;
    rooms?: Rooms;
    late?: boolean;
  }>({ scope, look: 0 });
  let state = kept;
  if (state.scope !== scope) state = { scope, look: state.look + 1 };
  if (state.late && !state.rooms) state = { ...state, rooms: known };
  if (
    state.rooms &&
    state.rooms.projects === undefined &&
    known.projects !== undefined
  )
    state = { ...state, rooms: { ...state.rooms, projects: known.projects } };
  if (state !== kept) setKept(state);
  useEffect(() => {
    const timer = setTimeout(
      () =>
        setKept((now) => (now.scope === scope ? { ...now, late: true } : now)),
      DRAWN_BY_MS,
    );
    return () => clearTimeout(timer);
  }, [scope]);
  return {
    look: state.look,
    rooms: state.rooms,
    settle: (rooms, next = false) =>
      setKept((now) =>
        next
          ? { ...now, look: now.look + 1, rooms }
          : now.rooms
            ? now
            : { ...now, rooms },
      ),
  };
}

/** Before an answer: what was there last time, or a row on a first visit. */
export function guessedRows(held: HomeCardSizes) {
  const first = !hadWork(held) && held.seenAt === 0;
  return {
    needs: first ? 1 : held.needs,
    working: first ? 1 : held.working,
    // What was running then has probably finished since.
    finished: first ? 1 : held.finished + held.working,
    projects: held.projects > 0 ? held.projects + held.loose : undefined,
  };
}
