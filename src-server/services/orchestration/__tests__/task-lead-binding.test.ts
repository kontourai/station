import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import { SessionExecutionCoordinator } from '../session-execution-coordinator.js';
import {
  bindConversationAsTaskLead,
  type TaskLeadBindInput,
  type TaskLeadBindingPorts,
  type TaskLeadBindResult,
  type TaskLeadPermission,
  type TaskLeadWish,
  TaskLeadWishes,
} from '../task-lead-binding.js';

const makeTempDir = trackTempDirs();
afterEach(() => {
  vi.useRealTimers();
});
const CHAT = 'conversation:chat';
const TASK: TaskLeadBindInput = {
  conversationId: CHAT,
  projectId: 'harbor',
  taskId: 'release-notes',
};
const refused = (reason: string) => ({ kind: 'refused', reason });
const GRANTED: TaskLeadPermission = { kind: 'granted', current: () => true };

/** A chat with one finished answer, at rest. */
function chat(overrides: Partial<TaskLeadBindingPorts> = {}) {
  const bindings = new Map<string, { projectId: string; taskId: string }>();
  const ports: TaskLeadBindingPorts = {
    hosted: () => false,
    currentSessionId: () => CHAT,
    sessionIds: () => [CHAT],
    stationOwned: () => true,
    personsOwn: () => true,
    binding: (id) => bindings.get(id),
    sharedRoom: () => false,
    taskMoving: () => false,
    starting: () => false,
    startHeld: () => false,
    turnUnconfirmed: () => false,
    whenIdle: async (_id, operation) => ({
      value: await operation({ boundaryId: 'lock' }),
    }),
    permission: async () => GRANTED,
    bind: async ({ sessionId, projectId, taskId, mayWrite }) => {
      if (!mayWrite()) return { kind: 'unavailable' };
      bindings.set(sessionId, { projectId, taskId });
      return { kind: 'bound' };
    },
    ...overrides,
  };
  return {
    bindings,
    bind: (input = TASK) => bindConversationAsTaskLead(ports, input),
  };
}

const now = () => new Date().toISOString();
function station() {
  const store = new EventStore(join(makeTempDir('task-lead-'), 'o.sqlite'));
  const authority = store.sessionTurnBoundaryAuthority();
  const coordinator = new SessionExecutionCoordinator(authority);
  const underLock = (sessionId: string, own = true) =>
    coordinator.runLifecycleTransition(sessionId, ({ boundaryId }) =>
      store.bindProjectTaskRoomExecution({
        projectId: TASK.projectId,
        taskId: TASK.taskId,
        sessionId,
        ...(own ? { heldLifecycleBoundaryId: boundaryId } : {}),
      }),
    );
  const underLockWith = <T>(
    operation: (held: { readonly boundaryId: string }) => Promise<T>,
  ) => coordinator.runLifecycleTransition(CHAT, operation);
  return { store, authority, underLock, underLockWith };
}

describe('a chat becomes the lead of a Task', () => {
  test('binds its current Session, and answers the same when asked again', async () => {
    const world = chat();
    expect(await world.bind()).toEqual({ kind: 'bound', sessionId: CHAT });
    expect(await world.bind()).toEqual({ kind: 'bound', sessionId: CHAT });
    expect([...world.bindings.keys()]).toEqual([CHAT]);
  });

  test.each<[string, Partial<TaskLeadBindingPorts>, string]>([
    ['a hosted Station', { hosted: () => true }, 'hosted'],
    ['no chat', { stationOwned: () => undefined }, 'chat-unavailable'],
    ['an attached chat', { stationOwned: () => false }, 'chat-unavailable'],
    ['a subagent', { personsOwn: () => false }, 'not-a-persons-chat'],
    ['a shared room', { sharedRoom: () => true }, 'has-led-a-task'],
    ['a moving Task', { taskMoving: () => true }, 'task-moving'],
    ['a held start', { startHeld: () => true }, 'start-held'],
    [
      'an unconfirmed turn',
      { turnUnconfirmed: () => true },
      'turn-unconfirmed',
    ],
    [
      'a next Session nobody has started',
      {
        currentSessionId: () => 'next',
        sessionIds: () => [CHAT, 'next'],
        stationOwned: (id) => (id === CHAT ? true : undefined),
      },
      'next-session-pending',
    ],
  ])('%s is refused and binds nothing', async (_case, overrides, reason) => {
    const world = chat(overrides);
    expect(await world.bind()).toEqual(refused(reason));
    expect(world.bindings.size).toBe(0);
  });

  test('a chat that led another Task, in any of its Sessions, cannot lead', async () => {
    const world = chat({
      currentSessionId: () => 'second',
      sessionIds: () => [CHAT, 'second'],
    });
    world.bindings.set(CHAT, { projectId: 'harbor', taskId: 'older' });
    expect(await world.bind()).toEqual(refused('has-led-a-task'));
    expect([...world.bindings.keys()]).toEqual([CHAT]);
  });

  test('waits for a running reply and for a start under way', async () => {
    expect(await chat({ whenIdle: async () => undefined }).bind()).toEqual({
      kind: 'waiting',
    });
    expect(
      await chat({
        currentSessionId: () => 'next',
        stationOwned: () => undefined,
        starting: () => true,
      }).bind(),
    ).toEqual({ kind: 'waiting' });
  });

  test('a turn that ends unconfirmed while it waits is refused, not waited for', async () => {
    let unconfirmed = false;
    const world = chat({
      turnUnconfirmed: () => unconfirmed,
      whenIdle: async () => {
        unconfirmed = true;
        return undefined;
      },
    });
    expect(await world.bind()).toEqual(refused('turn-unconfirmed'));
  });

  test('everything is checked again under the lock', async () => {
    let led = false;
    const world = chat({
      whenIdle: async (_id, operation) => {
        led = true;
        return { value: await operation({ boundaryId: 'lock' }) };
      },
      personsOwn: () => !led,
    });
    expect(await world.bind()).toEqual(refused('not-a-persons-chat'));
    expect(world.bindings.size).toBe(0);
  });

  describe('whether the person may still do it', () => {
    test('is asked with the lock held, and a no binds nothing', async () => {
      const order: string[] = [];
      const world = chat({
        whenIdle: async (_id, operation) => {
          order.push('lock');
          const value = await operation({ boundaryId: 'lock' });
          order.push('released');
          return { value };
        },
        permission: async () => {
          order.push('asked');
          return { kind: 'denied' };
        },
      });
      expect(await world.bind()).toEqual(refused('not-allowed'));
      expect(order).toEqual(['lock', 'asked', 'released']);
      expect(world.bindings.size).toBe(0);
    });

    test('a wish that is no longer pending binds nothing', async () => {
      const world = chat({ permission: async () => ({ kind: 'gone' }) });
      expect(await world.bind()).toEqual({ kind: 'gone' });
      expect(world.bindings.size).toBe(0);
    });

    test('a no that arrives as the binding is written still counts', async () => {
      let allowed = true;
      let asked = 0;
      const world = chat({
        permission: async () => {
          asked += 1;
          if (!allowed) return { kind: 'denied' };
          return {
            kind: 'granted',
            // Taken away after the answer, before the write.
            current: () => {
              allowed = false;
              return allowed;
            },
          };
        },
      });
      expect(await world.bind()).toEqual(refused('not-allowed'));
      expect(asked).toBe(2);
      expect(world.bindings.size).toBe(0);
    });

    test('a read that fails inside the write says nothing about the wish either', async () => {
      const { store, underLockWith } = station();
      try {
        const answers = chat({
          whenIdle: async (_id, operation) => ({
            value: await underLockWith(operation),
          }),
          binding: (id) => store.readProjectTaskRoomExecutionBinding(id),
          bind: (input) => store.bindProjectTaskRoomExecution(input),
          permission: async () => ({
            kind: 'granted',
            current: () => {
              throw new Error('unreadable');
            },
          }),
        });
        await expect(answers.bind()).rejects.toThrow('unreadable');
        expect(store['db'].isTransaction).toBe(false);
        expect(store.readProjectTaskRoomExecutionBinding(CHAT)).toBeUndefined();
        // Lock and transaction are free again: the next yes binds.
        const next = chat({
          whenIdle: async (_id, operation) => ({
            value: await underLockWith(operation),
          }),
          binding: (id) => store.readProjectTaskRoomExecutionBinding(id),
          bind: (input) => store.bindProjectTaskRoomExecution(input),
        });
        expect(await next.bind()).toEqual({ kind: 'bound', sessionId: CHAT });
      } finally {
        store.close();
      }
    });

    test('a read that fails says nothing about the wish', async () => {
      const world = chat({
        permission: async () => {
          throw new Error('unreadable');
        },
      });
      await expect(world.bind()).rejects.toThrow('unreadable');
      expect(world.bindings.size).toBe(0);
    });

    test('is not asked about a chat that is bound already', async () => {
      const permission = vi.fn(async () => ({ kind: 'denied' }) as const);
      const world = chat({ permission });
      world.bindings.set(CHAT, { projectId: 'harbor', taskId: TASK.taskId });
      expect(await world.bind()).toEqual({ kind: 'bound', sessionId: CHAT });
      expect(permission).not.toHaveBeenCalled();
    });
  });
});

describe('on the real store', () => {
  test("only the caller's own lock is not counted as work under way", async () => {
    const { store, authority, underLock } = station();
    try {
      // The control: the same lock, not named, still refuses.
      expect(await underLock('unnamed', false)).toEqual({
        kind: 'unavailable',
      });
      expect(await underLock('chat')).toEqual({ kind: 'bound' });
      expect(store.readProjectTaskRoomExecutionBinding('chat')).toEqual({
        projectId: TASK.projectId,
        taskId: TASK.taskId,
      });
      const other = authority.claimLifecycle('locked-elsewhere', now());
      if (other.kind !== 'owner') throw new Error('Expected the lock');
      expect(
        await store.bindProjectTaskRoomExecution({
          projectId: TASK.projectId,
          taskId: TASK.taskId,
          sessionId: 'locked-elsewhere',
          heldLifecycleBoundaryId: 'lifecycle-boundary:somebody-else',
        }),
      ).toEqual({ kind: 'unavailable' });
      other.release();
    } finally {
      store.close();
    }
  });

  test('a no inside the write leaves nothing behind; an existing binding stands', async () => {
    const { store } = station();
    const bind = (mayWrite: () => boolean) =>
      store.bindProjectTaskRoomExecution({
        projectId: TASK.projectId,
        taskId: TASK.taskId,
        sessionId: 'chat',
        mayWrite,
      });
    try {
      expect(await bind(() => false)).toEqual({ kind: 'unavailable' });
      expect(
        await bind(() => {
          throw new Error('unreadable');
        }),
      ).toEqual({ kind: 'unavailable' });
      expect(store.readProjectTaskRoomExecutionBinding('chat')).toBeUndefined();
      expect(await bind(() => true)).toEqual({ kind: 'bound' });
      expect(await bind(() => false)).toEqual({ kind: 'bound' });
    } finally {
      store.close();
    }
  });

  test('a running, an unconfirmed and a failed start still refuse; a turn that came to nothing does not', async () => {
    const { store, authority } = station();
    const bind = (sessionId: string, heldLifecycleBoundaryId?: string) =>
      store.bindProjectTaskRoomExecution({
        projectId: TASK.projectId,
        taskId: TASK.taskId,
        sessionId,
        ...(heldLifecycleBoundaryId ? { heldLifecycleBoundaryId } : {}),
      });
    try {
      const running = authority.claim('running', now());
      const start = authority.claimSessionStart('start', now());
      if (running.kind !== 'owner' || start.kind !== 'owner')
        throw new Error('Expected both claims');
      expect(await bind('running')).toEqual({ kind: 'unavailable' });
      expect(await bind('start')).toEqual({ kind: 'unavailable' });
      start.claim.beginInvocation(now());
      start.claim.indeterminate(now());
      expect(await bind('start')).toEqual({ kind: 'unavailable' });
      // Naming a row that is not a lifecycle lock skips nothing.
      const row = store['db']
        .prepare(
          "SELECT boundary_id AS id FROM orchestration_turn_boundaries WHERE thread_id='start'",
        )
        .get() as { id: string };
      expect(await bind('start', row.id)).toEqual({ kind: 'unavailable' });
      running.claim.notInvoked();
      expect(await bind('running')).toEqual({ kind: 'bound' });
    } finally {
      store.close();
    }
  });
});

describe('a wish that waits for its chat', () => {
  function wishes(answers: TaskLeadBindResult[]) {
    const settled: TaskLeadBindResult[] = [];
    let wish: TaskLeadWish | undefined = TASK;
    let attempts = 0;
    const gate: { wait?: Promise<void> } = {};
    const service = new TaskLeadWishes(
      {
        pending: () => (wish ? [wish] : []),
        forConversation: (id) => (id === CHAT ? wish : undefined),
        permission: async () => GRANTED,
        settled: async (_wish, result) => {
          settled.push(result);
          wish = undefined;
        },
      },
      async () => {
        attempts += 1;
        const answer = answers.shift() ?? { kind: 'waiting' };
        await gate.wait;
        return answer;
      },
      { warn: () => {} },
    );
    return { service, settled, gate, attempts: () => attempts };
  }
  const bound = { kind: 'bound', sessionId: CHAT } as const;

  test('is tried until it is bound, and told once', async () => {
    const world = wishes([{ kind: 'waiting' }, bound]);
    await world.service.start();
    expect(world.settled).toEqual([]);
    await world.service.attempt(CHAT);
    await world.service.attempt(CHAT);
    expect(world.settled).toEqual([bound]);
    expect(world.attempts()).toBe(2);
  });

  test('a reply that ends during an attempt is not missed', async () => {
    const world = wishes([{ kind: 'waiting' }, bound]);
    let release!: () => void;
    world.gate.wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = world.service.attempt(CHAT);
    const atTheEnd = world.service.attempt(CHAT);
    release();
    await Promise.all([first, atTheEnd]);
    expect(world.settled).toEqual([bound]);
  });

  test('a store that fails never fails the turn that asked', async () => {
    const warnings: string[] = [];
    const service = new TaskLeadWishes(
      {
        pending: () => [],
        forConversation: () => {
          throw new Error(`unreadable ${randomUUID()}`);
        },
        permission: async () => GRANTED,
        settled: async () => {},
      },
      async () => bound,
      { warn: (message) => warnings.push(message) },
    );
    await service.attempt(CHAT);
    expect(warnings).toHaveLength(1);
    service.close();
  });

  test('a chat at rest is asked again by itself after a failed read, until Station stops', async () => {
    vi.useFakeTimers();
    let reads = 0;
    const settled: TaskLeadBindResult[] = [];
    const service = new TaskLeadWishes(
      {
        pending: () => [TASK],
        forConversation: () => TASK,
        permission: async () => {
          reads += 1;
          if (reads < 3) throw new Error('unreadable');
          return { kind: 'denied' };
        },
        settled: async (_wish, result) => {
          settled.push(result);
        },
      },
      async (_input, permission) =>
        (await permission()).kind === 'denied'
          ? { kind: 'refused', reason: 'not-allowed' }
          : bound,
      { warn: () => {} },
    );
    await service.attempt(CHAT);
    expect(settled).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toBe(3);
    expect(settled).toEqual([refused('not-allowed')]);

    reads = 0;
    await service.attempt(CHAT);
    service.close();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads).toBe(1);
  });

  test('a reason that lasts is asked about less and less, and logged once', async () => {
    vi.useFakeTimers();
    let reads = 0;
    let reason = 'unreadable';
    const warn = vi.fn();
    const service = new TaskLeadWishes(
      {
        pending: () => [TASK],
        forConversation: () => {
          reads += 1;
          throw new Error(reason);
        },
        permission: async () => GRANTED,
        settled: async () => {},
      },
      async () => bound,
      { warn },
    );
    await service.attempt(CHAT);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    // Every five minutes in the end, not every 30 seconds (2,880 a day).
    expect(reads).toBeGreaterThan(280);
    expect(reads).toBeLessThan(295);
    expect(warn).toHaveBeenCalledTimes(1);
    reason = 'locked';
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    service.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a chat without a wish is left alone', async () => {
    const world = wishes([bound]);
    await world.service.attempt('conversation:other');
    expect(world.attempts()).toBe(0);
  });
});
