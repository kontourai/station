import { describe, expect, type Mock, test, vi } from 'vitest';
import { BrokerTransientRequestError } from '../../../services/connections/self-hosted-broker-client.js';
import { BrokerOfferReadTransientError } from '../../../services/connections/self-hosted-broker-connector.js';
import {
  type BrokerConnectorLifecycle,
  SelfHostedBrokerRuntime,
} from '../self-hosted-broker-runtime.js';

type ConnectorMock = {
  [K in keyof BrokerConnectorLifecycle as undefined extends BrokerConnectorLifecycle[K]
    ? never
    : K]: Mock<NonNullable<BrokerConnectorLifecycle[K]>>;
} & {
  [K in keyof BrokerConnectorLifecycle as undefined extends BrokerConnectorLifecycle[K]
    ? K
    : never]?: Mock<NonNullable<BrokerConnectorLifecycle[K]>>;
};

function fixture() {
  const lifetime = new AbortController();
  const connector: ConnectorMock = {
    register: vi.fn(async () => {}),
    renew: vi.fn(async () => {}),
    poll: vi.fn(async () => {}),
    withdraw: vi.fn(async () => {}),
  };
  return {
    lifetime,
    connector,
    options: {
      origin: 'https://station.example',
      configuredOrigin: 'https://station.example',
      application: { signal: lifetime.signal, fetch: vi.fn() },
      connector,
      heartbeatMs: 30_000,
      renewMs: 60_000,
      pollMs: 60_000,
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

describe('self-hosted broker runtime lifecycle', () => {
  test('slows empty lanes together and resumes fast polling after native activity while maintaining the lease', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.connector.poll.mockResolvedValue({ observed: 0 });
    const native = vi.fn(async () => ({ observed: 0 }));
    f.connector.pollNative = native;
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      nativeOfferPolling: true,
      pollMs: 1000,
      heartbeatMs: 5000,
      renewMs: 10000,
    });
    try {
      await runtime.start();
      await vi.advanceTimersByTimeAsync(6999);
      expect(f.connector.poll).toHaveBeenCalledTimes(5);
      expect(native).toHaveBeenCalledTimes(5);
      expect(f.connector.register).toHaveBeenCalledTimes(2);
      native.mockResolvedValueOnce({ observed: 1 });
      await vi.advanceTimersByTimeAsync(1001);
      expect(f.connector.poll).toHaveBeenCalledTimes(7);
      expect(native).toHaveBeenCalledTimes(7);
      await vi.advanceTimersByTimeAsync(2000);
      expect(f.connector.renew).toHaveBeenCalledOnce();
    } finally {
      await runtime.shutdown();
      vi.useRealTimers();
    }
  });
  test('an unconfirmed pause fails shutdown without destroying the generation', async () => {
    const f = fixture();
    const observeStatus = vi.fn();
    f.connector.pause = vi.fn(async () => {
      throw new Error('lost reply');
    });
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      observeStatus,
    });
    await runtime.start();
    await expect(runtime.shutdown()).rejects.toThrow('lost reply');
    expect(observeStatus).toHaveBeenLastCalledWith({
      state: 'failed',
      phase: 'pause',
      reason: 'pause_failed',
    });
    expect(f.connector.withdraw).not.toHaveBeenCalled();
  });
  test('a failed lane during planned shutdown forces withdrawal after both lanes settle', async () => {
    const f = fixture();
    f.connector.pause = vi.fn(async () => {});
    const tick = deferred<void>();
    f.connector.poll.mockImplementationOnce(async () => {
      await tick.promise;
      throw new Error('poll failed');
    });
    const runtime = new SelfHostedBrokerRuntime(f.options);
    await runtime.start();
    const closing = runtime.shutdown();
    tick.resolve();
    await expect(closing).rejects.toThrow('poll failed');
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
    expect(f.connector.pause).not.toHaveBeenCalled();
  });
  test('is explicit, idempotent and withdraws once after owned work settles', async () => {
    const f = fixture();
    const runtime = new SelfHostedBrokerRuntime(f.options);
    expect(runtime.start()).toBe(runtime.start());
    await runtime.start();
    expect(f.connector.register).toHaveBeenCalled();
    expect(runtime.shutdown()).toBe(runtime.shutdown());
    await runtime.shutdown();
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('refuses a malformed origin and inactive virtual application', () => {
    const f = fixture();
    expect(
      () =>
        new SelfHostedBrokerRuntime({
          ...f.options,
          configuredOrigin: 'https://other.example/with-path',
        }),
    ).toThrow('broker_runtime_origin_mismatch');
    // The factory binds distinct well-formed origins (application vs browser
    // scope), so shape alone is validated here, not equality.
    expect(
      () =>
        new SelfHostedBrokerRuntime({
          ...f.options,
          configuredOrigin: 'https://browser.example',
        }),
    ).not.toThrow();
    f.lifetime.abort();
    expect(() => new SelfHostedBrokerRuntime(f.options)).toThrow(
      'broker_runtime_application_unavailable',
    );
  });
  test('compensates a partial registration failure', async () => {
    const f = fixture();
    f.connector.register.mockRejectedValueOnce(
      new Error('registration failed'),
    );
    const runtime = new SelfHostedBrokerRuntime(f.options);
    await expect(runtime.start()).rejects.toThrow('registration failed');
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('recovers a transient startup request before retiring the lease', async () => {
    const f = fixture();
    f.connector.register
      .mockRejectedValueOnce(
        new BrokerTransientRequestError(new TypeError('offline')),
      )
      .mockResolvedValueOnce({ expiresAt: Date.now() + 60_000 });
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      retryDelayMs: 1,
    });
    await runtime.start();
    expect(f.connector.register).toHaveBeenCalledTimes(2);
    expect(f.connector.withdraw).not.toHaveBeenCalled();
    await runtime.shutdown();
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('keeps an unregistered connector recoverable beyond its initial retry window', async () => {
    const f = fixture();
    f.connector.register
      .mockRejectedValueOnce(
        new BrokerTransientRequestError(new TypeError('offline')),
      )
      .mockRejectedValueOnce(
        new BrokerTransientRequestError(new TypeError('offline')),
      )
      .mockRejectedValueOnce(
        new BrokerTransientRequestError(new TypeError('offline')),
      )
      .mockResolvedValueOnce({ expiresAt: Date.now() + 60_000 });
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      retryDelayMs: 1,
    });
    await runtime.start();
    expect(f.connector.register).toHaveBeenCalledTimes(4);
    expect(f.connector.withdraw).not.toHaveBeenCalled();
    await runtime.shutdown();
  });
  test('reports content-free lifecycle transitions without claiming application readiness', async () => {
    const f = fixture();
    const statuses: unknown[] = [];
    f.connector.register
      .mockRejectedValueOnce(
        new BrokerTransientRequestError(new TypeError('private server detail')),
      )
      .mockResolvedValueOnce({ expiresAt: Date.now() + 60_000 });
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      retryDelayMs: 1,
      observeStatus: (status) => statuses.push(status),
    });
    await runtime.start();
    expect(statuses).toEqual([
      { state: 'starting', phase: 'registration' },
      {
        state: 'reconnecting',
        phase: 'registration',
        reason: 'transient_request',
      },
      { state: 'registered', phase: 'registration' },
    ]);
    expect(JSON.stringify(statuses)).not.toContain('private server detail');
    expect(f.options.application.fetch).not.toHaveBeenCalled();
    await runtime.shutdown();
    expect(statuses.at(-1)).toEqual({
      state: 'withdrawn',
      phase: 'withdrawal',
      reason: 'shutdown_requested',
    });
  });
  test('a throwing status observer cannot change broker registration or cleanup', async () => {
    const f = fixture();
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      observeStatus: async () => {
        throw new Error('observer failure');
      },
    });
    await expect(runtime.start()).resolves.toBeUndefined();
    await expect(runtime.shutdown()).resolves.toBeUndefined();
    expect(f.connector.register).toHaveBeenCalledOnce();
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('keeps the aggregate reconnecting while heartbeat and offer polling recover concurrently', async () => {
    const f = fixture();
    const statuses: Array<{ state: string; phase: string }> = [];
    const heartbeatRetry = deferred<unknown>();
    const offerRetry = deferred<unknown>();
    let registrations = 0;
    let polls = 0;
    f.connector.register.mockImplementation(async () => {
      registrations++;
      if (registrations === 1)
        return { expiresAt: Date.now() + 60_000 } as never;
      if (registrations === 2)
        throw new BrokerTransientRequestError(new TypeError('temporary'));
      return heartbeatRetry.promise as never;
    });
    f.connector.poll.mockImplementation(async () => {
      polls++;
      if (polls === 1)
        throw new BrokerOfferReadTransientError(new TypeError('temporary'));
      return offerRetry.promise as never;
    });
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      heartbeatMs: 1_000,
      renewMs: 60_000,
      pollMs: 60_000,
      retryDelayMs: 1,
      observeStatus: ({ state, phase }) => statuses.push({ state, phase }),
    });
    await runtime.start();
    await vi.waitFor(
      () => {
        expect(statuses).toContainEqual({
          state: 'reconnecting',
          phase: 'offer_poll',
        });
        expect(statuses).toContainEqual({
          state: 'reconnecting',
          phase: 'heartbeat',
        });
        expect(registrations).toBe(3);
        expect(polls).toBe(2);
      },
      { timeout: 5_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(
      statuses.slice(statuses.findIndex((s) => s.state === 'reconnecting')),
    ).not.toContainEqual({ state: 'registered', phase: 'heartbeat' });
    expect(
      statuses.slice(statuses.findIndex((s) => s.state === 'reconnecting')),
    ).not.toContainEqual({ state: 'registered', phase: 'offer_poll' });

    heartbeatRetry.resolve({ expiresAt: Date.now() + 60_000 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(
      statuses.slice(statuses.findIndex((s) => s.state === 'reconnecting')),
    ).not.toContainEqual({ state: 'registered', phase: 'heartbeat' });
    offerRetry.resolve(undefined);
    await vi.waitFor(
      () =>
        expect(statuses).toContainEqual({
          state: 'registered',
          phase: 'offer_poll',
        }),
      { timeout: 5_000 },
    );
    await runtime.shutdown();
  });
  test('emits recovered status after heartbeat retry even while offer polling sleeps', async () => {
    const f = fixture();
    const statuses: Array<{ state: string; phase: string }> = [];
    let registrations = 0;
    f.connector.register.mockImplementation(async () => {
      registrations++;
      if (registrations === 2)
        throw new BrokerTransientRequestError(new TypeError('temporary'));
      return { expiresAt: Date.now() + 60_000 } as never;
    });
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      heartbeatMs: 1_000,
      renewMs: 60_000,
      pollMs: 60_000,
      retryDelayMs: 1,
      observeStatus: ({ state, phase }) => statuses.push({ state, phase }),
    });
    await runtime.start();
    await vi.waitFor(
      () =>
        expect(statuses).toContainEqual({
          state: 'reconnecting',
          phase: 'heartbeat',
        }),
      { timeout: 5_000 },
    );
    await vi.waitFor(
      () =>
        expect(statuses.slice(-1)[0]).toEqual({
          state: 'registered',
          phase: 'heartbeat',
        }),
      { timeout: 5_000 },
    );
    expect(f.connector.poll).toHaveBeenCalledOnce();
    await runtime.shutdown();
  });
  test('reports permanent heartbeat failure with its actual operation phase', async () => {
    const f = fixture();
    const statuses: Array<{ state: string; phase: string; reason?: string }> =
      [];
    f.connector.register
      .mockResolvedValueOnce({ expiresAt: Date.now() + 60_000 })
      .mockRejectedValueOnce(new Error('broker_request_refused_401'));
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      heartbeatMs: 1_000,
      renewMs: 60_000,
      pollMs: 60_000,
      observeStatus: (status) => statuses.push(status),
    });
    await runtime.start();
    await vi.waitFor(
      () => expect(f.connector.withdraw).toHaveBeenCalledOnce(),
      {
        timeout: 5_000,
      },
    );
    expect(statuses).toContainEqual({
      state: 'failed',
      phase: 'heartbeat',
      reason: 'operation_failed',
    });
    expect(statuses).not.toContainEqual(
      expect.objectContaining({ state: 'failed', phase: 'renewal' }),
    );
    await expect(runtime.shutdown()).rejects.toThrow(
      'broker_request_refused_401',
    );
  });
  test('does not retry a permanent registration refusal', async () => {
    const f = fixture();
    f.connector.register.mockRejectedValueOnce(
      new Error('broker_request_refused_401'),
    );
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      retryDelayMs: 1,
    });
    await expect(runtime.start()).rejects.toThrow('broker_request_refused_401');
    expect(f.connector.register).toHaveBeenCalledOnce();
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('shutdown during recovery backoff cancels later requests and withdraws once', async () => {
    const f = fixture();
    f.connector.register.mockRejectedValue(
      new BrokerTransientRequestError(new TypeError('offline')),
    );
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      retryDelayMs: 1_000,
    });
    const started = runtime.start();
    await vi.waitFor(() => expect(f.connector.register).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 10));
    await expect(runtime.shutdown()).resolves.toBeUndefined();
    await expect(started).rejects.toThrow('broker_runtime_shutdown');
    expect(f.connector.register).toHaveBeenCalledOnce();
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('shutdown preserves a distinct transient operation failure during abort settlement', async () => {
    const f = fixture();
    const failure = new BrokerTransientRequestError(
      new TypeError('lost response'),
    );
    let rejectOperation!: (error: unknown) => void;
    f.connector.register.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectOperation = reject;
        }),
    );
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      retryDelayMs: 1,
    });
    const started = runtime.start();
    await vi.waitFor(() => expect(f.connector.register).toHaveBeenCalledOnce());
    const shuttingDown = runtime.shutdown();
    rejectOperation(failure);
    await expect(started).rejects.toBe(failure);
    await expect(shuttingDown).rejects.toBe(failure);
    expect(f.connector.register).toHaveBeenCalledOnce();
  });
  test('records background poll failure and still withdraws before reporting it', async () => {
    const f = fixture();
    f.connector.poll.mockRejectedValueOnce(new Error('poll failed'));
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      pollMs: 1_000,
    });
    await runtime.start();
    await vi.waitFor(() => expect(f.connector.poll).toHaveBeenCalled());
    await expect(runtime.shutdown()).rejects.toThrow('poll failed');
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('does not replay an uncertain answer publication as an offer read', async () => {
    const f = fixture();
    f.connector.poll.mockRejectedValueOnce(
      new BrokerTransientRequestError(new TypeError('lost answer reply')),
    );
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      retryDelayMs: 1,
    });
    await runtime.start();
    await vi.waitFor(() => expect(f.connector.withdraw).toHaveBeenCalledOnce());
    await expect(runtime.shutdown()).rejects.toThrow(
      'broker_request_transient',
    );
    expect(f.connector.poll).toHaveBeenCalledOnce();
  });
  test('shutdown during a blocked registration fails with unsettled instead of resolving', async () => {
    const f = fixture();
    let releaseRegistration = () => {};
    const blocked = new Promise<unknown>((resolve) => {
      releaseRegistration = () => resolve(undefined);
    });
    const seen: AbortSignal[] = [];
    f.connector.register.mockImplementationOnce((signal: AbortSignal) => {
      seen.push(signal);
      return blocked;
    });
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      operationSettleMs: 50,
    });
    const started = runtime.start();
    await vi.waitFor(() => expect(f.connector.register).toHaveBeenCalled());
    await expect(runtime.shutdown()).rejects.toThrow(
      'broker_runtime_register_unsettled',
    );
    await expect(started).rejects.toThrow('broker_runtime_register_unsettled');
    expect(seen[0]?.aborted).toBe(true);
    expect(f.connector.renew).not.toHaveBeenCalled();
    expect(f.connector.poll).not.toHaveBeenCalled();
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
    releaseRegistration();
  });
  test('application abort cancels a blocked poll and withdraws without waiting for shutdown', async () => {
    const f = fixture();
    const seen: AbortSignal[] = [];
    f.connector.poll.mockImplementation((signal: AbortSignal) => {
      seen.push(signal);
      return new Promise<unknown>(() => {
        // Hangs deliberately: ignores the abort signal and never settles, so
        // the runtime must bound the join instead of waiting forever.
      });
    });
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      pollMs: 1_000,
      operationSettleMs: 50,
    });
    await runtime.start();
    await vi.waitFor(() => expect(f.connector.poll).toHaveBeenCalled());
    f.lifetime.abort(new Error('application gone'));
    await vi.waitFor(
      () => expect(f.connector.withdraw).toHaveBeenCalledOnce(),
      { timeout: 5_000 },
    );
    expect(seen[0]?.aborted).toBe(true);
    await expect(runtime.shutdown()).rejects.toThrow(
      'broker_runtime_poll_unsettled',
    );
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('background poll failure withdraws automatically before any shutdown call', async () => {
    const f = fixture();
    f.connector.poll.mockRejectedValueOnce(new Error('poll failed'));
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      pollMs: 1_000,
    });
    await runtime.start();
    await vi.waitFor(
      () => expect(f.connector.withdraw).toHaveBeenCalledOnce(),
      { timeout: 5_000 },
    );
    await expect(runtime.shutdown()).rejects.toThrow('poll failed');
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('startup failure preserves both primary and compensation errors', async () => {
    const f = fixture();
    const primary = new Error('registration failed');
    const cleanup = new Error('withdraw failed');
    f.connector.register.mockRejectedValueOnce(primary);
    f.connector.withdraw.mockRejectedValueOnce(cleanup);
    const runtime = new SelfHostedBrokerRuntime(f.options);
    const error = await runtime.start().then(
      () => {
        throw new Error('expected start to reject');
      },
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AggregateError);
    const aggregate = error as AggregateError;
    expect(aggregate.message).toBe('registration failed');
    expect(aggregate.errors[0]).toBe(primary);
    expect(aggregate.errors[1]).toBe(cleanup);
    expect((aggregate.errors[0] as Error).message).toBe('registration failed');
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('startup failure preserves nested primary cause inside AggregateError', async () => {
    const f = fixture();
    const root = new Error('root cause');
    const primary = new Error('registration failed', { cause: root });
    const cleanup = new Error('withdraw failed');
    f.connector.register.mockRejectedValueOnce(primary);
    f.connector.withdraw.mockRejectedValueOnce(cleanup);
    const runtime = new SelfHostedBrokerRuntime(f.options);
    const error = await runtime.start().then(
      () => {
        throw new Error('expected start to reject');
      },
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AggregateError);
    const aggregate = error as AggregateError;
    expect(aggregate.message).toBe('registration failed');
    expect(aggregate.errors[0]).toBe(primary);
    expect((aggregate.errors[0] as Error).cause).toBe(root);
    expect(aggregate.errors[1]).toBe(cleanup);
  });
  test('application abort during idle withdraws automatically without shutdown', async () => {
    const f = fixture();
    const runtime = new SelfHostedBrokerRuntime(f.options);
    await runtime.start();
    await vi.waitFor(() => expect(f.connector.poll).toHaveBeenCalled());
    f.lifetime.abort(new Error('application gone'));
    await vi.waitFor(
      () => expect(f.connector.withdraw).toHaveBeenCalledOnce(),
      { timeout: 5_000 },
    );
    await expect(runtime.shutdown()).resolves.toBeUndefined();
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('clean abort-aware poll during shutdown resolves without reporting shutdown as failure', async () => {
    const f = fixture();
    f.connector.poll.mockImplementation(
      (signal: AbortSignal) =>
        new Promise<unknown>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        }),
    );
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      pollMs: 1_000,
      operationSettleMs: 50,
    });
    await runtime.start();
    await vi.waitFor(() => expect(f.connector.poll).toHaveBeenCalled());
    await expect(runtime.shutdown()).resolves.toBeUndefined();
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('non-Error primary preserves cleanup failure in AggregateError', async () => {
    const f = fixture();
    f.connector.register.mockRejectedValueOnce(
      'registration string failure' as never,
    );
    f.connector.withdraw.mockRejectedValueOnce(new Error('withdraw failed'));
    const runtime = new SelfHostedBrokerRuntime(f.options);
    const error = await runtime.start().then(
      () => {
        throw new Error('expected start to reject');
      },
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AggregateError);
    const aggregate = error as AggregateError;
    expect(aggregate.message).toBe('registration string failure');
    expect(aggregate.errors).toContain('registration string failure');
    expect(aggregate.errors).toContainEqual(
      expect.objectContaining({ message: 'withdraw failed' }),
    );
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test('abort race that settles with an unexpected rejection preserves the actual failure', async () => {
    const f = fixture();
    const actual = new Error('poll exploded');
    let rejectOperation!: (error: unknown) => void;
    const gate = new Promise<unknown>((_resolve, reject) => {
      rejectOperation = reject;
    });
    // Never settles on its own: lets shutdown() win the race with the abort,
    // then settles with a distinct failure inside the settle window.
    f.connector.poll.mockImplementationOnce(() => gate);
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      pollMs: 1_000,
      operationSettleMs: 500,
    });
    await runtime.start();
    await vi.waitFor(() => expect(f.connector.poll).toHaveBeenCalled());
    const shuttingDown = runtime.shutdown();
    rejectOperation(actual);
    const error = await shuttingDown.then(
      () => {
        throw new Error('expected shutdown to reject');
      },
      (caught: unknown) => caught,
    );
    expect(error).toBe(actual);
  });
  test('distinct broker_runtime_shutdown error during normal shutdown remains a failure', async () => {
    const f = fixture();
    const impostor = new Error('broker_runtime_shutdown');
    let rejectOperation!: (error: unknown) => void;
    const gate = new Promise<unknown>((_resolve, reject) => {
      rejectOperation = reject;
    });
    f.connector.poll.mockImplementationOnce(() => gate);
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      pollMs: 1_000,
      operationSettleMs: 500,
    });
    await runtime.start();
    await vi.waitFor(() => expect(f.connector.poll).toHaveBeenCalled());
    const shuttingDown = runtime.shutdown();
    // Same message as the owned abort reason but a distinct object: must not
    // be treated as a clean abort cancellation.
    rejectOperation(impostor);
    await expect(shuttingDown).rejects.toBe(impostor);
  });
  test('a blocked poll does not starve the renew control loop, and renew failure stops both', async () => {
    const f = fixture();
    let releasePoll = () => {};
    const pollGate = new Promise<unknown>((resolve) => {
      releasePoll = () => resolve(undefined);
    });
    f.connector.poll.mockImplementation(() => pollGate);
    f.connector.renew.mockRejectedValueOnce(new Error('renew failed'));
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      heartbeatMs: 30_000,
      renewMs: 1_000,
      pollMs: 1_000,
      operationSettleMs: 50,
    });
    await runtime.start();
    // Poll is blocked, yet the independent control loop still runs renew.
    await vi.waitFor(() => expect(f.connector.poll).toHaveBeenCalled());
    await vi.waitFor(() => expect(f.connector.renew).toHaveBeenCalled(), {
      timeout: 5_000,
    });
    releasePoll();
    await expect(runtime.shutdown()).rejects.toThrow('renew failed');
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
  test.each([5_000, 2_500])(
    'renews a short remaining lease before a %ims heartbeat can consume it',
    async (heartbeatMs) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-10-02T12:55:04.000Z'));
      const f = fixture();
      let expiresAt = Date.now() + 5_000;
      f.connector.register.mockImplementation(async () => {
        if (f.connector.register.mock.calls.length > 1)
          await new Promise((resolve) => setTimeout(resolve, 4_000));
        return { expiresAt };
      });
      f.connector.renew.mockImplementation(async () => {
        expect(Date.now()).toBeLessThan(expiresAt);
        expiresAt = Date.now() + 60_000;
        return { expiresAt };
      });
      const runtime = new SelfHostedBrokerRuntime({
        ...f.options,
        heartbeatMs,
        renewMs: 10_000,
      });
      try {
        await runtime.start();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(f.connector.renew).toHaveBeenCalled();
        expect(f.connector.withdraw).not.toHaveBeenCalled();
        f.lifetime.abort();
        await vi.advanceTimersByTimeAsync(4_000);
        await runtime.shutdown();
      } finally {
        f.lifetime.abort();
        vi.useRealTimers();
      }
    },
  );
  test('an observed lease expiry bounds the next deadline instead of renewing past it', async () => {
    const f = fixture();
    f.connector.register.mockResolvedValueOnce({
      registeredAt: 1_000,
      revision: 0,
      expiresAt: 1_500,
    });
    const runtime = new SelfHostedBrokerRuntime({
      ...f.options,
      heartbeatMs: 30_000,
      renewMs: 1_000,
      pollMs: 60_000,
    });
    await runtime.start();
    await expect(runtime.shutdown()).rejects.toThrow(
      'broker_runtime_lease_expired',
    );
    expect(f.connector.renew).not.toHaveBeenCalled();
    expect(f.connector.withdraw).toHaveBeenCalledOnce();
  });
});
