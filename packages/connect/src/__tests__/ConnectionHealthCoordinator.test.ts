import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ConnectionHealthCheckResult,
  ConnectionHealthCoordinator,
} from '../core/ConnectionHealthCoordinator';
import { createAccessEndpoint } from '../core/environmentProfiles';
import type { AccessEndpoint } from '../core/types';

afterEach(() => vi.useRealTimers());

describe('ConnectionHealthCoordinator', () => {
  it('tracks consecutive failures by reason and resets the streak after success', async () => {
    vi.useFakeTimers();
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'timeout' })
      .mockResolvedValueOnce({ ok: false, reason: 'timeout' })
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({ ok: false, reason: 'timeout' });
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      baseRetryMs: 1,
      jitterRatio: 0,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());

    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        reason: 'timeout',
        failureStreak: 1,
      }),
    );
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        reason: 'timeout',
        failureStreak: 2,
      }),
    );
    await vi.advanceTimersByTimeAsync(2);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        status: 'connected',
        failureStreak: 0,
      }),
    );
    coordinator.trigger();
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        reason: 'timeout',
        failureStreak: 1,
      }),
    );
    unsubscribe();
  });

  it.each([
    {
      evidence: {
        kind: 'http',
        phase: 'authenticated',
        status: 429,
        code: 'authentication_rate_limited',
      },
      reason: 'authentication-rate-limited',
      blocked: false,
    },
    {
      evidence: {
        kind: 'http',
        phase: 'authenticated',
        status: 403,
        code: 'insufficient_scope',
      },
      reason: 'access-scope-refused',
      blocked: false,
    },
    {
      evidence: {
        kind: 'local-authority',
        code: 'station_application_authority_invalid',
      },
      reason: 'relay-authority-unavailable',
      blocked: false,
    },
    {
      evidence: { kind: 'http', phase: 'handshake', status: 401 },
      reason: 'access-check-unavailable',
      blocked: false,
    },
    {
      evidence: { kind: 'http', phase: 'authenticated', status: 401 },
      reason: 'authentication-failed',
      blocked: true,
    },
  ] as const)(
    'publishes $reason with automatic probing blocked: $blocked',
    async ({ evidence, reason, blocked }) => {
      vi.useFakeTimers();
      const endpoint = createAccessEndpoint('https://station.example.test');
      const check = vi
        .fn<() => Promise<ConnectionHealthCheckResult>>()
        .mockResolvedValueOnce({
          ok: false,
          reason: 'authentication-failed',
          evidence,
        })
        .mockResolvedValue(true);
      const onFailure = vi.fn();
      const coordinator = new ConnectionHealthCoordinator({
        endpoints: () => [endpoint],
        compatibility: () => ({ clientProtocol: 'https:', online: true }),
        check,
        onFailure,
        baseRetryMs: 500,
        jitterRatio: 0,
      });
      const unsubscribe = coordinator.subscribe(vi.fn());
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(onFailure).toHaveBeenCalledWith(reason);
        expect(coordinator.getSnapshot()).toMatchObject({
          status: 'error',
          reason,
          blocked,
          routes: [{ endpointId: endpoint.id, state: 'failed', reason }],
        });
        await vi.advanceTimersByTimeAsync(500);
        expect(check).toHaveBeenCalledTimes(blocked ? 1 : 2);
        expect(coordinator.getSnapshot().status).toBe(
          blocked ? 'error' : 'connected',
        );
      } finally {
        unsubscribe();
      }
    },
  );

  it('stamps when each completed check finished, success or failure, and not while one runs', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const endpoint = createAccessEndpoint('https://station.example.test');
    let answer: (result: ConnectionHealthCheckResult) => void = () => {};
    const check = vi.fn(
      () =>
        new Promise<ConnectionHealthCheckResult>((resolve) => {
          answer = resolve;
        }),
    );
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      pollIntervalMs: 10_000,
      baseRetryMs: 1,
      jitterRatio: 0,
    });
    expect(coordinator.getSnapshot().checkedAt).toBeNull();
    const unsubscribe = coordinator.subscribe(vi.fn());
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    // In flight: nothing has been learned yet.
    expect(coordinator.getSnapshot()).toMatchObject({
      checking: true,
      checkedAt: null,
    });
    vi.setSystemTime(1_000_500);
    answer({ ok: false, reason: 'timeout' });
    // (`vi.waitFor` advances fake time as it polls, so times are ranges.)
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().status).toBe('error'),
    );
    const failedAt = coordinator.getSnapshot().checkedAt;
    expect(failedAt).toBeGreaterThanOrEqual(1_000_500);
    expect(failedAt).toBeLessThan(1_002_000);
    vi.setSystemTime(1_002_000);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    // A retry in flight keeps the previous check's time.
    expect(coordinator.getSnapshot().checkedAt).toBe(failedAt);
    answer(true);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().status).toBe('connected'),
    );
    expect(coordinator.getSnapshot().checkedAt).toBeGreaterThanOrEqual(
      1_002_000,
    );
    unsubscribe();
  });

  it('accumulates one streak across alternating timeout and unreachable probes', async () => {
    // sol review of #2630, finding 4: timeout and unreachable are one
    // transient-unreachability family — alternation must not reset the
    // streak or the banner threshold could never be reached in a real
    // outage whose classification oscillates.
    vi.useFakeTimers();
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'timeout' })
      .mockResolvedValueOnce({ ok: false, reason: 'unreachable' })
      .mockResolvedValueOnce({ ok: false, reason: 'timeout' });
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      baseRetryMs: 1,
      jitterRatio: 0,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());

    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        reason: 'timeout',
        failureStreak: 1,
      }),
    );
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        reason: 'unreachable',
        failureStreak: 2,
      }),
    );
    await vi.advanceTimersByTimeAsync(2);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        reason: 'timeout',
        failureStreak: 3,
      }),
    );
    unsubscribe();
  });

  it('accumulates one streak across alternating busy and timeout probes (station#2327)', async () => {
    // A stalled Station flaps between a queued identity read (`busy`) and a
    // handshake that also misses the deadline (`timeout`). That is one
    // outage; the status stays `error` throughout.
    vi.useFakeTimers();
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'busy' })
      .mockResolvedValueOnce({ ok: false, reason: 'timeout' })
      .mockResolvedValueOnce({ ok: false, reason: 'busy' });
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      baseRetryMs: 1,
      jitterRatio: 0,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());

    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        status: 'error',
        reason: 'busy',
        failureStreak: 1,
      }),
    );
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        reason: 'timeout',
        failureStreak: 2,
      }),
    );
    await vi.advanceTimersByTimeAsync(2);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        status: 'error',
        reason: 'busy',
        failureStreak: 3,
      }),
    );
    unsubscribe();
  });

  it('closes a failure window on recovery and never rewrites it afterwards (sol finding 3)', async () => {
    vi.useFakeTimers();
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'timeout' })
      .mockResolvedValueOnce({ ok: false, reason: 'timeout' })
      .mockResolvedValueOnce({ ok: false, reason: 'timeout' })
      .mockResolvedValue(true);
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      baseRetryMs: 1,
      jitterRatio: 0,
      pollIntervalMs: 5,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());

    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().failureStreak).toBe(3),
    );
    expect(coordinator.getSnapshot().failureWindows.length).toBe(1);

    await vi.advanceTimersByTimeAsync(3);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().status).toBe('connected'),
    );
    const closedEnd = coordinator.getSnapshot().failureWindows[0].end;

    // Ordinary healthy polling after recovery must not move the closed
    // window's end.
    await vi.advanceTimersByTimeAsync(25);
    expect(coordinator.getSnapshot().failureWindows.length).toBe(1);
    expect(coordinator.getSnapshot().failureWindows[0].end).toBe(closedEnd);
    unsubscribe();
  });

  it('shares one in-flight check among subscribers and reconnects with backoff', async () => {
    vi.useFakeTimers();
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      baseRetryMs: 100,
      jitterRatio: 0,
    });
    const unsubscribeA = coordinator.subscribe(vi.fn());
    const unsubscribeB = coordinator.subscribe(vi.fn());

    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().status).toBe('error'),
    );
    expect(check).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().status).toBe('connected'),
    );
    expect(check).toHaveBeenCalledTimes(2);
    unsubscribeA();
    unsubscribeB();
  });

  it('never probes a managed-loopback endpoint and trusts the supervisor', async () => {
    const managed = createAccessEndpoint('http://127.0.0.1:3142', {
      kind: 'managed-loopback',
    });
    const check = vi.fn().mockResolvedValue(false);
    const onSuccess = vi.fn();
    const onFailure = vi.fn();
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [managed],
      compatibility: () => ({ clientProtocol: 'http:', online: true }),
      check,
      onSuccess,
      onFailure,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());

    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().status).toBe('connected'),
    );
    expect(check).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
    expect(coordinator.getSnapshot().reason).toBeNull();
    // Nothing was probed, so there is no check time to show.
    expect(coordinator.getSnapshot().checkedAt).toBeNull();
    unsubscribe();
  });

  it('reports no check time once a probed Station resolves to the supervised local server', async () => {
    const probed = createAccessEndpoint('https://station.example.test');
    const managed = createAccessEndpoint('http://127.0.0.1:3142', {
      kind: 'managed-loopback',
    });
    let endpoints = [probed];
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => endpoints,
      compatibility: () => ({ clientProtocol: 'http:', online: true }),
      check: vi.fn().mockResolvedValue(true),
    });
    const unsubscribe = coordinator.subscribe(vi.fn());
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().checkedAt).not.toBeNull(),
    );
    endpoints = [managed];
    coordinator.trigger();
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().checkedAt).toBeNull(),
    );
    unsubscribe();
  });

  it('skips mixed-content LAN and selects compatible tailnet HTTPS', async () => {
    const lan = createAccessEndpoint('http://192.168.1.20:3141', {
      priority: 1,
    });
    const tailnet = createAccessEndpoint(
      'https://station.example-tailnet.ts.net',
      { priority: 2 },
    );
    const onSuccess = vi.fn();
    let inUse = lan.id;
    // Somebody chooses another address while the check runs.
    const check = vi.fn(async (_endpoint: AccessEndpoint) => {
      inUse = 'chosen-meanwhile';
      return true;
    });
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [lan, tailnet],
      endpointInUse: () => inUse,
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      onSuccess,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());

    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().status).toBe('connected'),
    );
    expect(check).toHaveBeenCalledOnce();
    expect(check.mock.calls[0][0]).toEqual(tailnet);
    // It reports the address in use when it began, not the one chosen since.
    expect(onSuccess).toHaveBeenCalledWith(tailnet, { ok: true }, lan.id);
    unsubscribe();
  });

  it('does not issue a request while the client is offline', async () => {
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi.fn();
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: false }),
      check,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());

    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().reason).toBe('offline'),
    );
    expect(check).not.toHaveBeenCalled();
    unsubscribe();
  });

  // station#1094 R4/AC4: the first adopter. Existing status/reason/checking
  // behavior above is unchanged (regression proof); `blocked` is additive.
  it('blocks on an authentication-failed reason and stops scheduling automatic retries', async () => {
    vi.useFakeTimers();
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi.fn().mockResolvedValue({
      ok: false,
      reason: 'authentication-failed',
    });
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      baseRetryMs: 100,
      jitterRatio: 0,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());

    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().blocked).toBe(true),
    );
    expect(coordinator.getSnapshot().status).toBe('error');
    expect(coordinator.getSnapshot().reason).toBe('authentication-failed');
    expect(check).toHaveBeenCalledOnce();

    // No hot loop: advance far past every backoff rung and the poll
    // interval. Still exactly one check.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(check).toHaveBeenCalledOnce();
    expect(coordinator.getSnapshot().blocked).toBe(true);

    unsubscribe();
  });

  it('resumes a blocked coordinator on an explicit trigger() (manual retry / credential change / online)', async () => {
    let credentialFixed = false;
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi
      .fn()
      .mockImplementation(async () =>
        credentialFixed ? true : { ok: false, reason: 'authentication-failed' },
      );
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().blocked).toBe(true),
    );

    credentialFixed = true;
    coordinator.trigger();
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().status).toBe('connected'),
    );
    expect(coordinator.getSnapshot().blocked).toBe(false);
    expect(check).toHaveBeenCalledTimes(2);

    unsubscribe();
  });

  it('still schedules ordinary automatic retries for a non-terminal (unreachable) reason', async () => {
    vi.useFakeTimers();
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      baseRetryMs: 100,
      jitterRatio: 0,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());

    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().status).toBe('error'),
    );
    expect(coordinator.getSnapshot().blocked).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().status).toBe('connected'),
    );
    expect(check).toHaveBeenCalledTimes(2);

    unsubscribe();
  });

  it('cancels cleanly when the final subscriber leaves during a check', async () => {
    vi.useFakeTimers();
    let resolve!: (value: boolean) => void;
    const pending = new Promise<boolean>((done) => {
      resolve = done;
    });
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi.fn(async () => pending);
    const onSuccess = vi.fn();
    const onFailure = vi.fn();
    const listener = vi.fn();
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      onSuccess,
      onFailure,
    });
    const unsubscribe = coordinator.subscribe(listener);
    const initialPublications = listener.mock.calls.length;

    unsubscribe();
    resolve(true);
    await pending;
    await Promise.resolve();
    expect(coordinator.getSnapshot().status).toBe('connecting');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(check).toHaveBeenCalledOnce();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledTimes(initialPublications);
  });

  it.each(['resolved', 'rejected'] as const)(
    'checks and publishes for an immediate new subscriber after the aborted probe %s',
    async (settlement) => {
      vi.useFakeTimers();
      let resolveOld!: (result: ConnectionHealthCheckResult) => void;
      let rejectOld!: (error: Error) => void;
      let resolveFresh!: (result: ConnectionHealthCheckResult) => void;
      let oldSignal: AbortSignal | undefined;
      const oldProbe = new Promise<ConnectionHealthCheckResult>(
        (resolve, reject) => {
          resolveOld = resolve;
          rejectOld = reject;
        },
      );
      const freshProbe = new Promise<ConnectionHealthCheckResult>((resolve) => {
        resolveFresh = resolve;
      });
      const endpoint = createAccessEndpoint(
        'https://reattached-station.example.test',
      );
      const check = vi
        .fn()
        .mockImplementationOnce((_endpoint: unknown, signal: AbortSignal) => {
          oldSignal = signal;
          return oldProbe;
        })
        .mockReturnValueOnce(freshProbe);
      const onSuccess = vi.fn();
      const onFailure = vi.fn();
      const coordinator = new ConnectionHealthCoordinator({
        endpoints: () => [endpoint],
        endpointInUse: () => endpoint.id,
        compatibility: () => ({ clientProtocol: 'https:', online: true }),
        check,
        onSuccess,
        onFailure,
        pollIntervalMs: 1000,
      });
      const unsubscribeFirst = coordinator.subscribe(vi.fn());
      let unsubscribeSecond: (() => void) | undefined;
      const publishedStatuses: string[] = [];
      try {
        expect(check).toHaveBeenCalledOnce();
        unsubscribeFirst();
        expect(oldSignal?.aborted).toBe(true);
        unsubscribeSecond = coordinator.subscribe(() => {
          publishedStatuses.push(coordinator.getSnapshot().status);
        });
        expect(check).toHaveBeenCalledOnce();
        if (settlement === 'resolved') {
          resolveOld({ ok: true, bootId: 'cancelled-boot' });
        } else {
          rejectOld(new DOMException('Probe cancelled', 'AbortError'));
        }
        await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
        expect(onSuccess).not.toHaveBeenCalled();
        expect(onFailure).not.toHaveBeenCalled();
        resolveFresh({ ok: true, bootId: 'fresh-boot' });
        await vi.waitFor(() =>
          expect(coordinator.getSnapshot()).toMatchObject({
            status: 'connected',
            checking: false,
            reason: null,
            routes: [{ endpointId: endpoint.id, state: 'in-use' }],
          }),
        );
        expect(publishedStatuses).toContain('connected');
        expect(onSuccess).toHaveBeenCalledExactlyOnceWith(
          endpoint,
          { ok: true, bootId: 'fresh-boot' },
          endpoint.id,
        );
        unsubscribeSecond();
        unsubscribeSecond = undefined;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(check).toHaveBeenCalledTimes(2);
      } finally {
        unsubscribeFirst();
        unsubscribeSecond?.();
        resolveOld(false);
        resolveFresh(false);
      }
    },
  );

  it('records only sustained failure windows and bounds their history', async () => {
    const endpoint = createAccessEndpoint('https://station.example.test');
    const check = vi.fn().mockResolvedValue(false);
    const coordinator = new ConnectionHealthCoordinator({
      endpoints: () => [endpoint],
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check,
      baseRetryMs: 60_000,
      maxRetryMs: 60_000,
      jitterRatio: 0,
    });
    const unsubscribe = coordinator.subscribe(vi.fn());
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().failureStreak).toBe(1),
    );
    coordinator.trigger();
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().failureStreak).toBe(2),
    );
    expect(coordinator.getSnapshot().failureWindows).toHaveLength(0);
    coordinator.trigger();
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot().failureStreak).toBe(3),
    );
    expect(coordinator.getSnapshot().failureWindows).toHaveLength(1);
    expect(coordinator.getSnapshot().failureWindows.length).toBeLessThanOrEqual(
      20,
    );
    unsubscribe();
  });
});

/**
 * station#3297 — the coordinator's own half of the reported defect.
 *
 * `ConnectionManagerModal`'s prop doc has warned since station#1094 that "a
 * bare `false` cannot say why a check failed" and that reporting a reachable
 * Station's rejection as 'unreachable' "sends the user to check an address
 * that is fine". This class was the code doing exactly that: three separate
 * paths defaulted to a network reason on evidence that named no network.
 */
describe('ConnectionHealthCoordinator — reasons it did not derive', () => {
  const endpoint = () => createAccessEndpoint('https://station.example.test');

  function coordinatorWith(
    check: (...args: never[]) => unknown,
    endpoints = [endpoint()],
  ) {
    return new ConnectionHealthCoordinator({
      endpoints: () => endpoints,
      compatibility: () => ({ clientProtocol: 'https:', online: true }),
      check: check as never,
      baseRetryMs: 1,
      jitterRatio: 0,
    });
  }

  it('reports a reason-free `false` as undetermined, never as unreachable', async () => {
    const coordinator = coordinatorWith(vi.fn().mockResolvedValue(false));
    const unsubscribe = coordinator.subscribe(vi.fn());
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        status: 'error',
        reason: 'undetermined',
      }),
    );
    unsubscribe();
  });

  it('does not invent a reason when a probe throws something unrecognized', async () => {
    // Both shipped probes catch their own transport failures and return a
    // reason, so anything reaching this catch is a bug, not a dead network.
    const coordinator = coordinatorWith(
      vi.fn().mockRejectedValue(new Error('unexpected')),
    );
    const unsubscribe = coordinator.subscribe(vi.fn());
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        status: 'error',
        reason: 'undetermined',
      }),
    );
    unsubscribe();
  });

  it('does not invent a reason when there was no endpoint to attempt', async () => {
    const coordinator = coordinatorWith(vi.fn(), []);
    const unsubscribe = coordinator.subscribe(vi.fn());
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        status: 'error',
        reason: 'undetermined',
      }),
    );
    unsubscribe();
  });

  it('still carries a reason the probe DID derive, unchanged', async () => {
    // The fix must not flatten real classifications into 'undetermined'.
    const coordinator = coordinatorWith(
      vi.fn().mockResolvedValue({ ok: false, reason: 'authentication-failed' }),
    );
    const unsubscribe = coordinator.subscribe(vi.fn());
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot()).toMatchObject({
        status: 'error',
        reason: 'authentication-failed',
        blocked: true,
      }),
    );
    unsubscribe();
  });
});
