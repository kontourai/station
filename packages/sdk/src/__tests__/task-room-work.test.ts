import {
  TASK_ROOM_CONTEXT_VERSION,
  TASK_ROOM_SHARED_RESULT_VERSION,
  TASK_ROOM_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import { afterEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import {
  fetchTaskRoomAgentRequests,
  submitTaskRoomAgentRequest,
  TaskRoomWorkNotSentError,
} from '../client/task-room-work';

const input = {
  operationId: 'operation-1',
  agentId: 'researcher',
  prompt: 'Explore this idea',
};
const shareId = 'ffeb2d01-b180-47cb-8e72-7e683fc99aea';
const incarnation = '2026-09-30T12:00:00.000Z';
const record = {
  version: TASK_ROOM_WORK_VERSION,
  taskId: 'task-1',
  projectId: 'project-1',
  taskCreatedAt: incarnation,
  ...input,
  requesterId: 'task-room-requester:alice',
  sessionId: 'task:123',
  createdAt: incarnation,
  state: 'dispatched',
};
const response = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data }), {
    headers: { 'Content-Type': 'application/json' },
  });
afterEach(() => {
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});
function sharedAuthority() {
  setClientCredentialResolver(() => ({
    origin: 'http://station.test',
    credential: 'test',
    requestAuthority: {
      apiBase: 'http://station.test',
      authorityKey: 'a',
      isCurrent: () => true,
    },
  }));
}

test('attachment acknowledgements accept reordered descriptor keys and reject changed fields', async () => {
  const attachment = {
    id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    kind: 'image' as const,
    name: 'screen.png',
    mimeType: 'image/png' as const,
    size: 8,
  };
  let name = attachment.name;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation(async (url) =>
      String(url).endsWith('/agent-requests')
        ? response({
            version: TASK_ROOM_WORK_VERSION,
            kind: 'available',
            records: [],
          })
        : response({
            kind: 'recorded',
            replayed: false,
            record: {
              ...record,
              attachments: [
                {
                  size: 8,
                  mimeType: 'image/png',
                  name,
                  kind: 'image',
                  id: attachment.id,
                },
              ],
            },
          }),
    ),
  );
  const submit = () =>
    submitTaskRoomAgentRequest(
      'http://station.test',
      'task-1',
      'demo',
      incarnation,
      { ...input, attachments: [attachment] },
    );
  await expect(submit()).resolves.toMatchObject({ kind: 'recorded' });
  name = 'changed.png';
  await expect(submit()).rejects.toThrow('acknowledgement');
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation(async (url) =>
      String(url).endsWith('/agent-requests')
        ? response({
            version: TASK_ROOM_WORK_VERSION,
            kind: 'available',
            records: [],
          })
        : new Response(
            JSON.stringify({
              success: false,
              code: 'task_room_attachments_unavailable',
            }),
            { status: 409 },
          ),
    ),
  );
  await expect(submit()).rejects.toBeInstanceOf(TaskRoomWorkNotSentError);
});

test('an older Station never receives a delegation before version negotiation succeeds', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(response({ kind: 'available', records: [] }));
  vi.stubGlobal('fetch', fetcher);
  await expect(
    submitTaskRoomAgentRequest(
      'http://station.test',
      'task-1',
      'demo',
      incarnation,
      input,
    ),
  ).rejects.toBeInstanceOf(TaskRoomWorkNotSentError);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][0]).toBe(
    'http://station.test/api/tasks/task-1/room/agent-requests',
  );
});

test.each([undefined, 'codex'])(
  'a room request sends exact execution binding %s and adopts a matching replay acknowledgement',
  async (executionAgentId) => {
    const model = executionAgentId
      ? {
          override: 'model-a',
          options: { reasoningEffort: 'high', nested: { b: 2, a: 1 } },
        }
      : undefined;
    const request = {
      ...input,
      ...(model ? { model } : {}),
      ...(executionAgentId
        ? {
            executionAgentId,
            expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
          }
        : {}),
    };
    const recorded = {
      ...record,
      ...(model
        ? {
            modelId: 'model-a',
            modelOptionsDigest:
              'd1bea53ae92863831c08cbba45c23aceeb56fcc1151746376a30fd316a9a17ac',
          }
        : {}),
      ...(executionAgentId
        ? {
            executionAgentId,
            expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
          }
        : {}),
    };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) =>
      String(url).endsWith('/agent-requests')
        ? response({
            version: TASK_ROOM_WORK_VERSION,
            kind: 'available',
            records: [],
          })
        : response({ kind: 'recorded', record: recorded, replayed: true }),
    );
    vi.stubGlobal('fetch', fetcher);
    await expect(
      submitTaskRoomAgentRequest(
        'http://station.test',
        'task-1',
        'demo',
        incarnation,
        request,
      ),
    ).resolves.toMatchObject({
      kind: 'recorded',
      replayed: true,
      record: recorded,
    });
    expect(fetcher.mock.calls[0][0]).toBe(
      'http://station.test/api/tasks/task-1/room/agent-requests',
    );
    const write = fetcher.mock.calls[1];
    expect(write[0]).toBe('http://station.test/api/orchestration/delegations');
    expect(JSON.parse(String(write[1]?.body))).toEqual({
      prompt: input.prompt,
      target: {
        environment: { kind: 'current' },
        agent: executionAgentId
          ? {
              kind: 'agent-execution-override',
              agent: input.agentId,
              executionAgent: executionAgentId,
              expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
            }
          : input.agentId,
        ...(model ? { model } : {}),
        workspace: { kind: 'project', projectSlug: 'demo' },
      },
      clientTurnId: input.operationId,
      taskRoomRequest: {
        taskId: 'task-1',
        taskCreatedAt: incarnation,
        operationId: input.operationId,
      },
    });
  },
);

test('cross-Task history and mismatched acknowledgements are rejected rather than adopted', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    response({
      version: TASK_ROOM_WORK_VERSION,
      kind: 'available',
      records: [{ ...record, taskId: 'other-task' }],
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  await expect(
    fetchTaskRoomAgentRequests('http://station.test', 'task-1'),
  ).rejects.toThrow('does not support');
  fetcher.mockImplementation(async (url) =>
    String(url).endsWith('/agent-requests')
      ? response({
          version: TASK_ROOM_WORK_VERSION,
          kind: 'available',
          records: [],
        })
      : response({
          kind: 'recorded',
          record: { ...record, operationId: 'other-operation' },
          replayed: false,
        }),
  );
  await expect(
    submitTaskRoomAgentRequest(
      'http://station.test',
      'task-1',
      'demo',
      incarnation,
      input,
    ),
  ).rejects.toThrow('acknowledgement is unavailable');
});

test('context support is negotiated, the selected reference survives newer briefs, and mismatched receipts are rejected', async () => {
  const snapshot = {
    version: TASK_ROOM_CONTEXT_VERSION,
    digest: 'a'.repeat(64),
    title: 'Objective',
    description: '',
    documentRevision: 'revision-1',
    text: 'Selected brief.',
  };
  const intent = {
    ...input,
    context: { version: snapshot.version, digest: snapshot.digest },
  };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    response({
      version: TASK_ROOM_WORK_VERSION,
      kind: 'available',
      records: [],
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  await expect(
    submitTaskRoomAgentRequest(
      'http://station.test',
      'task-1',
      'demo',
      incarnation,
      intent,
    ),
  ).rejects.toBeInstanceOf(TaskRoomWorkNotSentError);
  expect(fetcher).toHaveBeenCalledOnce();
  fetcher.mockReset().mockImplementation(async (url) =>
    String(url).endsWith('/agent-requests')
      ? response({
          version: TASK_ROOM_WORK_VERSION,
          kind: 'available',
          records: [],
          contextVersion: TASK_ROOM_CONTEXT_VERSION,
          context: {
            ...snapshot,
            digest: 'b'.repeat(64),
            text: 'Newer brief.',
          },
        })
      : response({
          kind: 'recorded',
          replayed: true,
          record: { ...record, context: snapshot },
        }),
  );
  await expect(
    submitTaskRoomAgentRequest(
      'http://station.test',
      'task-1',
      'demo',
      incarnation,
      intent,
    ),
  ).resolves.toMatchObject({ kind: 'recorded', replayed: true });
  expect(
    JSON.parse(String(fetcher.mock.calls[1][1]?.body)).taskRoomRequest.context,
  ).toEqual(intent.context);
  fetcher.mockImplementation(async (url) =>
    String(url).endsWith('/agent-requests')
      ? response({
          version: TASK_ROOM_WORK_VERSION,
          kind: 'available',
          records: [],
          contextVersion: TASK_ROOM_CONTEXT_VERSION,
          context: snapshot,
        })
      : response({
          kind: 'recorded',
          replayed: true,
          record: {
            ...record,
            context: { ...snapshot, digest: 'b'.repeat(64) },
          },
        }),
  );
  await expect(
    submitTaskRoomAgentRequest(
      'http://station.test',
      'task-1',
      'demo',
      incarnation,
      intent,
    ),
  ).rejects.toThrow('acknowledgement');
});

const TASK_HOLDER = {
  place: { kind: 'task', id: 'task-2', title: 'Fix the total' },
} as const;
const CHAT_HOLDER = {
  name: 'Harbor Helper',
  waitsFor: 'approval',
  yours: true,
  place: { kind: 'chat', sessionId: 'session-7' },
} as const;

test.each([
  [
    { reason: 'folder-busy', holder: TASK_HOLDER, canStartAnyway: true },
    { reason: 'folder-busy', holder: TASK_HOLDER, canStartAnyway: true },
  ],
  [
    { reason: 'folder-busy', holder: CHAT_HOLDER },
    { reason: 'folder-busy', holder: CHAT_HOLDER },
  ],
  // What cannot be read is left out; the refusal itself still counts.
  [
    { reason: 'folder-busy', holder: { place: { kind: 'chat' } } },
    { reason: 'folder-busy' },
  ],
  // A Task the requester may not see is not named.
  [{ reason: 'folder-busy' }, { reason: 'folder-busy' }],
  [{ reason: 'not-started' }, { reason: 'not-started' }],
  [{ reason: 'own-copy' }, { reason: 'own-copy' }],
])(
  'a request that never reached its agent is a refusal: %j',
  async (sent, read) => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (url) =>
        String(url).endsWith('/agent-requests')
          ? response({
              version: TASK_ROOM_WORK_VERSION,
              kind: 'available',
              records: [],
            })
          : new Response(
              JSON.stringify({
                success: false,
                data: { kind: 'refused', ...sent },
              }),
              { status: 409 },
            ),
      ),
    );
    await expect(
      submitTaskRoomAgentRequest(
        'http://station.test',
        'task-1',
        'demo',
        incarnation,
        input,
      ),
    ).resolves.toEqual({ kind: 'refused', ...read });
  },
);

test('an explicit context refusal is not sent while a lost acknowledgement stays uncertain', async () => {
  const context = {
    version: TASK_ROOM_CONTEXT_VERSION,
    digest: 'a'.repeat(64),
  };
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) =>
    String(url).endsWith('/agent-requests')
      ? response({
          version: TASK_ROOM_WORK_VERSION,
          kind: 'available',
          records: [],
          contextVersion: TASK_ROOM_CONTEXT_VERSION,
          context: null,
        })
      : new Response(
          JSON.stringify({
            success: false,
            data: { kind: 'refused', reason: 'context' },
          }),
          { status: 409 },
        ),
  );
  vi.stubGlobal('fetch', fetcher);
  await expect(
    submitTaskRoomAgentRequest(
      'http://station.test',
      'task-1',
      'demo',
      incarnation,
      { ...input, context },
    ),
  ).rejects.toThrow('Nothing was sent');
  fetcher.mockImplementation(async (url) => {
    if (String(url).endsWith('/agent-requests'))
      return response({
        version: TASK_ROOM_WORK_VERSION,
        kind: 'available',
        records: [],
        contextVersion: TASK_ROOM_CONTEXT_VERSION,
        context: null,
      });
    throw new Error('lost acknowledgement');
  });
  await expect(
    submitTaskRoomAgentRequest(
      'http://station.test',
      'task-1',
      'demo',
      incarnation,
      { ...input, context },
    ),
  ).rejects.not.toBeInstanceOf(TaskRoomWorkNotSentError);
});

test('says that Station has the operation with other content', async () => {
  const refusal = { kind: 'refused', reason: 'conflict' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      String(url).endsWith('/agent-requests')
        ? response({
            version: TASK_ROOM_WORK_VERSION,
            kind: 'available',
            records: [],
          })
        : new Response(JSON.stringify({ success: false, data: refusal }), {
            status: 409,
          }),
    ),
  );
  await expect(
    submitTaskRoomAgentRequest(
      'http://station.test',
      'task-1',
      'demo',
      incarnation,
      input,
    ),
  ).resolves.toEqual(refusal);
});

test.each([
  '',
  'publication',
  `${shareId}&share=other`,
  shareId.replace('-', '_'),
  `g${shareId.slice(1)}`,
  { toString: () => shareId } as unknown as string,
])(
  'a shared request with invalid publication %j sends no request',
  async (invalid) => {
    sharedAuthority();
    const {
      fetchSharedTaskRoomCapabilities,
      fetchSharedTaskRoomRequests,
      fetchSharedTaskRoomResult,
      fetchSharedTaskRoomResults,
      submitSharedTaskRoomAgentRequest,
      withdrawSharedTaskRoomRequest,
      TaskRoomWorkProtocolError,
    } = await import('../client/task-room-work');
    const {
      TASK_ROOM_SHARED_WORK_VERSION,
      TASK_ROOM_SHARED_CONTEXT_VERSION,
      TASK_ROOM_SHARED_RESULT_VERSION,
    } = await import('@kontourai/station-contracts/task-room-work');
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);
    const base = 'http://station.test';
    const options = {
      shareId: invalid,
      requestScope: { apiBase: base, authorityKey: 'a' },
      isCurrent: () => true,
    };
    const task = {
      projectId: 'project',
      taskId: 'task',
      taskCreatedAt: incarnation,
    };
    const request = {
      version: TASK_ROOM_SHARED_WORK_VERSION,
      expectedActorId: 'actor',
      expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
      taskCreatedAt: incarnation,
      operationId: 'op',
      agentId: 'agent',
      modelId: 'model',
      context: {
        version: TASK_ROOM_SHARED_CONTEXT_VERSION,
        brief: { documentRevision: 'rev', digest: 'a'.repeat(64) },
        results: [],
      },
      prompt: 'Hello',
      target: { kind: 'new-thread' as const },
    };
    const reference = {
      ...task,
      conversationId: 'conversation',
      originSessionId: 'origin',
      version: TASK_ROOM_SHARED_RESULT_VERSION,
      sessionId: 'session',
      turnId: 'turn',
      sequence: 2,
      proposalDigest: 'a'.repeat(64),
      contentDigest: 'b'.repeat(64),
    };
    for (const write of [
      submitSharedTaskRoomAgentRequest,
      withdrawSharedTaskRoomRequest,
    ]) {
      await expect(write(base, task, request, options)).resolves.toEqual({
        kind: 'not-sent',
        reason: 'authority',
      });
    }
    await expect(
      fetchSharedTaskRoomCapabilities(base, task.taskId, options),
    ).rejects.toBeInstanceOf(TaskRoomWorkProtocolError);
    await expect(
      fetchSharedTaskRoomRequests(base, task, request, options),
    ).rejects.toBeInstanceOf(TaskRoomWorkProtocolError);
    await expect(
      fetchSharedTaskRoomResults(base, task, options),
    ).rejects.toBeInstanceOf(TaskRoomWorkProtocolError);
    await expect(
      fetchSharedTaskRoomResult(base, task, reference, options),
    ).rejects.toBeInstanceOf(TaskRoomWorkProtocolError);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test('guest requests stay on the browser origin and work without a Device resolver', async () => {
  const {
    fetchSharedTaskRoomCapabilities,
    fetchSharedTaskRoomResults,
    submitSharedTaskRoomAgentRequest,
    withdrawSharedTaskRoomRequest,
    TaskRoomWorkProtocolError,
  } = await import('@kontourai/station-sdk/client');
  const {
    TASK_ROOM_SHARED_WORK_VERSION: version,
    TASK_ROOM_SHARED_CONTEXT_VERSION: contextVersion,
    TASK_ROOM_SHARED_RESULT_VERSION: resultVersion,
  } = await import('@kontourai/station-contracts/task-room-work');
  const base = 'https://station.test';
  vi.stubGlobal('window', { location: { origin: base } });
  const task = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: incarnation,
  };
  const input = {
    version,
    expectedActorId: 'actor',
    taskCreatedAt: incarnation,
    operationId: 'op',
    agentId: 'agent',
    modelId: 'model',
    context: {
      version: contextVersion,
      brief: { documentRevision: 'rev', digest: 'a'.repeat(64) },
      results: [],
    },
    prompt: 'Hello',
    expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
    target: { kind: 'new-thread' as const },
  };
  const options = {
    authentication: 'omit' as const,
    shareId,
    isCurrent: () => true,
    signal: new AbortController().signal,
    timeoutMs: 15000,
  };
  const refusal = {
    version,
    kind: 'not-sent',
    reason: 'capacity',
    expectedActorId: 'actor',
    ...task,
    operationId: 'op',
    inputDigest:
      '8416356c9ea2f3f0df4072caec31023018a864c407952fd031f4dd2e451e2bf9',
  };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      response({
        version,
        kind: 'available',
        contextVersion,
        resultVersion,
        mode: 'model-only',
        nextTurn: 'durable',
        definitionBinding: 'required',
        agents: [
          {
            agentId: 'agent',
            definitionFingerprint: `sha256:${'a'.repeat(64)}`,
            modelIds: ['model'],
          },
        ],
        context: null,
      }),
    )
    .mockResolvedValueOnce(response(refusal))
    .mockResolvedValueOnce(response(refusal))
    .mockResolvedValueOnce(response([]));
  vi.stubGlobal('fetch', fetcher);
  for (const write of [
    submitSharedTaskRoomAgentRequest,
    withdrawSharedTaskRoomRequest,
  ]) {
    await expect(write(base, task, input, options)).resolves.toEqual({
      kind: 'not-sent',
      reason: 'capacity',
    });
  }
  await expect(
    fetchSharedTaskRoomResults(base, task, options),
  ).resolves.toEqual([]);
  expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual([
    'GET',
    'POST',
    'DELETE',
    'GET',
  ]);
  for (const [url, init] of fetcher.mock.calls) {
    expect(new URL(String(url)).origin).toBe(base);
    expect(new URL(String(url)).searchParams.get('share')).toBe(shareId);
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeDefined();
  }
  fetcher.mockClear();
  // A host-scoped request must still match a selected Device.
  await expect(
    fetchSharedTaskRoomCapabilities(base, task.taskId, {
      shareId,
      isCurrent: () => true,
      requestScope: { apiBase: base, authorityKey: 'unresolved' },
    }),
  ).resolves.toMatchObject({ kind: 'unavailable' });
  for (const destination of [
    'https://other.test',
    'http://station.test',
    `${base}:7443`,
    `${base}/nested`,
    `${base}@other.test`,
  ]) {
    await expect(
      submitSharedTaskRoomAgentRequest(destination, task, input, options),
    ).resolves.toEqual({ kind: 'not-sent', reason: 'authority' });
    await expect(
      fetchSharedTaskRoomResults(destination, task, options),
    ).rejects.toBeInstanceOf(TaskRoomWorkProtocolError);
  }
  for (const extra of [
    { headers: { Authorization: 'Bearer override' } },
    { headers: { 'X-Station-Test': 'override' } },
    { credential: 'override' },
    { credentialOrigin: base },
    { requireCredential: true },
    { requestScope: { apiBase: base, authorityKey: 'mixed' } },
  ]) {
    // Simulate an untyped caller adding conflicting options.
    const mixed = { ...options };
    Object.assign(mixed, extra);
    await expect(
      withdrawSharedTaskRoomRequest(base, task, input, mixed),
    ).resolves.toEqual({ kind: 'not-sent', reason: 'authority' });
  }
  vi.stubGlobal('window', undefined);
  await expect(
    fetchSharedTaskRoomResults(base, task, options),
  ).rejects.toBeInstanceOf(TaskRoomWorkProtocolError);
  expect(fetcher).not.toHaveBeenCalled();
});

test('shared discovery refuses unsupported hosts before POST', async () => {
  sharedAuthority();
  const { submitSharedTaskRoomAgentRequest } = await import(
    '../client/task-room-work'
  );
  const { TASK_ROOM_SHARED_WORK_VERSION, TASK_ROOM_SHARED_CONTEXT_VERSION } =
    await import('@kontourai/station-contracts/task-room-work');
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response('', { status: 404 }));
  vi.stubGlobal('fetch', fetcher);
  const outcome = await submitSharedTaskRoomAgentRequest(
    'http://station.test',
    { projectId: 'project', taskId: 'task', taskCreatedAt: incarnation },
    {
      version: TASK_ROOM_SHARED_WORK_VERSION,
      expectedActorId: 'actor',
      taskCreatedAt: incarnation,
      operationId: 'op',
      agentId: 'agent',
      modelId: 'model',
      context: {
        version: TASK_ROOM_SHARED_CONTEXT_VERSION,
        brief: { documentRevision: 'rev', digest: 'a'.repeat(64) },
        results: [],
      },
      prompt: 'Hello',
      expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
      target: { kind: 'new-thread' },
    },
    {
      shareId,
      requestScope: { apiBase: 'http://station.test', authorityKey: 'a' },
      isCurrent: () => true,
    },
  );
  expect(outcome.kind).toBe('not-sent');
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
});

test('shared acknowledgement binds intent and loss remains unconfirmed', async () => {
  sharedAuthority();
  const { submitSharedTaskRoomAgentRequest } = await import(
    '../client/task-room-work'
  );
  const {
    TASK_ROOM_SHARED_WORK_VERSION,
    TASK_ROOM_SHARED_CONTEXT_VERSION,
    TASK_ROOM_SHARED_RESULT_VERSION,
  } = await import('@kontourai/station-contracts/task-room-work');
  const scope = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: incarnation,
  };
  const input = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId: 'actor',
    taskCreatedAt: incarnation,
    operationId: 'op',
    agentId: 'agent',
    modelId: 'model',
    context: {
      version: TASK_ROOM_SHARED_CONTEXT_VERSION,
      brief: {
        documentRevision: 'rev',
        digest:
          'c8b4a62b09c7062ccdeedbddf83faf3e3ca772feaa15182d4671c07b65491384',
      },
      results: [],
    },
    prompt: 'Hello',
    expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
    target: { kind: 'new-thread' as const },
  };
  const brief = {
    version: TASK_ROOM_CONTEXT_VERSION,
    digest: 'c8b4a62b09c7062ccdeedbddf83faf3e3ca772feaa15182d4671c07b65491384',
    title: 'Title',
    description: '',
    documentRevision: 'rev',
    text: 'Brief',
  };
  const accepted = {
    kind: 'accepted',
    replayed: false,
    record: {
      version: TASK_ROOM_SHARED_WORK_VERSION,
      ...scope,
      operationId: 'op',
      requesterId: 'room-person',
      expectedActorId: 'actor',
      agentId: 'agent',
      modelId: 'model',
      inputDigest:
        '52f634863b9df67b32b73e4effc4b5c5b16158cfb7d113bdc50805ffcb41eedf',
      context: {
        version: TASK_ROOM_SHARED_CONTEXT_VERSION,
        digest: 'b'.repeat(64),
        brief,
        results: [],
      },
      target: input.target,
      thread: {
        ...scope,
        conversationId: 'conversation',
        originSessionId: 'session',
      },
      state: 'waiting',
    },
  };
  const capability = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    kind: 'available',
    contextVersion: TASK_ROOM_SHARED_CONTEXT_VERSION,
    resultVersion: TASK_ROOM_SHARED_RESULT_VERSION,
    mode: 'model-only',
    nextTurn: 'durable',
    definitionBinding: 'required',
    agents: [
      {
        agentId: 'agent',
        definitionFingerprint: `sha256:${'a'.repeat(64)}`,
        modelIds: ['model'],
      },
    ],
    context: brief,
  };
  let reply: unknown = accepted;
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    if (new URL(String(url)).pathname.endsWith('shared-capabilities'))
      return response(capability);
    if (reply === null) throw new Error('connection lost');
    return response(reply);
  });
  vi.stubGlobal('fetch', fetcher);
  const options = {
    shareId,
    requestScope: { apiBase: 'http://station.test', authorityKey: 'a' },
    isCurrent: () => true,
  };
  const pending = submitSharedTaskRoomAgentRequest(
    'http://station.test',
    scope,
    input,
    options,
  );
  options.shareId = '3ef43fc0-966a-4a41-ae28-0ad9d305799a';
  await expect(pending).resolves.toMatchObject({ kind: 'accepted' });
  const path = 'http://station.test/api/tasks/task/room/agent-requests/shared';
  expect(
    fetcher.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url]),
  ).toEqual([
    ['GET', `${path}-capabilities?share=${shareId}`],
    ['POST', `${path}?share=${shareId}`],
  ]);
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual(input);
  options.shareId = shareId;
  reply = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    records: [accepted.record],
  };
  const { fetchSharedTaskRoomRequests } = await import(
    '../client/task-room-work'
  );
  await expect(
    fetchSharedTaskRoomRequests('http://station.test', scope, input, options),
  ).resolves.toEqual([accepted.record]);
  expect(fetcher.mock.calls[2][0]).toBe(`${path}?share=${shareId}`);
  expect(fetcher.mock.calls[2][1]?.method ?? 'GET').toBe('GET');
  reply = { ...accepted, record: { ...accepted.record, state: 'refused' } };
  const { withdrawSharedTaskRoomRequest } = await import(
    '../client/task-room-work'
  );
  await expect(
    submitSharedTaskRoomAgentRequest(
      'http://station.test',
      scope,
      input,
      options,
    ),
  ).resolves.toMatchObject({ kind: 'accepted', record: { state: 'refused' } });
  await expect(
    withdrawSharedTaskRoomRequest('http://station.test', scope, input, options),
  ).resolves.toMatchObject({ kind: 'accepted', record: { state: 'refused' } });
  reply = {
    ...accepted,
    record: { ...accepted.record, inputDigest: 'c'.repeat(64) },
  };
  expect(
    (
      await submitSharedTaskRoomAgentRequest(
        'http://station.test',
        scope,
        input,
        options,
      )
    ).kind,
  ).toBe('unconfirmed');
  reply = {
    ...accepted,
    record: {
      ...accepted.record,
      context: {
        ...accepted.record.context,
        brief: { ...brief, text: 'Different brief' },
      },
    },
  };
  expect(
    (
      await submitSharedTaskRoomAgentRequest(
        'http://station.test',
        scope,
        input,
        options,
      )
    ).kind,
  ).toBe('unconfirmed');
  reply = { ...accepted, record: { ...accepted.record, taskId: 'other' } };
  expect(
    (
      await submitSharedTaskRoomAgentRequest(
        'http://station.test',
        scope,
        input,
        options,
      )
    ).kind,
  ).toBe('unconfirmed');
  reply = null;
  expect(
    await submitSharedTaskRoomAgentRequest(
      'http://station.test',
      scope,
      input,
      options,
    ),
  ).toEqual({ kind: 'unconfirmed', operationId: 'op', intent: input });
});

test('shared discovery propagates cancellation after dispatch and accepts an active signal', async () => {
  sharedAuthority();
  const { fetchSharedTaskRoomCapabilities } = await import(
    '../client/task-room-work'
  );
  const { TASK_ROOM_SHARED_WORK_VERSION } = await import(
    '@kontourai/station-contracts/task-room-work'
  );
  const controller = new AbortController();
  const cancellation = new DOMException('caller cancelled', 'AbortError');
  let dispatched!: () => void;
  const started = new Promise<void>((resolve) => {
    dispatched = resolve;
  });
  const fetcher = vi.fn<typeof fetch>().mockImplementation(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        dispatched();
        init?.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason),
          { once: true },
        );
      }),
  );
  vi.stubGlobal('fetch', fetcher);
  const options = {
    signal: controller.signal,
    shareId,
    requestScope: { apiBase: 'http://station.test', authorityKey: 'a' },
    isCurrent: () => true,
  };
  const pending = fetchSharedTaskRoomCapabilities(
    'http://station.test',
    'task',
    options,
  );
  await started;
  controller.abort(cancellation);
  await expect(pending).rejects.toBe(cancellation);
  expect(fetcher).toHaveBeenCalledOnce();
  fetcher.mockResolvedValueOnce(
    response({
      version: TASK_ROOM_SHARED_WORK_VERSION,
      kind: 'unavailable',
      reason: 'host',
    }),
  );
  const active = new AbortController();
  await expect(
    fetchSharedTaskRoomCapabilities('http://station.test', 'task', {
      ...options,
      signal: active.signal,
    }),
  ).resolves.toMatchObject({ kind: 'unavailable', reason: 'host' });
});

test('cancellation after shared POST remains unconfirmed', async () => {
  sharedAuthority();
  const { submitSharedTaskRoomAgentRequest } = await import(
    '../client/task-room-work'
  );
  const {
    TASK_ROOM_SHARED_WORK_VERSION,
    TASK_ROOM_SHARED_CONTEXT_VERSION,
    TASK_ROOM_SHARED_RESULT_VERSION,
  } = await import('@kontourai/station-contracts/task-room-work');
  const controller = new AbortController();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    if (new URL(String(url)).pathname.endsWith('shared-capabilities'))
      return response({
        version: TASK_ROOM_SHARED_WORK_VERSION,
        kind: 'available',
        contextVersion: TASK_ROOM_SHARED_CONTEXT_VERSION,
        resultVersion: TASK_ROOM_SHARED_RESULT_VERSION,
        mode: 'model-only',
        nextTurn: 'durable',
        definitionBinding: 'required',
        agents: [
          {
            agentId: 'agent',
            definitionFingerprint: `sha256:${'a'.repeat(64)}`,
            modelIds: ['model'],
          },
        ],
        context: null,
      });
    controller.abort(new Error('cancelled after dispatch'));
    throw new Error('lost response');
  });
  vi.stubGlobal('fetch', fetcher);
  const result = await submitSharedTaskRoomAgentRequest(
    'http://station.test',
    { projectId: 'project', taskId: 'task', taskCreatedAt: incarnation },
    {
      version: TASK_ROOM_SHARED_WORK_VERSION,
      expectedActorId: 'actor',
      taskCreatedAt: incarnation,
      operationId: 'op',
      agentId: 'agent',
      modelId: 'model',
      context: {
        version: TASK_ROOM_SHARED_CONTEXT_VERSION,
        brief: { documentRevision: 'rev', digest: 'a'.repeat(64) },
        results: [],
      },
      prompt: 'Hello',
      expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
      target: { kind: 'new-thread' },
    },
    {
      shareId,
      requestScope: { apiBase: 'http://station.test', authorityKey: 'a' },
      isCurrent: () => true,
      signal: controller.signal,
    },
  );
  expect(result).toMatchObject({
    kind: 'unconfirmed',
    operationId: 'op',
    intent: { operationId: 'op' },
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('shared lookup refuses a malformed record rather than reporting an empty result', async () => {
  sharedAuthority();
  const { fetchSharedTaskRoomRequests } = await import(
    '../client/task-room-work'
  );
  const { TASK_ROOM_SHARED_WORK_VERSION, TASK_ROOM_SHARED_CONTEXT_VERSION } =
    await import('@kontourai/station-contracts/task-room-work');
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response({ version: TASK_ROOM_SHARED_WORK_VERSION, records: [{}] }),
      ),
  );
  const scope = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: incarnation,
  };
  const request = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId: 'actor',
    taskCreatedAt: incarnation,
    operationId: 'op',
    agentId: 'agent',
    modelId: 'model',
    context: {
      version: TASK_ROOM_SHARED_CONTEXT_VERSION,
      brief: { documentRevision: 'rev', digest: 'a'.repeat(64) },
      results: [],
    },
    prompt: 'Hello',
    target: { kind: 'new-thread' as const },
  };
  await expect(
    fetchSharedTaskRoomRequests('http://station.test', scope, request, {
      shareId,
      requestScope: { apiBase: 'http://station.test', authorityKey: 'a' },
      isCurrent: () => true,
    }),
  ).rejects.toThrow('Invalid shared request record');
});

test('personal v1 context keeps accepting additive snapshot fields', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockResolvedValue(
      response({
        version: TASK_ROOM_WORK_VERSION,
        kind: 'available',
        records: [],
        contextVersion: TASK_ROOM_CONTEXT_VERSION,
        context: {
          version: TASK_ROOM_CONTEXT_VERSION,
          digest: 'a'.repeat(64),
          title: 'Title',
          description: '',
          documentRevision: 'rev',
          text: 'Brief',
          futureField: 'ignored',
        },
      }),
    ),
  );
  const result = await fetchTaskRoomAgentRequests(
    'http://station.test',
    'task',
  );
  expect(result.context?.documentRevision).toBe('rev');
});

test('shared withdrawal sends the frozen Task and intent preconditions', async () => {
  sharedAuthority();
  const { withdrawSharedTaskRoomRequest } = await import(
    '../client/task-room-work'
  );
  const { TASK_ROOM_SHARED_WORK_VERSION, TASK_ROOM_SHARED_CONTEXT_VERSION } =
    await import('@kontourai/station-contracts/task-room-work');
  const scope = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: incarnation,
  };
  const request = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId: 'actor',
    taskCreatedAt: incarnation,
    operationId: 'op',
    agentId: 'agent',
    modelId: 'model',
    context: {
      version: TASK_ROOM_SHARED_CONTEXT_VERSION,
      brief: { documentRevision: 'rev', digest: 'a'.repeat(64) },
      results: [],
    },
    prompt: 'Hello',
    target: { kind: 'new-thread' as const },
  };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({}));
  vi.stubGlobal('fetch', fetcher);
  const options = {
    shareId,
    requestScope: { apiBase: 'http://station.test', authorityKey: 'a' },
    isCurrent: () => true,
  };
  expect(
    (
      await withdrawSharedTaskRoomRequest(
        'http://station.test',
        scope,
        request,
        options,
      )
    ).kind,
  ).toBe('unconfirmed');
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][0]).toBe(
    `http://station.test/api/tasks/task/room/agent-requests/shared/op?share=${shareId}`,
  );
  expect(fetcher.mock.calls[0][1]?.method).toBe('DELETE');
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId: 'actor',
    ...scope,
    operationId: 'op',
    inputDigest:
      '9abed33a631e3318fa62e61c14fa6eb35a859f0eb980a1e3623e2c6ca459e4f2',
  });
  expect(
    (
      await withdrawSharedTaskRoomRequest(
        'http://station.test',
        { ...scope, taskCreatedAt: '2020-01-01T00:00:00.000Z' },
        request,
        options,
      )
    ).kind,
  ).toBe('not-sent');
  expect(fetcher).toHaveBeenCalledOnce();
});

test('the public client discovers only same-Task published references and verifies each answer separately', async () => {
  sharedAuthority();
  const { fetchSharedTaskRoomResults, fetchSharedTaskRoomResult } =
    await import('@kontourai/station-sdk/client');
  const { TASK_ROOM_SHARED_RESULT_VERSION } = await import(
    '@kontourai/station-contracts/task-room-work'
  );
  const base = 'http://station.test';
  const task = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: incarnation,
  };
  const reference = {
    ...task,
    conversationId: 'conversation',
    originSessionId: 'origin',
    version: TASK_ROOM_SHARED_RESULT_VERSION,
    sessionId: 'session',
    turnId: 'turn',
    sequence: 2,
    proposalDigest: 'a'.repeat(64),
    contentDigest:
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
  };
  const summary = {
    agentId: 'agent',
    modelId: 'model',
    requesterId: 'teammate',
    reference,
  };
  let current = true;
  const options = {
    shareId,
    requestScope: { apiBase: base, authorityKey: 'a' },
    isCurrent: () => current,
  };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response([summary]))
    .mockResolvedValueOnce(response({ reference, markdown: 'hello' }));
  vi.stubGlobal('fetch', fetcher);
  const originalTask = { ...task };
  const discovery = fetchSharedTaskRoomResults(base, task, options);
  task.projectId = 'other';
  const publications = await discovery;
  expect(publications).toEqual([summary]);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][0]).toBe(
    `${base}/api/tasks/task/room/agent-results/shared?share=${shareId}`,
  );
  expect(fetcher.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
  await expect(
    fetchSharedTaskRoomResult(
      base,
      originalTask,
      publications[0].reference,
      options,
    ),
  ).resolves.toBe('hello');
  for (const invalid of [
    { ...summary, prompt: 'private' },
    { ...summary, agentId: ' ' },
    { ...summary, modelId: 'x'.repeat(513) },
    { ...summary, requesterId: 'private\nidentity' },
    ...[
      { projectId: 'other' },
      { taskId: 'other' },
      { taskCreatedAt: '2025-01-01T00:00:00.000Z' },
      { sequence: 0 },
      { contentDigest: 'invalid' },
      { prompt: 'private' },
    ].map((change) => ({ ...summary, reference: { ...reference, ...change } })),
  ]) {
    fetcher.mockResolvedValueOnce(response([summary, invalid]));
    await expect(
      fetchSharedTaskRoomResults(base, originalTask, options),
    ).rejects.toThrow('Invalid shared result list');
  }
  fetcher.mockResolvedValueOnce(response([]));
  await expect(
    fetchSharedTaskRoomResults(base, originalTask, options),
  ).resolves.toEqual([]);
  fetcher.mockImplementationOnce(async () => {
    current = false;
    return response([summary]);
  });
  await expect(
    fetchSharedTaskRoomResults(base, originalTask, options),
  ).rejects.toThrow('connection changed');
});

test('public decision reads and writes stay bound to the Task, selected publication and human approver', async () => {
  sharedAuthority();
  const { fetchSharedAnswerDecisions, acceptSharedAnswer } = await import(
    '@kontourai/station-sdk/client'
  );
  const base = 'http://station.test';
  const task = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: incarnation,
  };
  const reference = {
    ...task,
    version: TASK_ROOM_SHARED_RESULT_VERSION,
    conversationId: 'conversation',
    originSessionId: 'origin',
    sessionId: 'session',
    turnId: 'turn',
    sequence: 2,
    proposalDigest: 'a'.repeat(64),
    contentDigest: 'b'.repeat(64),
  } as const;
  const receipt = { reference, approverId: 'bob', acceptedAt: incarnation };
  let current = true;
  const options = {
    shareId,
    requestScope: { apiBase: base, authorityKey: 'a' },
    isCurrent: () => current,
  };
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const read = () => fetchSharedAnswerDecisions(base, task, options);
  const accept = () => acceptSharedAnswer(base, reference, 'bob', options);
  fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(read()).resolves.toBeNull();
  fetcher.mockResolvedValueOnce(response(receipt));
  await expect(accept()).resolves.toEqual(receipt);
  const [url, init] = fetcher.mock.calls[1];
  expect(url).toBe(
    `${base}/api/tasks/task/room/agent-decisions/shared?share=${shareId}`,
  );
  expect(init?.method).toBe('POST');
  expect(JSON.parse(String(init?.body))).toEqual({
    expectedActorId: 'bob',
    reference,
  });
  for (const change of [
    { approverId: 'alice' },
    { reference: { ...reference, contentDigest: 'c'.repeat(64) } },
    { reference: { ...reference, turnId: 'other' } },
    { prompt: 'private' },
  ]) {
    fetcher.mockResolvedValueOnce(response({ ...receipt, ...change }));
    await expect(accept()).rejects.toThrow('Unconfirmed answer decision');
  }
  const accepted = [
    { ...receipt, reference: { ...reference, taskId: 'other' } },
  ];
  fetcher.mockResolvedValueOnce(response({ canApprove: true, accepted }));
  await expect(read()).rejects.toThrow('Invalid shared answer decisions');
  fetcher.mockImplementationOnce(async () => {
    current = false;
    return response(receipt);
  });
  await expect(accept()).rejects.toThrow('connection changed');
});

test('shared result uses the captured publication reference throughout a delayed read', async () => {
  sharedAuthority();
  const { fetchSharedTaskRoomResult } = await import(
    '../client/task-room-work'
  );
  const { TASK_ROOM_SHARED_RESULT_VERSION } = await import(
    '@kontourai/station-contracts/task-room-work'
  );
  const scope = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: incarnation,
  };
  const reference = {
    ...scope,
    conversationId: 'conversation',
    originSessionId: 'origin',
    version: TASK_ROOM_SHARED_RESULT_VERSION,
    sessionId: 'session',
    turnId: 'turn',
    sequence: 2,
    proposalDigest: 'a'.repeat(64),
    contentDigest:
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
  };
  const original = structuredClone(reference);
  let deliver!: (value: Response) => void;
  let dispatched!: () => void;
  const started = new Promise<void>((resolve) => {
    dispatched = resolve;
  });
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() => {
    dispatched();
    return new Promise<Response>((resolve) => {
      deliver = resolve;
    });
  });
  vi.stubGlobal('fetch', fetcher);
  const options = {
    shareId,
    requestScope: { apiBase: 'http://station.test', authorityKey: 'a' },
    isCurrent: () => true,
  };
  const pending = fetchSharedTaskRoomResult(
    'http://station.test',
    scope,
    reference,
    options,
  );
  await started;
  scope.taskId = 'other';
  reference.taskId = 'other';
  reference.contentDigest = 'b'.repeat(64);
  deliver(response({ reference: original, markdown: 'hello' }));
  await expect(pending).resolves.toBe('hello');
  const resultUrl = new URL(String(fetcher.mock.calls[0][0]));
  expect(resultUrl.pathname).toBe(
    '/api/tasks/task/room/agent-results/session/turn',
  );
  expect([...resultUrl.searchParams]).toEqual([
    ['share', shareId],
    ['sequence', '2'],
    ['proposalDigest', original.proposalDigest],
    ['contentDigest', original.contentDigest],
  ]);
  await expect(
    fetchSharedTaskRoomResult('http://station.test', scope, original, options),
  ).rejects.toThrow('Invalid shared result reference');
  let deliverChanged!: (value: Response) => void;
  let startChanged!: () => void;
  const changedStarted = new Promise<void>((resolve) => {
    startChanged = resolve;
  });
  fetcher.mockImplementationOnce(() => {
    startChanged();
    return new Promise<Response>((resolve) => {
      deliverChanged = resolve;
    });
  });
  const mutable = structuredClone(original);
  const task = { ...scope, taskId: 'task' };
  const retargeted = fetchSharedTaskRoomResult(
    'http://station.test',
    task,
    mutable,
    options,
  );
  await changedStarted;
  task.taskId = 'other';
  mutable.taskId = 'other';
  mutable.contentDigest =
    'd67e2e944994496c8d8ec76eed0cf9f09679448d584b532bebf941852a37f5ed';
  deliverChanged(response({ reference: mutable, markdown: 'changed' }));
  await expect(retargeted).rejects.toThrow('Invalid shared result');
  fetcher.mockResolvedValueOnce(
    response({ reference: original, markdown: 'changed' }),
  );
  await expect(
    fetchSharedTaskRoomResult(
      'http://station.test',
      { ...scope, taskId: 'task' },
      original,
      options,
    ),
  ).rejects.toThrow('digest mismatch');
});

test('shared submit and withdrawal accept only exact current refusal attestations', async () => {
  sharedAuthority();
  const { submitSharedTaskRoomAgentRequest, withdrawSharedTaskRoomRequest } =
    await import('../client/task-room-work');
  const {
    TASK_ROOM_SHARED_WORK_VERSION,
    TASK_ROOM_SHARED_CONTEXT_VERSION,
    TASK_ROOM_SHARED_RESULT_VERSION,
  } = await import('@kontourai/station-contracts/task-room-work');
  const scope = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: incarnation,
  };
  const input = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId: 'actor',
    taskCreatedAt: incarnation,
    operationId: 'op',
    agentId: 'agent',
    modelId: 'model',
    context: {
      version: TASK_ROOM_SHARED_CONTEXT_VERSION,
      brief: { documentRevision: 'rev', digest: 'a'.repeat(64) },
      results: [],
    },
    prompt: 'Hello',
    expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
    target: { kind: 'new-thread' as const },
  };
  const refusal = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    kind: 'not-sent',
    reason: 'capacity',
    expectedActorId: 'actor',
    ...scope,
    operationId: 'op',
    inputDigest:
      '8416356c9ea2f3f0df4072caec31023018a864c407952fd031f4dd2e451e2bf9',
  };
  const capability = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    kind: 'available',
    contextVersion: TASK_ROOM_SHARED_CONTEXT_VERSION,
    resultVersion: TASK_ROOM_SHARED_RESULT_VERSION,
    mode: 'model-only',
    nextTurn: 'durable',
    definitionBinding: 'required',
    agents: [
      {
        agentId: 'agent',
        definitionFingerprint: `sha256:${'a'.repeat(64)}`,
        modelIds: ['model'],
      },
    ],
    context: null,
  };
  let reply: unknown = refusal;
  let current = true;
  let drift = false;
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    if (new URL(String(url)).pathname.endsWith('shared-capabilities'))
      return response(capability);
    if (reply === null) throw new Error('lost acknowledgement');
    if (drift) current = false;
    return response(reply);
  });
  vi.stubGlobal('fetch', fetcher);
  const options = {
    shareId,
    requestScope: { apiBase: 'http://station.test', authorityKey: 'a' },
    isCurrent: () => current,
  };
  const { definitionBinding: _marker, ...legacy } = capability;
  fetcher.mockResolvedValueOnce(response(legacy));
  for (const choice of [
    input,
    { ...input, expectedDefinitionFingerprint: `sha256:${'b'.repeat(64)}` },
  ]) {
    await expect(
      submitSharedTaskRoomAgentRequest(
        'http://station.test',
        scope,
        choice,
        options,
      ),
    ).resolves.toEqual({
      kind: 'not-sent',
      reason: 'unavailable',
    });
  }
  expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual([
    'GET',
    'GET',
  ]);
  for (const call of [
    submitSharedTaskRoomAgentRequest,
    withdrawSharedTaskRoomRequest,
  ]) {
    reply = refusal;
    await expect(
      call('http://station.test', scope, input, options),
    ).resolves.toEqual({ kind: 'not-sent', reason: 'capacity' });
    reply = null;
    await expect(
      call('http://station.test', scope, input, options),
    ).resolves.toMatchObject({ kind: 'unconfirmed', operationId: 'op' });
    reply = refusal;
    drift = true;
    await expect(
      call('http://station.test', scope, input, options),
    ).resolves.toMatchObject({ kind: 'unconfirmed', operationId: 'op' });
    current = true;
    drift = false;
    for (const bad of [
      { ...refusal, expectedActorId: 'other' },
      { ...refusal, projectId: 'other' },
      { ...refusal, taskId: 'other' },
      { ...refusal, taskCreatedAt: '2020-01-01T00:00:00.000Z' },
      { ...refusal, operationId: 'other' },
      { ...refusal, inputDigest: 'b'.repeat(64) },
      { ...refusal, reason: 'future' },
      { ...refusal, version: 'future' },
      { ...refusal, extra: true },
    ]) {
      reply = bad;
      await expect(
        call('http://station.test', scope, input, options),
      ).resolves.toMatchObject({ kind: 'unconfirmed', operationId: 'op' });
    }
    const controller = new AbortController();
    let dispatched!: () => void;
    const started = new Promise<void>((resolve) => {
      dispatched = resolve;
    });
    fetcher.mockImplementation((url, init) => {
      if (new URL(String(url)).pathname.endsWith('shared-capabilities'))
        return Promise.resolve(response(capability));
      dispatched();
      return new Promise((_resolve, reject) =>
        init?.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason),
          { once: true },
        ),
      );
    });
    const pending = call('http://station.test', scope, input, {
      ...options,
      signal: controller.signal,
    });
    await started;
    controller.abort(new DOMException('cancelled', 'AbortError'));
    await expect(pending).resolves.toMatchObject({
      kind: 'unconfirmed',
      operationId: 'op',
    });
    fetcher.mockImplementation(async (url) => {
      if (new URL(String(url)).pathname.endsWith('shared-capabilities'))
        return response(capability);
      if (reply === null) throw new Error('lost acknowledgement');
      if (drift) current = false;
      return response(reply);
    });
  }
});

test('shared submit captures original authority across capability and digest', async () => {
  const { submitSharedTaskRoomAgentRequest } = await import(
    '../client/task-room-work'
  );
  const {
    TASK_ROOM_SHARED_WORK_VERSION,
    TASK_ROOM_SHARED_CONTEXT_VERSION,
    TASK_ROOM_SHARED_RESULT_VERSION,
  } = await import('@kontourai/station-contracts/task-room-work');
  let authority = 'a';
  const currentA = () => authority === 'a';
  setClientCredentialResolver(() => ({
    origin: 'http://station.test',
    credential: 'test',
    requestAuthority: {
      apiBase: 'http://station.test',
      authorityKey: authority,
      isCurrent: () => true,
    },
  }));
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    response({
      version: TASK_ROOM_SHARED_WORK_VERSION,
      kind: 'available',
      contextVersion: TASK_ROOM_SHARED_CONTEXT_VERSION,
      resultVersion: TASK_ROOM_SHARED_RESULT_VERSION,
      mode: 'model-only',
      nextTurn: 'durable',
      definitionBinding: 'required',
      agents: [
        {
          agentId: 'agent',
          definitionFingerprint: `sha256:${'a'.repeat(64)}`,
          modelIds: ['model'],
        },
      ],
      context: null,
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const actualDigest = crypto.subtle.digest.bind(crypto.subtle);
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const spy = vi
    .spyOn(crypto.subtle, 'digest')
    .mockImplementation(async (...args) => {
      started();
      await gate;
      return actualDigest(...args);
    });
  const options = {
    shareId,
    requestScope: { apiBase: 'http://station.test', authorityKey: 'a' },
    isCurrent: currentA,
  };
  const scope = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: incarnation,
  };
  const input = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId: 'actor',
    taskCreatedAt: incarnation,
    operationId: 'op',
    agentId: 'agent',
    modelId: 'model',
    context: {
      version: TASK_ROOM_SHARED_CONTEXT_VERSION,
      brief: { documentRevision: 'rev', digest: 'a'.repeat(64) },
      results: [],
    },
    prompt: 'Hello',
    expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
    target: { kind: 'new-thread' as const },
  };
  try {
    const pending = submitSharedTaskRoomAgentRequest(
      'http://station.test',
      scope,
      input,
      options,
    );
    await waiting;
    authority = 'b';
    options.requestScope.authorityKey = 'b';
    options.isCurrent = () => true;
    release();
    await expect(pending).resolves.toEqual({
      kind: 'not-sent',
      reason: 'authority',
    });
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    spy.mockRestore();
  }
});

test('shared result retains original currentness while hashing and the original signal while reading', async () => {
  sharedAuthority();
  const { fetchSharedTaskRoomResult } = await import(
    '../client/task-room-work'
  );
  const { TASK_ROOM_SHARED_RESULT_VERSION } = await import(
    '@kontourai/station-contracts/task-room-work'
  );
  const scope = {
    projectId: 'project',
    taskId: 'task',
    taskCreatedAt: incarnation,
  };
  const reference = {
    ...scope,
    conversationId: 'conversation',
    originSessionId: 'origin',
    version: TASK_ROOM_SHARED_RESULT_VERSION,
    sessionId: 'session',
    turnId: 'turn',
    sequence: 2,
    proposalDigest: 'a'.repeat(64),
    contentDigest:
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
  };
  let current = true;
  const originalSignal = new AbortController();
  const options = {
    shareId,
    requestScope: { apiBase: 'http://station.test', authorityKey: 'a' },
    isCurrent: () => current,
    signal: originalSignal.signal,
  };
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ reference, markdown: 'hello' })),
  );
  const actualDigest = crypto.subtle.digest.bind(crypto.subtle);
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const spy = vi
    .spyOn(crypto.subtle, 'digest')
    .mockImplementation(async (...args) => {
      started();
      await gate;
      return actualDigest(...args);
    });
  try {
    const pending = fetchSharedTaskRoomResult(
      'http://station.test',
      scope,
      reference,
      options,
    );
    await waiting;
    current = false;
    options.requestScope.authorityKey = 'b';
    options.isCurrent = () => true;
    options.signal = new AbortController().signal;
    release();
    await expect(pending).rejects.toThrow('connection changed');
  } finally {
    spy.mockRestore();
  }
  current = true;
  const controller = new AbortController();
  const cancellation = new DOMException('cancel result', 'AbortError');
  options.requestScope.authorityKey = 'a';
  options.isCurrent = () => current;
  options.signal = controller.signal;
  let dispatched!: () => void;
  const startedFetch = new Promise<void>((resolve) => {
    dispatched = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          dispatched();
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason),
            { once: true },
          );
        }),
    ),
  );
  const pending = fetchSharedTaskRoomResult(
    'http://station.test',
    scope,
    reference,
    options,
  );
  await startedFetch;
  options.signal = new AbortController().signal;
  controller.abort(cancellation);
  await expect(pending).rejects.toBe(cancellation);
});
