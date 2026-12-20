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
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import { useIsRestoring, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { invalidatePersistedQueries } from '../lib/queryPersistence';
import { checkServerHealth, probeServerConnection } from '../lib/serverHealth';

function wakeLiveStreams(): void {
  void import('./orchestration/ensureOrchestrationEventStream')
    .then(({ wakeOrchestrationEventStreams }) =>
      wakeOrchestrationEventStreams(),
    )
    .catch(() => {});
}

export function useQueryCacheReconnectSync(): void {
  const { status } = useConnectionStatus({
    checkHealth: checkServerHealth,
    probeEndpoint: probeServerConnection,
    pollInterval: 10_000,
  });
  const queryClient = useQueryClient();
  const { activeConnection } = useConnections();
  const isRestoring = useIsRestoring();
  const { reobserve } = useAuthorityPersistence();
  // #2319: `null` until the first observation, NOT the status at mount. App
  // mounts beneath the authority gate, which only verifies after the server
  // has answered, so the shared connection coordinator is usually already
  // `connected` here. Seeding the ref with that status made the cold-boot
  // connect a non-transition: the restored cache — arbitrarily old, e.g. a
  // pane catalog from before a CLI `station plugin install` — was never
  // invalidated. `useOutboundQueueFlush` handles the same shape with its own
  // on-mount pass.
  const previousStatusRef = useRef<typeof status | null>(null);
  const previousBootRef = useRef({
    connectionId: activeConnection?.id,
    bootId: activeConnection?.lastBootId,
  });

  useEffect(() => {
    // Invalidating during the persisted-cache restore reaches an empty cache,
    // and the restore then lands the old snapshot untouched. Defer until the
    // restore settles; `isRestoring` is a dependency, so this re-runs then.
    // The ref is not advanced, so a connect seen mid-restore still counts.
    if (isRestoring) return;
    const previousStatus = previousStatusRef.current;
    previousStatusRef.current = status;
    const previousBoot = previousBootRef.current;
    const currentBoot = {
      connectionId: activeConnection?.id,
      bootId: activeConnection?.lastBootId,
    };
    previousBootRef.current = currentBoot;
    const bootChanged =
      previousBoot.connectionId === currentBoot.connectionId &&
      !!previousBoot.bootId &&
      !!currentBoot.bootId &&
      previousBoot.bootId !== currentBoot.bootId;
    if (
      status === 'connected' &&
      (previousStatus !== 'connected' || bootChanged)
    ) {
      void queryClient.invalidateQueries({
        queryKey: ['scheduler', 'conversation-target-capability'],
      });
      // The server answers again (or is a new boot): a live stream still
      // waiting out a backoff from the outage should not sit it out beside
      // lists this transition is about to refresh. Not on the first
      // observation, when no stream can be waiting yet. Imported on demand:
      // the stream module carries the chat event projections, which stay out
      // of the first-paint bundle (see `App.tsx`).
      if (previousStatus !== null) {
        wakeLiveStreams();
        // The scheduler stream does not replay changes made while offline.
        // A new subscription can open without having seen the old one's
        // error, leaving successful list, forecast and history reads stale.
        void queryClient.invalidateQueries({ queryKey: ['scheduler', 'jobs'] });
        // The persisted-query refresh below covers runs on a reconnect.
        if (bootChanged && previousStatus === 'connected')
          void queryClient.invalidateQueries({ queryKey: ['runs'] });
      }
    }
    if (previousStatus !== 'connected' && status === 'connected') {
      void invalidatePersistedQueries(queryClient);
      // archive#3069 — recover queries that FAILED during the outage, whatever
      // their key. `invalidatePersistedQueries` above only covers
      // `PERSISTED_QUERY_KEY_PREFIXES`, so every deliberately-unpersisted key
      // ('orchestration-*', 'attention', 'tasks', 'acp-connections', …) that
      // errored while the server was unreachable had NO path back to a refetch:
      //   - `refetchOnMount: false` and `refetchOnWindowFocus: false` (both set
      //     in `main.tsx`) rule out the two automatic paths a default client has;
      //   - `retry: 1` is long exhausted by the time the outage ends;
      //   - react-query's own `refetchOnReconnect` rides `onlineManager`, which
      //     listens to the window `online` event — and that event NEVER FIRES for
      //     the outage shape this app actually sees. Measured on-device
      //     (Pixel, debug build, CDP): dropping and restoring the Tailscale VPN
      //     leaves `navigator.onLine === true` throughout and emits zero
      //     online/offline events, because the Wi-Fi link never went down. Only
      //     the route did.
      // The user-visible result was a stale error card (Home's "Recent work
      // unavailable", backed by the unpersisted `orchestration-sessions` key)
      // that survived reconnection and could only be cleared by restarting the
      // app — reproduced on-device before this fix.
      //
      // Scoped to `status === 'error'` on purpose: this is recovery, not a
      // blanket refresh. Queries holding good data are left alone (no
      // thundering herd on every reconnect); only the ones with nothing to show
      // are re-driven, which is exactly what the outage broke.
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
      if (previousStatus !== null) reobserve?.();
    }
  }, [
    status,
    isRestoring,
    queryClient,
    reobserve,
    activeConnection?.id,
    activeConnection?.lastBootId,
  ]);
}
