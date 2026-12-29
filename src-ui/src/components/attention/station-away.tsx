import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useStationOutage } from '../../hooks/useOwnFailure';
import { STILL_MS } from './still-before-allow';
import './station-away.css';

/** One read of what is asked, as React Query reports it. */
interface Read {
  dataUpdatedAt: number;
  isError: boolean;
  isFetching: boolean;
  refetch: () => unknown;
}

/**
 * Whether nothing may be answered from this read: the Station can't be
 * reached, or it is back and what it asks was not read again yet. It asks by
 * itself. A read that then fails speaks for itself.
 */
export function useAwayFor({
  dataUpdatedAt,
  isError,
  isFetching,
  refetch,
}: Read): boolean {
  const { offline, endedAt } = useStationOutage();
  // What was never read is loading, or failed; it isn't old.
  const old = dataUpdatedAt > 0 && dataUpdatedAt < endedAt;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each time the Station comes back.
  useEffect(() => {
    if (endedAt > 0 && (old || isError)) void refetch();
  }, [endedAt]);
  return offline || (old && (isFetching || !isError));
}

/**
 * An entry that no longer waits, kept in its place while somebody is on the
 * list, asks once what became of it. Its buttons go when it was settled.
 */
export function useReadOnceGone(gone: boolean, refetch: () => unknown) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it stops waiting.
  useEffect(() => {
    if (gone) void refetch();
  }, [gone]);
}

/** A list's own answer, for the cards that have no read of their own. */
export const AwayContext = createContext(false);

export function useAway(): boolean {
  const list = useContext(AwayContext);
  return useStationOutage().offline || list;
}

/**
 * The buttons that answer. While the Station is away, words stand in their
 * room, to the pixel, so that nothing moves when it goes or comes back. Back
 * again, they take a press only once they have been in sight for a moment.
 */
export function WhileAway({
  away,
  className = '',
  children,
}: {
  away: boolean;
  className?: string;
  children: ReactNode;
}) {
  const room = useRef<HTMLDivElement>(null);
  const seen = useRef({ away, since: Number.NEGATIVE_INFINITY, early: false });
  const had = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (seen.current.away === away) return;
    seen.current.away = away;
    const active = document.activeElement;
    if (away) {
      // The keyboard keeps its place while its button is out of sight.
      if (active instanceof HTMLElement && room.current?.contains(active)) {
        had.current = active;
        room.current.focus({ preventScroll: true });
      }
      return;
    }
    seen.current.since = performance.now();
    if (active === room.current) had.current?.focus({ preventScroll: true });
    had.current = null;
  }, [away]);
  const tooEarly = () => performance.now() - seen.current.since < STILL_MS;
  return (
    <div
      ref={room}
      className={`while-away ${className}`}
      data-away={away || undefined}
      tabIndex={-1}
      onPointerDownCapture={() => {
        seen.current.early = tooEarly();
      }}
      onClickCapture={(event) => {
        const early = seen.current.early || tooEarly();
        seen.current.early = false;
        if (!early) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {children}
      {away && (
        <span className="while-away__note">Answer when Station is back</span>
      )}
    </div>
  );
}

let speaking = false;

/** Says an outage once to a screen reader, whichever lists are open. */
export function StationAway() {
  const { offline } = useStationOutage();
  const [speaks, setSpeaks] = useState(false);
  useEffect(() => {
    if (!offline || speaking) return;
    speaking = true;
    setSpeaks(true);
    return () => {
      speaking = false;
      setSpeaks(false);
    };
  }, [offline]);
  return (
    <span className="sr-only" role="status">
      {speaks && 'Station can’t be reached. You can answer when it’s back.'}
    </span>
  );
}
