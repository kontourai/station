import type { PairedDevice } from '@kontourai/station-contracts';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type PendingPairingExchange } from '../core/devicePairing';
import {
  type CompletePaired,
  type CompletePendingPairingOptions,
  createPendingPairingCompletion,
  type PendingPairingExchangeResult,
} from '../core/pendingPairingCompletion';
import {
  type CompletePendingPairing,
  createPendingPairingCompletionLoader,
} from '../core/pendingPairingCompletionLoader';
import {
  claimPendingPairingExchange,
  restoreHeldPairingExchanges,
} from '../core/pendingPairingExchangeJournal';

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const endpoint = 'https://station.example.test';

function pending(
  overrides: Partial<PendingPairingExchange> = {},
): PendingPairingExchange {
  return {
    endpoint,
    offerId: 'offer-1',
    proof: 'proof-1',
    requestId: 'request-1',
    expiresAt: 60_000,
    expectedEnvironmentId: 'environment-1',
    browserSession: false,
    requestKind: 'direct',
    ...overrides,
  };
}

function pairedResult(
  overrides: Partial<PendingPairingExchangeResult> = {},
): PendingPairingExchangeResult {
  return {
    environmentId: 'environment-1',
    clientInstanceId: '11111111-1111-4111-8111-111111111111',
    device: {
      id: 'device-1',
      name: 'This device',
      scope: 'station:interactive',
      kind: 'device',
      createdAt: 1,
      lastUsedAt: 1,
      revokedAt: null,
    } as PairedDevice,
    credential: 'credential-1',
    browserSession: false,
    ...overrides,
  };
}

function deferred<Value>() {
  let resolve: (value: Value) => void;
  let reject: (reason?: unknown) => void;
  const promise = new Promise<Value>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, reject: reject!, resolve: resolve! };
}

const completePaired: CompletePaired = async () => ({ status: 'completed' });
type ExchangePendingPairing = NonNullable<
  NonNullable<Parameters<typeof createPendingPairingCompletion>[0]>['exchange']
>;

function completionOptions(
  overrides: Omit<CompletePendingPairingOptions, 'completePaired'> = {},
): CompletePendingPairingOptions {
  return { completePaired, ...overrides };
}

function harness(
  exchange: ReturnType<typeof vi.fn<ExchangePendingPairing>> = vi
    .fn<ExchangePendingPairing>()
    .mockResolvedValue(pairedResult()),
) {
  let now = 0;
  const clearPending = vi.fn();
  const waits: number[] = [];
  const complete = createPendingPairingCompletion({
    clearPending,
    exchange,
    now: () => now,
    waitUntil: vi.fn(async (timestamp, signal) => {
      waits.push(timestamp);
      now = timestamp;
      return !signal?.aborted;
    }),
  });
  return { clearPending, complete, waits };
}

describe('completePendingPairing interface', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('retries a failed shared implementation load without consuming the request', async () => {
    const firstLoad = deferred<{
      completePendingPairing: CompletePendingPairing;
    }>();
    const recoveredImplementation = vi.fn(async () => ({
      status: 'aborted' as const,
    }));
    const importImplementation = vi
      .fn()
      .mockReturnValueOnce(firstLoad.promise)
      .mockResolvedValue({ completePendingPairing: recoveredImplementation });
    const loader = createPendingPairingCompletionLoader(importImplementation);

    const first = loader.completePendingPairing(pending(), completionOptions());
    const second = loader.completePendingPairing(
      { ...pending() },
      completionOptions(),
    );
    expect(importImplementation).toHaveBeenCalledOnce();

    firstLoad.reject(new Error('chunk unavailable'));
    await expect(first).resolves.toEqual({ status: 'failed' });
    await expect(second).resolves.toEqual({ status: 'failed' });
    expect(recoveredImplementation).not.toHaveBeenCalled();

    await expect(
      loader.completePendingPairing({ ...pending() }, completionOptions()),
    ).resolves.toEqual({ status: 'aborted' });
    expect(importImplementation).toHaveBeenCalledTimes(2);
    expect(recoveredImplementation).toHaveBeenCalledOnce();

    await expect(
      loader.completePendingPairing({ ...pending() }, completionOptions()),
    ).resolves.toEqual({ status: 'aborted' });
    expect(importImplementation).toHaveBeenCalledTimes(2);
    expect(recoveredImplementation).toHaveBeenCalledTimes(2);
  });

  test('reads the active clock even when the module was created before clock substitution', async () => {
    const exchange = vi.fn().mockResolvedValue(pairedResult());
    const complete = createPendingPairingCompletion({
      clearPending: vi.fn(),
      exchange,
    });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(0);

    const completion = complete(pending(), completionOptions());
    await vi.advanceTimersByTimeAsync(500);

    await expect(completion).resolves.toMatchObject({ status: 'paired' });
    expect(exchange).toHaveBeenCalledOnce();
  });

  test('returns the paired result and clears the spent request once', async () => {
    const exchange = vi.fn().mockResolvedValue(pairedResult());
    const { clearPending, complete, waits } = harness(exchange);

    await expect(complete(pending(), completionOptions())).resolves.toEqual({
      status: 'paired',
      result: pairedResult(),
    });

    expect(waits).toEqual([500]);
    expect(exchange).toHaveBeenCalledOnce();
    expect(clearPending).toHaveBeenCalledOnce();
    expect(clearPending).toHaveBeenCalledWith(endpoint, 'direct', 'request-1');
  });

  test('refuses an incomplete restored account-bound request before exchange', async () => {
    const exchange = vi.fn().mockResolvedValue(pairedResult());
    const { clearPending, complete } = harness(exchange);
    await expect(
      complete(
        pending({
          requireAccountBinding: true,
          clientInstanceId: '22222222-2222-4222-8222-222222222222',
        }),
        completionOptions(),
      ),
    ).resolves.toEqual({ status: 'failed' });
    expect(exchange).not.toHaveBeenCalled();
    expect(clearPending).toHaveBeenCalledWith(endpoint, 'direct', 'request-1');
  });

  test('runs one completion owner for concurrent subscribers and clears only after it settles', async () => {
    const durableCompletion = deferred<{ status: 'completed' }>();
    const completePaired = vi.fn(() => durableCompletion.promise);
    const competingCompletion = vi.fn(async () => ({
      status: 'failed' as const,
      failure: 'must not own this request',
    }));
    const exchange = vi.fn().mockResolvedValue(pairedResult());
    const { clearPending, complete } = harness(exchange);

    const first = complete(pending(), { completePaired });
    const second = complete(
      { ...pending() },
      { completePaired: competingCompletion },
    );

    await vi.waitFor(() => expect(completePaired).toHaveBeenCalledOnce());
    expect(exchange).toHaveBeenCalledOnce();
    expect(competingCompletion).not.toHaveBeenCalled();
    expect(clearPending).not.toHaveBeenCalled();

    durableCompletion.resolve({ status: 'completed' });
    await expect(first).resolves.toMatchObject({ status: 'paired' });
    await expect(second).resolves.toMatchObject({ status: 'paired' });
    expect(clearPending).toHaveBeenCalledOnce();
  });

  test('holds the spent proof when durable completion fails', async () => {
    const failure = { kind: 'storage', reason: 'quota' };
    const completePaired = vi.fn(async () => ({
      status: 'failed' as const,
      failure,
    }));
    const { clearPending, complete } = harness();

    await expect(
      complete(pending(), { completePaired }),
    ).resolves.toMatchObject({
      status: 'indeterminate',
    });
    expect(completePaired).toHaveBeenCalledOnce();
    expect(clearPending).not.toHaveBeenCalled();
  });

  test('hands the completion owner its own save failure along with the held attempt', async () => {
    const failure = { title: 'Station update required', message: 'too old' };
    const { clearPending, complete } = harness();

    await expect(
      complete(pending(), {
        completePaired: async () => ({ status: 'failed', failure }),
      }),
    ).resolves.toEqual({
      status: 'indeterminate',
      pending: expect.objectContaining({ exchangeAttempt: true }),
      failure,
    });
    // Still held: the proof is spent and access did not reach local custody.
    expect(clearPending).not.toHaveBeenCalled();
    expect((await restoreHeldPairingExchanges()).held).toHaveLength(1);
  });

  test('hands over what a throwing completion owner threw, and holds the attempt', async () => {
    const thrown = new Error('storage quota exceeded');
    const { clearPending, complete } = harness();

    await expect(
      complete(pending(), {
        completePaired: async () => {
          throw thrown;
        },
      }),
    ).resolves.toEqual({
      status: 'indeterminate',
      pending: expect.objectContaining({ exchangeAttempt: true }),
      failure: thrown,
    });
    expect(clearPending).not.toHaveBeenCalled();
    expect((await restoreHeldPairingExchanges()).held).toHaveLength(1);
  });

  test('reports no save failure for an attempt held by a lost response', async () => {
    const exchange = vi
      .fn<ExchangePendingPairing>()
      .mockRejectedValue(
        Object.assign(new Error('network'), { transport: true }),
      );
    const { complete } = harness(exchange);

    const completion = await complete(pending(), completionOptions());

    expect(completion).toMatchObject({ status: 'indeterminate' });
    expect(completion).not.toHaveProperty('failure');
    // A lost response is never replayed.
    expect(exchange).toHaveBeenCalledOnce();
    expect((await restoreHeldPairingExchanges()).held).toHaveLength(1);
  });

  test('holds the spent proof when completion observes the shared abort', async () => {
    const completionStarted = deferred<void>();
    const controller = new AbortController();
    const completePaired = vi.fn(
      async (
        _result: PendingPairingExchangeResult,
        { signal }: { signal: AbortSignal },
      ) => {
        completionStarted.resolve();
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        return { status: 'failed' as const, failure: 'aborted locally' };
      },
    );
    const { clearPending, complete } = harness();

    const completion = complete(pending(), {
      signal: controller.signal,
      completePaired,
    });
    await completionStarted.promise;
    controller.abort();

    await expect(completion).resolves.toEqual({ status: 'aborted' });
    await vi.waitFor(() => expect(completePaired).toHaveReturned());
    expect(clearPending).not.toHaveBeenCalled();
  });

  test('retains a spent flight for a late subscriber while aborted completion settles', async () => {
    const completionStarted = deferred<void>();
    const settleCompletion = deferred<{
      status: 'failed';
      failure: string;
    }>();
    const controller = new AbortController();
    const exchange = vi.fn().mockResolvedValue(pairedResult());
    const completePaired = vi.fn(async () => {
      completionStarted.resolve();
      return settleCompletion.promise;
    });
    const { clearPending, complete } = harness(exchange);

    const first = complete(pending(), {
      signal: controller.signal,
      completePaired,
    });
    await completionStarted.promise;

    controller.abort();
    await expect(first).resolves.toEqual({ status: 'aborted' });

    const late = complete({ ...pending() }, completionOptions());
    expect(exchange).toHaveBeenCalledOnce();
    expect(completePaired).toHaveBeenCalledOnce();

    settleCompletion.resolve({ status: 'failed', failure: 'local abort' });
    await expect(late).resolves.toMatchObject({ status: 'indeterminate' });
    expect(clearPending).not.toHaveBeenCalled();
  });

  test('owns exact unconsumed approval and rate-limit retries behind one call', async () => {
    const exchange = vi
      .fn()
      .mockRejectedValueOnce({ status: 409, code: 'request_not_confirmed' })
      .mockRejectedValueOnce({ status: 429, code: 'rate_limited' })
      .mockResolvedValueOnce(pairedResult());
    const progress = vi.fn();
    const { clearPending, complete, waits } = harness(exchange);

    await expect(
      complete(pending(), completionOptions({ onProgress: progress })),
    ).resolves.toMatchObject({ status: 'paired' });

    expect(waits).toEqual([500, 1_250, 11_250]);
    expect(progress.mock.calls.map(([value]) => value.status)).toEqual([
      'waiting-for-approval',
    ]);
    expect(exchange).toHaveBeenCalledTimes(3);
    expect(clearPending).toHaveBeenCalledOnce();
  });

  test('a proven mismatch ends polling and clears the matching record', async () => {
    const exchange = vi.fn().mockRejectedValue({
      status: 403,
      code: 'request_denied',
      reason: 'match_mismatch',
    });
    const { clearPending, complete } = harness(exchange);
    const receipt = pending();
    await expect(complete(receipt, completionOptions())).resolves.toEqual({
      status: 'declined',
      reason: 'match_mismatch',
    });
    expect(clearPending).toHaveBeenCalledWith(
      receipt.endpoint,
      receipt.requestKind,
      receipt.requestId,
    );
    expect(exchange).toHaveBeenCalledTimes(1);
  });

  test.each([
    [{ status: 403, code: 'request_denied' }, 'declined'],
    [{ status: 410 }, 'expired'],
    [{ code: 'offer_expired' }, 'expired'],
    [
      // #2228 slice 4: the offer was consumed, cancelled, or pruned (offers
      // are in-memory, so a Station restart lands here too). Definitive —
      // the old behavior retried it as "waiting for approval" forever.
      { status: 409, code: 'offer_unavailable' },
      'indeterminate',
    ],
    [new Error('malformed response'), 'indeterminate'],
  ] as const)(
    'settles terminal exchange failure %# as %s and clears it',
    async (failure, status) => {
      const exchange = vi.fn().mockRejectedValue(failure);
      const { clearPending, complete } = harness(exchange);

      await expect(
        complete(pending(), completionOptions()),
      ).resolves.toMatchObject({ status });
      expect(exchange).toHaveBeenCalledOnce();
      if (status === 'indeterminate')
        expect(clearPending).not.toHaveBeenCalled();
      else expect(clearPending).toHaveBeenCalledOnce();
    },
  );

  test('keeps retrying a coded request_not_confirmed 409 as waiting for approval (#2228 slice 4)', async () => {
    // The distinction the slice turns on: offer_unavailable settles, while a
    // request that exists and is merely unapproved keeps polling.
    const exchange = vi
      .fn()
      .mockRejectedValueOnce({ status: 409, code: 'request_not_confirmed' })
      .mockResolvedValueOnce(pairedResult());
    const progress = vi.fn();
    const { complete, waits } = harness(exchange);

    await expect(
      complete(pending(), completionOptions({ onProgress: progress })),
    ).resolves.toMatchObject({ status: 'paired' });
    expect(waits).toEqual([500, 1_250]);
    expect(progress.mock.calls.map(([value]) => value.status)).toEqual([
      'waiting-for-approval',
    ]);
    expect(exchange).toHaveBeenCalledTimes(2);
  });

  test('expires before exchanging and clears the unusable request', async () => {
    const exchange = vi.fn();
    const { clearPending, complete } = harness(exchange);

    await expect(
      complete(pending({ expiresAt: 499 }), completionOptions()),
    ).resolves.toEqual({ status: 'expired' });

    expect(exchange).not.toHaveBeenCalled();
    expect(clearPending).toHaveBeenCalledOnce();
  });

  test('holds a spent request after a changed Station identity', async () => {
    const exchange = vi
      .fn()
      .mockResolvedValue(pairedResult({ environmentId: 'environment-2' }));
    const { clearPending, complete } = harness(exchange);

    await expect(
      complete(pending(), completionOptions()),
    ).resolves.toMatchObject({ status: 'indeterminate' });
    expect(clearPending).not.toHaveBeenCalled();
  });

  test('reports abort without exchanging or clearing a live request', async () => {
    const controller = new AbortController();
    controller.abort();
    const exchange = vi.fn();
    const { clearPending, complete } = harness(exchange);

    await expect(
      complete(pending(), completionOptions({ signal: controller.signal })),
    ).resolves.toEqual({ status: 'aborted' });

    expect(exchange).not.toHaveBeenCalled();
    expect(clearPending).not.toHaveBeenCalled();
  });

  test('preserves the request when an in-flight adapter observes abort', async () => {
    const controller = new AbortController();
    const exchange = vi.fn<ExchangePendingPairing>(
      ({ signal }: PendingPairingExchange & { signal?: AbortSignal }) =>
        new Promise<PendingPairingExchangeResult>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () =>
              reject(Object.assign(new Error('aborted'), { transport: true })),
            { once: true },
          );
        }),
    );
    const { clearPending, complete } = harness(exchange);
    const completion = complete(
      pending(),
      completionOptions({ signal: controller.signal }),
    );

    await vi.waitFor(() => expect(exchange).toHaveBeenCalledOnce());
    controller.abort();

    await expect(completion).resolves.toEqual({ status: 'aborted' });
    expect(clearPending).not.toHaveBeenCalled();
  });

  test('joins an aborted but unsettled exchange so a late success cannot replay its proof', async () => {
    const exchangeResult = deferred<PendingPairingExchangeResult>();
    const exchange = vi.fn(() => exchangeResult.promise);
    const completePaired = vi.fn(async () => ({
      status: 'completed' as const,
    }));
    const competingCompletion = vi.fn(async () => ({
      status: 'failed' as const,
      failure: 'late caller must not persist again',
    }));
    const controller = new AbortController();
    const { clearPending, complete } = harness(exchange);

    const first = complete(pending(), {
      signal: controller.signal,
      completePaired,
    });
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledOnce());

    controller.abort();
    await expect(first).resolves.toEqual({ status: 'aborted' });

    const late = complete(
      { ...pending() },
      {
        completePaired: competingCompletion,
      },
    );
    expect(exchange).toHaveBeenCalledOnce();

    exchangeResult.resolve(pairedResult());
    await expect(late).resolves.toMatchObject({ status: 'paired' });
    expect(exchange).toHaveBeenCalledOnce();
    expect(completePaired).toHaveBeenCalledOnce();
    expect(competingCompletion).not.toHaveBeenCalled();
    expect(clearPending).toHaveBeenCalledOnce();
  });

  test('holds an aborted exchange for late and fresh subscribers', async () => {
    const firstExchange = deferred<PendingPairingExchangeResult>();
    const exchange = vi
      .fn()
      .mockImplementationOnce(() => firstExchange.promise)
      .mockResolvedValueOnce(pairedResult());
    const firstCompletion = vi.fn(async () => ({
      status: 'completed' as const,
    }));
    const lateCompletion = vi.fn(async () => ({
      status: 'completed' as const,
    }));
    const freshCompletion = vi.fn(async () => ({
      status: 'completed' as const,
    }));
    const controller = new AbortController();
    const { clearPending, complete } = harness(exchange);

    const first = complete(pending(), {
      signal: controller.signal,
      completePaired: firstCompletion,
    });
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledOnce());
    controller.abort();
    await expect(first).resolves.toEqual({ status: 'aborted' });

    const late = complete({ ...pending() }, { completePaired: lateCompletion });
    firstExchange.reject(
      Object.assign(new Error('aborted'), { transport: true }),
    );
    await expect(late).resolves.toMatchObject({ status: 'indeterminate' });
    expect(clearPending).not.toHaveBeenCalled();
    expect(firstCompletion).not.toHaveBeenCalled();
    expect(lateCompletion).not.toHaveBeenCalled();

    await expect(
      complete({ ...pending() }, { completePaired: freshCompletion }),
    ).resolves.toMatchObject({ status: 'indeterminate' });
    expect(exchange).toHaveBeenCalledOnce();
    expect(freshCompletion).not.toHaveBeenCalled();
    expect(clearPending).not.toHaveBeenCalled();
  });

  test('shares one retry flight, projects progress to every subscriber, and clears once', async () => {
    const secondAttempt = deferred<PendingPairingExchangeResult>();
    const exchange = vi
      .fn()
      .mockRejectedValueOnce({ status: 409, code: 'request_not_confirmed' })
      .mockImplementationOnce(() => secondAttempt.promise);
    const firstProgress = vi.fn();
    const secondProgress = vi.fn();
    const { clearPending, complete } = harness(exchange);

    const first = complete(
      pending(),
      completionOptions({ onProgress: firstProgress }),
    );
    const second = complete(
      { ...pending() },
      completionOptions({ onProgress: secondProgress }),
    );

    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(2));
    expect(firstProgress).toHaveBeenCalledWith({
      status: 'waiting-for-approval',
    });
    expect(secondProgress).toHaveBeenCalledWith({
      status: 'waiting-for-approval',
    });

    secondAttempt.resolve(pairedResult());
    await expect(first).resolves.toMatchObject({ status: 'paired' });
    await expect(second).resolves.toMatchObject({ status: 'paired' });
    expect(exchange).toHaveBeenCalledTimes(2);
    expect(clearPending).toHaveBeenCalledOnce();
  });

  test('gives a late subscriber the current progress without starting another exchange', async () => {
    const secondAttempt = deferred<PendingPairingExchangeResult>();
    const exchange = vi
      .fn()
      .mockRejectedValueOnce({ status: 409, code: 'request_not_confirmed' })
      .mockImplementationOnce(() => secondAttempt.promise);
    const firstProgress = vi.fn();
    const lateProgress = vi.fn();
    const { complete } = harness(exchange);

    const first = complete(
      pending(),
      completionOptions({ onProgress: firstProgress }),
    );
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(2));

    const late = complete(
      { ...pending() },
      completionOptions({ onProgress: lateProgress }),
    );
    expect(lateProgress).toHaveBeenCalledWith({
      status: 'waiting-for-approval',
    });
    expect(exchange).toHaveBeenCalledTimes(2);

    secondAttempt.resolve(pairedResult());
    await expect(first).resolves.toMatchObject({ status: 'paired' });
    await expect(late).resolves.toMatchObject({ status: 'paired' });
  });

  test('isolates an aborted subscriber while the remaining subscriber completes', async () => {
    const exchangeResult = deferred<PendingPairingExchangeResult>();
    let exchangeSignal: AbortSignal | undefined;
    const exchange = vi.fn(
      ({ signal }: PendingPairingExchange & { signal?: AbortSignal }) => {
        exchangeSignal = signal;
        return exchangeResult.promise;
      },
    );
    const firstController = new AbortController();
    const { clearPending, complete } = harness(exchange);

    const first = complete(
      pending(),
      completionOptions({ signal: firstController.signal }),
    );
    const second = complete({ ...pending() }, completionOptions());
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledOnce());

    firstController.abort();
    await expect(first).resolves.toEqual({ status: 'aborted' });
    expect(exchangeSignal?.aborted).toBe(false);

    exchangeResult.resolve(pairedResult());
    await expect(second).resolves.toMatchObject({ status: 'paired' });
    expect(clearPending).toHaveBeenCalledOnce();
  });

  test('aborts the shared exchange only when no subscribers remain', async () => {
    let exchangeSignal: AbortSignal | undefined;
    const exchange = vi.fn(
      ({ signal }: PendingPairingExchange & { signal?: AbortSignal }) =>
        new Promise<PendingPairingExchangeResult>((_resolve, reject) => {
          exchangeSignal = signal;
          signal?.addEventListener(
            'abort',
            () =>
              reject(Object.assign(new Error('aborted'), { transport: true })),
            { once: true },
          );
        }),
    );
    const firstController = new AbortController();
    const secondController = new AbortController();
    const { clearPending, complete } = harness(exchange);

    const first = complete(
      pending(),
      completionOptions({ signal: firstController.signal }),
    );
    const second = complete(
      { ...pending() },
      completionOptions({ signal: secondController.signal }),
    );
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledOnce());

    firstController.abort();
    await expect(first).resolves.toEqual({ status: 'aborted' });
    expect(exchangeSignal?.aborted).toBe(false);

    secondController.abort();
    await expect(second).resolves.toEqual({ status: 'aborted' });
    await vi.waitFor(() => expect(exchangeSignal?.aborted).toBe(true));
    expect(clearPending).not.toHaveBeenCalled();
  });

  test('clears the spent request when an adapter resolves after the shared abort', async () => {
    const exchangeResult = deferred<PendingPairingExchangeResult>();
    let exchangeSignal: AbortSignal | undefined;
    const exchange = vi.fn(
      ({ signal }: PendingPairingExchange & { signal?: AbortSignal }) => {
        exchangeSignal = signal;
        return exchangeResult.promise;
      },
    );
    const controller = new AbortController();
    const { clearPending, complete } = harness(exchange);

    const completion = complete(
      pending(),
      completionOptions({ signal: controller.signal }),
    );
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledOnce());

    controller.abort();
    await expect(completion).resolves.toEqual({ status: 'aborted' });
    await vi.waitFor(() => expect(exchangeSignal?.aborted).toBe(true));

    exchangeResult.resolve(pairedResult());
    await vi.waitFor(() => expect(clearPending).toHaveBeenCalledOnce());
  });

  test('does not let an observer exception break the shared protocol', async () => {
    const secondAttempt = deferred<PendingPairingExchangeResult>();
    const exchange = vi
      .fn()
      .mockRejectedValueOnce({ status: 409, code: 'request_not_confirmed' })
      .mockImplementationOnce(() => secondAttempt.promise);
    const throwingProgress = vi.fn(() => {
      throw new Error('observer failed');
    });
    const healthyProgress = vi.fn();
    const { clearPending, complete } = harness(exchange);

    const first = complete(
      pending(),
      completionOptions({ onProgress: throwingProgress }),
    );
    const second = complete(
      { ...pending() },
      completionOptions({ onProgress: healthyProgress }),
    );
    await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(2));
    expect(healthyProgress).toHaveBeenCalledWith({
      status: 'waiting-for-approval',
    });

    secondAttempt.resolve(pairedResult());
    await expect(first).resolves.toMatchObject({ status: 'paired' });
    await expect(second).resolves.toMatchObject({ status: 'paired' });
    expect(clearPending).toHaveBeenCalledOnce();
  });
});

test('revalidates cancellation and caller authority after the real journal claim and before sending', async () => {
  const controller = new AbortController();
  const exchange = vi.fn();
  let current = true;
  const complete = createPendingPairingCompletion({
    waitUntil: async () => true,
    now: () => 0,
    exchange,
    claimExchange: async (pending, signal) => {
      const result = await claimPendingPairingExchange(pending, signal);
      current = false;
      return result;
    },
  });
  // Nothing was sent, so the request is intact and the claim is given back:
  // a hold here would read as "access wasn't saved" and block the next request.
  expect(
    await complete(pending(), {
      signal: controller.signal,
      isCurrent: () => current,
      completePaired,
    }),
  ).toEqual({ status: 'aborted' });
  expect(exchange).not.toHaveBeenCalled();
  expect(await restoreHeldPairingExchanges()).toEqual({
    status: 'available',
    held: [],
  });
  expect(await claimPendingPairingExchange(pending())).toBe('claimed');
});

test('gives the claim back when the last subscriber leaves between the claim and the send', async () => {
  const controller = new AbortController();
  const exchange = vi.fn();
  const complete = createPendingPairingCompletion({
    waitUntil: async () => true,
    now: () => 0,
    exchange,
    claimExchange: async (pending, signal) => {
      const result = await claimPendingPairingExchange(pending, signal);
      controller.abort();
      return result;
    },
  });

  await expect(
    complete(pending(), { signal: controller.signal, completePaired }),
  ).resolves.toEqual({ status: 'aborted' });

  await vi.waitFor(async () =>
    expect(await restoreHeldPairingExchanges()).toEqual({
      status: 'available',
      held: [],
    }),
  );
  expect(exchange).not.toHaveBeenCalled();
});

test('keeps the attempt held when an unsent claim cannot be given back', async () => {
  const exchange = vi.fn();
  let current = true;
  const complete = createPendingPairingCompletion({
    waitUntil: async () => true,
    now: () => 0,
    exchange,
    claimExchange: async (pending, signal) => {
      const result = await claimPendingPairingExchange(pending, signal);
      current = false;
      return result;
    },
    settleExchange: async () => false,
  });

  expect(
    await complete(pending(), { isCurrent: () => current, completePaired }),
  ).toMatchObject({
    status: 'indeterminate',
    pending: { exchangeAttempt: true },
  });
  expect(exchange).not.toHaveBeenCalled();
  expect((await restoreHeldPairingExchanges()).held).toHaveLength(1);
});

describe('a signed-in guest waits for approval', () => {
  const guest = pending({
    accountId: 'human:deployment:guest',
    clientInstanceId: '11111111-1111-4111-8111-111111111111',
    requireAccountBinding: true,
    requiredAccountBinding: {
      issuer: 'station:test',
      subject: 'guest',
      displayName: 'Casey',
    },
  });
  const refused = (code: string) =>
    Object.assign(new Error(code), { status: 409, code });

  test('a question cut off by a reload is asked again and the wait goes on', async () => {
    expect(await claimPendingPairingExchange(guest)).toBe('claimed');
    const exchange = vi
      .fn<ExchangePendingPairing>()
      .mockRejectedValueOnce(refused('request_not_confirmed'))
      .mockResolvedValue(pairedResult());
    const { complete } = harness(exchange);
    expect((await complete(guest, completionOptions())).status).toBe('paired');
    expect(exchange).toHaveBeenCalledTimes(2);
  });

  test('a request Station already spent still ends in a review', async () => {
    expect(await claimPendingPairingExchange(guest)).toBe('claimed');
    const exchange = vi
      .fn<ExchangePendingPairing>()
      .mockRejectedValue(refused('offer_unavailable'));
    const { complete } = harness(exchange);
    expect((await complete(guest, completionOptions())).status).toBe(
      'indeterminate',
    );
    expect(exchange).toHaveBeenCalledOnce();
  });

  test('a dropped connection is waited out', async () => {
    const exchange = vi
      .fn<ExchangePendingPairing>()
      .mockRejectedValueOnce(
        Object.assign(new Error('Failed to fetch'), { transport: true }),
      )
      .mockResolvedValue(pairedResult());
    const progress = vi.fn();
    const { complete } = harness(exchange);
    expect(
      (await complete(guest, completionOptions({ onProgress: progress })))
        .status,
    ).toBe('paired');
    expect(progress).toHaveBeenCalledWith({ status: 'waiting-for-connection' });
  });

  test('an expired request leaves nothing behind that blocks the next one', async () => {
    const late = { ...guest, expiresAt: 0 };
    expect(await claimPendingPairingExchange(late)).toBe('claimed');
    const { complete } = harness();
    expect((await complete(late, completionOptions())).status).toBe('expired');
    expect((await restoreHeldPairingExchanges()).held).toEqual([]);
  });

  test('a device without an account is still held for review', async () => {
    expect(await claimPendingPairingExchange(pending())).toBe('claimed');
    const exchange = vi.fn<ExchangePendingPairing>();
    const { complete } = harness(exchange);
    expect((await complete(pending(), completionOptions())).status).toBe(
      'indeterminate',
    );
    expect(exchange).not.toHaveBeenCalled();
  });
});
