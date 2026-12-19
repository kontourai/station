import {
  type SharedWorkRecord,
  TASK_ROOM_CONTEXT_VERSION,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  TASK_ROOM_SHARED_RESULT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import {
  fetchPendingSharedTaskRoomRequests,
  fetchSharedTaskRoomRequests,
  type PendingSharedTaskRoomRequest,
  submitSharedTaskRoomAgentRequest,
  TaskRoomWorkProtocolError,
  taskRoomModelOptionsDigest,
  withdrawPendingSharedTaskRoomRequest,
} from '@kontourai/station-sdk/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';

const base = 'http://station.test';
const shareId = 'ffeb2d01-b180-47cb-8e72-7e683fc99aea';
const actor = 'actor';
const guest = {
  authentication: 'omit',
  shareId,
  isCurrent: () => true,
} as const;
const task = {
  projectId: 'project',
  taskId: 'task',
  taskCreatedAt: '2026-09-30T12:00:00.000Z',
};
const command = {
  ...task,
  version: TASK_ROOM_SHARED_WORK_VERSION,
  expectedActorId: actor,
  operationId: 'one/two',
  inputDigest: 'c'.repeat(64),
} as const;
const thread = {
  ...task,
  conversationId: 'conversation',
  originSessionId: 'session',
};
// Captured with the server's createTaskRoomContext and captureSharedTaskRoomContext.
const context = {
  version: TASK_ROOM_SHARED_CONTEXT_VERSION,
  digest: 'bb1b0db0de27aae24beef77ce11411b702300202cdf5a88b87517b497833618e',
  brief: {
    version: TASK_ROOM_CONTEXT_VERSION,
    title: 'Title',
    description: '',
    documentRevision: 'rev',
    text: 'Brief',
    digest: 'c8b4a62b09c7062ccdeedbddf83faf3e3ca772feaa15182d4671c07b65491384',
  },
  results: [
    {
      markdown: 'Earlier answer',
      reference: {
        ...thread,
        version: TASK_ROOM_SHARED_RESULT_VERSION,
        sessionId: 'session',
        turnId: 'turn',
        sequence: 1,
        proposalDigest: 'a'.repeat(64),
        contentDigest:
          'd42df0254fd05b15686db93e71038ba356892e8b0a76d2f90d6fdf775995f41e',
      },
    },
  ],
} as const;
const waiting: PendingSharedTaskRoomRequest = {
  ...command,
  shareId,
  agentId: 'agent',
  modelId: 'model',
  state: 'waiting',
  target: context.results[0].reference,
};
const record: SharedWorkRecord = {
  ...command,
  requesterId: actor,
  agentId: waiting.agentId,
  modelId: waiting.modelId,
  thread,
  target: { kind: 'thread', thread },
  context,
  state: 'waiting',
};
const ack = {
  kind: 'accepted',
  record: { ...record, state: 'withdrawn' },
  replayed: false,
};
const response = (data: unknown) => Response.json({ success: true, data });
const list = (...records: unknown[]) =>
  response({ version: command.version, records });
const read = () => fetchPendingSharedTaskRoomRequests(base, task, actor, guest);
const withdraw = (selection = waiting) =>
  withdrawPendingSharedTaskRoomRequest(base, task, actor, selection, guest);
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('window', { location: { origin: base } });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetcher.mockReset();
  setClientCredentialResolver(undefined);
});

test.each([
  '2026-02-29T12:00:00.000Z',
  '2026-09-30T12:00:00Z',
  '2026-09-30T12:00:00.000+00:00',
  '2026-09-30T24:00:00.000Z',
])(
  'recovery rejects a noncanonical Task creation time %s before reading',
  async (taskCreatedAt) => {
    await expect(
      fetchPendingSharedTaskRoomRequests(
        base,
        { ...task, taskCreatedAt },
        actor,
        guest,
      ),
    ).rejects.toThrow(TaskRoomWorkProtocolError);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test('reopening a guest Task returns only incomplete statuses without the Brief, answers or retry intent', async () => {
  const states = [
    'waiting',
    'placed',
    'placing',
    'withdrawn',
    'unconfirmed',
    'refused',
  ];
  fetcher.mockResolvedValueOnce(
    list(
      ...states.map((state) => ({
        ...record,
        state,
        operationId: state,
        target: { kind: 'new-thread' },
      })),
    ),
  );
  await expect(read()).resolves.toEqual(
    ['waiting', 'placing', 'unconfirmed'].map((state) => ({
      ...waiting,
      target: 'new-thread',
      state,
      operationId: state,
    })),
  );
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][0]).toBe(
    `${base}/api/tasks/task/room/agent-requests/shared?share=${shareId}`,
  );
  expect(fetcher.mock.calls[0][1]?.redirect).toBe('error');
});

test('only one verified source in the target thread identifies a follow-up', async () => {
  const other = { ...thread, conversationId: 'other' };
  const { version, brief, results } = context;
  const multiple = {
    version,
    brief,
    results: [
      results[0],
      {
        ...results[0],
        reference: { ...results[0].reference, turnId: 'second', sequence: 2 },
      },
    ],
  };
  fetcher.mockResolvedValueOnce(
    list(
      record,
      {
        ...record,
        operationId: 'elsewhere',
        thread: other,
        target: { kind: 'thread', thread: other },
      },
      {
        ...record,
        operationId: 'many',
        context: {
          ...multiple,
          digest: await taskRoomModelOptionsDigest(multiple),
        },
      },
    ),
  );
  await expect(read()).resolves.toStrictEqual([
    waiting,
    { ...waiting, operationId: 'elsewhere', target: 'thread' },
    { ...waiting, operationId: 'many', target: 'thread' },
  ]);
});

test.each([
  { requesterId: 'other' },
  { expectedActorId: 'other' },
  { projectId: 'other' },
  { taskId: 'other' },
  { taskCreatedAt: '2026-10-01T12:00:00.000Z' },
  { thread: { ...thread, taskId: 'other' } },
  {
    target: { kind: 'thread', thread: { ...thread, conversationId: 'other' } },
  },
  { state: 'new-state' },
  { prompt: 'unexpected' },
  { inputDigest: 'invalid' },
  { context: { ...context, digest: 'f'.repeat(64) } },
])('rejects mixed history when a record changes %j', async (change) => {
  fetcher.mockResolvedValueOnce(
    list(record, { ...record, operationId: 'other', ...change }),
  );
  await expect(read()).rejects.toBeInstanceOf(TaskRoomWorkProtocolError);
});

test.each(['brief', 'answer'])(
  'rejects a changed %s even if the aggregate digest is updated',
  async (field) => {
    const { version, brief, results } = context;
    const changed = {
      version,
      brief: field === 'brief' ? { ...brief, text: 'changed' } : brief,
      results:
        field === 'answer' ? [{ ...results[0], markdown: 'changed' }] : results,
    };
    const digest = await taskRoomModelOptionsDigest(changed);
    fetcher.mockResolvedValueOnce(
      list({ ...record, context: { ...changed, digest } }),
    );
    await expect(read()).rejects.toThrow('context');
  },
);

test('withdrawal stops at the read on duplicate history, old protocols and lost access', async () => {
  fetcher
    .mockResolvedValueOnce(list(record, record))
    .mockResolvedValueOnce(response({ version: 'old', records: [record] }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  for (let i = 0; i < 3; i++) await expect(withdraw()).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(
    false,
  );
});

test('a different origin, Device or expired guest session cannot start a recovery read', async () => {
  await expect(
    fetchPendingSharedTaskRoomRequests('http://other.test', task, actor, guest),
  ).rejects.toThrow();
  await expect(
    fetchPendingSharedTaskRoomRequests(base, task, actor, {
      ...guest,
      isCurrent: () => false,
    }),
  ).rejects.toThrow();
  const requestScope = { apiBase: base, authorityKey: 'a' };
  setClientCredentialResolver(() => ({
    origin: base,
    credential: 'test',
    requestAuthority: { ...requestScope, isCurrent: () => true },
  }));
  const scoped = { shareId, requestScope, isCurrent: () => true };
  await expect(
    fetchPendingSharedTaskRoomRequests(base, task, actor, {
      ...scoped,
      requestScope: { ...requestScope, authorityKey: 'b' },
    }),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(list(record));
  await expect(
    fetchPendingSharedTaskRoomRequests(base, task, actor, scoped),
  ).resolves.toEqual([waiting]);
});

test('closing the panel cancels the active recovery read and rejects its caller', async () => {
  const controller = new AbortController();
  let active: AbortSignal | undefined;
  fetcher.mockImplementationOnce(async (_, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error('No recovery cancellation signal');
    active = signal;
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
      controller.abort();
    });
  });
  await expect(
    fetchPendingSharedTaskRoomRequests(base, task, actor, {
      ...guest,
      signal: controller.signal,
    }),
  ).rejects.toThrow();
  expect(active?.aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledOnce();
});

test.each(['abort', 'access'])(
  'a pending preflight stops before DELETE on %s',
  async (change) => {
    let current = true;
    const controller = new AbortController();
    fetcher.mockImplementationOnce(async () => {
      if (change === 'abort') controller.abort();
      else current = false;
      return list(record);
    });
    await expect(
      withdrawPendingSharedTaskRoomRequest(base, task, actor, waiting, {
        ...guest,
        signal: controller.signal,
        isCurrent: () => current,
      }),
    ).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test('only a waiting selection for this actor, publication and Task can start a withdrawal', async () => {
  for (const change of [
    { shareId: 'different' },
    { expectedActorId: 'other' },
    { taskId: 'other' },
    { state: 'placing' as const },
    { state: 'unconfirmed' as const },
  ])
    await expect(withdraw({ ...waiting, ...change })).resolves.toEqual({
      kind: 'not-sent',
    });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([
  { state: 'placing' },
  { state: 'placed' },
  { target: { kind: 'new-thread' } },
  { inputDigest: 'e'.repeat(64) },
  { modelId: 'other' },
  { operationId: 'other' },
])('a fresh read blocks withdrawal after %j', async (change) => {
  fetcher.mockResolvedValueOnce(list({ ...record, ...change }));
  await expect(withdraw()).resolves.toEqual({ kind: 'not-sent' });
  expect(fetcher).toHaveBeenCalledOnce();
});

test('withdrawal verifies the original record and sends only the exact command', async () => {
  fetcher
    .mockResolvedValueOnce(list(record))
    .mockResolvedValueOnce(response(ack));
  await expect(withdraw()).resolves.toEqual({ kind: 'withdrawn' });
  expect(fetcher).toHaveBeenCalledTimes(2);
  const [url, init] = fetcher.mock.calls[1];
  expect(url).toBe(
    `${base}/api/tasks/task/room/agent-requests/shared/one%2Ftwo?share=${shareId}`,
  );
  expect(init?.method).toBe('DELETE');
  expect(JSON.parse(String(init?.body))).toEqual(command);
});

test('only a refusal bound to this exact command confirms no withdrawal', async () => {
  const refusal = { ...command, kind: 'not-sent', reason: 'conflict' };
  fetcher
    .mockResolvedValueOnce(list(record))
    .mockResolvedValueOnce(response(refusal))
    .mockResolvedValueOnce(list(record))
    .mockResolvedValueOnce(response({ ...refusal, operationId: 'other' }));
  await expect(withdraw()).resolves.toEqual({ kind: 'not-sent' });
  await expect(withdraw()).resolves.toEqual({ kind: 'unconfirmed' });
});

test.each(['lost', 'abort', 'malformed', 'changed', 'waiting'])(
  'a %s withdrawal acknowledgement stays unconfirmed without replay',
  async (mode) => {
    const controller = new AbortController();
    fetcher
      .mockResolvedValueOnce(list(record))
      .mockImplementationOnce(async () => {
        if (mode === 'lost') throw new Error('offline');
        if (mode === 'abort') controller.abort();
        if (mode === 'malformed') return response({ kind: 'accepted' });
        if (mode === 'changed')
          return response({
            ...ack,
            record: { ...ack.record, agentId: 'other' },
          });
        if (mode === 'waiting') return response({ ...ack, record });
        return response(ack);
      });
    await expect(
      withdrawPendingSharedTaskRoomRequest(base, task, actor, waiting, {
        ...guest,
        signal: controller.signal,
      }),
    ).resolves.toEqual({ kind: 'unconfirmed' });
    expect(fetcher.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(
      ['GET', 'DELETE'],
    );
  },
);

test('the request digest binds exact comments through acceptance, recovery and withdrawal', async () => {
  const comment = {
    threadId: '9e890e28-2768-47ae-b2b2-232f66168142',
    ordinal: 4,
    body: 'Tuesday, not Monday',
  };
  const intent = {
    version: command.version,
    operationId: command.operationId,
    taskCreatedAt: task.taskCreatedAt,
    expectedActorId: actor,
    agentId: record.agentId,
    modelId: record.modelId,
    target: record.target,
    expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
    prompt: 'Update the plan.',
    context: {
      version: context.version,
      brief: {
        digest: context.brief.digest,
        documentRevision: context.brief.documentRevision,
      },
      results: [context.results[0].reference],
    },
    review: [comment],
  };
  const inputDigest = await taskRoomModelOptionsDigest(intent);
  const accepted = { ...record, inputDigest };
  const capability = {
    version: command.version,
    kind: 'available',
    contextVersion: context.version,
    resultVersion: TASK_ROOM_SHARED_RESULT_VERSION,
    mode: 'model-only',
    nextTurn: 'durable',
    definitionBinding: 'required',
    agents: [
      {
        agentId: record.agentId,
        definitionFingerprint: `sha256:${'a'.repeat(64)}`,
        modelIds: [record.modelId],
      },
    ],
    context: context.brief,
  };
  fetcher
    .mockResolvedValueOnce(response(capability))
    .mockResolvedValueOnce(response({ ...ack, record: accepted }))
    .mockResolvedValueOnce(list(accepted))
    .mockResolvedValueOnce(list(accepted))
    .mockResolvedValueOnce(list(accepted))
    .mockResolvedValueOnce(
      response({ ...ack, record: { ...accepted, state: 'withdrawn' } }),
    );
  await expect(
    submitSharedTaskRoomAgentRequest(base, task, intent, guest),
  ).resolves.toEqual({ ...ack, record: accepted });
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual(intent);
  await expect(
    fetchSharedTaskRoomRequests(
      base,
      task,
      { ...intent, review: [{ ...comment, ordinal: 2 }] },
      guest,
    ),
  ).rejects.toThrow(TaskRoomWorkProtocolError);
  const [status] = await read();
  expect(status).toEqual({ ...waiting, inputDigest });
  await expect(withdraw(status)).resolves.toEqual({ kind: 'withdrawn' });
  expect(JSON.parse(String(fetcher.mock.calls[5][1]?.body))).toEqual({
    ...command,
    inputDigest,
  });
  expect(
    fetcher.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toHaveLength(1);
});
