import { join } from 'node:path';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { BuiltinScheduler } from '../builtin-scheduler.js';
import { MonitorTaskTurnSupervisor } from '../monitor-task-supervisor.js';
import {
  type AttachedMonitorTrigger,
  createSchedulerLedger,
} from '../scheduler-ledger.js';

const sessions = new Map<string, CanonicalRuntimeEvent[]>();
const cleanups: Array<() => void> = [];
// Created before the afterEach below so its removal runs after those cleanups.
const makeTempDir = trackTempDirs();

afterEach(() => {
  sessions.clear();
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.useRealTimers();
});

function event(
  sessionId: string,
  method: CanonicalRuntimeEvent['method'],
  turnId: string,
  extra: Record<string, unknown> = {},
): CanonicalRuntimeEvent {
  return {
    eventId: `${method}:${turnId}:${sessions.get(sessionId)?.length ?? 0}`,
    provider: 'bedrock',
    threadId: sessionId,
    createdAt: new Date().toISOString(),
    method,
    turnId,
    ...extra,
  } as CanonicalRuntimeEvent;
}

function fixture(
  listEvents = (sessionId: string): CanonicalRuntimeEvent[] =>
    sessions.get(sessionId) ?? [],
) {
  const bus = new EventBus();
  let admission: ((input: { threadId: string }) => any) | undefined;
  const interrupt = vi.fn(async () => undefined);
  const supervisor = new MonitorTaskTurnSupervisor({
    eventBus: bus,
    registerTurnAdmission: (candidate) => {
      admission = candidate;
      return () => {
        admission = undefined;
      };
    },
    interruptTurn: interrupt,
    listEvents,
  });
  cleanups.push(() => supervisor.close());
  const publish = (value: CanonicalRuntimeEvent) => {
    const values = sessions.get(value.threadId) ?? [];
    values.push(value);
    sessions.set(value.threadId, values);
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, { event: value });
  };
  const seed = (value: CanonicalRuntimeEvent) => {
    const values = sessions.get(value.threadId) ?? [];
    values.push(value);
    sessions.set(value.threadId, values);
  };
  return {
    supervisor,
    publish,
    seed,
    interrupt,
    admission: () => admission!,
    admissionRaw: () => admission,
  };
}

function arm(
  f: ReturnType<typeof fixture>,
  overrides: Partial<{
    sessionId: string;
    maxTurns: number;
    maxTokens: number;
    signal: AbortSignal;
    deadlineAt: number;
    onInitialTurnStarted: (task: {
      taskId: string;
      sessionId: string;
      turnId: string;
    }) => void;
  }> = {},
) {
  const initial = overrides.onInitialTurnStarted ?? vi.fn();
  f.supervisor.arm({
    triggerId: 'trigger-1',
    taskId: 'task-1',
    sessionId: overrides.sessionId ?? 'session-1',
    deadlineAt: overrides.deadlineAt ?? Date.now() + 60_000,
    limits: {
      maxTurns: overrides.maxTurns ?? 2,
      maxTokens: overrides.maxTokens ?? 100,
    },
    signal: overrides.signal ?? new AbortController().signal,
    onInitialTurnStarted: initial,
  });
  return initial;
}

describe('MonitorTaskTurnSupervisor', () => {
  test('persists the authoritative initial turn, not a scheduler dispatch id, and returns its exact receipt', () => {
    const f = fixture();
    const initial = arm(f);
    f.publish(event('session-1', 'turn.started', 'provider-turn-1'));
    f.publish(
      event('session-1', 'token-usage.updated', 'provider-turn-1', {
        totalTokens: 7,
      }),
    );
    f.publish(event('session-1', 'turn.completed', 'provider-turn-1'));
    expect(initial).toHaveBeenCalledWith({
      taskId: 'task-1',
      sessionId: 'session-1',
      turnId: 'provider-turn-1',
    });
    expect(
      f.supervisor.receipt({
        triggerId: 'trigger-1',
        monitorId: 'monitor',
        task: {
          taskId: 'task-1',
          sessionId: 'session-1',
          turnId: 'provider-turn-1',
        },
        startedAt: new Date().toISOString(),
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        limits: { maxTurns: 2, maxTokens: 100 },
      }),
    ).toMatchObject({ turns: 1, tokens: 7 });
  });

  test('#2324: a turn the engine opened on its own is never taken as the monitor’s initial turn, but one after it counts toward the budget', () => {
    const f = fixture();
    const initial = arm(f);
    const provider = { metadata: { trigger: 'provider' } };
    f.publish(event('session-1', 'turn.started', 'provider:early', provider));
    expect(initial).not.toHaveBeenCalled();
    f.publish(event('session-1', 'turn.completed', 'provider:early', provider));
    f.publish(event('session-1', 'turn.started', 'monitor-turn'));
    expect(initial).toHaveBeenCalledWith({
      taskId: 'task-1',
      sessionId: 'session-1',
      turnId: 'monitor-turn',
    });
    f.publish(
      event('session-1', 'token-usage.updated', 'monitor-turn', {
        totalTokens: 7,
      }),
    );
    f.publish(event('session-1', 'turn.completed', 'monitor-turn'));
    // The engine replies on its own after the monitor's turn: that reply's
    // tokens are the task's too.
    f.publish(event('session-1', 'turn.started', 'provider:late', provider));
    f.publish(
      event('session-1', 'token-usage.updated', 'provider:late', {
        totalTokens: 5,
      }),
    );
    f.publish(event('session-1', 'turn.completed', 'provider:late', provider));
    expect(
      f.supervisor.receipt({
        triggerId: 'trigger-1',
        monitorId: 'monitor',
        task: {
          taskId: 'task-1',
          sessionId: 'session-1',
          turnId: 'monitor-turn',
        },
        startedAt: new Date().toISOString(),
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        limits: { maxTurns: 2, maxTokens: 100 },
      }),
    ).toMatchObject({ turns: 2, tokens: 12 });
  });

  test('allows the initial turn but refuses the second after maxCompletedTurns', () => {
    const f = fixture();
    arm(f, { maxTurns: 1 });
    expect(f.admission()({ threadId: 'session-1' })).toEqual({ allowed: true });
    f.publish(event('session-1', 'turn.started', 'turn-1'));
    f.publish(
      event('session-1', 'token-usage.updated', 'turn-1', { totalTokens: 1 }),
    );
    f.publish(event('session-1', 'turn.completed', 'turn-1'));
    expect(f.admission()({ threadId: 'session-1' })).toMatchObject({
      allowed: false,
    });
    expect(f.interrupt).toHaveBeenCalledWith('session-1', 'limit');
  });

  test('the turn cap does not depend on token telemetry: turns that reported no usage still count', () => {
    const f = fixture();
    arm(f, { maxTurns: 2 });
    for (const turnId of ['turn-1', 'turn-2']) {
      expect(f.supervisor.limitReached('session-1')).toBe(false);
      expect(f.admission()({ threadId: 'session-1' })).toEqual({
        allowed: true,
      });
      f.publish(event('session-1', 'turn.started', turnId));
      // No `token-usage.updated` for either turn.
      f.publish(event('session-1', 'turn.completed', turnId));
    }
    expect(f.supervisor.limitReached('session-1')).toBe(true);
    expect(f.admission()({ threadId: 'session-1' })).toEqual({
      allowed: false,
      reason: 'External monitor execution limit reached',
    });
    expect(f.interrupt).toHaveBeenCalledWith('session-1', 'limit');
  });

  test('without token telemetry only the token limit goes unjudged: one turn under a cap of two is still admitted', () => {
    const f = fixture();
    arm(f, { maxTurns: 2, maxTokens: 1 });
    f.publish(event('session-1', 'turn.started', 'turn-1'));
    f.publish(event('session-1', 'turn.completed', 'turn-1'));
    expect(f.supervisor.limitReached('session-1')).toBe(false);
    expect(f.admission()({ threadId: 'session-1' })).toEqual({ allowed: true });
    expect(f.interrupt).not.toHaveBeenCalled();
  });

  test('refuses a successor when the observed Task token total reached its fence', () => {
    const f = fixture();
    arm(f, { maxTokens: 3 });
    f.publish(event('session-1', 'turn.started', 'turn-1'));
    f.publish(
      event('session-1', 'token-usage.updated', 'turn-1', { totalTokens: 3 }),
    );
    expect(f.admission()({ threadId: 'session-1' })).toMatchObject({
      allowed: false,
    });
  });

  test('interrupts the current long-running turn as soon as usage reaches its token fence', () => {
    const f = fixture();
    arm(f, { maxTokens: 3 });
    f.publish(event('session-1', 'turn.started', 'turn-1'));
    f.publish(
      event('session-1', 'token-usage.updated', 'turn-1', { totalTokens: 3 }),
    );
    expect(f.interrupt).toHaveBeenCalledWith('session-1', 'limit');
  });

  test('uses the canonical terminal timestamp, not reconciliation time, for runtime accounting', () => {
    const f = fixture();
    arm(f);
    f.publish(
      event('session-1', 'turn.started', 'turn-1', {
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    );
    f.publish(
      event('session-1', 'token-usage.updated', 'turn-1', { totalTokens: 3 }),
    );
    f.publish(
      event('session-1', 'turn.completed', 'turn-1', {
        createdAt: '2026-01-01T00:00:02.500Z',
      }),
    );
    expect(
      f.supervisor.receipt({
        triggerId: 'trigger-1',
        monitorId: 'monitor',
        task: { taskId: 'task-1', sessionId: 'session-1', turnId: 'turn-1' },
        startedAt: '2026-01-01T00:00:00.000Z',
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        limits: { maxTurns: 2, maxTokens: 100 },
      }),
    ).toMatchObject({ runtimeMs: 2500 });
  });

  test('interrupts a running turn when the wall deadline expires', () => {
    vi.useFakeTimers();
    const f = fixture();
    arm(f, { deadlineAt: Date.now() + 1 });
    f.publish(event('session-1', 'turn.started', 'turn-1'));
    vi.advanceTimersByTime(1);
    expect(f.interrupt).toHaveBeenCalledWith('session-1', 'limit');
  });

  test('uses the scheduler stop signal for a live monitor session', () => {
    const f = fixture();
    const controller = new AbortController();
    arm(f, { signal: controller.signal });
    controller.abort(new Error('Scheduler is stopping'));
    expect(f.interrupt).toHaveBeenCalledWith('session-1', 'limit');
  });

  test('re-adopts a persisted observer and fences a successor after restart', () => {
    const f = fixture();
    const controller = new AbortController();
    f.supervisor.adopt(
      {
        triggerId: 'trigger-1',
        monitorId: 'monitor',
        task: { taskId: 'task-1', sessionId: 'session-1', turnId: 'turn-1' },
        startedAt: new Date().toISOString(),
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        limits: { maxTurns: 1, maxTokens: 10 },
      },
      controller.signal,
      () => undefined,
    );
    f.publish(event('session-1', 'turn.started', 'turn-1'));
    f.publish(
      event('session-1', 'token-usage.updated', 'turn-1', { totalTokens: 1 }),
    );
    f.publish(event('session-1', 'turn.completed', 'turn-1'));
    expect(f.admission()({ threadId: 'session-1' })).toMatchObject({
      allowed: false,
    });
  });

  test('hydrates a complete persisted Task window without any live EventBus replay', () => {
    const f = fixture();
    f.seed(
      event('session-1', 'turn.started', 'turn-1', {
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    );
    f.seed(
      event('session-1', 'token-usage.updated', 'turn-1', {
        totalTokens: 8,
        createdAt: '2026-01-01T00:00:01.000Z',
      }),
    );
    f.seed(
      event('session-1', 'turn.completed', 'turn-1', {
        createdAt: '2026-01-01T00:00:03.000Z',
      }),
    );
    const persisted = vi.fn();
    f.supervisor.adopt(
      {
        triggerId: 'trigger-1',
        monitorId: 'monitor',
        task: { taskId: 'task-1', sessionId: 'session-1', turnId: 'turn-1' },
        startedAt: '2026-01-01T00:00:00.000Z',
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        limits: { maxTurns: 2, maxTokens: 10 },
      },
      new AbortController().signal,
      persisted,
    );
    expect(persisted).not.toHaveBeenCalled();
    expect(
      f.supervisor.receipt({
        triggerId: 'trigger-1',
        monitorId: 'monitor',
        task: { taskId: 'task-1', sessionId: 'session-1', turnId: 'turn-1' },
        startedAt: '2026-01-01T00:00:00.000Z',
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        limits: { maxTurns: 2, maxTokens: 10 },
      }),
    ).toEqual({ turns: 1, tokens: 8, runtimeMs: 3000 });
  });

  test('persists the recovered first turn when boot adoption finds it in the event ledger', () => {
    const f = fixture();
    f.publish(event('session-1', 'turn.started', 'recovered-turn'));
    const persisted = vi.fn();
    f.supervisor.adopt(
      {
        triggerId: 'trigger-1',
        monitorId: 'monitor',
        task: { taskId: 'task-1', sessionId: 'session-1' },
        startedAt: new Date().toISOString(),
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        limits: { maxTurns: 1, maxTokens: 10 },
      },
      new AbortController().signal,
      persisted,
    );
    expect(persisted).toHaveBeenCalledWith({
      taskId: 'task-1',
      sessionId: 'session-1',
      turnId: 'recovered-turn',
    });
    expect(persisted).toHaveBeenCalledTimes(1);
  });

  test('release and close remove the monitor observer and clear its deadline timer', () => {
    vi.useFakeTimers();
    const f = fixture();
    arm(f, { deadlineAt: Date.now() + 10 });
    f.supervisor.release('trigger-1');
    vi.advanceTimersByTime(10);
    expect(f.interrupt).not.toHaveBeenCalled();
    expect(f.admission()({ threadId: 'session-1' })).toEqual({ allowed: true });
    arm(f, { deadlineAt: Date.now() + 10 });
    f.supervisor.close();
    vi.advanceTimersByTime(10);
    expect(f.interrupt).not.toHaveBeenCalled();
    expect(f.admissionRaw()).toBeUndefined();
  });

  test('explicit monitor resolution releases the matching observer', async () => {
    const root = makeTempDir('station-monitor-resolve-');
    // The scheduler's stop() below closes the ledger.
    const ledger = createSchedulerLedger({ directory: root });
    expect(
      ledger.create({
        name: 'watch',
        schedule: { kind: 'every', everyMs: 60_000 },
        prompt: 'observe',
        enabled: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        monitor: {
          kind: 'github-pull-request',
          objective: 'review-ready',
          target: 'https://github.com/kontourai/station/pull/4210',
          projectId: 'personal',
          agentId: 'station',
        },
      }),
    ).toEqual({ kind: 'created' });
    const views = ledger.listViews();
    if (views.kind !== 'available') throw new Error('expected scheduler view');
    const monitorId = views.value[0]!.unattendedPrincipal!.jobId;
    const reserved = ledger.reserveMonitorTrigger({
      monitorId,
      ownerId: 'personal',
      fingerprint: 'revision-1',
      budget: { maxTurns: 1, maxTokens: 100 },
    });
    if (reserved.kind !== 'dispatch') throw new Error('expected dispatch');
    const task = { taskId: 'task-1', sessionId: 'session-1', turnId: 'turn-1' };
    ledger.attachMonitorTask({ triggerId: reserved.triggerId, task });
    const attached = ledger.monitorTrigger(reserved.triggerId);
    if (attached.kind !== 'available' || !attached.value)
      throw new Error('expected an attached trigger');

    // The observer the runtime arms for this trigger reaches its turn fence.
    const f = fixture();
    f.supervisor.adopt(attached.value, new AbortController().signal, () => {});
    f.publish(event('session-1', 'turn.started', 'turn-1'));
    f.publish(
      event('session-1', 'token-usage.updated', 'turn-1', { totalTokens: 2 }),
    );
    f.publish(event('session-1', 'turn.completed', 'turn-1'));
    expect(f.admission()({ threadId: 'session-1' })).toMatchObject({
      allowed: false,
    });
    ledger.settleMonitorTrigger({
      triggerId: reserved.triggerId,
      terminal: 'indeterminate',
    });

    // Wired as runtime-route-support wires the two.
    const scheduler = new BuiltinScheduler({
      ledger,
      turnAdapter: { invoke: vi.fn() },
      readMonitorTerminals: async (triggers) =>
        triggers.map((trigger) => ({
          triggerId: trigger.triggerId,
          terminal: 'completed' as const,
          usage: f.supervisor.receipt(trigger),
        })),
      onMonitorTerminal: (triggerId) => f.supervisor.release(triggerId),
    });

    await scheduler.resolveIndeterminateMonitor('watch', {
      triggerId: reserved.triggerId,
      action: 'resolve',
    });

    expect(f.admission()({ threadId: 'session-1' })).toEqual({ allowed: true });
    await scheduler.stop();
  });

  test.each(['released', 'restarted'])(
    'a %s monitor resolves once, from the stored events of its own Task',
    async (observer) => {
      const root = makeTempDir('station-monitor-recover-');
      const store = new EventStore(join(root, 'events.sqlite'));
      let ledger = createSchedulerLedger({ directory: root });
      ledger.create({
        name: 'watch',
        schedule: { kind: 'every', everyMs: 60_000 },
        prompt: 'observe',
        // Paused, so starting the scheduler never probes the pull request.
        enabled: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        monitor: {
          kind: 'github-pull-request',
          objective: 'review-ready',
          target: 'https://github.com/kontourai/station/pull/4210',
          projectId: 'personal',
          agentId: 'station',
        },
      });
      const views = ledger.listViews();
      if (views.kind !== 'available') throw new Error('expected a view');
      const monitorId = views.value[0]!.unattendedPrincipal!.jobId;
      const reserved = ledger.reserveMonitorTrigger({
        monitorId,
        ownerId: 'personal',
        fingerprint: 'revision-1',
      });
      if (reserved.kind !== 'dispatch') throw new Error('expected dispatch');
      const { triggerId } = reserved;
      ledger.attachMonitorTask({
        triggerId,
        task: { taskId: 'task-1', sessionId: 'session-1', turnId: 'turn-1' },
      });

      const startedAt = Date.now() - 10_000;
      let ordinal = 0;
      const append = (
        method: CanonicalRuntimeEvent['method'],
        turnId: string,
        afterMs: number,
        extra: Record<string, unknown> = {},
      ) =>
        store.appendEvent(
          event('session-1', method, turnId, {
            eventId: `event-${++ordinal}`,
            createdAt: new Date(startedAt + afterMs).toISOString(),
            ...extra,
          }),
        );
      const boot = () => {
        const f = fixture((sessionId) =>
          store.listEvents(sessionId).map((stored) => stored.payload),
        );
        // Wired as runtime-route-support wires them, for a Task that is done.
        const scheduler = new BuiltinScheduler({
          ledger,
          turnAdapter: { invoke: vi.fn() },
          readMonitorTerminals: async (triggers) =>
            triggers.map((trigger) => ({
              triggerId: trigger.triggerId,
              terminal: 'completed' as const,
              usage: f.supervisor.receipt(trigger),
            })),
          adoptMonitorTasks: ({ triggers, signal }) => {
            for (const trigger of triggers)
              f.supervisor.adopt(trigger, signal, () => undefined);
          },
          onMonitorTerminal: (id) => f.supervisor.release(id),
          disposeMonitorTasks: () => f.supervisor.close(),
        });
        return { f, scheduler };
      };
      const accounting = () => {
        const read = ledger.readMonitorAccounting({
          monitorId,
          ownerId: 'personal',
        });
        if (read.kind !== 'available') throw new Error(read.kind);
        return read.value;
      };

      append('turn.started', 'turn-1', 0);
      const first = boot();
      first.scheduler.start();
      await vi.waitFor(() => expect(accounting().usageKnown).toBe(false));
      if (observer === 'restarted') {
        await first.scheduler.stop();
        ledger = createSchedulerLedger({ directory: root });
      }
      const { f, scheduler } = observer === 'released' ? first : boot();
      const resolve = () =>
        scheduler.resolveIndeterminateMonitor('watch', {
          triggerId,
          action: 'resolve',
        });
      try {
        await expect(resolve()).rejects.toThrow(
          'Monitor Task has no authoritative terminal usage yet',
        );
        append('turn.completed', 'turn-1', 2_500);
        await expect(resolve()).rejects.toThrow('no authoritative');
        expect(accounting().usageKnown).toBe(false);

        append('token-usage.updated', 'turn-1', 2_600, { totalTokens: 7 });
        // A person continues the Session after the monitor's Task settled.
        append('turn.started', 'turn-2', 3_600_000);
        append('token-usage.updated', 'turn-2', 3_601_000, {
          totalTokens: 500,
        });
        const stored = store.listEvents('session-1');
        await resolve();
        const settled = accounting();
        expect(settled).toMatchObject({
          completedTurns: 1,
          consumedTokens: 7,
          consumedRuntimeMs: 2_500,
          usageKnown: true,
        });

        append('token-usage.updated', 'turn-1', 2_700, { totalTokens: 9 });
        await expect(resolve()).rejects.toThrow('already settled');
        expect(accounting()).toEqual(settled);

        expect(store.listEvents('session-1')).toHaveLength(stored.length + 1);
        expect(f.interrupt).not.toHaveBeenCalled();
        expect(f.admission()({ threadId: 'session-1' })).toEqual({
          allowed: true,
        });
      } finally {
        // The scheduler closes its ledger.
        await scheduler.stop();
        store.close();
      }
    },
  );

  test('a receipt read without an observer needs the retained turn and complete evidence', () => {
    const f = fixture();
    const read = (
      task: AttachedMonitorTrigger['task'] = {
        taskId: 'task-1',
        sessionId: 'session-1',
        turnId: 'turn-1',
      },
      settledAt = '2026-01-01T00:00:30.000Z',
    ) =>
      f.supervisor.receipt({
        triggerId: 'trigger-1',
        monitorId: 'monitor',
        task,
        startedAt: '2026-01-01T00:00:00.000Z',
        deadlineAt: '2026-01-01T00:01:00.000Z',
        settledAt,
        limits: { maxTurns: 1, maxTokens: 1 },
      });
    const seed = (
      method: CanonicalRuntimeEvent['method'],
      turnId: string,
      second: number,
      extra: Record<string, unknown> = {},
    ) =>
      f.seed(
        event('session-1', method, turnId, {
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString(),
          ...extra,
        }),
      );
    seed('turn.started', 'turn-1', 0);
    seed('token-usage.updated', 'turn-1', 1, { totalTokens: 7 });
    expect(read()).toBeUndefined();
    seed('turn.completed', 'turn-1', 2);
    const complete = { turns: 1, tokens: 7, runtimeMs: 2_000 };
    expect(read()).toEqual(complete);

    for (const task of [
      { taskId: 'task-1' },
      { taskId: 'task-1', sessionId: 'session-1' },
      { taskId: 'task-1', sessionId: 'session-1', turnId: 'other-turn' },
      { taskId: 'task-1', sessionId: 'other-session', turnId: 'turn-1' },
    ])
      expect(read(task)).toBeUndefined();

    // A second turn of the same Task must also end and report its usage.
    seed('turn.started', 'turn-2', 3);
    expect(read()).toBeUndefined();
    seed('turn.completed', 'turn-2', 4);
    expect(read()).toBeUndefined();
    seed('token-usage.updated', 'turn-2', 5, { totalTokens: 5 });
    const settled = { turns: 2, tokens: 12, runtimeMs: 4_000 };
    expect(read()).toEqual(settled);

    // Another trigger then runs, observed, in the same Session.
    seed('turn.started', 'turn-3', 40);
    seed('token-usage.updated', 'turn-3', 41, { totalTokens: 100 });
    seed('turn.completed', 'turn-3', 42);
    const later: AttachedMonitorTrigger = {
      triggerId: 'trigger-2',
      monitorId: 'monitor',
      task: { taskId: 'task-2', sessionId: 'session-1', turnId: 'turn-3' },
      startedAt: '2026-01-01T00:00:40.000Z',
      deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      limits: { maxTurns: 10, maxTokens: 1_000 },
    };
    f.supervisor.adopt(later, new AbortController().signal, () => undefined);
    expect(f.supervisor.receipt(later)).toEqual({
      turns: 1,
      tokens: 100,
      runtimeMs: 2_000,
    });
    expect(read()).toEqual(settled);
    // Without a readable settlement time, turn-3 cannot be told apart.
    expect(read(undefined, 'not a time')).toBeUndefined();
    expect(f.interrupt).not.toHaveBeenCalled();
  });
});
