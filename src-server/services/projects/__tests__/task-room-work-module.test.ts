import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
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

describe('a Task room that cannot be read for a moment', () => {
  /** Access as each question finds it; the last answer repeats. */
  const answers = (...given: (typeof scope | 'unreadable')[]) => {
    let asked = 0;
    return async () => given[Math.min(asked++, given.length - 1)];
  };
  const starts = () => vi.fn(async (sessionId: string) => ({ sessionId }));

  test('after the start, the person reads that the agent has the request', async () => {
    const path = await file();
    const start = starts();
    const module = new TaskRoomWorkModule(path);
    // Read twice before the start, and gone right after it.
    expect(
      await module.submit(
        'task',
        'alice',
        input,
        answers(scope, scope, 'unreadable'),
        start,
      ),
    ).toMatchObject({
      kind: 'recorded',
      replayed: false,
      record: { operationId: input.operationId, state: 'dispatched' },
    });
    // Asked again while it is still gone: no answer, and no second start.
    await expect(
      module.submit('task', 'alice', input, answers('unreadable'), start),
    ).rejects.toThrow('cannot be read');
    expect(
      await module.submit('task', 'alice', input, answers(scope), start),
    ).toMatchObject({
      kind: 'recorded',
      replayed: true,
      record: { state: 'dispatched' },
    });
    expect(start).toHaveBeenCalledOnce();
  });

  test('before the start, nothing runs and it is no refusal of access', async () => {
    const path = await file();
    const start = starts();
    const module = new TaskRoomWorkModule(path);
    expect(
      await module.submit(
        'task',
        'alice',
        input,
        answers(scope, 'unreadable'),
        start,
      ),
    ).toEqual({ kind: 'refused', reason: 'not-started' });
    expect(start).not.toHaveBeenCalled();
    expect(
      JSON.parse(await readFile(taskFile(path), 'utf8')).records[0].state,
    ).toBe('refused');
  });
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
