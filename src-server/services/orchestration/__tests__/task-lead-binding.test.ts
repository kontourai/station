import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import { SessionExecutionCoordinator } from '../session-execution-coordinator.js';
import {
  bindConversationAsTaskLead,
  type TaskLeadBindInput,
  type TaskLeadBindingPorts,
  type TaskLeadBindResult,
  type TaskLeadWish,
  TaskLeadWishes,
} from '../task-lead-binding.js';

const makeTempDir = trackTempDirs();
const CHAT = 'conversation:chat';
const TASK: TaskLeadBindInput = {
  conversationId: CHAT,
  projectId: 'harbor',
  taskId: 'release-notes',
};
const refused = (reason: string) => ({ kind: 'refused', reason });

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
    bind: async ({ sessionId, projectId, taskId }) => {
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
});

describe('on the real store', () => {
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
    return { store, authority, underLock };
  }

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
        settled: async () => {},
      },
      async () => bound,
      { warn: (message) => warnings.push(message) },
    );
    await service.attempt(CHAT);
    expect(warnings).toHaveLength(1);
  });

  test('a chat without a wish is left alone', async () => {
    const world = wishes([bound]);
    await world.service.attempt('conversation:other');
    expect(world.attempts()).toBe(0);
  });
});
