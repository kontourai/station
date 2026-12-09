import { isTerminalConnectionStatus } from '@kontourai/station-contracts/http';
import { StationHttpError } from './client/http';

/**
 * station#2327 — the optional init for a read that forwards react-query's
 * signal. Spread rather than passed as `undefined`: `authenticatedFetch`
 * carries the caller's arity through to `fetch`, and a read with no signal
 * must keep calling `fetch(url)` exactly as before.
 */
export function signalInit(signal?: AbortSignal): [] | [RequestInit] {
  return signal ? [{ signal }] : [];
}

/**
 * Same terminal/transient vocabulary as `fetchSSE`'s `classifySseFailure`
 * (`client/http.ts`): a credential failure (401/403) cannot clear by polling
 * again, so it stops the poll instead of retrying it forever beside a stream
 * that already stopped (archive#3436). Anything else (network failure, a
 * transient 5xx) keeps the query's cadence rather than going silent. Every
 * REST poll beside a stream shares this one split (archive#3444).
 */
export function pollUnlessTerminal(
  query: { state: { status: string; error?: unknown } },
  cadenceMs: number,
): number | false {
  return query.state.status === 'error' &&
    query.state.error instanceof StationHttpError &&
    isTerminalConnectionStatus(query.state.error.status)
    ? false
    : cadenceMs;
}
