import { useState } from 'react';
import type { StationConnection } from '../../connections/station-connection';
import { describeStationFailure } from '../../utils/stationFailure';

/** The query-result fields the derivation reads; any `useQuery` result fits. */
interface RetainableRead {
  data: unknown;
  error: unknown;
  /** When this query entry last failed; survives the reset a refetch makes. */
  errorUpdatedAt: number;
  fetchStatus: 'fetching' | 'paused' | 'idle';
}

/**
 * Whether Retry is an honest offer for this failure: `describeStationFailure`
 * decides, so every surface that offers Retry (a row, a rail button, a held
 * list's Refresh, a page) asks here rather than offering it unconditionally.
 */
export function readFailureRetryable(
  error: unknown,
  connection?: StationConnection,
): boolean {
  const failure = describeStationFailure(error, connection);
  return failure.recovery !== 'reconnect' && failure.retryable !== false;
}

export interface RetainedReadFailure {
  /** The failure to describe: the current one, or the last one while re-checking. */
  error: unknown;
  /**
   * A re-check is pending: on the wire, or held by TanStack until the network
   * or window focus returns. A Retry tap while it is held only rejoins the
   * held fetch and sends nothing, so callers should show the pending state,
   * not an enabled button that silently does nothing.
   */
  retrying: boolean;
  /**
   * Whether Retry is an honest offer. `describeStationFailure` decides: a
   * refusal that needs a sign-in, or a failure it says retrying cannot fix,
   * offers none. Callers do not reconstruct this.
   */
  retryable: boolean;
  /**
   * What Station can say about the cause, or `undefined` when it had nothing
   * to name (an unexplained failure says "Couldn't load", and no filler).
   */
  detail: string | undefined;
  /**
   * The read failed while rows from an earlier answer are still held. Only
   * set when the caller asked for it with `held`; the rows stay on screen.
   */
  held: boolean;
}

/**
 * A failed read that is being retried is still a failed read.
 *
 * TanStack Query resets a query that holds no data back to `pending` — error
 * cleared — at the start of every refetch. A view that branches on
 * `isLoading` before `error` therefore swaps its error card for a skeleton on
 * every background retry (reconnect recovery, an SSE resync, a Retry tap) and
 * back when that retry fails too. Over a dropped connection those retries
 * repeat, and the surface flickered between the two states.
 *
 * This keeps the failure on screen until a refetch answers — including one
 * TanStack paused because the device is offline. Held data wins by default: a
 * failed refresh of a read that already has data returns `null`, so the view
 * keeps drawing what it has. A list that also wants to say its refresh failed
 * passes `held: true` and gets the failure back with `held` set.
 */
export function useRetainedReadFailure(
  query: RetainableRead,
  options: { held?: boolean; connection?: StationConnection } = {},
): RetainedReadFailure | null {
  const [last, setLast] = useState<{ error: unknown; at: number } | null>(null);
  // Setting state during render is React's sanctioned way to remember a
  // previous render's value; it re-renders before committing. The time is
  // compared too, so a transport that rejects with one shared error instance
  // still advances the record.
  if (
    query.error != null &&
    (query.error !== last?.error || query.errorUpdatedAt !== last.at)
  ) {
    setLast({ error: query.error, at: query.errorUpdatedAt });
  }
  const retrying = query.fetchStatus !== 'idle';
  const describe = (error: unknown, held: boolean): RetainedReadFailure => {
    const failure = describeStationFailure(error, options.connection);
    return {
      error,
      retrying,
      held,
      retryable: readFailureRetryable(error, options.connection),
      detail: failure.unexplained ? undefined : failure.body,
    };
  };
  if (query.data !== undefined)
    return options.held && query.error != null
      ? describe(query.error, true)
      : null;
  if (query.error != null) return describe(query.error, false);
  // Only this entry's own failure is retained: matching the failure time
  // keeps a previous query key's error from describing a different read.
  if (retrying && last && last.at === query.errorUpdatedAt && last.at > 0)
    return describe(last.error, false);
  return null;
}
