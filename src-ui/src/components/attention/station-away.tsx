import { createContext, useContext, useEffect } from 'react';
import { useStationOutage } from '../../hooks/useOwnFailure';
import { OfflineGlyph } from '../icons/Glyph';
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
  const old = dataUpdatedAt < endedAt;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each time the Station comes back.
  useEffect(() => {
    if (endedAt > 0 && old) void refetch();
  }, [endedAt]);
  return offline || (old && (isFetching || !isError));
}

/** A list's own answer, for the cards that have no read of their own. */
export const AwayContext = createContext(false);

export function useAway(): boolean {
  const list = useContext(AwayContext);
  return useStationOutage().offline || list;
}

/** Said once, above what can't be answered now. */
export function StationAway() {
  return useStationOutage().offline ? (
    <p
      className="held-read-note station-away"
      data-offline="true"
      role="status"
    >
      <span className="held-read-note__glyph" aria-hidden="true">
        <OfflineGlyph />
      </span>
      <span>Station can’t be reached. You can answer when it’s back.</span>
    </p>
  ) : null;
}
