/**
 * #4003 Task memory authority at the room seam: the real
 * `ProjectTaskRoomRuntime` over a real orchestration SQLite database (its
 * room execution binding table and the Task memory store). Every outcome is
 * read back from the store.
 */
import { join } from 'node:path';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import { ProjectTaskRoomRuntime } from '../project-task-room-runtime.js';

const makeTempDir = trackTempDirs();
const LEAD = 'session-lead';
const HELPER = 'session-helper';
const STRANGER = 'session-stranger';

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

function baseTask(): TaskRecord {
  return {
    id: 'task-1',
    projectId: 'project-1',
    title: 'Room task',
    description: '',
    priority: 'normal',
    status: 'in_progress',
    createdBy: 'owner-1',
    createdAt: '2026-08-20T00:00:00.000Z',
    updatedAt: '2026-08-20T00:00:00.000Z',
    agentId: 'agent-lead',
    sessionId: LEAD,
  } as TaskRecord;
}

async function setup(options: { memory?: boolean } = {}) {
  const directory = makeTempDir('station-task-memory-room-');
  const store = new EventStore(join(directory, 'orchestration.sqlite'));
  let task = baseTask();
  /** Runs once, on the binding read that follows the authority check. */
  let onSecondBindingRead: (() => void) | undefined;
  let bindingReads = 0;
  const runtime = new ProjectTaskRoomRuntime({
    taskGraph: { readTaskView: (id) => (id === task.id ? task : null) },
    projectForId: (id) =>
      id === task.projectId ? { id, slug: 'project' } : undefined,
    history: (authority) =>
      store.createProjectTaskRoomHistory({
        capabilities: authority.capabilities,
        agents: authority.agents,
        ...(authority.links ? { links: authority.links } : {}),
      }),
    working: store.createProjectTaskRoomWorkingState(),
    requestAuthority: {
      isCurrent: (request) =>
        request.headers.get('x-test-principal') !== 'revoked',
      resolve: async (request) =>
        request.headers.get('x-test-principal') === 'revoked'
          ? { kind: 'revoked' as const }
          : {
              kind: 'granted' as const,
              operatorId: 'owner-1',
              deviceId: 'device-1',
              policyRevision: 'pairing-v1',
            },
    },
    readExecutionBinding: (sessionId) => {
      bindingReads += 1;
      if (bindingReads === 2) onSecondBindingRead?.();
      return store.readProjectTaskRoomExecutionBinding(sessionId);
    },
    ...(options.memory === false ? {} : { memory: store.taskMemoryStore() }),
    // HELPER is an independently requested agent of this Task incarnation.
    readAgentRequests: async () => [
      {
        sessionId: HELPER,
        agentId: 'agent-helper',
        ownerOperatorId: 'owner-1',
        taskCreatedAt: task.createdAt,
        createdAt: task.createdAt,
      },
    ],
  });
  closers.push(() => {
    store.close();
  });
  closers.push(async () => {
    await runtime.close();
  });
  const bind = async (sessionId: string) =>
    expect(
      await store.bindProjectTaskRoomExecution({
        projectId: task.projectId,
        taskId: task.id,
        sessionId,
      }),
    ).toEqual({ kind: 'bound' });
  const incarnation = () => ({
    taskId: task.id,
    taskCreatedAt: task.createdAt,
  });
  const memory = () => ({
    summary: store.taskMemoryStore().readSummary(incarnation()),
    records: store.taskMemoryStore().listRecords(incarnation()),
  });
  return {
    runtime,
    bind,
    memory,
    /** The store itself, for what only the automation runtime may write. */
    memoryStore: store.taskMemoryStore(),
    get task() {
      return task;
    },
    replaceTask(next: TaskRecord) {
      task = next;
    },
    armSecondBindingRead(run: () => void) {
      bindingReads = 0;
      onSecondBindingRead = run;
    },
  };
}

describe('Task memory authority through the Task room', () => {
  test('the lead Session and a recorded independent request may write; Task status never changes', async () => {
    const room = await setup();
    await room.bind(LEAD);
    await room.bind(HELPER);
    const statusBefore = room.task.status;
    expect(
      await room.runtime.updateTaskSummaryForSession({
        sessionId: LEAD,
        text: 'Parser fixed.',
        baseRevision: 0,
      }),
    ).toMatchObject({
      kind: 'updated',
      taskId: 'task-1',
      summary: { revision: 1, author: { kind: 'session', sessionId: LEAD } },
    });
    expect(
      await room.runtime.writeTaskRecordForSession({
        sessionId: HELPER,
        write: { kind: 'question', key: 'tier', text: 'Which tier?' },
      }),
    ).toMatchObject({
      kind: 'recorded',
      record: { author: { kind: 'session', sessionId: HELPER } },
    });
    expect(room.memory()).toMatchObject({
      summary: { text: 'Parser fixed.' },
      records: [{ key: 'tier', state: 'open' }],
    });
    expect(room.task.status).toBe(statusBefore);
  });

  test('a Session with no binding, or bound but neither lead nor request, is refused and writes nothing', async () => {
    const room = await setup();
    const attempt = (sessionId: string) =>
      Promise.all([
        room.runtime.updateTaskSummaryForSession({
          sessionId,
          text: 'Not mine.',
          baseRevision: 0,
        }),
        room.runtime.writeTaskRecordForSession({
          sessionId,
          write: { kind: 'decision', key: 'mine', text: 'Not mine.' },
        }),
      ]);
    // No binding at all.
    expect(await attempt(STRANGER)).toEqual([
      { kind: 'no-task' },
      { kind: 'no-task' },
    ]);
    // Bound to the Task's room, but not its lead and no recorded request.
    await room.bind(STRANGER);
    expect(await attempt(STRANGER)).toEqual([
      { kind: 'no-task' },
      { kind: 'no-task' },
    ]);
    expect(room.memory()).toEqual({ summary: undefined, records: [] });
  });

  test('authority is re-checked at commit: a lead replaced before the write records nothing', async () => {
    const room = await setup();
    await room.bind(LEAD);
    // The first binding read is the authority check; the second runs inside
    // the write transaction. Between them the Task gets a new lead Session.
    room.armSecondBindingRead(() =>
      room.replaceTask({ ...room.task, sessionId: 'session-new-lead' }),
    );
    expect(
      await room.runtime.writeTaskRecordForSession({
        sessionId: LEAD,
        write: { kind: 'decision', key: 'late', text: 'Late.' },
      }),
    ).toEqual({ kind: 'no-task' });
    expect(room.memory().records).toEqual([]);
  });

  test('a person edits the summary and answers with the room authority; a revoked request does neither', async () => {
    const room = await setup();
    await room.bind(LEAD);
    await room.runtime.writeTaskRecordForSession({
      sessionId: LEAD,
      write: { kind: 'question', key: 'ship', text: 'Ship Friday?' },
    });
    const request = new Request('http://station');
    expect(
      await room.runtime.updateTaskSummaryForPerson({
        taskId: 'task-1',
        request,
        text: 'Person view.',
        baseRevision: 0,
      }),
    ).toMatchObject({
      kind: 'updated',
      summary: { author: { kind: 'person', principalId: 'owner-1' } },
    });
    expect(
      await room.runtime.writeTaskRecordForPerson({
        taskId: 'task-1',
        request,
        write: {
          kind: 'question',
          key: 'ship',
          action: 'answer',
          text: 'Yes.',
        },
      }),
    ).toMatchObject({ kind: 'recorded', record: { state: 'answered' } });
    const revoked = new Request('http://station', {
      headers: { 'x-test-principal': 'revoked' },
    });
    expect(
      await room.runtime.updateTaskSummaryForPerson({
        taskId: 'task-1',
        request: revoked,
        text: 'Not mine.',
        baseRevision: 1,
      }),
    ).toEqual({ kind: 'not-found' });
    expect(
      await room.runtime.readTaskMemory({ taskId: 'task-1', request: revoked }),
    ).toEqual({ kind: 'not-found' });
    const read = await room.runtime.readTaskMemory({
      taskId: 'task-1',
      request,
      summaryHistory: 5,
    });
    expect(read).toMatchObject({
      kind: 'available',
      summary: { revision: 1, text: 'Person view.' },
      records: [{ key: 'ship', answer: 'Yes.' }],
      history: { total: 1 },
    });
  });

  test('an agent’s open question is offered to a person who may answer it, until it is answered', async () => {
    const room = await setup();
    await room.bind(LEAD);
    const request = new Request('http://station');
    const revoked = new Request('http://station', {
      headers: { 'x-test-principal': 'revoked' },
    });
    const open = async (from = request, mayAnswerRun = () => false) =>
      (
        await room.runtime.openQuestionsFor({
          tasks: [room.task],
          request: from,
          mayAnswerRun,
        })
      ).map(({ projectSlug, record }) => [projectSlug, record.key]);
    await room.runtime.writeTaskRecordForSession({
      sessionId: LEAD,
      write: { kind: 'question', key: 'ship', text: 'Ship Friday?' },
    });
    await room.runtime.writeTaskRecordForSession({
      sessionId: LEAD,
      write: { kind: 'decision', key: 'stack', text: 'Keep SQLite.' },
    });
    await room.runtime.writeTaskRecordForPerson({
      taskId: 'task-1',
      request,
      write: { kind: 'question', key: 'mine', text: 'Which colour?' },
    });
    room.memoryStore.writeAutomationQuestion({
      projectId: room.task.projectId,
      taskId: 'task-1',
      taskCreatedAt: room.task.createdAt,
      author: { kind: 'session', sessionId: LEAD },
      key: 'automation-step-1-bbbbbbbbbbbb',
      mark: { runId: 'a'.repeat(64), waitId: 'b'.repeat(32) },
      write: { text: 'Continue?' },
    });

    expect(await open()).toEqual([['project', 'ship']]);
    expect((await open(request, () => true)).map(([, key]) => key)).toEqual(
      expect.arrayContaining(['ship', 'automation-step-1-bbbbbbbbbbbb']),
    );
    expect(await open(revoked, () => true)).toEqual([]);

    room.replaceTask({ ...room.task, status: 'done' });
    expect(await open()).toEqual([]);
    room.replaceTask({ ...room.task, status: 'in_progress' });
    expect(await open()).toEqual([['project', 'ship']]);

    await room.runtime.writeTaskRecordForPerson({
      taskId: 'task-1',
      request,
      write: { kind: 'question', key: 'ship', action: 'answer', text: 'Yes.' },
    });
    expect(await open()).toEqual([]);
  });

  test('neither the lead Session nor a person may write an automation run’s own question; a question that only looks like one is theirs (#5869)', async () => {
    const room = await setup();
    await room.bind(LEAD);
    const request = new Request('http://station');
    const key = 'automation-step-1-bbbbbbbbbbbb';
    const refused = {
      kind: 'refused',
      refusal: { kind: 'automation-question' },
    };
    // A question under such a key that no run wrote is an ordinary question.
    expect(
      await room.runtime.writeTaskRecordForSession({
        sessionId: LEAD,
        write: { kind: 'question', key: 'automation-step-1', text: 'Which?' },
      }),
    ).toMatchObject({ kind: 'recorded' });
    expect(
      await room.runtime.writeTaskRecordForPerson({
        taskId: 'task-1',
        request,
        write: {
          kind: 'question',
          key: 'automation-step-1',
          action: 'answer',
          text: 'This.',
        },
      }),
    ).toMatchObject({ kind: 'recorded', record: { state: 'answered' } });
    // The automation runtime's own question exists and is open.
    expect(
      room.memoryStore.writeAutomationQuestion({
        projectId: room.task.projectId,
        taskId: 'task-1',
        taskCreatedAt: room.task.createdAt,
        author: { kind: 'session', sessionId: LEAD },
        key,
        mark: { runId: 'a'.repeat(64), waitId: 'b'.repeat(32) },
        write: { text: 'Continue?' },
      }).kind,
    ).toBe('recorded');
    // Answering, retiring or re-asking it through the ordinary paths is
    // refused for both.
    for (const write of [
      { kind: 'question', key, action: 'answer', text: 'Yes.' },
      { kind: 'question', key, action: 'retire', reason: 'Not needed.' },
      { kind: 'question', key, text: 'Continue now?' },
    ] as const) {
      expect(
        await room.runtime.writeTaskRecordForSession({
          sessionId: LEAD,
          write,
        }),
      ).toEqual(refused);
      expect(
        await room.runtime.writeTaskRecordForPerson({
          taskId: 'task-1',
          request,
          write,
        }),
      ).toEqual(refused);
    }
    // A write that carries the mark itself is an ordinary write: the field
    // is not read, and the record is not marked.
    expect(
      await room.runtime.writeTaskRecordForSession({
        sessionId: LEAD,
        write: {
          kind: 'question',
          key: 'forged',
          text: 'Mine?',
          ...({
            automation: { runId: 'a'.repeat(64), waitId: 'b'.repeat(32) },
          } as object),
        },
      }),
    ).toMatchObject({ kind: 'recorded' });
    expect(
      room.memory().records.find((record) => record.key === 'forged'),
    ).not.toHaveProperty('automation');
    expect(
      room.memory().records.find((record) => record.key === key),
    ).toMatchObject({ state: 'open', version: 1 });
  });
});

test('review access uses real room binding and incarnation checks without a memory dependency', async () => {
  const e = await setup({ memory: false });
  await e.bind(LEAD);
  const session = await e.runtime.sessionTaskReviewAccess(LEAD);
  expect(session).toMatchObject({
    kind: 'granted',
    write: {
      taskId: e.task.id,
      taskCreatedAt: e.task.createdAt,
      author: { kind: 'session', sessionId: LEAD },
    },
  });
  const person = await e.runtime.personTaskReviewAccess({
    taskId: e.task.id,
    request: new Request('http://station.test'),
  });
  expect(person).toMatchObject({
    kind: 'granted',
    write: { author: { kind: 'person', principalId: 'owner-1' } },
  });
  expect(await e.runtime.sessionTaskReviewAccess(STRANGER)).toEqual({
    kind: 'no-task',
  });
  if (session.kind !== 'granted' || person.kind !== 'granted')
    throw new Error('Expected review authority');
  e.replaceTask({ ...e.task, createdAt: '2026-10-25T00:00:00.000Z' });
  expect(session.write.beforeCommit()).toBe(false);
  expect(person.write.beforeCommit()).toBe(false);
});
