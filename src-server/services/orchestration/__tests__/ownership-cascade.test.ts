import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { turnPatchCommentContext } from '@kontourai/station-contracts/diff-comment';
import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import {
  INTERNAL_SESSION_READ_SCOPE,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { awaitSessionRecoveryCompleted } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { ProviderAdapterShape } from '../../../providers/adapter-shape.js';
import { TurnPatchComments } from '../../checkpoints/turn-patch-comments.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { JsonFileStore } from '../../infra/json-store.js';
import * as cancellationFence from '../cancellation-fence.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const makeTempDir = trackTempDirs();

// Pass-through spy: every read keeps the real facts, and a test can see which
// Sessions were asked for.
vi.mock('../cancellation-fence.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../cancellation-fence.js')>();
  return {
    ...actual,
    readCascadeSessionFacts: vi.fn(actual.readCascadeSessionFacts),
  };
});

test('owned child activity follows its turn lifecycle across summary reads and reopen', async () => {
  const path = join(makeTempDir('owned-child-activity-'), 'events.sqlite');
  const store = new EventStore(path);
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
    eventStore: store,
    eventBus: new EventBus(),
    logger: { debug() {}, warn() {} },
  });
  const readParent = async () => {
    const detail = await service.readSession(
      'parent',
      INTERNAL_SESSION_READ_SCOPE,
    );
    const listed = (
      await service.listSessionReadModel(INTERNAL_SESSION_READ_SCOPE, {
        purpose: 'session-list',
      })
    ).find((row) => row.threadId === 'parent');
    const page = await service.readSessionEventPage('parent', {
      afterSequence: 0,
      limit: 5,
      authority: INTERNAL_SESSION_READ_SCOPE,
    });
    return [detail?.session, listed, page?.session].map((summary) => ({
      lifecycle: summary?.lifecycleState,
      children: summary?.ownedWork?.runningChildCount ?? 0,
    }));
  };
  try {
    service.initialize();
    await awaitSessionRecoveryCompleted(service);
    const ownership = {
      delegation: {
        parentSessionId: 'parent',
        parentConversationId: 'parent',
      },
      stationDelegationProvenance: 'caller-derived',
    };
    for (const id of ['parent', 'child']) {
      store.appendEvent({
        eventId: `${id}-started`,
        provider: 'acp',
        threadId: id,
        method: 'session.started',
        sessionId: id,
        createdAt: '2026-01-01T00:00:00.000Z',
        metadata: id === 'child' ? ownership : {},
      });
      service.seedSessionRecord({
        threadId: id,
        provider: 'acp',
        status: id === 'child' ? 'ready' : 'running',
      });
      if (id === 'child') {
        expect(await readParent()).toEqual(
          Array(3).fill({ lifecycle: 'idle', children: 0 }),
        );
        store.reserveOwnershipStart('unmaterialized-child', ownership);
        expect(await readParent()).toEqual(
          Array(3).fill({ lifecycle: 'idle', children: 0 }),
        );
        expect(
          store.ownedSessionActivities(['parent'], 'retention').get('parent')
            ?.runningChildCount,
        ).toBe(2);
        const start = store
          .sessionTurnBoundaryAuthority()
          .claimSessionStart(
            'unmaterialized-child',
            '2026-01-01T00:00:02.000Z',
          );
        if (start.kind !== 'owner') throw new Error('Expected start owner');
        expect(await readParent()).toEqual(
          Array(3).fill({ lifecycle: 'running', children: 1 }),
        );
        expect(start.claim.notInvoked()).toEqual({ kind: 'applied' });
        service.seedSessionRecord({
          threadId: id,
          provider: 'acp',
          status: 'running',
        });
      }
      store.appendEvent({
        eventId: `${id}-turn`,
        provider: 'acp',
        threadId: id,
        method: 'turn.started',
        turnId: `${id}-turn`,
        createdAt: '2026-01-01T00:00:01.000Z',
      });
      store.appendEvent({
        eventId: `${id}-done`,
        provider: 'acp',
        threadId: id,
        method: 'turn.completed',
        turnId: `${id}-turn`,
        finishReason: 'stop',
        sessionState: 'idle',
        createdAt: '2026-01-01T00:00:02.000Z',
      });
    }
    // ACP may keep a stale durable provider row after the turn completes.
    expect(store.readSessionByThread('child')?.status).toBe('running');
    expect(await readParent()).toEqual(
      Array(3).fill({ lifecycle: 'idle', children: 0 }),
    );
    store.appendEvent({
      eventId: 'child-next',
      provider: 'acp',
      threadId: 'child',
      method: 'turn.started',
      turnId: 'next-turn',
      createdAt: '2026-01-01T00:00:03.000Z',
    });
    const readFacts = vi.mocked(cancellationFence.readCascadeSessionFacts);
    readFacts.mockClear();
    expect(await readParent()).toEqual(
      Array(3).fill({ lifecycle: 'running', children: 1 }),
    );
    // #4992: owned work reads cascade facts for the children it counts, never
    // for the listed root (each fact read scans that Session's events).
    const requested = readFacts.mock.calls.map(([, ids]) => [...ids]);
    expect(requested.some((ids) => ids.includes('child'))).toBe(true);
    expect(requested.filter((ids) => ids.includes('parent'))).toEqual([]);
    store.appendEvent({
      eventId: 'child-stale-done',
      provider: 'acp',
      threadId: 'child',
      method: 'turn.completed',
      turnId: 'child-turn',
      finishReason: 'stop',
      sessionState: 'idle',
      createdAt: '2026-01-01T00:00:04.000Z',
    });
    expect(await readParent()).toEqual(
      Array(3).fill({ lifecycle: 'running', children: 1 }),
    );
    store.appendEvent({
      eventId: 'child-next-done',
      provider: 'acp',
      threadId: 'child',
      method: 'turn.completed',
      turnId: 'next-turn',
      finishReason: 'stop',
      sessionState: 'idle',
      createdAt: '2026-01-01T00:00:05.000Z',
    });
    expect(await readParent()).toEqual(
      Array(3).fill({ lifecycle: 'idle', children: 0 }),
    );
    const reopened = new EventStore(path);
    try {
      expect(
        reopened.ownedSessionActivities(['parent']).get('parent')
          ?.runningChildCount,
      ).toBe(0);
    } finally {
      reopened.close();
    }
  } finally {
    await service.shutdown();
    store.close();
  }
});

test('targeted cancellation leaves children alone for a stale turn and cascades for the active turn', async () => {
  const path = join(makeTempDir('cascade-cancel-target-'), 'events.sqlite');
  const store = new EventStore(path);
  const engine = new GateTestAdapter();
  const adapter: ProviderAdapterShape = engine;
  const running = new Set(['parent', 'child']);
  const actions: string[] = [];
  const warnings = vi.fn();
  adapter.hasSession = async (id) => running.has(id);
  adapter.stopSession = async (id) => {
    actions.push(`stop:${id}`);
    running.delete(id);
  };
  adapter.interruptTurn = async (_id, turnId) => {
    if (!turnId)
      throw new Error(
        'The cancellation adapter requires its named active turn',
      );
    actions.push(`interrupt:${turnId}`);
    return { outcome: 'cancelled', turnId };
  };
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventStore: store,
    eventBus: new EventBus(),
    logger: { debug() {}, warn: warnings },
  });
  store.bindSessionActivity((id) => service.hasLocalSessionBinding(id));
  try {
    service.initialize();
    await awaitSessionRecoveryCompleted(service);
    for (const id of ['parent', 'child']) {
      store.appendEvent({
        eventId: `${id}-started`,
        threadId: id,
        sessionId: id,
        provider: 'claude',
        method: 'session.started',
        createdAt: '2026-01-01T00:00:00.000Z',
        metadata:
          id === 'child'
            ? {
                delegation: {
                  parentSessionId: 'parent',
                  parentConversationId: 'parent',
                },
                stationDelegationProvenance: 'caller-derived',
              }
            : {},
      });
      service.seedSessionRecord({
        threadId: id,
        provider: 'claude',
        status: 'running',
      });
    }
    store.appendEvent({
      eventId: 'parent-turn',
      provider: 'claude',
      threadId: 'parent',
      method: 'turn.started',
      turnId: 'active-turn',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(
      await service.dispatch({
        type: 'interruptTurn',
        threadId: 'parent',
        turnId: 'stale-turn',
      }),
    ).toEqual({ outcome: 'no-active-turn', threadId: 'parent' });
    expect(actions).toEqual([]);
    expect(store.pendingCascadeStops()).toEqual([]);
    const cancel = {
      type: 'interruptTurn',
      threadId: 'parent',
      turnId: 'active-turn',
    } as const;
    const outcomes = await Promise.all([
      service.dispatch(cancel),
      service.dispatch(cancel),
    ]);
    expect(outcomes).toEqual([
      { outcome: 'cooperative', threadId: 'parent', turnId: 'active-turn' },
      { outcome: 'cooperative', threadId: 'parent', turnId: 'active-turn' },
    ]);
    expect(warnings).not.toHaveBeenCalled();
    expect(actions).toEqual(['stop:child', 'interrupt:active-turn']);
    expect(running.has('child')).toBe(false);
    const request = store.latestEventByMethod(
      'parent',
      'session.cancellation-requested',
    )?.payload;
    if (!request) throw new Error('Durable cancellation request is missing');
    expect(request.turnId).toBe('active-turn');
    const reopened = new EventStore(path);
    try {
      expect(reopened.pendingCascadeStops()).toEqual([]);
      expect(
        reopened.readCascadeInterruptResult('parent', request.eventId),
      ).toEqual(outcomes[0]);
    } finally {
      reopened.close();
    }
  } finally {
    await service.shutdown();
    store.close();
  }
});

test.each(['idle', 'completed'] as const)(
  'parent summaries remain running until the owned child stop settles (own %s)',
  async (ownState) => {
    const store = new EventStore(
      join(makeTempDir('cascade-idle-'), 'events.sqlite'),
    );
    const engine = new GateTestAdapter();
    const adapter: ProviderAdapterShape = engine;
    adapter.metadata.durability = STEERING_ENGINE_DURABILITY;
    const running = new Set(['parent', 'child']);
    let entered!: () => void;
    const stoppingChild = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    adapter.hasSession = async (id) => running.has(id);
    adapter.listSessions = async () =>
      store.readSessions().filter((row) => running.has(row.threadId));
    adapter.stopSession = async (id) => {
      if (id === 'child') {
        entered();
        await gate;
      }
      running.delete(id);
    };
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(adapter),
      eventStore: store,
      eventBus: new EventBus(),
      logger: { debug() {}, warn() {} },
    });
    store.bindSessionActivity((id) => service.hasLocalSessionBinding(id));
    let stop: ReturnType<OrchestrationService['dispatch']> | undefined;
    const readStates = async () => {
      const detail = await service.readSession(
        'parent',
        INTERNAL_SESSION_READ_SCOPE,
      );
      const listed = (
        await service.listSessionReadModel(INTERNAL_SESSION_READ_SCOPE, {
          purpose: 'session-list',
        })
      ).find((row) => row.threadId === 'parent');
      const page = await service.readSessionEventPage('parent', {
        afterSequence: 0,
        limit: 5,
        authority: INTERNAL_SESSION_READ_SCOPE,
      });
      for (const summary of [detail?.session, listed, page?.session])
        expect(summary?.durability).toEqual(STEERING_ENGINE_DURABILITY);
      return {
        lifecycle: [
          detail?.session.lifecycleState,
          listed?.lifecycleState,
          page?.session.lifecycleState,
        ],
        ownedState: detail?.session.ownedWork?.state,
      };
    };
    try {
      service.initialize();
      await awaitSessionRecoveryCompleted(service);
      for (const id of ['parent', 'child']) {
        store.appendEvent({
          eventId: `${id}-started`,
          threadId: id,
          sessionId: id,
          provider: 'claude',
          method: 'session.started',
          createdAt: '2026-01-01T00:00:00.000Z',
          metadata:
            id === 'child'
              ? {
                  userId: LOCAL_OPERATOR_PRINCIPAL_ID,
                  delegation: {
                    parentConversationId: 'parent',
                    parentSessionId: 'parent',
                  },
                  stationDelegationProvenance: 'caller-derived',
                }
              : { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
        });
        service.seedSessionRecord({
          threadId: id,
          provider: 'claude',
          status: id === 'parent' ? 'ready' : 'running',
        });
      }
      store.appendEvent({
        eventId: 'parent-turn',
        provider: 'claude',
        threadId: 'parent',
        method: 'turn.started',
        turnId: 'turn',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      store.appendEvent({
        eventId: 'parent-done',
        provider: 'claude',
        threadId: 'parent',
        method: 'turn.completed',
        turnId: 'turn',
        finishReason: 'stop',
        createdAt: '2026-01-01T00:00:01.000Z',
      });
      expect(await readStates()).toEqual({
        lifecycle: ['running', 'running', 'running'],
        ownedState: 'running',
      });
      if (ownState === 'completed') {
        await service.sessionLifecycles.transition({
          threadId: 'parent',
          authority: INTERNAL_SESSION_READ_SCOPE,
          to: 'completed',
        });
        await expect(
          service.sessionLifecycles.transition({
            threadId: 'parent',
            authority: INTERNAL_SESSION_READ_SCOPE,
            to: 'completed',
          }),
        ).rejects.toThrow(/completed/);
        await expect(
          service.dispatch(
            {
              type: 'sendTurn',
              input: {
                threadId: 'parent',
                input: 'must not invoke a completed parent',
                clientTurnId: 'completed-parent-guard',
              },
            },
            { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
          ),
        ).rejects.toThrow(/complete|ended/i);
      }
      expect(
        (await service.readSession('parent', INTERNAL_SESSION_READ_SCOPE))
          ?.session.ownedWork?.ownLifecycleState,
      ).toBe(ownState);
      stop = service.dispatch({ type: 'stopSession', threadId: 'parent' });
      await stoppingChild;
      expect(running.has('child')).toBe(true);
      expect(await readStates()).toEqual({
        lifecycle: ['running', 'running', 'running'],
        ownedState: 'stopping',
      });
      release();
      await stop;
      expect(running.has('child')).toBe(false);
      expect(await readStates()).toEqual({
        lifecycle: [ownState, ownState, ownState],
        ownedState: undefined,
      });
    } finally {
      release();
      await stop;
      await service.shutdown();
      store.close();
    }
  },
);

test('Stop traverses verified descendants bottom-up and excludes claimed and background boundaries', async () => {
  const path = join(makeTempDir('cascade-tree-'), 'events.sqlite');
  const store = new EventStore(path);
  const engine = new GateTestAdapter();
  const adapter: ProviderAdapterShape = engine;
  const running = new Set([
    'parent',
    'child',
    'grandchild',
    'claimed',
    'background',
  ]);
  const order: string[] = [];
  vi.spyOn(adapter, 'stopSession').mockImplementation(async (id) => {
    order.push(id);
    running.delete(id);
  });
  vi.spyOn(adapter, 'hasSession').mockImplementation(async (id) =>
    running.has(id),
  );
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventStore: store,
    eventBus: new EventBus(),
    logger: { debug() {}, warn() {} },
  });
  store.bindSessionActivity((id) => service.hasLocalSessionBinding(id));
  try {
    service.initialize();
    await awaitSessionRecoveryCompleted(service);
    for (const [id, parent, binding, background] of [
      ['parent', undefined, undefined, false],
      ['child', 'parent', 'caller-derived', false],
      ['grandchild', 'child', 'caller-derived', false],
      ['claimed', 'parent', 'direct-claim', false],
      ['background', 'parent', 'caller-derived', true],
    ] as const) {
      store.appendEvent({
        eventId: `${id}-started`,
        provider: 'claude',
        threadId: id,
        sessionId: id,
        method: 'session.started',
        createdAt: '2026-01-01T00:00:00.000Z',
        metadata: parent
          ? {
              delegation: {
                parentConversationId: parent,
                parentSessionId: parent,
              },
              stationDelegationProvenance: binding,
              backgroundBoundary: background,
            }
          : {},
      });
      service.seedSessionRecord({
        threadId: id,
        provider: 'claude',
        status: 'running',
      });
    }
    const parentActivity = store
      .ownedSessionActivities(['parent'])
      .get('parent');
    const childActivity = store.ownedSessionActivities(['child']).get('child');
    const readFacts = vi.mocked(cancellationFence.readCascadeSessionFacts);
    readFacts.mockClear();
    const activity = store.ownedSessionActivities([
      'parent',
      ...Array.from({ length: 499 }, (_, index) => `unrelated-${index}`),
      'child',
    ]);
    expect(activity.get('parent')).toEqual(parentActivity);
    expect(activity.get('child')).toEqual(childActivity);
    expect(readFacts.mock.calls.flatMap(([, ids]) => [...ids])).toEqual(
      expect.arrayContaining(['child', 'grandchild']),
    );
    expect(
      readFacts.mock.calls
        .flatMap(([, ids]) => [...ids])
        .filter((id) => id === 'grandchild'),
    ).toHaveLength(1);

    await service.dispatch({ type: 'stopSession', threadId: 'parent' });
    expect(order).toEqual(['grandchild', 'child', 'parent']);
    expect([...running]).toEqual(['claimed', 'background']);
    expect(store.pendingCascadeStops()).toEqual([]);
    await service.dispatch({ type: 'stopSession', threadId: 'parent' });
    expect(order).toEqual(['grandchild', 'child', 'parent']);
    const reopened = new EventStore(path);
    try {
      const nextParentTurn = reopened
        .sessionTurnBoundaryAuthority()
        .claim('parent', '2026-01-01T00:00:02.000Z');
      expect(nextParentTurn.kind).toBe('owner');
      if (nextParentTurn.kind !== 'owner')
        throw new Error('Root admission remained fenced');
      nextParentTurn.claim.notInvoked();
      expect(
        reopened
          .sessionTurnBoundaryAuthority()
          .claim('child', '2026-01-01T00:00:02.000Z').kind,
      ).not.toBe('owner');
    } finally {
      reopened.close();
    }
    store.deleteThread('parent');
    expect(store.ownedDescendantsBottomUp('parent')).toEqual([]);
  } finally {
    await service.shutdown();
    store.close();
  }
});

test.each(['missing', 'dead', 'unavailable', 'reused'] as const)(
  'cascade retains unknown custody for a %s owner without using the dormant stop path',
  async (condition) => {
    const path = join(makeTempDir('cascade-unknown-'), 'events.sqlite');
    const store = new EventStore(path, undefined, {
      exact: () => ({ pid: process.pid, start: 'current-boot' }),
      probe: () =>
        condition === 'dead'
          ? { state: 'dead' }
          : condition === 'unavailable'
            ? { state: 'unavailable' }
            : {
                state: 'exact',
                identity: { pid: process.pid, start: 'reused-boot' },
              },
    });
    const adapter = new GateTestAdapter();
    const stop = vi.spyOn(adapter, 'stopSession');
    const warn = vi.fn();
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(adapter),
      eventStore: store,
      eventBus: new EventBus(),
      logger: { debug() {}, warn },
    });
    store.bindSessionActivity((id) => service.hasLocalSessionBinding(id));
    const db = new DatabaseSync(path);
    try {
      service.initialize();
      await awaitSessionRecoveryCompleted(service);
      store.upsertSession({
        threadId: 'child',
        provider: 'claude',
        status: 'running',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
      if (condition !== 'missing') {
        const admission = store
          .sessionTurnBoundaryAuthority()
          .claim('child', '2026-01-01T00:00:00.000Z');
        expect(admission.kind).toBe('owner');
        db.prepare(
          "UPDATE orchestration_turn_boundaries SET owner_id = 'foreign', owner_birth = 'old-boot', owner_identity_kind = 'exact' WHERE thread_id = 'child'",
        ).run();
      }
      store.appendEvent({
        eventId: 'terminal',
        threadId: 'parent',
        sessionId: 'parent',
        provider: 'claude',
        method: 'session.exited',
        reason: 'stopped',
        createdAt: '2026-01-01T00:00:01.000Z',
      });
      store.recordCascadeStopIntent('parent', 'child', 'terminal');
      await service.sweepIdleSessions();
      expect(stop).not.toHaveBeenCalled();
      expect(store.readSessionByThread('child')?.status).toBe('running');
      expect(store.pendingCascadeStops()).toHaveLength(1);
      expect(() => store.deleteThread('parent')).toThrow(
        'pending ownership cleanup',
      );
      expect(store.eventById('parent', 'terminal')?.payload.method).toBe(
        'session.exited',
      );
      expect(
        db
          .prepare('SELECT custody FROM orchestration_cascade_stop_custody')
          .get(),
      ).toEqual({ custody: 'unknown' });
      expect(warn).toHaveBeenCalledWith(
        'Cascade stop custody is unknown; retaining pending intent',
        expect.objectContaining({ childId: 'child' }),
      );
    } finally {
      await service.shutdown();
      db.close();
      store.close();
    }
  },
);

test('cascade stops a child whose turn admission committed before the fence', async () => {
  const store = new EventStore(
    join(makeTempDir('cascade-admitted-'), 'events.sqlite'),
  );
  const adapter = new GateTestAdapter();
  let running = true;
  const stop = vi.spyOn(adapter, 'stopSession').mockImplementation(async () => {
    running = false;
  });
  vi.spyOn(adapter, 'hasSession').mockImplementation(async () => running);
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventStore: store,
    eventBus: new EventBus(),
    logger: { debug() {}, warn() {} },
  });
  store.bindSessionActivity((id) => service.hasLocalSessionBinding(id));
  try {
    service.initialize();
    await awaitSessionRecoveryCompleted(service);
    service.seedSessionRecord({
      threadId: 'child',
      provider: 'claude',
      status: 'running',
    });
    const admission = store
      .sessionTurnBoundaryAuthority()
      .claim('child', '2026-01-01T00:00:00.000Z');
    expect(admission.kind).toBe('owner');
    if (admission.kind !== 'owner') throw new Error('Child admission failed');
    expect(
      admission.claim.beginInvocation('2026-01-01T00:00:00.000Z').kind,
    ).toBe('applied');
    expect(
      admission.claim.accepted('child-turn', '2026-01-01T00:00:00.000Z').kind,
    ).toBe('applied');
    store.appendEvent({
      eventId: 'terminal',
      threadId: 'parent',
      sessionId: 'parent',
      provider: 'claude',
      method: 'session.exited',
      reason: 'stopped',
      createdAt: '2026-01-01T00:00:01.000Z',
    });
    store.recordCascadeStopIntent('parent', 'child', 'terminal');
    await service.sweepIdleSessions();
    expect(stop).toHaveBeenCalledWith('child');
    expect(running).toBe(false);
  } finally {
    await service.shutdown();
    store.close();
  }
});

test.each(['create', 'mark sent'] as const)(
  'committed Session deletion cleans up even when a writer holds the comment lock (%s)',
  async (writer) => {
    const home = makeTempDir('delete-session-patch-comments-');
    const database = join(home, 'events.sqlite');
    const store = new EventStore(database);
    const otherConnection = new EventStore(database);
    const comments = new TurnPatchComments(home);
    const cleanup = vi.fn(
      (scope: Parameters<TurnPatchComments['deleteSession']>[0]) =>
        comments.deleteSession(scope),
    );
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
      eventBus: new EventBus(),
      eventStore: store,
      deleteSessionPatchComments: cleanup,
      logger: { debug() {}, warn: vi.fn() },
    });
    const deleted = {
      tenantId: tenantId('first'),
      threadId: 'session',
      turnId: 'turn',
    };
    const otherTenant = { ...deleted, tenantId: tenantId('second') };
    const otherSession = { ...deleted, threadId: 'other-session' };
    const observation = {
      patch:
        'diff --git a/readme.md b/readme.md\n--- a/readme.md\n+++ b/readme.md\n@@ -1 +1 @@\n-old\n+new\n',
      revision: 'a'.repeat(64),
    };
    const addComment = (scope: typeof deleted, isAuthorized = () => true) =>
      comments.create(
        scope,
        observation,
        {
          revision: observation.revision,
          filePath: 'readme.md',
          side: 'additions',
          lineNumber: 1,
          body: 'Check the wording.',
        },
        'owner',
        isAuthorized,
      );
    const list = (scope: typeof deleted) =>
      comments.list(scope, observation.revision);
    try {
      for (const scope of [deleted, otherSession]) {
        store.upsertSession({
          threadId: scope.threadId,
          provider: 'claude',
          status:
            scope === deleted && writer === 'mark sent' ? 'ready' : 'closed',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          tenantExecutionContext: {
            tenantId: scope.tenantId,
            source: 'session',
          },
        });
      }
      if (writer === 'mark sent') {
        service.initialize();
        await awaitSessionRecoveryCompleted(service);
        const persisted = otherConnection.readSessionByThread(deleted.threadId);
        if (!persisted) throw new Error('Expected persisted Session');
        // A later storage projection can omit the context while the runtime
        // retains the Session's recovered tenant binding.
        const { tenantExecutionContext: _tenant, ...withoutTenant } = persisted;
        otherConnection.upsertSession({ ...withoutTenant, status: 'closed' });
        expect(
          store.readSessionByThread(deleted.threadId)?.tenantExecutionContext,
        ).toBeUndefined();
      }
      // Two writes create the previous-value recovery file as well as the primary.
      const first = await addComment(deleted);
      const second = await addComment(deleted);
      if (!first || !second) throw new Error('Expected stored patch comments');
      const sameId = await addComment(otherTenant);
      const neighbor = await addComment(otherSession);
      store.appendEvent({
        eventId: 'terminal',
        threadId: deleted.threadId,
        sessionId: deleted.threadId,
        provider: 'claude',
        method: 'session.exited',
        reason: 'stopped',
        createdAt: '2026-01-01T00:00:01.000Z',
      });
      store.recordCascadeStopIntent(deleted.threadId, 'child', 'terminal');
      expect(() => store.deleteThread(deleted.threadId)).toThrow(
        'pending ownership cleanup',
      );
      expect(cleanup).not.toHaveBeenCalled();
      expect(list(deleted)).toEqual([first, second]);
      expect(store.completeCascadeStop('child', 'terminal')).toBe(true);

      const write = JsonFileStore.prototype.write;
      const concurrentDelete = vi
        .spyOn(JsonFileStore.prototype, 'write')
        .mockImplementationOnce(function (this: JsonFileStore<unknown>, value) {
          // Model a separate process committing the delete after the writer
          // has authorized and read its snapshot, just before it writes.
          store.deleteThread(deleted.threadId);
          expect(
            otherConnection.readSessionByThread(deleted.threadId),
          ).toBeUndefined();
          write.call(this, value);
        });
      const isAuthorized = () => service.hasPersistedSession(deleted.threadId);
      try {
        if (writer === 'create') {
          expect(await addComment(deleted, isAuthorized)).toMatchObject({
            body: 'Check the wording.',
          });
        } else {
          await comments.markSent(
            deleted,
            'owner',
            turnPatchCommentContext(first),
            'outgoing',
            isAuthorized,
          );
        }
        expect(concurrentDelete).toHaveBeenCalledOnce();
      } finally {
        concurrentDelete.mockRestore();
      }
      expect(cleanup).toHaveBeenCalledExactlyOnceWith({
        tenantId: deleted.tenantId,
        threadId: deleted.threadId,
      });
      await cleanup.mock.results[0]?.value;
      expect(list(deleted)).toEqual([]);
      expect(await addComment(deleted, isAuthorized)).toBeNull();
      expect(list(otherTenant)).toEqual([sameId]);
      expect(list(otherSession)).toEqual([neighbor]);
    } finally {
      await service.shutdown();
      store.close();
      otherConnection.close();
    }
  },
);
