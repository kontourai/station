import { COOPERATIVE_STOP_BUDGET_MS } from '@kontourai/station-contracts/orchestration';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderAdapterShape } from '../../../providers/adapter-shape.js';
import {
  CooperativeStop,
  type CooperativeStopDeps,
} from '../cooperative-stop.js';

/**
 * Unit pins for the C4 extraction (epic archive#4024, archive#4204) — the three
 * contracts the service suite proved it CANNOT see (each ran green under
 * injection at the service level):
 *
 * 1. The `?? COOPERATIVE_STOP_BUDGET_MS` default arm: every service fixture
 *    configures the option, and a NaN budget fires the timer EARLY, so a
 *    positive "forced eventually happened" assertion cannot discriminate.
 *    Only a not-before/after pair can.
 * 2. The acknowledged path's `upsertLoadedSession({status:'ready'})`: at
 *    the service level the start row is already 'ready', masking the write.
 * 3. Single-dispatch across successive turn starts (the pre-dispatch clear
 *    is redundant behind coalescing — this pins the JOINT property).
 */

function makeDeps(overrides: Partial<CooperativeStopDeps> = {}) {
  const deps: CooperativeStopDeps = {
    configuredBudgetMs: () => undefined,
    // An open turn: the interruptible fold must resolve 'turn-a' or every
    // path early-returns no-active-turn.
    listSessionProjectionEvents: () => [
      {
        provider: 'claude',
        threadId: 'unit-thread',
        eventId: 'unit-turn-started',
        createdAt: '2026-08-01T00:00:01.000Z',
        method: 'turn.started',
        turnId: 'turn-a',
        invocationId: 'invocation-a',
        prompt: 'unit',
      },
    ],
    sessionAdapterFor: () => undefined,
    publishEvent: vi.fn(),
    assertAdapterCurrentAfterCommand: () => {},
    loadedOrPersistedSession: () => ({
      provider: 'claude',
      threadId: 'unit-thread',
      status: 'running',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
    }),
    // archive#3493 residual 3: the durable-row reader the status
    // preservation consults; `undefined` models a store-less installation.
    persistedSession: () => undefined,
    upsertLoadedSession: vi.fn(),
    upsertSession: vi.fn(),
    forgetThreadState: vi.fn(),
    logger: { warn: vi.fn() },
    ...overrides,
  };
  return deps;
}

function makeAdapter(
  interruptTurn: ProviderAdapterShape['interruptTurn'],
): ProviderAdapterShape {
  return {
    provider: 'claude',
    interruptTurn,
    stopSession: vi.fn(async () => {}),
  } as unknown as ProviderAdapterShape;
}

describe('CooperativeStop (unit pins)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds the DEFAULT budget open and forces only after it elapses', async () => {
    const deps = makeDeps();
    const stop = new CooperativeStop(deps);
    const adapter = makeAdapter(vi.fn(() => new Promise(() => {})) as never);
    const outcome = stop.interruptUserTurnCooperatively(
      adapter,
      'unit-thread',
      'turn-a',
    );
    // Not before: a NaN/undefined budget (the dropped-default injection)
    // fires the timer immediately — this is the discriminating half.
    await vi.advanceTimersByTimeAsync(COOPERATIVE_STOP_BUDGET_MS - 100);
    expect(adapter.stopSession).not.toHaveBeenCalled();
    expect(deps.publishEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: 'session.stop-settled' }),
    );
    // After: the default elapses and the forced teardown runs.
    await vi.advanceTimersByTimeAsync(200);
    await outcome;
    expect(deps.publishEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'session.stop-settled',
        outcome: 'forced',
      }),
    );
    expect(adapter.stopSession).toHaveBeenCalledOnce();
  });

  it('refuses a revoked stop before the deferred provider interrupt', async () => {
    const deps = makeDeps();
    const stop = new CooperativeStop(deps);
    const adapter = makeAdapter(
      vi.fn(async () => ({ outcome: 'no-active-turn' as const })),
    );
    let current = true;
    const outcome = stop.interruptUserTurnCooperatively(
      adapter,
      'unit-thread',
      'turn-a',
      'user',
      true,
      () => {
        if (!current) throw new Error('revoked group credential');
      },
    );
    const observed = outcome.catch((error: unknown) => error);
    current = false;
    await vi.advanceTimersByTimeAsync(0);
    expect(adapter.interruptTurn).not.toHaveBeenCalled();
    expect(await observed).toMatchObject({
      message: 'revoked group credential',
    });
    expect(adapter.stopSession).not.toHaveBeenCalled();
    expect(deps.publishEvent).not.toHaveBeenCalled();
  });

  it('does not escalate a group stop after its grant is withdrawn', async () => {
    const deps = makeDeps();
    const stop = new CooperativeStop(deps);
    const adapter = makeAdapter(
      vi.fn(async () => ({ outcome: 'no-active-turn' as const })),
    );
    let current = true;
    const outcome = stop.interruptUserTurnCooperatively(
      adapter,
      'unit-thread',
      'turn-a',
      'user',
      true,
      () => {
        if (!current) throw new Error('revoked group credential');
      },
    );
    const observed = outcome.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(adapter.interruptTurn).toHaveBeenCalledExactlyOnceWith(
      'unit-thread',
      'turn-a',
    );
    current = false;
    await vi.advanceTimersByTimeAsync(COOPERATIVE_STOP_BUDGET_MS);
    expect(await observed).toMatchObject({
      message: 'revoked group credential',
    });
    expect(adapter.stopSession).not.toHaveBeenCalled();
    expect(deps.publishEvent).not.toHaveBeenCalled();
  });

  it('marks the warm session resumable in memory on an acknowledged stop, and does not forget it', async () => {
    const deps = makeDeps({ configuredBudgetMs: () => 50 });
    const stop = new CooperativeStop(deps);
    const adapter = makeAdapter(
      vi.fn(async () => ({
        outcome: 'cancelled' as const,
        turnId: 'turn-a',
      })) as never,
    );
    await stop.interruptUserTurnCooperatively(adapter, 'unit-thread', 'turn-a');
    expect(deps.upsertLoadedSession).toHaveBeenCalledWith(
      'unit-thread',
      expect.objectContaining({ status: 'ready' }),
    );
    expect(deps.upsertSession).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'ready' }),
    );
    expect(deps.forgetThreadState).not.toHaveBeenCalled();
  });

  it('dispatches a recorded pending cancel at most once across successive turn starts', async () => {
    const deps = makeDeps({ configuredBudgetMs: () => 25 });
    const stop = new CooperativeStop(deps);
    const interruptTurn = vi.fn(() => new Promise(() => {}));
    const adapter = makeAdapter(interruptTurn as never);
    stop.recordPendingTurnInterrupt('unit-thread', {
      expiresAt: Date.now() + 60_000,
      startedTurnIds: new Set<string>(),
    });
    for (const turnId of ['turn-a', 'turn-b']) {
      stop.applyPendingTurnInterrupt(adapter, {
        provider: 'claude',
        threadId: 'unit-thread',
        eventId: `evt-${turnId}`,
        createdAt: new Date().toISOString(),
        method: 'turn.started',
        turnId,
        prompt: turnId,
      });
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(interruptTurn).toHaveBeenCalledTimes(1);
  });

  it('writes a pressed stop down before it asks the engine, until the turn ends', async () => {
    const order: string[] = [];
    const deps = makeDeps({
      requestedStops: {
        recordRequestedStop: ({ turnId }) => order.push(`noted ${turnId}`),
        forgetRequestedStop: (_threadId, turnId) =>
          order.push(`dropped ${turnId}`),
        listRequestedStops: () => [],
      },
    });
    const stop = new CooperativeStop(deps);
    const adapter = makeAdapter((async () => {
      order.push('asked');
      return { outcome: 'cancelled', turnId: 'turn-a' };
    }) as never);
    await stop.interruptUserTurnCooperatively(adapter, 'unit-thread', 'turn-a');
    // The engine said yes, but its turn is still open.
    expect(order).toEqual(['noted turn-a', 'asked']);
    stop.settleCompletedTurn('unit-thread', 'turn-b', 'turn.aborted');
    expect(order).toHaveLength(2);
    stop.settleCompletedTurn('unit-thread', 'turn-a', 'turn.aborted');
    expect(order).toEqual(['noted turn-a', 'asked', 'dropped turn-a']);
  });

  it('after a start, stops only the noted turn that is still open', () => {
    const forgetRequestedStop = vi.fn();
    const noted = (turnId: string) => ({
      threadId: 'unit-thread',
      turnId,
      byPerson: true,
    });
    const deps = makeDeps({
      requestedStops: {
        recordRequestedStop: vi.fn(),
        forgetRequestedStop,
        listRequestedStops: () => [noted('turn-ended'), noted('turn-a')],
      },
    });
    new CooperativeStop(deps).settleStopsFromBefore();
    expect(vi.mocked(deps.publishEvent).mock.calls).toMatchObject([
      [{ method: 'session.stop-settled', turnId: 'turn-a', byPerson: true }],
      [
        {
          method: 'turn.aborted',
          turnId: 'turn-a',
          invocationId: 'invocation-a',
        },
      ],
    ]);
    expect(forgetRequestedStop).toHaveBeenCalledTimes(2);
  });

  it('settles an unanswered stop at once when Station closes', async () => {
    const deps = makeDeps();
    const stop = new CooperativeStop(deps);
    expect(stop.settleOpenStops()).toBeUndefined();
    const adapter = makeAdapter((() => new Promise(() => {})) as never);
    const stopped = stop.interruptUserTurnCooperatively(
      adapter,
      'unit-thread',
      'turn-a',
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(deps.publishEvent).not.toHaveBeenCalled();

    await stop.settleOpenStops();
    await expect(stopped).resolves.toMatchObject({ outcome: 'forced' });
    expect(
      vi.mocked(deps.publishEvent).mock.calls.map(([event]) => event.method),
    ).toEqual(['session.stop-settled', 'turn.aborted']);
    // The budget's own timer adds nothing later.
    await vi.advanceTimersByTimeAsync(COOPERATIVE_STOP_BUDGET_MS);
    expect(deps.publishEvent).toHaveBeenCalledTimes(2);
  });
});
