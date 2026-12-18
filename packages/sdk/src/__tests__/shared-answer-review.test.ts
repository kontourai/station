import { TASK_ROOM_SHARED_RESULT_VERSION } from '@kontourai/station-contracts/task-room-work';
import { TaskRoomWorkProtocolError } from '@kontourai/station-sdk/client';
import {
  appendSharedAnswerReview,
  createSharedAnswerReview,
  fetchSharedAnswerReview,
} from '@kontourai/station-sdk/shared-answer-review';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';

const base = 'https://station.test';
const actorId = 'station:member/André';
const shareId = 'ffeb2d01-b180-47cb-8e72-7e683fc99aea';
const threadId = '87733de9-6845-49fc-a3fc-b71b6dcbc01e';
const options = {
  shareId,
  authentication: 'omit',
  isCurrent: () => true,
} as const;
const task = {
  projectId: 'p',
  taskId: 'launch',
  taskCreatedAt: '2026-11-01T00:00:00.000Z',
};
const reference = {
  ...task,
  version: TASK_ROOM_SHARED_RESULT_VERSION,
  conversationId: 'chat',
  originSessionId: 'session',
  sessionId: 'session',
  turnId: 'turn',
  sequence: 2,
  proposalDigest: 'a'.repeat(64),
  contentDigest: 'b'.repeat(64),
} as const;
const target = [base, task, reference, actorId] as const;
const author = { actorId, createdAt: '2026-12-01T12:34:00.000Z' };
const anchor = { kind: 'whole' } as const;
const comment = { ...author, kind: 'comment', body: 'Change the date' };
const thread = { threadId, state: 'open', anchor, events: [comment] };
const input = { anchor, body: comment.body, operationId: 'create' };
const resolve = {
  kind: 'resolved',
  operationId: 'resolve',
  reason: 'Done',
} as const;
const resolved = {
  ...thread,
  state: 'resolved',
  events: [comment, { ...author, kind: 'resolved', reason: 'Done' }],
};
const ok = (data: unknown) => Response.json({ success: true, data });
const transport = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal('window', { location: { origin: base } });
  vi.stubGlobal('fetch', transport);
});
afterEach(() => {
  setClientCredentialResolver(undefined);
  transport.mockReset();
  vi.unstubAllGlobals();
});

test('the signed-in account reads, comments and resolves on the same exact answer without ambient credentials', async () => {
  const resolver = vi.fn(() => ({ origin: base, credential: 'paired-host' }));
  setClientCredentialResolver(resolver);
  transport
    .mockResolvedValueOnce(ok({ reference, threads: [thread] }))
    .mockResolvedValueOnce(ok({ reference, thread }))
    .mockResolvedValueOnce(ok({ reference, thread: resolved }));
  expect(await fetchSharedAnswerReview(...target, options)).toEqual([thread]);
  expect(await createSharedAnswerReview(...target, input, options)).toEqual(
    thread,
  );
  expect(
    await appendSharedAnswerReview(...target, threadId, resolve, options),
  ).toEqual(resolved);
  expect(transport).toHaveBeenCalledTimes(3);
  for (const [i, [url, init]] of transport.mock.calls.entries()) {
    expect(url).toBe(
      `${base}/api/tasks/launch/room/agent-results/session/turn/review${i === 2 ? `/${threadId}` : ''}?share=${shareId}&sequence=2&proposalDigest=${reference.proposalDigest}&contentDigest=${reference.contentDigest}`,
    );
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('X-Station-Review-Actor')).toBe(
      encodeURIComponent(actorId),
    );
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    if (i) {
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual(i === 1 ? input : resolve);
    } else expect(init?.body).toBeUndefined();
  }
});

test('stale or mismatched account, publication, thread and action fail before dispatch', async () => {
  const extra = { ...input, actorId };
  for (const result of [
    fetchSharedAnswerReview(...target, { ...options, isCurrent: () => false }),
    fetchSharedAnswerReview(...target, { ...options, shareId: '' }),
    fetchSharedAnswerReview(
      'https://another.test',
      task,
      reference,
      actorId,
      options,
    ),
    fetchSharedAnswerReview(
      base,
      task,
      { ...reference, taskId: 'other' },
      actorId,
      options,
    ),
    fetchSharedAnswerReview(...target, {
      ...options,
      requestScope: { apiBase: base, authorityKey: 'host' },
      authentication: 'required',
    }),
    createSharedAnswerReview(...target, extra, options),
    appendSharedAnswerReview(...target, '..', resolve, options),
    appendSharedAnswerReview(
      ...target,
      threadId,
      { ...resolve, reason: '' },
      options,
    ),
  ])
    await expect(result).rejects.toThrow(TaskRoomWorkProtocolError);
  expect(transport).not.toHaveBeenCalled();
});

test('preview refusal and account change after dispatch never become an empty review', async () => {
  transport.mockResolvedValueOnce(
    Response.json(
      {
        success: false,
        code: 'feature_preview_disabled',
        previewId: 'task-review',
        error: 'Off',
      },
      { status: 404 },
    ),
  );
  await expect(
    fetchSharedAnswerReview(...target, options),
  ).rejects.toMatchObject({
    status: 404,
    code: 'feature_preview_disabled',
    previewId: 'task-review',
  });
  let current = true;
  transport.mockImplementationOnce(async () => {
    current = false;
    return ok({ reference, threads: [thread] });
  });
  await expect(
    fetchSharedAnswerReview(...target, {
      ...options,
      isCurrent: () => current,
    }),
  ).rejects.toThrow(TaskRoomWorkProtocolError);
});

test.each([
  { reference: { ...reference, sequence: 1 }, threads: [thread] },
  { reference, threads: [thread, thread] },
  {
    reference,
    threads: [{ ...thread, events: [{ ...comment, actorId: '' }] }],
  },
  {
    reference,
    threads: [{ ...thread, events: [{ ...comment, privatePrompt: 'no' }] }],
  },
  { reference, threads: [{ ...thread, state: 'resolved' }] },
  {
    reference,
    threads: [
      { ...thread, anchor: { kind: 'block', startLine: 1, endLine: 3 } },
    ],
  },
])('rejects a malformed or unrelated review %#', async (data) => {
  transport.mockResolvedValueOnce(ok(data));
  await expect(fetchSharedAnswerReview(...target, options)).rejects.toThrow(
    TaskRoomWorkProtocolError,
  );
});

test('uncertain writes are never automatically replayed, including wrong answer, author, thread or action', async () => {
  transport
    .mockResolvedValueOnce(
      ok({
        reference: { ...reference, contentDigest: 'd'.repeat(64) },
        thread,
      }),
    )
    .mockResolvedValueOnce(
      ok({
        reference,
        thread: { ...thread, events: [{ ...comment, actorId: 'other' }] },
      }),
    )
    .mockResolvedValueOnce(
      ok({ reference, thread: { ...resolved, threadId: shareId } }),
    )
    .mockResolvedValueOnce(ok({ reference, thread }))
    .mockRejectedValueOnce(new Error('lost response'));
  for (const write of [
    () => createSharedAnswerReview(...target, input, options),
    () => appendSharedAnswerReview(...target, threadId, resolve, options),
  ]) {
    await expect(write()).rejects.toThrow(TaskRoomWorkProtocolError);
    await expect(write()).rejects.toThrow(TaskRoomWorkProtocolError);
  }
  await expect(
    createSharedAnswerReview(...target, input, options),
  ).rejects.toThrow('lost response');
  expect(transport).toHaveBeenCalledTimes(5);
});

const revision = {
  ...reference,
  sequence: 3,
  turnId: 'revised',
  proposalDigest: 'c'.repeat(64),
  contentDigest: 'd'.repeat(64),
};
const reply = {
  reference: revision,
  agentId: 'editor',
  requesterId: actorId,
  ordinals: [1],
};
test('published replies remain separate from human history, even after resolution', async () => {
  const result = { ...resolved, agentReplies: [reply] };
  transport.mockResolvedValueOnce(ok({ reference, threads: [result] }));
  expect(await fetchSharedAnswerReview(...target, options)).toEqual([result]);
});

test.each(
  [
    [reply, reply],
    [{ ...reply, reference }],
    [
      {
        ...reply,
        reference: { ...revision, taskCreatedAt: '2026-11-02T00:00:00.000Z' },
      },
    ],
    [{ ...reply, reference: { ...revision, projectId: 'another' } }],
    [{ ...reply, reference: { ...revision, taskId: 'another' } }],
    [{ ...reply, reference: { ...revision, originSessionId: 'another' } }],
    [{ ...reply, reference: { ...revision, conversationId: 'another' } }],
    [{ ...reply, reference: { ...revision, sequence: 1 } }],
    [{ ...reply, reference: { ...revision, turnId: reference.turnId } }],
    [{ ...reply, reference: { ...revision, contentDigest: 'invalid' } }],
    [{ ...reply, ordinals: [] }],
    [{ ...reply, ordinals: [1, 1] }],
    [{ ...reply, ordinals: [2] }],
    [{ ...reply, ordinals: [3] }],
    [{ ...reply, requesterId: '' }],
    [{ ...reply, prompt: 'private' }],
  ].map((agentReplies) => ({ agentReplies })),
)(
  'rejects forged, ambiguous or non-comment reply links %#',
  async ({ agentReplies }) => {
    transport.mockResolvedValueOnce(
      ok({ reference, threads: [{ ...resolved, agentReplies }] }),
    );
    await expect(fetchSharedAnswerReview(...target, options)).rejects.toThrow(
      TaskRoomWorkProtocolError,
    );
  },
);
