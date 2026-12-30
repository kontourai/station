/**
 * archive#1223 (offline) — reconnect invalidation.
 *
 * Cache-first persistence (`../lib/queryPersistence.ts`) shows the
 * last-loaded data instantly, including data restored from a previous
 * session's IndexedDB cache. That data must be treated as stale the moment
 * the server is confirmed reachable again, so this invalidates the
 * whitelisted persisted queries on every transition into `'connected'` —
 * both the ordinary offline→online reconnect and the very first successful
 * connect after a cold boot (when the restored cache can be arbitrarily old).
 *
 * archive#3069 extends the same transition to drive recovery for queries that
 * ERRORED during the outage, whatever their key — see the comment on the
 * `refetchQueries` call below for why nothing else in the client can.
 *
 * Reuses the existing connection-health signal (`useConnectionStatus`,
 * already globally mounted via `ConnectionBannerSource`) rather than building a new
 * offline detector — this is an additional subscriber to the same shared
 * per-connection coordinator, not a second poller.
 */
import {
  connectionIndicatorState,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import { useIsRestoring, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { invalidatePersistedQueries } from '../lib/queryPersistence';
import { checkServerHealth, probeServerConnection } from '../lib/serverHealth';
import { publishStationAnswers } from '../lib/stationOnline';
import { publishStationReachability } from './useOwnFailure';

function wakeLiveStreams(): void {
  void import('./orchestration/ensureOrchestrationEventStream')
    .then(({ wakeOrchestrationEventStreams }) =>
      wakeOrchestrationEventStreams(),
    )
    .catch(() => {});
}

/** Retries code that could not download while the server was away. */
function recoverFailedSurfaces(): void {
  void import('../components/recoverLazyBoundaries')
    .then(({ recoverLazyBoundaries }) => recoverLazyBoundaries())
    .catch(() => {});
}

export function useQueryCacheReconnectSync(): void {
  const { status, reason, failureStreak, recheck } = useConnectionStatus({
    checkHealth: checkServerHealth,
    probeEndpoint: probeServerConnection,
    pollInterval: 10_000,
  });
  const queryClient = useQueryClient();
  const { activeConnection } = useConnections();
  const isRestoring = useIsRestoring();
  const { reobserve } = useAuthorityPersistence();
  const connected = status === 'connected';
  // As the top bar says it, so a short gap is none. It stays offline until the
  // Station answers, also while the next check runs.
  const [offline, setOffline] = useState(false);
  if (offline && connected) setOffline(false);
  else if (
    !offline &&
    !connected &&
    connectionIndicatorState({ status, reason, failureStreak }) === 'error'
  )
    setOffline(true);
  useEffect(
    () => publishStationReachability(connected, recheck, offline),
    [connected, recheck, offline],
  );
  useEffect(() => publishStationAnswers(!offline), [offline]);
  const id = activeConnection?.id;
  const bootId = activeConnection?.lastBootId;
  // #2319: even an already connected mount must refresh restored data.
  const last = useRef<{
    connected: boolean;
    id: typeof id;
    bootId: typeof bootId;
  } | null>(null);

  useEffect(() => {
    // Invalidating during the persisted-cache restore reaches an empty cache,
    // and the restore then lands the old snapshot untouched. Defer until the
    // restore settles; `isRestoring` is a dependency, so this re-runs then.
    // The ref is not advanced, so a connect seen mid-restore still counts.
    if (isRestoring) return;
    const previous = last.current;
    last.current = { connected, id, bootId };
    if (!connected) return;

    if (previous?.connected) {
      // Only a known boot change on the same Station signals a restart.
      if (
        previous.id !== id ||
        !previous.bootId ||
        !bootId ||
        previous.bootId === bootId
      )
        return;
      // Ordinary reconnects refresh runs with the persisted queries below.
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
    }
    if (previous) {
      // Scheduler events missed while offline are not replayed, even if
      // the new subscription opens without observing a stream failure.
      void queryClient.invalidateQueries({ queryKey: ['scheduler', 'jobs'] });
      wakeLiveStreams();
      recoverFailedSurfaces();
    }
    void queryClient.invalidateQueries({
      queryKey: ['scheduler', 'conversation-target-capability'],
    });
    if (!previous?.connected) {
      void invalidatePersistedQueries(queryClient);
      // archive#3069: when the VPN drops but Wi-Fi stays up, no browser
      // online event fires. Unpersisted reads such as Home's Recent work
      // can exhaust their retries. Recover failed reads across all keys
      // without refetching every successful query.
      void queryClient.refetchQueries({
        predicate: (query) => query.state.status === 'error',
      });
      // The authority observation itself lives on the bootstrap client above
      // this tree. While it is failed (this tree is then the unverified
      // fallback), a reconnect this tree saw re-reads it, so a route-only
      // outage recovers into the verified workspace without an app restart.
      // Never on mount: the failed read that mounted this tree is current,
      // and re-reading it unmounts the tree behind the access check, which
      // remounts it connected and re-reads again, without end.
      if (previous) reobserve?.();
    }
  }, [connected, isRestoring, queryClient, reobserve, id, bootId]);
}
