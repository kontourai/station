import { useEffect, useState, useSyncExternalStore } from 'react';

/**
 * Whether the Station can be reached, as the app shell last saw it. Published
 * by `useQueryCacheReconnectSync`, so a small part can ask without a poller or
 * a provider of its own.
 */
let current: { reachable: boolean; recheck?: () => void } = { reachable: true };
/** An outage as the top bar tells it, which a short gap is not. */
let outage = { offline: false, endedAt: 0 };
const listeners = new Set<() => void>();

export function publishStationReachability(
  reachable: boolean,
  recheck?: () => void,
  offline = false,
) {
  if (
    current.reachable === reachable &&
    current.recheck === recheck &&
    outage.offline === offline
  )
    return;
  current = { reachable, recheck };
  if (outage.offline !== offline)
    outage = { offline, endedAt: offline ? outage.endedAt : Date.now() };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => current.reachable;

/** The last known answer, live. */
export function useStationReachable(): boolean {
  return useSyncExternalStore(subscribe, read, read);
}

const readOutage = () => outage;

/** Whether the top bar says "Offline", and when it last stopped saying so. */
export const useStationOutage = () =>
  useSyncExternalStore(subscribe, readOutage, readOutage);

/** Asks whether the Station can be reached now. */
export const recheckStation = () => current.recheck?.();

/** Time for a check to answer, and for a returning Station to serve the part. */
const SETTLE_MS = 3_000;

/**
 * Whether a background part should say that it failed. While the Station cannot
 * be reached, the connection state and the page say so for everything; a part
 * recovers by itself when it returns. It speaks only once it has stayed failed
 * with the Station in reach.
 */
export function useOwnFailure(failed: boolean): boolean {
  const reachable = useStationReachable();
  const [own, setOwn] = useState(false);
  useEffect(() => {
    if (!failed || !reachable) {
      setOwn(false);
      return;
    }
    if (!current.recheck) {
      setOwn(true);
      return;
    }
    // The failure may be the first sign of an outage.
    current.recheck();
    const timer = window.setTimeout(() => setOwn(true), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [failed, reachable]);
  return own && failed && reachable;
}
