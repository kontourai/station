import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { describe, expect, test, vi } from 'vitest';
import { EventStore } from '../event-store.js';
import { captureTurnIntent } from '../prepared-turn-intent.js';
import {
  SessionExecutionCoordinator,
  SessionLifecycleClaimRefusedError,
} from '../session-execution-coordinator.js';
import {
  createInMemorySessionTurnBoundaryAuthority,
  type SessionTurnBoundaryAuthority,
} from '../session-turn-boundary-binding.js';
import { WorkspaceExecutionBusyError } from '../workspace-execution-barrier.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function event(
  method: 'turn.started' | 'turn.completed' | 'turn.aborted' | 'runtime.error',
  turnId: string,
): CanonicalRuntimeEvent {
  return {
    eventId: `${method}-${turnId}`,
    provider: 'claude',
    threadId: 'thread-1',
    createdAt: new Date().toISOString(),
    method,
    turnId,
  } as CanonicalRuntimeEvent;
}

describe('SessionExecutionCoordinator', () => {
  test('serializes distinct turn starts and fences lifecycle transitions', async () => {
    const coordinator = new SessionExecutionCoordinator();
    const release = deferred();
    const enteredSecondTurn = vi.fn();
    const enteredLifecycle = vi.fn();

    const first = coordinator.runTurnStart('thread-1', async () => {
      await release.promise;
      return 'first';
    });
    const second = coordinator.runTurnStart('thread-1', async () => {
      enteredSecondTurn();
      return 'second';
    });
    const lifecycle = coordinator.runLifecycleTransition(
      'thread-1',
      async () => {
        enteredLifecycle();
        return 'lifecycle';
      },
    );
    await Promise.resolve();
    expect(enteredSecondTurn).not.toHaveBeenCalled();
    expect(enteredLifecycle).not.toHaveBeenCalled();
    await expect(
      coordinator.runLifecycleTransition('thread-2', async () => 'parallel'),
    ).resolves.toBe('parallel');

    release.resolve();
    await expect(Promise.all([first, lifecycle, second])).resolves.toEqual([
      'first',
      'lifecycle',
      'second',
    ]);
    expect(enteredSecondTurn).toHaveBeenCalledOnce();
    expect(enteredLifecycle).toHaveBeenCalledOnce();
  });

  test('gives a queued lifecycle transition precedence over later turn starts', async () => {
    const coordinator = new SessionExecutionCoordinator();
    const releaseTurn = deferred();
    const releaseLifecycle = deferred();
    const laterTurn = vi.fn();

    const first = coordinator.runTurnStart('thread-1', async () => {
      await releaseTurn.promise;
    });
    const lifecycle = coordinator.runLifecycleTransition(
      'thread-1',
      async () => {
        await releaseLifecycle.promise;
      },
    );
    const queuedTurn = coordinator.runTurnStart('thread-1', async () => {
      laterTurn();
    });

    releaseTurn.resolve();
    await first;
    await Promise.resolve();
    expect(laterTurn).not.toHaveBeenCalled();
    releaseLifecycle.resolve();
    await lifecycle;
    await queuedTurn;
    expect(laterTurn).toHaveBeenCalledOnce();
  });

  test('retains provider acceptance until an exact terminal event', () => {
    const coordinator = new SessionExecutionCoordinator();
    coordinator.markTurnAccepted('thread-1', 'turn-1');
    expect(coordinator.hasActiveTurn('thread-1')).toBe(true);

    coordinator.observe(event('turn.started', 'turn-1'));
    coordinator.observe(event('turn.completed', 'turn-1'));
    expect(coordinator.hasActiveTurn('thread-1')).toBe(false);
  });

  test.each(['turn.completed', 'runtime.error'] as const)(
    'an observed %s releases the turn workspace for exclusive work',
    async (terminal) => {
      const coordinator = new SessionExecutionCoordinator();
      const restore = () =>
        coordinator.runWorkspaceExclusive('/repo', async () => 'restore');
      await coordinator.runTurnStart(
        'thread-1',
        async () => {
          coordinator.markTurnAccepted('thread-1', 'turn-a');
        },
        '/repo',
      );
      await expect(restore()).rejects.toBeInstanceOf(
        WorkspaceExecutionBusyError,
      );
      coordinator.observe(event(terminal, 'turn-a'));
      await expect(restore()).resolves.toBe('restore');
    },
  );

  test.each([
    { kind: 'ordinary', effect: true, oldTerminal: false },
    { kind: 'prepared', effect: true, oldTerminal: false },
    { kind: 'ordinary', effect: false, oldTerminal: false },
    { kind: 'prepared', effect: false, oldTerminal: false },
    { kind: 'ordinary', effect: true, oldTerminal: true },
    { kind: 'prepared', effect: true, oldTerminal: true },
  ])(
    'a failed $kind start retains custody with effect=$effect, unrelated terminal=$oldTerminal',
    async ({ kind, effect, oldTerminal }) => {
      const boundaries = createInMemorySessionTurnBoundaryAuthority();
      const coordinator = new SessionExecutionCoordinator(boundaries);
      if (kind === 'prepared' && effect) {
        const existing = boundaries.claim('thread-1', new Date().toISOString());
        if (existing.kind !== 'owner')
          throw new Error('Expected actual boundary ownership.');
        expect(
          existing.claim.beginInvocation(new Date().toISOString()),
        ).toEqual({ kind: 'applied' });
        expect(existing.claim.indeterminate(new Date().toISOString())).toEqual({
          kind: 'applied',
        });
      }
      const failed =
        kind === 'ordinary'
          ? coordinator.runTurnStart(
              'thread-1',
              async (claim) => {
                if (effect) {
                  expect(
                    claim.beginInvocation(new Date().toISOString()),
                  ).toEqual({ kind: 'applied' });
                  expect(claim.indeterminate(new Date().toISOString())).toEqual(
                    { kind: 'applied' },
                  );
                }
                if (oldTerminal)
                  coordinator.observe(
                    event('turn.completed', 'unrelated-old-turn'),
                  );
                throw new Error('Provider acknowledgement unavailable.');
              },
              '/repo',
            )
          : coordinator.runPreparedTurnStart(
              'thread-1',
              async () => {
                if (oldTerminal)
                  coordinator.observe(
                    event('turn.completed', 'unrelated-old-turn'),
                  );
                throw new Error('Provider acknowledgement unavailable.');
              },
              '/repo',
            );
      await expect(failed).rejects.toThrow(
        'Provider acknowledgement unavailable.',
      );
      expect(coordinator.hasActiveTurn('thread-1')).toBe(effect);
      const exclusive = coordinator.runWorkspaceExclusive(
        '/repo',
        async () => 'restore',
      );
      if (effect)
        await expect(exclusive).rejects.toBeInstanceOf(
          WorkspaceExecutionBusyError,
        );
      else await expect(exclusive).resolves.toBe('restore');
      await expect(
        coordinator.runWorkspaceExclusive('/other', async () => 'independent'),
      ).resolves.toBe('independent');
      coordinator.observe({
        method: 'session.exited',
        eventId: `exit-uncertain-${kind}`,
        provider: 'claude',
        threadId: 'thread-1',
        sessionId: 'thread-1',
        createdAt: new Date().toISOString(),
      });
      expect(coordinator.hasActiveTurn('thread-1')).toBe(false);
      await expect(
        coordinator.runWorkspaceExclusive('/repo', async () => 'restore'),
      ).resolves.toBe('restore');
    },
  );

  test('does not resurrect a fast turn that completed before sendTurn resolved', async () => {
    const coordinator = new SessionExecutionCoordinator();
    await coordinator.runTurnStart('thread-1', async (claim) => {
      expect(claim.beginInvocation(new Date().toISOString())).toEqual({
        kind: 'applied',
      });
      coordinator.observe(event('turn.started', 'turn-fast'));
      coordinator.observe(event('turn.completed', 'turn-fast'));
      expect(coordinator.markTurnAccepted('thread-1', 'turn-fast')).toBe(false);
      expect(claim.terminalObserved('turn-fast')).toEqual({ kind: 'applied' });
      expect(coordinator.hasActiveTurn('thread-1')).toBe(false);
    });

    expect(coordinator.hasActiveTurn('thread-1')).toBe(false);
  });

  test('forgets fast-terminal evidence after its startup so a reused provider id is not suppressed', async () => {
    const coordinator = new SessionExecutionCoordinator();
    await coordinator.runTurnStart('thread-1', async (claim) => {
      claim.beginInvocation(new Date().toISOString());
      coordinator.observe(event('turn.started', 'provider-turn'));
      coordinator.observe(event('turn.completed', 'provider-turn'));
      expect(coordinator.markTurnAccepted('thread-1', 'provider-turn')).toBe(
        false,
      );
      claim.terminalObserved('provider-turn');
    });
    expect(coordinator.hasActiveTurn('thread-1')).toBe(false);

    await coordinator.runTurnStart('thread-1', async (claim) => {
      claim.beginInvocation(new Date().toISOString());
      coordinator.markTurnAccepted('thread-1', 'provider-turn');
      claim.accepted('provider-turn', new Date().toISOString());
    });
    expect(coordinator.hasActiveTurn('thread-1')).toBe(true);
  });

  test('does not let a fast terminal from one start suppress a concurrently queued reused id', async () => {
    const coordinator = new SessionExecutionCoordinator();
    const releaseFirst = deferred();
    const secondEntered = vi.fn();
    const first = coordinator.runTurnStart('thread-1', async (claim) => {
      claim.beginInvocation(new Date().toISOString());
      coordinator.observe(event('turn.started', 'reused-provider-turn'));
      coordinator.observe(event('turn.completed', 'reused-provider-turn'));
      expect(
        coordinator.markTurnAccepted('thread-1', 'reused-provider-turn'),
      ).toBe(false);
      claim.terminalObserved('reused-provider-turn');
      await releaseFirst.promise;
    });
    const second = coordinator.runTurnStart('thread-1', async (claim) => {
      secondEntered();
      claim.beginInvocation(new Date().toISOString());
      expect(
        coordinator.markTurnAccepted('thread-1', 'reused-provider-turn'),
      ).toBe(true);
      claim.accepted('reused-provider-turn', new Date().toISOString());
    });

    await Promise.resolve();
    expect(secondEntered).not.toHaveBeenCalled();
    releaseFirst.resolve();
    await Promise.all([first, second]);
    expect(secondEntered).toHaveBeenCalledOnce();
    expect(coordinator.hasActiveTurn('thread-1')).toBe(true);
  });

  test('releases local lifecycle admission when durable acquisition throws', async () => {
    const release = vi.fn(() => ({ kind: 'applied' as const }));
    const claimLifecycle = vi
      .fn<SessionTurnBoundaryAuthority['claimLifecycle']>()
      .mockImplementationOnce(() => {
        throw new Error('sqlite unavailable');
      })
      .mockReturnValue({ kind: 'owner', boundaryId: 'lock', release });
    const boundaries = {
      claim: vi.fn(),
      claimLifecycle,
      hasPossibleEffect: vi.fn(() => ({ kind: 'available', active: false })),
      observe: vi.fn(() => ({ kind: 'applied' })),
      reconcile: vi.fn(() => ({ kind: 'available' })),
    } as unknown as SessionTurnBoundaryAuthority;
    const coordinator = new SessionExecutionCoordinator(boundaries);

    await expect(
      coordinator.runLifecycleTransition('thread-fault', async () => 'first'),
    ).rejects.toThrow('sqlite unavailable');
    await expect(
      coordinator.runLifecycleTransition('thread-fault', async () => 'second'),
    ).resolves.toBe('second');
    expect(release).toHaveBeenCalledOnce();
  });

  test('a boundary refusal of a lifecycle claim is typed; the operation own failure is not', async () => {
    const refusing = (kind: 'active-turn' | 'busy') =>
      new SessionExecutionCoordinator({
        claimLifecycle: () => ({ kind }),
      } as unknown as SessionTurnBoundaryAuthority);
    const operation = vi.fn(async () => 'ran');
    await expect(
      refusing('active-turn').runLifecycleTransition('thread-1', operation),
    ).rejects.toMatchObject({
      name: 'SessionLifecycleClaimRefusedError',
      reason: 'active-turn',
      message: 'Session has an active turn: thread-1',
    });
    await expect(
      refusing('busy').runLifecycleTransition('thread-1', operation),
    ).rejects.toBeInstanceOf(SessionLifecycleClaimRefusedError);
    expect(operation).not.toHaveBeenCalled();

    const owning = new SessionExecutionCoordinator();
    const failure = new Error('stop failed');
    await expect(
      owning.runLifecycleTransition('thread-1', async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });
});

test('real invocation custody fences workspace against old future-clock and untagged terminals while B is starting', async () => {
  const store = new EventStore(':memory:');
  const authority = store.sessionTurnBoundaryAuthority();
  const coordinator = new SessionExecutionCoordinator(authority);
  const entered = deferred();
  const finish = deferred();
  let invocationId = '';
  const running = coordinator.runTurnStart(
    'exact-workspace',
    async (claim) => {
      const capture = captureTurnIntent(
        { threadId: 'exact-workspace', input: 'B' },
        { binding: {}, requiresFreshCompanions: false },
      );
      invocationId = capture.intent.invocationId;
      expect(
        claim.prepareIntent!(capture, undefined, '2030-01-01T00:00:01Z'),
      ).toEqual({ kind: 'applied' });
      expect(claim.beginInvocation('2030-01-01T00:00:02Z')).toEqual({
        kind: 'applied',
      });
      coordinator.markTurnBegun('exact-workspace', invocationId);
      entered.resolve();
      await finish.promise;
      expect(claim.accepted('N', '2030-01-01T00:00:03Z')).toEqual({
        kind: 'applied',
      });
      expect(
        coordinator.markTurnAccepted('exact-workspace', 'N', invocationId),
      ).toBe(true);
    },
    'exact-workspace-key',
    true,
  );
  try {
    await entered.promise;
    for (const invocationId of ['A', undefined]) {
      const event: CanonicalRuntimeEvent = {
        eventId: 'old-' + invocationId,
        method: 'turn.completed',
        threadId: 'exact-workspace',
        provider: 'claude',
        turnId: 'N',
        invocationId,
        createdAt: '2100-01-01T00:00:00Z',
      };
      store.appendEvent(event);
      coordinator.observe(event);
      await expect(
        coordinator.runWorkspaceExclusive(
          'exact-workspace-key',
          async () => 'unsafe',
        ),
      ).rejects.toBeInstanceOf(WorkspaceExecutionBusyError);
      expect(coordinator.hasActiveTurn('exact-workspace')).toBe(true);
    }
    finish.resolve();
    await running;
    const late: CanonicalRuntimeEvent = {
      eventId: 'late-A-after-acceptance',
      method: 'turn.completed',
      threadId: 'exact-workspace',
      provider: 'claude',
      turnId: 'N',
      invocationId: 'A',
      createdAt: '2100-01-01T00:00:00Z',
    };
    store.appendEvent(late);
    coordinator.observe(late);
    await expect(
      coordinator.runWorkspaceExclusive(
        'exact-workspace-key',
        async () => 'unsafe-after-acceptance',
      ),
    ).rejects.toBeInstanceOf(WorkspaceExecutionBusyError);
    const exact: CanonicalRuntimeEvent = {
      eventId: 'exact-B',
      method: 'turn.completed',
      threadId: 'exact-workspace',
      provider: 'claude',
      turnId: 'N',
      invocationId,
      createdAt: '1900-01-01T00:00:00Z',
    };
    store.appendEvent(exact);
    coordinator.observe(exact);
    expect(coordinator.hasActiveTurn('exact-workspace')).toBe(false);
    await expect(
      coordinator.runWorkspaceExclusive(
        'exact-workspace-key',
        async () => 'safe',
      ),
    ).resolves.toBe('safe');
  } finally {
    finish.resolve();
    await running;
    store.close();
  }
});
