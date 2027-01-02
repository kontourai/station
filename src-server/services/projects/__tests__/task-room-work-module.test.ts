import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createTaskRoomContext } from '../task-room-context.js';
import {
  TaskRoomWorkModule,
  type TaskRoomWorkScope,
} from '../task-room-work-module.js';

const makeTempDir = trackTempDirs();
const scope: TaskRoomWorkScope = {
  projectId: 'project',
  projectSlug: 'demo',
  roomProjectId: 'room-project',
  taskCreatedAt: '2026-09-30T12:00:00.000Z',
  requesterId: 'alice',
};
const input = {
  operationId: 'request-1',
  agentId: 'researcher',
  prompt: 'Investigate the onboarding flow.',
};
/** The Task's own file, beside the one the module is given. */
const taskFile = (path: string) =>
  join(
    path.replace(/\.json$/, ''),
    `${createHash('sha256').update('task').digest('hex')}.json`,
  );
async function file() {
  const root = makeTempDir('task-room-work-');
  return join(root, 'requests.json');
}

test('concurrent submissions through independent store instances start one execution and retain its identity after restart', async () => {
  const path = await file();
  const a = new TaskRoomWorkModule(path),
    b = new TaskRoomWorkModule(path);
  const start = vi.fn(async (sessionId: string) => ({ sessionId }));
  const authorize = async () => scope;
  const results = await Promise.all([
    a.submit('task', 'alice', input, authorize, start),
    b.submit('task', 'alice', input, authorize, start),
  ]);
  expect(start).toHaveBeenCalledOnce();
  expect(results.every((r) => r.kind === 'recorded')).toBe(true);
  const stored = JSON.parse(await readFile(taskFile(path), 'utf8'));
  expect(stored.records).toHaveLength(1);
  expect(stored.records[0].state).toBe('dispatched');
  const restarted = new TaskRoomWorkModule(path);
  expect(
    await restarted.submit('task', 'alice', input, authorize, start),
  ).toMatchObject({
    kind: 'recorded',
    replayed: true,
    record: { sessionId: stored.records[0].sessionId },
  });
  expect(start).toHaveBeenCalledOnce();
  expect(
    await restarted.submit(
      'task',
      'alice',
      { ...input, agentId: 'builder' },
      authorize,
      start,
    ),
  ).toEqual({ kind: 'refused', reason: 'conflict' });
});

test.each([undefined, 'codex'])(
  'a lost execution acknowledgement for binding %s remains indeterminate and is not reinvoked',
  async (executionAgentId) => {
    const model = executionAgentId
      ? {
          override: 'model-a',
          options: {
            reasoningEffort: 'high',
            nested: { a: 1, b: 2 },
            privateHint: 'not-for-storage',
          },
        }
      : undefined;
    const intent = {
      ...input,
      ...(executionAgentId
        ? {
            executionAgentId,
            expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
          }
        : {}),
      ...(model ? { model } : {}),
    };
    const path = await file();
    const start = vi.fn(async () => {
      throw new Error('response lost after execution started');
    });
    const module = new TaskRoomWorkModule(path);
    expect(
      await module.submit('task', 'alice', intent, async () => scope, start),
    ).toMatchObject({ kind: 'recorded', record: { state: 'indeterminate' } });
    expect(await readFile(taskFile(path), 'utf8')).not.toContain(
      'not-for-storage',
    );
    const replay = await new TaskRoomWorkModule(path).submit(
      'task',
      'alice',
      model
        ? {
            ...intent,
            model: {
              override: 'model-a',
              options: {
                privateHint: 'not-for-storage',
                nested: { b: 2, a: 1 },
                reasoningEffort: 'high',
              },
            },
          }
        : intent,
      async () => scope,
      start,
    );
    expect(replay).toMatchObject({
      kind: 'recorded',
      replayed: true,
      record: {
        state: 'indeterminate',
        ...(executionAgentId ? { executionAgentId } : {}),
      },
    });
    expect(start).toHaveBeenCalledOnce();
    expect(
      await new TaskRoomWorkModule(path).submit(
        'task',
        'alice',
        {
          ...intent,
          executionAgentId: executionAgentId === 'codex' ? 'claude' : 'codex',
        },
        async () => scope,
        start,
      ),
    ).toEqual({ kind: 'refused', reason: 'conflict' });
    if (executionAgentId) {
      expect(
        await new TaskRoomWorkModule(path).submit(
          'task',
          'alice',
          {
            ...intent,
            expectedDefinitionFingerprint: `sha256:${'b'.repeat(64)}`,
          },
          async () => scope,
          start,
        ),
      ).toEqual({ kind: 'refused', reason: 'conflict' });
    }
    for (const changedModel of [
      { override: 'model-b', options: model?.options },
      { override: model?.override, options: { reasoningEffort: 'low' } },
    ]) {
      expect(
        await new TaskRoomWorkModule(path).submit(
          'task',
          'alice',
          { ...intent, model: changedModel },
          async () => scope,
          start,
        ),
      ).toEqual({ kind: 'refused', reason: 'conflict' });
    }
    expect(start).toHaveBeenCalledOnce();
  },
);

test('permission loss after reservation prevents execution and cannot expose a replayed request', async () => {
  const path = await file();
  const start = vi.fn(async (sessionId: string) => ({ sessionId }));
  const authorize = vi
    .fn()
    .mockResolvedValueOnce(scope)
    .mockResolvedValueOnce(undefined);
  const module = new TaskRoomWorkModule(path);
  expect(await module.submit('task', 'alice', input, authorize, start)).toEqual(
    { kind: 'refused', reason: 'access' },
  );
  expect(start).not.toHaveBeenCalled();
  expect(
    JSON.parse(await readFile(taskFile(path), 'utf8')).records[0].state,
  ).toBe('refused');
  expect(
    await module.submit('task', 'alice', input, async () => undefined, start),
  ).toEqual({ kind: 'refused', reason: 'access' });
  expect(await module.list('task', async () => undefined)).toEqual({
    kind: 'refused',
  });
});

test('a start that Station never saw answered is not still starting after a restart', async () => {
  const path = await file();
  const authorize = async () => scope;
  const states = async (module: TaskRoomWorkModule) => {
    const list = await module.list('task', authorize);
    if (list.kind !== 'available') throw new Error('list refused');
    return list.records.map((record) => record.state);
  };
  const module = new TaskRoomWorkModule(path);
  let answer: () => void = () => {};
  const submitted = module.submit(
    'task',
    'alice',
    input,
    authorize,
    (sessionId) =>
      new Promise((resolve) => {
        answer = () => resolve({ sessionId });
      }),
  );
  await vi.waitFor(async () =>
    expect(await states(module)).toEqual(['starting']),
  );
  // Station stopped here and began again.
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(await states(new TaskRoomWorkModule(path))).toEqual(['indeterminate']);
  answer();
  await submitted;
  expect(await states(module)).toEqual(['dispatched']);
});

test('corrupt history fails closed before the provider is invoked', async () => {
  const path = await file();
  await writeFile(path, '{broken');
  const start = vi.fn(async (sessionId: string) => ({ sessionId }));
  await expect(
    new TaskRoomWorkModule(path).submit(
      'task',
      'alice',
      input,
      async () => scope,
      start,
    ),
  ).rejects.toThrow();
  expect(start).not.toHaveBeenCalled();
});

test('revocation during execution hides the reply while retaining the execution record', async () => {
  const path = await file();
  let granted = true;
  const authorize = async () => (granted ? scope : undefined);
  const start = vi.fn(async (sessionId: string) => {
    granted = false;
    return { sessionId };
  });
  const module = new TaskRoomWorkModule(path);
  expect(await module.submit('task', 'alice', input, authorize, start)).toEqual(
    { kind: 'refused', reason: 'access' },
  );
  expect(start).toHaveBeenCalledOnce();
  expect(
    JSON.parse(await readFile(taskFile(path), 'utf8')).records[0].state,
  ).toBe('dispatched');
  expect(await module.list('task', authorize)).toEqual({ kind: 'refused' });
});

test('a lost acknowledgement preserves the selected brief across edits and stale new references never invoke', async () => {
  const path = await file();
  const bound = {
    taskId: 'task',
    projectId: scope.projectId,
    taskCreatedAt: scope.taskCreatedAt,
  };
  const original = createTaskRoomContext(bound, {
    title: 'Shared objective',
    description: 'Investigate onboarding',
    documentRevision: 'revision-1',
    text: 'Original agreed brief.',
  });
  if (!original) throw new Error('Missing context fixture');
  let current = original;
  const resolve = vi.fn(async () => current);
  const consumed: string[] = [];
  const start = vi.fn<Parameters<TaskRoomWorkModule['submit']>[4]>(
    async (_sessionId, _scope, _recheck, context) => {
      consumed.push(context?.text ?? '');
      throw new Error('lost acknowledgement after invocation');
    },
  );
  const intent = {
    ...input,
    context: { version: original.version, digest: original.digest },
  };
  const module = new TaskRoomWorkModule(path);
  const first = await module.submit(
    'task',
    'alice',
    intent,
    async () => scope,
    start,
    resolve,
  );
  expect(first).toMatchObject({
    kind: 'recorded',
    record: { state: 'indeterminate', context: original },
  });
  const edited = createTaskRoomContext(bound, {
    title: 'Shared objective',
    description: 'Investigate onboarding',
    documentRevision: 'revision-2',
    text: 'Changed brief after invocation.',
  });
  if (!edited) throw new Error('Missing edited context');
  current = edited;
  const replay = await new TaskRoomWorkModule(path).submit(
    'task',
    'alice',
    intent,
    async () => scope,
    start,
    resolve,
  );
  expect(replay).toMatchObject({
    kind: 'recorded',
    replayed: true,
    record: { context: original },
  });
  expect(resolve).toHaveBeenCalledOnce();
  expect(consumed).toEqual(['Original agreed brief.']);
  expect(
    await module.submit(
      'task',
      'alice',
      { ...intent, operationId: 'stale-new-request' },
      async () => scope,
      start,
      resolve,
    ),
  ).toEqual({ kind: 'refused', reason: 'context' });
  expect(start).toHaveBeenCalledOnce();
  expect(
    JSON.parse(await readFile(taskFile(path), 'utf8')).records,
  ).toHaveLength(1);
});

test('settlement refuses a valid but substituted brief after invocation', async () => {
  const path = await file();
  const bound = {
    taskId: 'task',
    projectId: scope.projectId,
    taskCreatedAt: scope.taskCreatedAt,
  };
  const original = createTaskRoomContext(bound, {
    title: 'Objective',
    description: '',
    documentRevision: 'revision-1',
    text: 'Original brief.',
  });
  const replacement = createTaskRoomContext(bound, {
    title: 'Objective',
    description: '',
    documentRevision: 'revision-2',
    text: 'Substituted brief.',
  });
  if (!original || !replacement) throw new Error('Missing context fixture');
  const start = vi.fn<Parameters<TaskRoomWorkModule['submit']>[4]>(
    async (sessionId) => {
      const stored = JSON.parse(await readFile(taskFile(path), 'utf8'));
      stored.contexts = { [replacement.digest]: replacement };
      stored.records[0].contextDigest = replacement.digest;
      await writeFile(taskFile(path), JSON.stringify(stored));
      return { sessionId };
    },
  );
  await expect(
    new TaskRoomWorkModule(path).submit(
      'task',
      'alice',
      {
        ...input,
        context: { version: original.version, digest: original.digest },
      },
      async () => scope,
      start,
      async () => original,
    ),
  ).rejects.toThrow('identity changed before settlement');
  expect(start).toHaveBeenCalledOnce();
});

test('only delivered Task text advances a thread and a repeated operation keeps its exact input after restart', async () => {
  const path = await file();
  const work = new TaskRoomWorkModule(path);
  function plan(text: string, documentRevision: string) {
    const context = createTaskRoomContext(
      { ...scope, taskId: 'task' },
      {
        title: 'Release',
        description: '',
        text,
        documentRevision,
      },
    );
    if (!context) throw new Error('Missing saved plan');
    return context;
  }
  const first = plan('Friday', 'one');
  const start = vi.fn(async (sessionId: string) => ({ sessionId }));
  const submission = await work.submit(
    'task',
    'alice',
    { ...input, context: { version: first.version, digest: first.digest } },
    async () => scope,
    start,
    async () => first,
  );
  if (submission.kind !== 'recorded') throw new Error('Missing request');
  const sessionId = submission.record.sessionId;
  const reply = { taskId: 'task', sessionId, scope };
  const same = await work.admitReply({
    ...reply,
    operationId: 'same',
    context: plan('Friday', 'two'),
  });
  expect(same.appendix).toBe('');
  const changed = {
    ...reply,
    operationId: 'edit',
    context: plan('Monday', 'three'),
  };
  const pending = await work.admitReply(changed);
  expect(pending.appendix).toContain('Monday');
  const retry = new TaskRoomWorkModule(path);
  expect(await retry.admitReply({ ...changed, context: first })).toEqual(
    pending,
  );
  await expect(
    retry.admitReply({ ...reply, operationId: 'edit' }),
  ).rejects.toMatchObject({ code: 'client_turn_input_conflict' });
  const next = await retry.admitReply({ ...changed, operationId: 'next' });
  expect(next.appendix).toContain('Monday');
  await retry.replyDelivered('task', sessionId, next.clientTurnId);
  const reopened = new TaskRoomWorkModule(path);
  expect(
    (await reopened.admitReply({ ...changed, operationId: 'known' })).appendix,
  ).toBe('');
  const note = { ...changed, operationId: 'note' };
  const withNote = await reopened.admitReply({
    ...note,
    conversation: {
      firstSeq: 1,
      throughSeq: 1,
      messages: [
        {
          id: 'note',
          seq: 1,
          name: 'Alice',
          at: '2026-10-15T00:00:00.000Z',
          agent: false,
          text: 'Private note',
        },
      ],
    },
  });
  expect(withNote.appendix).toContain('> Private note');
  await expect(new TaskRoomWorkModule(path).admitReply(note)).rejects.toThrow(
    'Task history access changed',
  );
  const list = await reopened.list('task', async () => scope);
  expect(JSON.stringify(list)).not.toContain('Private note');
  expect(JSON.stringify(list)).not.toContain('Monday');
  expect(start).toHaveBeenCalledOnce();
});

test('a shortened brief preserves Unicode code points at the context boundary', () => {
  const context = createTaskRoomContext(
    {
      taskId: 'task',
      projectId: 'project',
      taskCreatedAt: '2026-10-15T00:00:00.000Z',
    },
    {
      title: 'Unicode brief',
      description: '',
      documentRevision: 'revision',
      text: 'a'.repeat(15699) + '🚀'.repeat(800),
    },
  );
  expect(context?.text).toContain('Brief shortened to fit');
  expect(context?.text.length).toBeLessThanOrEqual(16000);
  expect(context?.text).not.toMatch(/[\uD800-\uDFFF]/u);
});

test.each([
  {
    name: 'a busy folder',
    error: Object.assign(new Error('busy: /home/person/secret-project'), {
      code: 'parallel_writer_refused',
      activeWriters: ['task:first'],
    }),
    reached: false,
    state: 'refused',
    outcome: {
      kind: 'refused',
      reason: 'folder-busy',
      busySessionIds: ['task:first'],
    },
  },
  {
    name: 'a wrapped worktree refusal',
    error: new Error('could not start', {
      cause: Object.assign(new Error('worktree'), {
        code: 'worktree_unavailable',
      }),
    }),
    reached: false,
    state: 'refused',
    outcome: { kind: 'refused', reason: 'own-copy' },
  },
  {
    name: 'any other start that surely sent nothing',
    error: new Error('no provider call was made'),
    reached: false,
    state: 'refused',
    outcome: { kind: 'refused', reason: 'not-started' },
  },
  {
    name: 'an error that says itself that work may run',
    error: Object.assign(new Error('unclear'), { outcome: 'indeterminate' }),
    reached: false,
    state: 'indeterminate',
    outcome: { kind: 'recorded', record: { state: 'indeterminate' } },
  },
  {
    name: 'a Session whose engine may have received the message',
    error: Object.assign(new Error('late'), {
      code: 'parallel_writer_refused',
    }),
    reached: true,
    state: 'indeterminate',
    outcome: { kind: 'recorded', record: { state: 'indeterminate' } },
  },
])(
  'says what became of $name, and logs it without text or paths',
  async ({ error, reached, state, outcome }) => {
    const path = await file();
    const log = vi.fn();
    const module = new TaskRoomWorkModule(path, {
      mayHaveReachedAgent: () => reached,
      log,
    });
    await expect(
      module.submit(
        'task',
        'alice',
        input,
        async () => scope,
        async () => {
          throw error;
        },
      ),
    ).resolves.toMatchObject(outcome);
    const stored = JSON.parse(await readFile(taskFile(path), 'utf8'));
    expect(stored.records[0].state).toBe(state);

    expect(log).toHaveBeenCalledOnce();
    const [, logged] = log.mock.calls[0]!;
    expect(logged).toMatchObject({
      state,
      errors: expect.arrayContaining([
        expect.objectContaining({ name: 'Error' }),
      ]),
    });
    const text = JSON.stringify(logged);
    expect(text).not.toContain(input.prompt);
    expect(text).not.toContain('/');
    expect(text).not.toContain(error.message);

    // The next request is not held up by this one.
    const start = vi.fn(async (sessionId: string) => ({ sessionId }));
    await expect(
      module.submit(
        'other-task',
        'alice',
        { ...input, operationId: 'request-2' },
        async () => scope,
        start,
      ),
    ).resolves.toMatchObject({ record: { state: 'dispatched' } });
  },
);
