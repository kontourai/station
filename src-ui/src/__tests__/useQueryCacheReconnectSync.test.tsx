/**
 * @vitest-environment jsdom
 *
 * archive#1223 (offline) — reconnect invalidation.
 *
 * Mirrors ConnectionBannerSource.test.tsx's mock shape for `@kontourai/station-connect`
 * (same shared connection-status signal, no new offline detector).
 */
import type { FetchSseConnection } from '@kontourai/station-sdk';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQueries,
} from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureOrchestrationEventStream as openOrchestrationEventStream } from '../hooks/orchestration/ensureOrchestrationEventStream';
import { PERSISTED_QUERY_KEY_PREFIXES } from '../lib/queryPersistence';
import { followStationOnline } from '../lib/stationOnline';

import { observeSseFixture, ownSseFixture } from './helpers/ownedSseFixture';

const connections = vi.hoisted(
  () => new Map<FetchSseConnection, { settled: boolean }>(),
);
vi.mock('@kontourai/station-sdk', async (load) => {
  const sdk = await load<typeof import('@kontourai/station-sdk')>();
  return {
    ...sdk,
    fetchSSE: (...args: Parameters<typeof sdk.fetchSSE>) =>
      observeSseFixture(connections, sdk.fetchSSE(...args)),
  };
});

const retainRelease = ownSseFixture(connections);
function ensureOrchestrationEventStream(
  ...args: Parameters<typeof openOrchestrationEventStream>
) {
  return retainRelease(openOrchestrationEventStream(...args));
}

const connectionStatus: {
  status: 'connected' | 'connecting' | 'error';
  id: string;
  bootId: string | undefined;
  reason?: 'unreachable';
  failureStreak?: number;
} = {
  status: 'connecting',
  id: 'host',
  bootId: 'boot-a',
};

vi.mock('@kontourai/station-connect', async (load) => ({
  connectionIndicatorState: (
    await load<typeof import('@kontourai/station-connect')>()
  ).connectionIndicatorState,
  useConnections: () => ({
    activeConnection: {
      id: connectionStatus.id,
      lastBootId: connectionStatus.bootId,
    },
  }),
  useConnectionStatus: () => ({
    status: connectionStatus.status,
    checking: false,
    reason: connectionStatus.reason ?? null,
    failureStreak: connectionStatus.failureStreak ?? 0,
    blocked: false,
    recheck: vi.fn(),
  }),
}));

vi.mock('../lib/serverHealth', () => ({
  checkServerHealth: vi.fn(),
  probeServerConnection: vi.fn(),
}));

const recoverLazyBoundaries = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../components/recoverLazyBoundaries', () => ({
  recoverLazyBoundaries,
}));

import { useStationOutage } from '../hooks/useOwnFailure';
import { useQueryCacheReconnectSync } from '../hooks/useQueryCacheReconnectSync';

function wrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

beforeEach(() => {
  connectionStatus.status = 'connecting';
  connectionStatus.id = 'host';
  connectionStatus.bootId = 'boot-a';
  connectionStatus.reason = undefined;
  connectionStatus.failureStreak = undefined;
});

describe('useQueryCacheReconnectSync', () => {
  it('tells an outage as the top bar does: not a short gap, and until the Station answers', () => {
    followStationOnline();
    const stop = onlineManager.subscribe(() => {});
    const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    window.dispatchEvent(new Event('offline'));
    connectionStatus.status = 'connected';
    const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
      wrapper: wrapper(new QueryClient()),
    });
    const { result } = renderHook(() => useStationOutage());
    const failed = (failureStreak: number) => {
      Object.assign(connectionStatus, {
        status: 'error',
        reason: 'unreachable',
        failureStreak,
      });
      rerender();
    };
    failed(1);
    failed(2);
    expect(result.current.offline).toBe(false);
    expect(onlineManager.isOnline()).toBe(true);
    failed(3);
    expect(result.current.offline).toBe(true);
    expect(onlineManager.isOnline()).toBe(false);
    // The next check runs; nobody has answered yet.
    connectionStatus.status = 'connecting';
    rerender();
    expect(result.current.offline).toBe(true);
    expect(onlineManager.isOnline()).toBe(false);
    connectionStatus.status = 'connected';
    rerender();
    expect(result.current.offline).toBe(false);
    expect(onlineManager.isOnline()).toBe(true);
    expect(result.current.endedAt).toBeGreaterThan(0);
    network.mockRestore();
    stop();
  });

  it('recovers failed parts once per reconnect or new boot, and not on mount', async () => {
    recoverLazyBoundaries.mockClear();
    connectionStatus.status = 'connected';
    const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
      wrapper: wrapper(new QueryClient()),
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    await settle();
    expect(recoverLazyBoundaries).not.toHaveBeenCalled();

    connectionStatus.status = 'error';
    rerender();
    await settle();
    expect(recoverLazyBoundaries).not.toHaveBeenCalled();
    connectionStatus.status = 'connected';
    rerender();
    rerender();
    await waitFor(() => expect(recoverLazyBoundaries).toHaveBeenCalled());
    await settle();
    expect(recoverLazyBoundaries).toHaveBeenCalledTimes(1);

    // Down and up again between two checks: only the boot id shows it.
    connectionStatus.bootId = 'boot-b';
    rerender();
    await waitFor(() => expect(recoverLazyBoundaries).toHaveBeenCalledTimes(2));
  });

  it.each(['reconnect', 'new boot'])(
    'refreshes held scheduler rows, forecasts and history after %s',
    async (transition) => {
      connectionStatus.status = 'connected';
      const client = new QueryClient({
        defaultOptions: { queries: { staleTime: Infinity } },
      });
      const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
        wrapper: wrapper(client),
      });
      const keys = [
        ['scheduler', 'jobs'],
        ['scheduler', 'jobs', '2026-12-14', 'UTC'],
        ['runs'],
      ];
      for (const key of keys) client.setQueryData(key, 'before');
      const read = vi.fn(async () => 'after');
      const { result } = renderHook(
        () =>
          useQueries({
            queries: keys.map((queryKey) => ({ queryKey, queryFn: read })),
          }).map((query) => query.data),
        { wrapper: wrapper(client) },
      );
      expect(result.current).toEqual(['before', 'before', 'before']);
      expect(read).not.toHaveBeenCalled();
      if (transition === 'reconnect') {
        connectionStatus.status = 'error';
        rerender();
        connectionStatus.status = 'connected';
      } else connectionStatus.bootId = 'boot-b';
      rerender();
      await waitFor(() =>
        expect(result.current).toEqual(['after', 'after', 'after']),
      );
      expect(read).toHaveBeenCalledTimes(keys.length);
    },
  );

  it('keeps successful job reads on mount, initial boot discovery and a Station switch', () => {
    connectionStatus.status = 'connected';
    connectionStatus.bootId = undefined;
    const client = new QueryClient();
    const key = ['scheduler', 'jobs'];
    client.setQueryData(key, ['current']);
    const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
      wrapper: wrapper(client),
    });
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    connectionStatus.bootId = 'boot-a';
    rerender();
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    connectionStatus.id = 'other';
    connectionStatus.bootId = 'boot-b';
    rerender();
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    connectionStatus.bootId = 'boot-c';
    rerender();
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('invalidates the automation capability on reconnect and a changed boot', () => {
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
      wrapper: wrapper(queryClient),
    });
    connectionStatus.status = 'connected';
    rerender();
    expect(spy).toHaveBeenCalledWith({
      queryKey: ['scheduler', 'conversation-target-capability'],
    });
    spy.mockClear();
    connectionStatus.bootId = 'boot-b';
    rerender();
    expect(spy).toHaveBeenCalledWith({
      queryKey: ['scheduler', 'conversation-target-capability'],
    });
  });
  it('invalidates every whitelisted query on the first successful connect after boot (connecting -> connected)', () => {
    connectionStatus.status = 'connecting';
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
      wrapper: wrapper(queryClient),
    });
    expect(invalidateSpy).not.toHaveBeenCalled();

    connectionStatus.status = 'connected';
    rerender();

    for (const prefix of PERSISTED_QUERY_KEY_PREFIXES) {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: [prefix] });
    }
  });

  it('invalidates on an offline -> online reconnect', () => {
    connectionStatus.status = 'connected';
    const queryClient = new QueryClient();
    const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
      wrapper: wrapper(queryClient),
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    connectionStatus.status = 'error';
    rerender();
    expect(invalidateSpy).not.toHaveBeenCalled();

    connectionStatus.status = 'connected';
    rerender();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['agents'] });
  });

  /**
   * archive#3069. These two drive REAL query state rather than only spying on
   * the client: the defect was that an errored, non-persisted query had no
   * path back to a refetch, so a spy on `invalidateQueries` could not have
   * caught it — `invalidateQueries` was being called correctly the whole time,
   * just never for these keys, and an invalidation of an observer-less query
   * does not refetch it either way.
   */
  it('refetches a query that errored during the outage even though its key is not persisted', async () => {
    connectionStatus.status = 'error';
    const queryClient = new QueryClient();
    // 'orchestration-sessions' is deliberately excluded from
    // PERSISTED_QUERY_KEY_PREFIXES, so the whitelist path cannot reach it.
    // It backs Home's "Recent work", the card observed stuck on-device.
    expect(PERSISTED_QUERY_KEY_PREFIXES as readonly string[]).not.toContain(
      'orchestration-sessions',
    );
    const queryFn = vi.fn().mockRejectedValue(new Error('unreachable'));
    await queryClient.prefetchQuery({
      queryKey: ['orchestration-sessions'],
      queryFn,
      retry: false,
    });
    expect(queryClient.getQueryState(['orchestration-sessions'])?.status).toBe(
      'error',
    );
    expect(queryFn).toHaveBeenCalledTimes(1);

    const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
      wrapper: wrapper(queryClient),
    });
    queryFn.mockResolvedValue(['session-1']);
    connectionStatus.status = 'connected';
    rerender();

    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
    // The refetch is in flight at that point; the card only clears once it
    // lands, so assert the recovered state rather than just the call.
    await vi.waitFor(() =>
      expect(
        queryClient.getQueryState(['orchestration-sessions'])?.status,
      ).toBe('success'),
    );
  });

  it('leaves a query that already holds data alone, so reconnect is recovery and not a blanket refetch', async () => {
    connectionStatus.status = 'error';
    const queryClient = new QueryClient();
    const queryFn = vi.fn().mockResolvedValue(['ok']);
    await queryClient.prefetchQuery({
      queryKey: ['attention'],
      queryFn,
    });
    expect(queryFn).toHaveBeenCalledTimes(1);

    const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
      wrapper: wrapper(queryClient),
    });
    connectionStatus.status = 'connected';
    rerender();

    await Promise.resolve();
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it('does not invalidate on a transition that never reaches connected', () => {
    connectionStatus.status = 'connecting';
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
      wrapper: wrapper(queryClient),
    });

    connectionStatus.status = 'error';
    rerender();

    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});

/**
 * The live stream and the health poll recover separately. After a server
 * restart the poll reports `connected` within its ten-second interval, while
 * the stream could be up to thirty seconds into a backoff: freshly loaded
 * lists beside "Reconnecting live updates…".
 *
 * The stream module and the SDK transport are real here; only `fetch` is
 * stubbed, so "woken" means another request was sent.
 */
describe('useQueryCacheReconnectSync and the live stream', () => {
  it('cuts the orchestration stream backoff short when health recovers', async () => {
    const apiBase = 'https://reconnect-sync-stream-wake.example.test';
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => {
        throw new TypeError('network down');
      },
    );
    vi.stubGlobal('fetch', fetchMock);
    const streamRequests = () =>
      fetchMock.mock.calls.filter(([input]) =>
        String(input).startsWith(`${apiBase}/api/orchestration/events`),
      ).length;

    connectionStatus.status = 'error';
    ensureOrchestrationEventStream(apiBase);
    const { rerender } = renderHook(() => useQueryCacheReconnectSync(), {
      wrapper: wrapper(new QueryClient()),
    });
    // The first attempt failed; the stream is now inside its 2s backoff.
    await vi.waitFor(() => expect(streamRequests()).toBe(1));

    // Control: a render with health still down leaves the backoff alone.
    rerender();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(streamRequests()).toBe(1);

    connectionStatus.status = 'connected';
    rerender();
    await vi.waitFor(() => expect(streamRequests()).toBe(2), { timeout: 500 });
  });
});
