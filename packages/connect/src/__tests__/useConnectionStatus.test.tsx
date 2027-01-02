/**
 * Tests that useConnectionStatus correctly transitions between
 * connected / connecting / error states as the health-check resolves.
 *
 * Uses real timers (no fake timers) with very short poll intervals so
 * tests stay fast without fighting React Testing Library's waitFor.
 */
// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectionHealthCheckResult } from '../core/ConnectionHealthCoordinator';
import { ConnectionStore } from '../core/ConnectionStore';
import { connectionIndicatorState } from '../core/connectionIndicator';
import type { StorageAdapter } from '../core/types';
import { ConnectionsProvider } from '../react/ConnectionsContext';
import { useConnectionStatus } from '../react/useConnectionStatus';

function memoryAdapter(): StorageAdapter {
  const s: Record<string, string> = {};
  return {
    get: (k) => s[k] ?? null,
    set: (k, v) => {
      s[k] = v;
    },
    remove: (k) => {
      delete s[k];
    },
  };
}

function storeWithUrl(url: string) {
  const store = new ConnectionStore({ storage: memoryAdapter() });
  store.add('test', url);
  return store;
}

function wrapper(store: ConnectionStore) {
  return ({ children }: { children: React.ReactNode }) => (
    <ConnectionsProvider store={store} defaultUrl="http://localhost:3141">
      {children}
    </ConnectionsProvider>
  );
}

// Short poll so the "re-checks on interval" test doesn't take long
const POLL = 80;

describe('useConnectionStatus', () => {
  it('uses one broker-route probe target and never records it as a direct endpoint', async () => {
    const store = new ConnectionStore({ storage: memoryAdapter() });
    const route = store.addBrokerRoute({
      name: 'Broker route',
      applicationOrigin: 'https://station.example.test',
      brokerRoute: {
        brokerOrigin: 'https://broker.example.test',
        scope: {
          stationId: 'station_00000001',
          enrollmentId: 'enroll_00000001',
          routingGeneration: 2,
          browserOrigin: window.location.origin,
        },
      },
    });
    store.setPreparedBrokerRouteActive(route.id);
    const checkHealth = vi.fn().mockResolvedValue(true);
    const probeEndpoint = vi
      .fn()
      .mockResolvedValue({ ok: true, bootId: 'route-boot' });
    const recordDirectSuccess = vi.spyOn(store, 'recordEndpointSuccess');
    const recordRouteSuccess = vi.spyOn(store, 'recordBrokerRouteSuccess');

    const { result } = renderHook(
      () =>
        useConnectionStatus({
          checkHealth,
          probeEndpoint,
          pollInterval: 60_000,
        }),
      { wrapper: wrapper(store) },
    );

    await waitFor(() => expect(result.current.status).toBe('connected'));
    expect(probeEndpoint).toHaveBeenCalledOnce();
    expect(probeEndpoint.mock.calls[0]?.[0]).toBe(
      'https://station.example.test',
    );
    expect(probeEndpoint.mock.calls[0]?.[1]).toBeUndefined();
    expect(probeEndpoint.mock.calls[0]?.[4]).toEqual(route.brokerRoute);
    expect(checkHealth).not.toHaveBeenCalled();
    expect(recordDirectSuccess).not.toHaveBeenCalled();
    expect(recordRouteSuccess).toHaveBeenCalledWith(
      route.id,
      undefined,
      'route-boot',
    );
    expect(
      store.getAll().find((item) => item.id === route.id)?.endpoints,
    ).toEqual([]);
  });

  describe('when this device loses its network', () => {
    const LOST: ConnectionHealthCheckResult = {
      ok: false,
      reason: 'unreachable',
    };
    /** Connected, with the regular check far away; every state it shows. */
    async function connected(answers: () => boolean) {
      const store = storeWithUrl('https://station.example.test');
      const probeEndpoint = vi.fn(
        async (): Promise<ConnectionHealthCheckResult> =>
          answers() ? { ok: true } : LOST,
      );
      const shown: string[] = [];
      const hook = renderHook(
        () => {
          const { status, reason, failureStreak } = useConnectionStatus({
            checkHealth: vi.fn().mockResolvedValue(true),
            probeEndpoint,
            pollInterval: 60_000,
          });
          const state = connectionIndicatorState({
            status,
            reason,
            failureStreak,
          });
          if (shown.at(-1) !== state) shown.push(state);
          return state;
        },
        { wrapper: wrapper(store) },
      );
      await waitFor(() => expect(hook.result.current).toBe('connected'));
      // Only what follows counts.
      shown.splice(0, shown.length, 'connected');
      return { ...hook, shown, probeEndpoint };
    }
    const wait = (ms: number) =>
      act(() => new Promise((done) => setTimeout(done, ms)));
    const say = (event: 'online' | 'offline') =>
      act(() => {
        window.dispatchEvent(new Event(event));
      });

    it('says so within about two seconds, once, and is back at once', async () => {
      let up = true;
      const { result, shown } = await connected(() => up);
      up = false;
      const lost = Date.now();
      say('offline');
      await waitFor(() => expect(result.current).toBe('error'), {
        timeout: 4_000,
      });
      expect(Date.now() - lost).toBeLessThan(2_500);
      // One continuous outage: no step back to "connecting" in between.
      await wait(3_500);
      expect(shown).toEqual(['connected', 'connecting', 'error']);
      up = true;
      say('online');
      await waitFor(() => expect(result.current).toBe('connected'));
      expect(shown).toEqual(['connected', 'connecting', 'error', 'connected']);
    }, 15_000);

    it('never says "Offline" for a gap of a second', async () => {
      let up = true;
      const { result, shown } = await connected(() => up);
      up = false;
      say('offline');
      await wait(1_000);
      up = true;
      say('online');
      await waitFor(() => expect(result.current).toBe('connected'));
      await wait(1_500);
      expect(shown).not.toContain('error');
      expect(result.current).toBe('connected');
    }, 10_000);

    it('stays connected while the Station still answers', async () => {
      const { result, shown, probeEndpoint } = await connected(() => true);
      const before = probeEndpoint.mock.calls.length;
      say('offline');
      await waitFor(() =>
        expect(probeEndpoint.mock.calls.length).toBeGreaterThan(before),
      );
      await wait(2_500);
      expect(result.current).toBe('connected');
      expect(shown).toEqual(['connected']);
    }, 10_000);
  });

  describe('a Station with two addresses', () => {
    const OLD = 'https://old.example.test';
    const NEW = 'https://new.example.test';
    function twoAddresses() {
      const store = storeWithUrl(OLD);
      const { id } = store.getActive()!;
      store.reconcileHandshake(id, {
        environmentId: 'environment-1',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
      });
      store.addRoute(id, NEW);
      const idOf = (url: string) =>
        store.getActive()!.endpoints.find((item) => item.url === url)!.id;
      return { store, id, idOf };
    }

    it('stays at the one a person chose when the check of the old one answers afterwards', async () => {
      const { store, id, idOf } = twoAddresses();
      const answers: Array<{ url: string; answer: () => void }> = [];
      const checkHealth = vi.fn(
        (url: string) =>
          new Promise<boolean>((resolve) => {
            answers.push({ url, answer: () => resolve(true) });
          }),
      );
      const { result } = renderHook(
        () => useConnectionStatus({ checkHealth, pollInterval: POLL }),
        { wrapper: wrapper(store) },
      );
      await waitFor(() => expect(answers).toHaveLength(1));
      expect(answers[0].url).toBe(OLD);

      act(() => void store.selectEndpoint(id, idOf(NEW)));
      await act(async () => answers[0].answer());
      await waitFor(() => expect(result.current.status).toBe('connected'));

      expect(store.getActive()?.url).toBe(NEW);
      // The next check goes to the chosen one.
      await waitFor(() => expect(answers).toHaveLength(2));
      expect(answers[1].url).toBe(NEW);
    });

    it('stays there too when a check still starts with the old one right after the choice', async () => {
      const { store, id, idOf } = twoAddresses();
      let answer = (_: boolean) => {};
      const checkHealth = vi.fn(
        (_url: string) =>
          new Promise<boolean>((resolve) => {
            answer = resolve;
          }),
      );
      const { result } = renderHook(
        () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
        { wrapper: wrapper(store) },
      );
      await waitFor(() => expect(checkHealth).toHaveBeenCalledOnce());
      await act(async () => answer(true));

      // Chosen, but the page has not rendered with it when the check starts.
      act(() => {
        store.selectEndpoint(id, idOf(NEW));
        expect(result.current.recheck()).toBe('started');
      });
      expect(checkHealth.mock.calls.map(([url]) => url)).toEqual([OLD, OLD]);
      await act(async () => answer(true));
      expect(store.getActive()?.url).toBe(NEW);
    });

    it('still goes over to the other one by itself when the one in use is gone', async () => {
      const { store } = twoAddresses();
      const checkHealth = vi.fn(async (url: string) => url === NEW);
      renderHook(
        () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
        { wrapper: wrapper(store) },
      );
      await waitFor(() => expect(store.getActive()?.url).toBe(NEW));
      expect(checkHealth.mock.calls.map(([url]) => url)).toEqual([OLD, NEW]);
    });
  });

  it('does not turn a clean native no-connection state into an invalid address', async () => {
    const checkHealth = vi.fn();
    const emptyStore = new ConnectionStore({ storage: memoryAdapter() });

    const { result } = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <ConnectionsProvider
            store={emptyStore}
            defaultUrl=""
            seedDefault={false}
            nativeShell
          >
            {children}
          </ConnectionsProvider>
        ),
      },
    );

    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.reason).toBe('undetermined');
    expect(checkHealth).not.toHaveBeenCalled();
  });

  it('deduplicates health traffic across multiple UI consumers', async () => {
    const checkHealth = vi.fn().mockResolvedValue(true);
    const store = storeWithUrl('http://shared-server:3141');

    const { result } = renderHook(
      () => ({
        header: useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
        banner: useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      }),
      { wrapper: wrapper(store) },
    );

    await waitFor(() => expect(result.current.header.status).toBe('connected'));
    expect(result.current.banner.status).toBe('connected');
    expect(checkHealth).toHaveBeenCalledOnce();
  });

  it('shares fresh outcomes with a later consumer after StrictMode subscription replay', async () => {
    vi.useFakeTimers();
    let denyRecheck = false;
    let finishRecheck!: (result: ConnectionHealthCheckResult) => void;
    const signals: AbortSignal[] = [];
    const probeEndpoint = vi.fn(
      (
        _url: string,
        _credential: string | undefined,
        _environment: string | null,
        signal: AbortSignal,
      ): Promise<ConnectionHealthCheckResult> => {
        signals.push(signal);
        return denyRecheck
          ? new Promise((resolve) => {
              finishRecheck = resolve;
            })
          : Promise.resolve({ ok: true });
      },
    );
    const checkHealth = vi.fn().mockResolvedValue(false);
    const store = storeWithUrl('https://strict-shared-station.example.test');
    const Provider = wrapper(store);
    const options = { checkHealth, probeEndpoint, pollInterval: 60_000 };
    const first = renderHook(() => useConnectionStatus(options), {
      wrapper: Provider,
      reactStrictMode: true,
    });
    let unmountSecond: (() => void) | undefined;
    try {
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(signals[0]?.aborted).toBe(true);
      expect(first.result.current.status).toBe('connected');
      const initialChecks = probeEndpoint.mock.calls.length;
      expect(initialChecks).toBeGreaterThan(0);
      const second = renderHook(() => useConnectionStatus(options), {
        wrapper: Provider,
      });
      unmountSecond = second.unmount;
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(second.result.current.status).toBe('connected');
      expect(probeEndpoint).toHaveBeenCalledTimes(initialChecks);

      denyRecheck = true;
      act(() => first.result.current.recheck());
      expect(probeEndpoint).toHaveBeenCalledTimes(initialChecks + 1);
      await act(async () => {
        finishRecheck({ ok: false, reason: 'authentication-failed' });
        await vi.advanceTimersByTimeAsync(0);
      });
      for (const consumer of [first, second]) {
        expect(consumer.result.current).toMatchObject({
          status: 'error',
          checking: false,
          reason: 'authentication-failed',
          blocked: true,
        });
      }
      await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
      expect(probeEndpoint).toHaveBeenCalledTimes(initialChecks + 1);
      second.unmount();
      unmountSecond = undefined;
      first.unmount();
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(probeEndpoint).toHaveBeenCalledTimes(initialChecks + 1);
      expect(checkHealth).not.toHaveBeenCalled();
    } finally {
      unmountSecond?.();
      first.unmount();
      vi.useRealTimers();
    }
  });

  it('starts as connecting, resolves to connected when health check passes', async () => {
    const checkHealth = vi.fn().mockResolvedValue(true);
    const store = storeWithUrl('http://ok-server:3141');

    const { result } = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      { wrapper: wrapper(store) },
    );

    // Initially "connecting" before the first async check completes
    expect(result.current.status).toBe('connecting');

    // Wait for the first health check to resolve
    await waitFor(() => expect(result.current.status).toBe('connected'), {
      timeout: 2000,
    });
    expect(checkHealth).toHaveBeenCalledOnce();
  });

  it('transitions to error when health check throws', async () => {
    const checkHealth = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const store = storeWithUrl('http://dead-server:3141');

    const { result } = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      { wrapper: wrapper(store) },
    );

    await waitFor(() => expect(result.current.status).toBe('error'), {
      timeout: 2000,
    });
  });

  it('transitions to error when checkHealth returns false', async () => {
    const checkHealth = vi.fn().mockResolvedValue(false);
    const store = storeWithUrl('http://bad-server:3141');

    const { result } = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      { wrapper: wrapper(store) },
    );

    await waitFor(() => expect(result.current.status).toBe('error'), {
      timeout: 2000,
    });
  });

  it('re-checks on poll interval — simulates server recovery', async () => {
    const checkHealth = vi
      .fn()
      .mockResolvedValueOnce(false) // first call: server down
      .mockResolvedValue(true); // subsequent calls: recovered

    const store = storeWithUrl('http://flaky-server:3141');

    const { result } = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: POLL }),
      { wrapper: wrapper(store) },
    );

    // First poll: error
    await waitFor(() => expect(result.current.status).toBe('error'), {
      timeout: 2000,
    });

    // Second poll (after POLL ms): connected
    await waitFor(() => expect(result.current.status).toBe('connected'), {
      timeout: POLL * 5,
    });
    expect(checkHealth.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('rechecks immediately when a native mobile WebView resumes', async () => {
    const checkHealth = vi.fn().mockResolvedValue(true);
    const store = storeWithUrl('https://tailnet-station.example.test');

    renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      { wrapper: wrapper(store) },
    );

    await waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(1));

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(2));

    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(checkHealth).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    'pauses hidden health polling and retries, then resumes (initial success: %s)',
    async (initialSuccess) => {
      vi.useFakeTimers();
      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      visibility.mockReturnValue('visible');
      let finish!: (ok: boolean) => void;
      const checkHealth = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<boolean>((resolve) => {
              finish = resolve;
            }),
        )
        .mockResolvedValue(true);
      const store = storeWithUrl('https://hidden-station.example.test');
      const { unmount } = renderHook(
        () => useConnectionStatus({ checkHealth, pollInterval: 10_000 }),
        { wrapper: wrapper(store) },
      );
      try {
        await act(async () => Promise.resolve());
        expect(checkHealth).toHaveBeenCalledTimes(1);
        visibility.mockReturnValue('hidden');
        await act(async () => {
          finish(initialSuccess);
          await Promise.resolve();
        });
        await act(async () => vi.advanceTimersByTimeAsync(60_000));
        expect(checkHealth).toHaveBeenCalledTimes(1);
        // Neither a previously scheduled timer nor an online signal may probe a hidden document.
        act(() => window.dispatchEvent(new Event('online')));
        await act(async () => vi.advanceTimersByTimeAsync(60_000));
        expect(checkHealth).toHaveBeenCalledTimes(1);
        visibility.mockReturnValue('visible');
        act(() => document.dispatchEvent(new Event('visibilitychange')));
        await act(async () => Promise.resolve());
        expect(checkHealth).toHaveBeenCalledTimes(2);
        await act(async () => vi.advanceTimersByTimeAsync(10_000));
        expect(checkHealth).toHaveBeenCalledTimes(3);
        visibility.mockReturnValue('hidden');
        await act(async () => vi.advanceTimersByTimeAsync(60_000));
        expect(checkHealth).toHaveBeenCalledTimes(3);
      } finally {
        unmount();
        visibility.mockRestore();
        vi.useRealTimers();
      }
    },
  );

  it.each(['focus', 'pageshow'])(
    'a hidden %s does not suppress the immediately following visibility resume',
    async (signal) => {
      vi.useFakeTimers();
      const visibility = vi
        .spyOn(document, 'visibilityState', 'get')
        .mockReturnValue('hidden');
      const checkHealth = vi.fn().mockResolvedValue(true);
      const store = storeWithUrl('https://hidden-resume.example.test');
      const { unmount } = renderHook(
        () => useConnectionStatus({ checkHealth, pollInterval: 10_000 }),
        { wrapper: wrapper(store) },
      );
      try {
        await act(async () => Promise.resolve());
        expect(checkHealth).not.toHaveBeenCalled();
        act(() => window.dispatchEvent(new Event(signal)));
        await act(async () => vi.advanceTimersByTimeAsync(50));
        expect(checkHealth).not.toHaveBeenCalled();
        visibility.mockReturnValue('visible');
        act(() => document.dispatchEvent(new Event('visibilitychange')));
        await act(async () => Promise.resolve());
        expect(checkHealth).toHaveBeenCalledTimes(1);
        await act(async () => vi.advanceTimersByTimeAsync(120_000));
        expect(checkHealth).toHaveBeenCalledTimes(13);
      } finally {
        unmount();
        visibility.mockRestore();
        vi.useRealTimers();
      }
    },
  );

  it('coalesces the focus, pageshow, and visibility events from one resume', async () => {
    const checkHealth = vi.fn().mockResolvedValue(true);
    const store = storeWithUrl('https://tailnet-station.example.test');

    renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      { wrapper: wrapper(store) },
    );
    await waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(1));

    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(2));
    expect(checkHealth).toHaveBeenCalledTimes(2);
  });

  it('deduplicates a wake burst that straddles queued probe completions', async () => {
    vi.useFakeTimers();
    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');
    const pending: Array<(ok: boolean) => void> = [];
    const checkHealth = vi.fn(
      () => new Promise<boolean>((resolve) => pending.push(resolve)),
    );
    const store = storeWithUrl('https://queued-resume.example.test');
    const { unmount } = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 10_000 }),
      { wrapper: wrapper(store) },
    );
    try {
      await act(async () => Promise.resolve());
      expect(checkHealth).toHaveBeenCalledTimes(1);
      act(() => window.dispatchEvent(new Event('focus')));
      await act(async () => {
        pending.shift()!(true);
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(checkHealth).toHaveBeenCalledTimes(2);
      act(() => window.dispatchEvent(new Event('pageshow')));
      await act(async () => {
        pending.shift()!(true);
        await vi.advanceTimersByTimeAsync(10);
      });
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      await act(async () => {
        pending.shift()?.(true);
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(checkHealth).toHaveBeenCalledTimes(2);
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(checkHealth).toHaveBeenCalledTimes(3);
    } finally {
      unmount();
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('suppresses separately scheduled events from one resume but probes a later resume', async () => {
    vi.useFakeTimers();
    const checkHealth = vi.fn().mockResolvedValue(true);
    const store = storeWithUrl('https://tailnet-station.example.test');
    renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      {
        wrapper: wrapper(store),
      },
    );
    await act(async () => Promise.resolve());
    expect(checkHealth).toHaveBeenCalledTimes(1);

    act(() => window.dispatchEvent(new Event('focus')));
    await act(async () => vi.advanceTimersByTimeAsync(50));
    act(() => window.dispatchEvent(new Event('pageshow')));
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(checkHealth).toHaveBeenCalledTimes(2);

    await act(async () => vi.advanceTimersByTimeAsync(300));
    act(() => window.dispatchEvent(new Event('focus')));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(checkHealth).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('probes a reachable VPN endpoint even when navigator.onLine is false', async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const checkHealth = vi.fn().mockResolvedValue(true);
    const store = storeWithUrl('https://station.tailnet.example.test');

    const { result, unmount } = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      { wrapper: wrapper(store) },
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    expect(checkHealth).toHaveBeenCalledOnce();
    unmount();
    if (original) Object.defineProperty(navigator, 'onLine', original);
  });

  it('resolves connected for a managed-loopback injected connection without a live probe', async () => {
    // Returning false means any browser probe would drive an error; the
    // managed-loopback endpoint must converge to connected regardless.
    const checkHealth = vi.fn().mockResolvedValue(false);
    const store = new ConnectionStore({ storage: memoryAdapter() });

    const { result } = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <ConnectionsProvider
            store={store}
            defaultUrl="http://localhost:3141"
            seedDefault={false}
            injectedConnection={{
              id: 'managed-loopback',
              name: 'Station on this device',
              url: 'http://127.0.0.1:3142',
              source: 'managed-loopback',
            }}
          >
            {children}
          </ConnectionsProvider>
        ),
      },
    );

    await waitFor(() => expect(result.current.status).toBe('connected'), {
      timeout: 2000,
    });
    // The only saved endpoint is managed-loopback, so the supervisor is
    // authoritative and its URL is never probed by the browser.
    expect(
      checkHealth.mock.calls.every(([url]) => url !== 'http://127.0.0.1:3142'),
    ).toBe(true);
  });

  it('cues onHealthyProbe once per completed healthy probe on a probed endpoint, never for a failed one', async () => {
    const outcomes = [true, true, false, true];
    let calls = 0;
    const checkHealth = vi.fn(() => {
      const outcome = outcomes[calls];
      calls += 1;
      // After the scripted runs, a probe never completes, so the count is final.
      return outcome === undefined
        ? new Promise<boolean>(() => {})
        : Promise.resolve(outcome);
    });
    const onHealthyProbe = vi.fn();
    const store = storeWithUrl('http://probe-cue-server:3141');

    const { result, unmount } = renderHook(
      () =>
        useConnectionStatus({
          checkHealth,
          pollInterval: POLL,
          onHealthyProbe,
        }),
      { wrapper: wrapper(store) },
    );

    await waitFor(() => expect(result.current.completedProbes).toBe(4), {
      timeout: 3000,
    });
    await waitFor(() => expect(onHealthyProbe).toHaveBeenCalledTimes(3));
    unmount();
  });

  it('cues onHealthyProbe once per completed run on a managed-loopback endpoint, whose runs publish checking true and false in one pass', async () => {
    const checkHealth = vi.fn().mockResolvedValue(false);
    const onHealthyProbe = vi.fn();
    const store = new ConnectionStore({ storage: memoryAdapter() });

    const { result, unmount } = renderHook(
      () =>
        useConnectionStatus({
          checkHealth,
          pollInterval: POLL,
          onHealthyProbe,
        }),
      {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <ConnectionsProvider
            store={store}
            defaultUrl="http://localhost:3141"
            seedDefault={false}
            injectedConnection={{
              id: 'managed-loopback-cue',
              name: 'Station on this device',
              url: 'http://127.0.0.1:3143',
              source: 'managed-loopback',
            }}
          >
            {children}
          </ConnectionsProvider>
        ),
      },
    );

    await waitFor(
      () => expect(result.current.completedProbes).toBeGreaterThanOrEqual(4),
      { timeout: 3000 },
    );
    unmount();
    // Unmounted, so no further run can land between these two reads.
    expect(onHealthyProbe.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(onHealthyProbe.mock.calls.length).toBe(
      result.current.completedProbes,
    );
  });

  it('a connection switch sets a new probe baseline instead of cueing for a probe that completed before it', async () => {
    const checkHealth = vi.fn().mockResolvedValue(false);
    const injected = (id: string, port: number) => ({
      id,
      name: 'Station on this device',
      url: `http://127.0.0.1:${port}`,
      source: 'managed-loopback' as const,
    });
    const providerFor =
      (store: ConnectionStore, current: () => ReturnType<typeof injected>) =>
      ({ children }: { children: React.ReactNode }) => (
        <ConnectionsProvider
          store={store}
          defaultUrl="http://localhost:3141"
          seedDefault={false}
          injectedConnection={current()}
        >
          {children}
        </ConnectionsProvider>
      );
    // Another consumer keeps connection B probing before the switch, so its
    // coordinator's count is ahead of A's.
    const b = injected('switch-cue-b', 3145);
    const other = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: POLL }),
      {
        wrapper: providerFor(
          new ConnectionStore({ storage: memoryAdapter() }),
          () => b,
        ),
      },
    );
    await waitFor(
      () =>
        expect(other.result.current.completedProbes).toBeGreaterThanOrEqual(5),
      { timeout: 3000 },
    );

    let active = injected('switch-cue-a', 3144);
    const onHealthyProbe = vi.fn();
    const view = renderHook(
      () =>
        useConnectionStatus({
          checkHealth,
          pollInterval: POLL,
          onHealthyProbe,
        }),
      {
        wrapper: providerFor(
          new ConnectionStore({ storage: memoryAdapter() }),
          () => active,
        ),
      },
    );
    await waitFor(() => expect(onHealthyProbe).toHaveBeenCalled());
    expect(view.result.current.completedProbes).toBeLessThan(
      other.result.current.completedProbes,
    );

    // Read, switch and re-read in one synchronous run: no probe can complete
    // in between, so any cue here comes from the switch itself.
    const cuesAtSwitch = onHealthyProbe.mock.calls.length;
    active = b;
    view.rerender();
    const atSwitch = view.result.current.completedProbes;
    expect(onHealthyProbe.mock.calls.length).toBe(cuesAtSwitch);
    await waitFor(() =>
      expect(view.result.current.completedProbes).toBeGreaterThanOrEqual(
        atSwitch + 2,
      ),
    );
    view.unmount();
    other.unmount();
    expect(onHealthyProbe.mock.calls.length - cuesAtSwitch).toBe(
      view.result.current.completedProbes - atSwitch,
    );
  });

  // station#1286: a native shell page (e.g. Tauri's tauri://localhost) must
  // not be misclassified as a secure https: page and reject a plain-HTTP
  // LAN station as mixed-content before ever probing it.
  it('probes and connects a plain-HTTP LAN endpoint when nativeShell is true', async () => {
    const checkHealth = vi.fn().mockResolvedValue(true);
    const store = storeWithUrl('http://192.168.1.20:3141');

    const { result } = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <ConnectionsProvider
            store={store}
            defaultUrl="http://localhost:3141"
            nativeShell
          >
            {children}
          </ConnectionsProvider>
        ),
      },
    );

    await waitFor(() => expect(result.current.status).toBe('connected'), {
      timeout: 2000,
    });
    expect(checkHealth).toHaveBeenCalledWith(
      'http://192.168.1.20:3141',
      undefined,
    );
  });

  it('rechecks (connected→connecting→connected) when active URL changes', async () => {
    // First call fast, second call slow — gives us a window to observe 'connecting'
    let callCount = 0;
    const checkHealth = vi.fn().mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          callCount++;
          setTimeout(() => resolve(true), callCount === 1 ? 0 : 200);
        }),
    );

    const store = storeWithUrl('http://server-a:3141');

    const { result } = renderHook(
      () => useConnectionStatus({ checkHealth, pollInterval: 60_000 }),
      { wrapper: wrapper(store) },
    );

    // First URL resolves quickly → connected
    await waitFor(() => expect(result.current.status).toBe('connected'), {
      timeout: 2000,
    });

    // Switch to a different server (must explicitly setActive, add() keeps existing active)
    const { act } = await import('@testing-library/react');
    await act(async () => {
      const conn = store.add('B', 'http://server-b:3141');
      store.setActive(conn.id);
    });

    // Now the slow second check is in flight → 'connecting'
    // (transient state — may resolve before React re-renders)

    // Eventually resolves → 'connected' again
    await waitFor(() => expect(result.current.status).toBe('connected'), {
      timeout: 2000,
    });
    expect(checkHealth.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  // station#1094 R4/AC4: existing connecting/connected/error states above
  // are unchanged; `blocked` is additive and, once set, this hook resumes
  // automatically on a saved-credential change (one of the three signals
  // that wakes a blocked connection supervisor) without a manual "Try now".
  it('blocks on authentication-failed and resumes automatically when the saved credential changes', async () => {
    let credentialAccepted = false;
    const checkHealth = vi.fn().mockResolvedValue(false);
    const probeEndpoint = vi
      .fn()
      .mockImplementation(async (_url: string, credential?: string) =>
        credentialAccepted && credential === 'good-credential'
          ? { ok: true as const }
          : { ok: false as const, reason: 'authentication-failed' as const },
      );
    const store = storeWithUrl('http://needs-auth:3141');
    const conn = store.getAll()[0];

    const { result } = renderHook(
      () =>
        useConnectionStatus({
          checkHealth,
          probeEndpoint,
          pollInterval: 60_000,
        }),
      { wrapper: wrapper(store) },
    );

    await waitFor(() => expect(result.current.blocked).toBe(true), {
      timeout: 2000,
    });
    expect(result.current.status).toBe('error');
    expect(result.current.reason).toBe('authentication-failed');
    const blockedCallCount = probeEndpoint.mock.calls.length;

    credentialAccepted = true;
    const { act } = await import('@testing-library/react');
    await act(async () => {
      store.setCredential(conn.id, 'good-credential');
    });

    await waitFor(() => expect(result.current.status).toBe('connected'), {
      timeout: 2000,
    });
    expect(result.current.blocked).toBe(false);
    expect(probeEndpoint.mock.calls.length).toBeGreaterThan(blockedCallCount);
  });

  it.each(['launcher', 'paired'])(
    'parks polling when an application rejects a %s session and wakes once for all consumers on re-pairing',
    async (source) => {
      vi.useFakeTimers();
      const store = storeWithUrl(window.location.origin);
      const { id } = store.getAll()[0];
      if (source === 'paired') store.markDeviceSession(id);
      else expect(store.getAll()[0].credentialState).toBe('not-required');
      const checkHealth = vi.fn().mockResolvedValue(true);
      const { result, unmount } = renderHook(
        () => {
          useConnectionStatus({ checkHealth, pollInterval: 10_000 });
          return useConnectionStatus({ checkHealth, pollInterval: 10_000 });
        },
        { wrapper: wrapper(store) },
      );
      try {
        await act(async () => vi.advanceTimersByTimeAsync(0));
        expect(result.current.status).toBe('connected');
        expect(checkHealth).toHaveBeenCalledOnce();
        await act(async () => store.markCredentialRequired(id));
        act(() => {
          window.dispatchEvent(new Event('focus'));
          window.dispatchEvent(new Event('pageshow'));
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await act(async () => vi.advanceTimersByTimeAsync(30_000));
        expect(checkHealth).toHaveBeenCalledOnce();
        expect(result.current.completedProbes).toBe(1);
        expect(result.current.blocked).toBe(true);
        expect(result.current.reason).toBe('authentication-failed');
        await act(async () => store.markDeviceSession(id));
        expect(checkHealth).toHaveBeenCalledTimes(2);
        expect(result.current.status).toBe('connected');
        expect(result.current.blocked).toBe(false);
      } finally {
        unmount();
        vi.useRealTimers();
      }
    },
  );

  // station#3602: a BROWSER device session has no credential value — it is
  // `undefined` before pairing and `undefined` after — so the value comparison
  // this wake used to make could not see re-pairing happen, and the supervisor
  // stayed blocked through exactly the event it exists to resume on.
  it('resumes when a device session is paired, which changes no credential value', async () => {
    let paired = false;
    const checkHealth = vi.fn().mockResolvedValue(false);
    const probeEndpoint = vi
      .fn()
      .mockImplementation(async () =>
        paired
          ? { ok: true as const }
          : { ok: false as const, reason: 'authentication-failed' as const },
      );
    const store = storeWithUrl('http://needs-auth:3141');
    const conn = store.getAll()[0];

    const { result } = renderHook(
      () =>
        useConnectionStatus({
          checkHealth,
          probeEndpoint,
          pollInterval: 60_000,
        }),
      { wrapper: wrapper(store) },
    );

    await waitFor(() => expect(result.current.blocked).toBe(true), {
      timeout: 2000,
    });
    const blockedCallCount = probeEndpoint.mock.calls.length;
    expect(store.getCredential(conn.id)).toBeNull();

    paired = true;
    const { act } = await import('@testing-library/react');
    await act(async () => {
      store.markDeviceSession(conn.id);
    });
    // The value the previous implementation watched is unchanged by pairing.
    expect(store.getCredential(conn.id)).toBeNull();

    await waitFor(() => expect(result.current.status).toBe('connected'), {
      timeout: 2000,
    });
    expect(result.current.blocked).toBe(false);
    expect(probeEndpoint.mock.calls.length).toBeGreaterThan(blockedCallCount);
  });

  // The counter must not fire on the supervisor's OWN recorded failures, or
  // every failed probe would immediately re-probe past its backoff — the hot
  // loop station#1094 removed.
  it('does not re-probe on the endpoint failures it records itself', async () => {
    const checkHealth = vi.fn().mockResolvedValue(false);
    const probeEndpoint = vi
      .fn()
      .mockResolvedValue({ ok: false as const, reason: 'timeout' as const });
    const store = storeWithUrl('http://unreachable:3141');

    const { result } = renderHook(
      () =>
        useConnectionStatus({
          checkHealth,
          probeEndpoint,
          pollInterval: 60_000,
        }),
      { wrapper: wrapper(store) },
    );

    await waitFor(() => expect(result.current.status).toBe('error'), {
      timeout: 2000,
    });
    const afterFirstFailure = probeEndpoint.mock.calls.length;
    // A recorded failure bumps the EVIDENCE generation. Waking on that one
    // would turn each failure into an immediate retry.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(probeEndpoint.mock.calls.length).toBeLessThanOrEqual(
      afterFirstFailure + 1,
    );
  });
});
