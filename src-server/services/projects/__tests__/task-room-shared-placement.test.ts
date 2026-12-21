import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  isSharedThreadRef,
  type SharedAgentRequest,
  type SharedResultRef,
  type SharedThreadRef,
  type SharedWithdrawalCommand,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  TASK_ROOM_SHARED_RESULT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import { expect, test, vi } from 'vitest';
import { z } from 'zod/v3';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createTaskRoomContext } from '../task-room-context.js';
import type { SharedAdvanceRequest } from '../task-room-shared-placement.js';
import { TaskRoomWorkModule } from '../task-room-work-module.js';

const makeTempDir = trackTempDirs();
const freshFile = () => join(makeTempDir('shared-placement-'), 'work.json');
const task = {
  projectId: 'project',
  taskId: 'task',
  taskCreatedAt: '2026-11-01T10:00:00.000Z',
};
const thread = {
  ...task,
  conversationId: 'conversation',
  originSessionId: 'origin',
};
const schema = z
  .object({
    actorId: z.string(),
    shareId: z.string(),
    agent: z.object({ generation: z.number() }).strict(),
    compute: z.object({ generation: z.number() }).strict(),
    definitionFingerprint: z.string(),
    computeDigest: z.string(),
    thread: z.custom<SharedThreadRef>(isSharedThreadRef),
    standing: z.object({ revision: z.number() }).strict(),
  })
  .strict();
type Binding = z.infer<typeof schema>;
type Action = SharedAdvanceRequest<Binding>['action'];
const validBinding = (value: unknown): value is Binding =>
  schema.safeParse(value).success;
const authoritative = () => true;
const place = { kind: 'place', readPublished: async () => undefined } as const;

async function reserve(
  file: string,
  operationId: string,
  actorId = 'alice',
  target = thread,
  overrides: Partial<Binding> = {},
) {
  const binding = {
    actorId,
    shareId: 'share',
    thread: target,
    standing: { revision: 1 },
    agent: { generation: 1 },
    compute: { generation: 1 },
    definitionFingerprint: `sha256:${'a'.repeat(64)}`,
    computeDigest: 'provider',
    ...overrides,
  };
  const task = {
    projectId: target.projectId,
    taskId: target.taskId,
    taskCreatedAt: target.taskCreatedAt,
  };
  const brief = createTaskRoomContext(task, {
    title: 'Task',
    description: '',
    documentRevision: 'rev1',
    text: 'published brief',
  })!;
  const intent: SharedAgentRequest = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId: actorId,
    taskCreatedAt: task.taskCreatedAt,
    operationId,
    agentId: 'editor',
    modelId: 'approved',
    expectedDefinitionFingerprint: binding.definitionFingerprint,
    prompt: 'Refine the analysis',
    target: { kind: 'thread', thread: target },
    context: {
      version: TASK_ROOM_SHARED_CONTEXT_VERSION,
      brief: { digest: brief.digest, documentRevision: brief.documentRevision },
      results: [],
    },
  };
  const current = (value: Binding, input: SharedAgentRequest) =>
    value.actorId === actorId &&
    value.standing.revision === 1 &&
    input.operationId === operationId;
  const replay = () =>
    new TaskRoomWorkModule(file).reserveShared({
      task,
      actorId,
      intent,
      validBinding,
      capture: async () => binding,
      current,
      readContext: async () => ({ brief, results: [] }),
    });
  const receipt = await replay();
  if (receipt.kind !== 'reserved')
    throw Object.assign(new Error('Reservation failed'), { receipt });
  const command: SharedWithdrawalCommand = {
    version: intent.version,
    ...task,
    expectedActorId: actorId,
    operationId,
    inputDigest: receipt.inputDigest,
  };
  const advance = (
    action: Action,
    options: Partial<SharedAdvanceRequest<Binding>> = {},
  ) =>
    new TaskRoomWorkModule(file).advanceShared({
      command,
      current,
      validBinding,
      action,
      ...options,
    });
  return { command, advance, replay };
}

function publish(markdown: string, sequence = 1) {
  const reference: SharedResultRef = {
    ...thread,
    version: TASK_ROOM_SHARED_RESULT_VERSION,
    sessionId: 'answer-session',
    turnId: `turn-${sequence}`,
    sequence,
    contentDigest: createHash('sha256').update(markdown).digest('hex'),
    proposalDigest: 'a'.repeat(64),
  };
  return { reference, markdown };
}

test('a follow-up holds through uncertain dispatch, freezes only the eventual published bytes and dispatches once across independent restarts', async () => {
  const file = freshFile();
  const first = await reserve(file, 'first');
  const next = await reserve(file, 'next', 'bob');
  const answer = publish('Published text\n\n_Answer shortened for the room._');
  const readPublished = vi.fn(async () => answer);
  const follow = { ...place, readPublished };
  expect(await next.advance(follow)).toEqual({
    kind: 'waiting',
    reason: 'predecessor',
  });
  expect(
    await (
      await reserve(file, 'other', 'bob', {
        ...thread,
        conversationId: 'elsewhere',
        originSessionId: 'other',
      })
    ).advance(place),
  ).toMatchObject({ kind: 'prepared', history: [] });
  const prepared = await first.advance(place);
  if (prepared.kind !== 'prepared') throw new Error('Missing prepared input');
  const { inferenceDigest } = prepared;
  expect(inferenceDigest).not.toBe(first.command.inputDigest);
  const settlement = {
    kind: 'settle',
    inferenceDigest,
    publication: { kind: 'published', reference: answer.reference },
    authoritative,
  } as const;
  expect(await first.advance(settlement)).toEqual({
    kind: 'denied',
    reason: 'state',
  });
  const dispatch = { kind: 'dispatch', inferenceDigest } as const;
  expect(
    await first.advance({ ...dispatch, inferenceDigest: '0'.repeat(64) }),
  ).toEqual({ kind: 'denied', reason: 'conflict' });
  const results = await Promise.all([
    first.advance(dispatch),
    first.advance(dispatch),
  ]);
  expect(results.map((r) => r.kind).sort()).toEqual([
    'dispatch',
    'unconfirmed',
  ]);
  expect(await first.advance(dispatch)).toEqual({ kind: 'unconfirmed' });
  expect(await first.replay()).toMatchObject({
    state: 'unconfirmed',
    replayed: true,
  });
  expect(await next.advance(follow)).toEqual({
    kind: 'waiting',
    reason: 'predecessor',
  });
  expect(readPublished).not.toHaveBeenCalled();
  expect(
    await first.advance({ ...settlement, authoritative: () => false }),
  ).toEqual({ kind: 'denied', reason: 'access' });
  expect(
    await first.advance({
      ...settlement,
      publication: {
        kind: 'published',
        reference: { ...answer.reference, originSessionId: 'private' },
      },
    }),
  ).toEqual({ kind: 'denied', reason: 'input' });
  expect(await first.advance(settlement, { current: () => false })).toEqual({
    kind: 'settled',
  });
  expect(
    await first.advance({
      ...settlement,
      publication: { kind: 'no-answer', reason: 'failed' },
    }),
  ).toEqual({ kind: 'denied', reason: 'conflict' });
  expect(await next.advance(place)).toEqual({
    kind: 'waiting',
    reason: 'publication',
  });
  expect(
    await next.advance({
      ...place,
      readPublished: async () => ({ ...answer, markdown: 'PRIVATE-TAIL' }),
    }),
  ).toEqual({ kind: 'waiting', reason: 'publication' });
  const placed = await next.advance(follow);
  expect(readPublished).toHaveBeenCalledWith(answer.reference);
  expect(placed).toMatchObject({
    kind: 'prepared',
    history: [answer],
    original: { binding: { actorId: 'bob' }, intent: { operationId: 'next' } },
  });
  if (placed.kind !== 'prepared') throw new Error('Missing follow-up');
  const retry = await next.advance(place);
  expect(retry).toEqual(placed);
  expect(
    await next.advance({
      kind: 'dispatch',
      inferenceDigest: placed.inferenceDigest,
    }),
  ).toMatchObject({ ...placed, kind: 'dispatch' });
});

test('a full Project leaves room for another Project, then withdrawal releases only unused space', async () => {
  const file = freshFile();
  const first = await reserve(file, 'one');
  for (const operation of ['two', 'three', 'four', 'five'])
    await reserve(file, operation);
  await expect(reserve(file, 'six', 'bob')).rejects.toMatchObject({
    receipt: { kind: 'refused', reason: 'capacity' },
  });
  for (const operation of ['one', 'two', 'three', 'four', 'five'])
    await reserve(file, operation, 'bob', {
      ...thread,
      projectId: 'other-project',
      taskId: 'other-task',
    });
  await expect(
    reserve(file, 'third', 'bob', {
      ...thread,
      projectId: 'third-project',
      taskId: 'third-task',
    }),
  ).rejects.toMatchObject({ receipt: { kind: 'refused', reason: 'capacity' } });
  expect(await first.advance({ kind: 'withdraw', actorId: 'alice' })).toEqual({
    kind: 'withdrawn',
  });
  await reserve(file, 'six', 'bob');
  expect(await first.replay()).toMatchObject({
    replayed: true,
    state: 'withdrawn',
  });
  const stored = JSON.parse(await readFile(file, 'utf8'));
  stored.shared[1].inferenceSpace = null;
  await writeFile(file, JSON.stringify(stored));
  expect(await first.replay()).toEqual({ kind: 'unconfirmed' });
});

test('withdrawal requires the current author and exact key and can only win before placement', async () => {
  const file = freshFile();
  const first = await reserve(file, 'first');
  const second = await reserve(file, 'second', 'bob');
  const action = { kind: 'withdraw', actorId: 'bob' } as const;
  expect(await second.advance({ ...action, actorId: 'alice' })).toEqual({
    kind: 'denied',
    reason: 'access',
  });
  expect(await second.advance(action, { current: () => false })).toEqual({
    kind: 'denied',
    reason: 'access',
  });
  expect(
    await second.advance(action, {
      command: { ...second.command, inputDigest: first.command.inputDigest },
    }),
  ).toEqual({ kind: 'denied', reason: 'conflict' });
  expect(await second.advance(action)).toEqual({ kind: 'withdrawn' });
  expect(await second.advance(action)).toEqual({ kind: 'withdrawn' });
  expect(await second.replay()).toMatchObject({
    replayed: true,
    state: 'withdrawn',
  });
  expect(await second.advance(place)).toEqual({ kind: 'withdrawn' });
  const [withdrawal, placement] = await Promise.all([
    first.advance({ ...action, actorId: 'alice' }),
    first.advance(place),
  ]);
  expect([withdrawal.kind, placement.kind]).toEqual(
    withdrawal.kind === 'withdrawn'
      ? ['withdrawn', 'withdrawn']
      : ['denied', 'prepared'],
  );
  expect(await (await reserve(file, 'third')).advance(place)).toMatchObject({
    kind: placement.kind === 'prepared' ? 'waiting' : 'prepared',
  });
});

test('receiver refusal after revocation is durable and a dispatched turn can only settle with authoritative disposition', async () => {
  const file = freshFile();
  const first = await reserve(file, 'first');
  const second = await reserve(file, 'second', 'bob');
  const refuse = { kind: 'refuse', reason: 'access', authoritative } as const;
  const lost = { current: () => false };
  expect(await first.advance(place, lost)).toEqual({
    kind: 'denied',
    reason: 'access',
  });
  expect(await first.advance(place)).toMatchObject({ kind: 'prepared' });
  expect(
    await first.advance({ ...refuse, authoritative: () => false }, lost),
  ).toEqual({ kind: 'denied', reason: 'access' });
  expect(await first.advance(refuse, lost)).toEqual({
    kind: 'refused',
    reason: 'access',
  });
  expect(await first.replay()).toMatchObject({ state: 'refused' });
  const prepared = await second.advance(place);
  if (prepared.kind !== 'prepared')
    throw new Error('A refusal held unrelated work');
  expect(prepared.history).toEqual([]);
  const { inferenceDigest } = prepared;
  const dispatch = { kind: 'dispatch', inferenceDigest } as const;
  expect(await second.advance(dispatch, lost)).toEqual({
    kind: 'denied',
    reason: 'access',
  });
  expect(await second.advance(dispatch)).toMatchObject({ kind: 'dispatch' });
  expect(await second.advance(refuse, lost)).toEqual({
    kind: 'denied',
    reason: 'state',
  });
  expect(
    await second.advance(
      {
        kind: 'settle',
        inferenceDigest,
        publication: { kind: 'no-answer', reason: 'cancelled' },
        authoritative,
      },
      lost,
    ),
  ).toEqual({ kind: 'settled' });
  expect(await (await reserve(file, 'third')).advance(place)).toMatchObject({
    kind: 'prepared',
    history: [],
  });
});

test('history that exceeds the committed space refuses durably and a changed dispatch fence fails closed', async () => {
  const file = freshFile();
  const first = await reserve(file, 'first');
  const second = await reserve(file, 'second', 'bob');
  const prepared = await first.advance(place);
  if (prepared.kind !== 'prepared') throw new Error('Missing preparation');
  const { inferenceDigest } = prepared;
  const dispatch = { kind: 'dispatch', inferenceDigest } as const;
  expect(await first.advance(dispatch)).toMatchObject({ kind: 'dispatch' });
  const attempted = JSON.parse(await readFile(file, 'utf8'));
  const huge = publish('界'.repeat(70_000));
  expect(
    await first.advance({
      kind: 'settle',
      inferenceDigest,
      publication: { kind: 'published', reference: huge.reference },
      authoritative,
    }),
  ).toEqual({ kind: 'settled' });
  expect(
    await second.advance({ ...place, readPublished: async () => huge }),
  ).toEqual({ kind: 'refused', reason: 'capacity' });
  expect(await second.advance(place)).toEqual({
    kind: 'refused',
    reason: 'capacity',
  });
  expect(await second.replay()).toMatchObject({ state: 'refused' });
  attempted.shared[0].inferenceSpace.dispatched = false;
  await writeFile(file, JSON.stringify(attempted));
  expect(await first.advance(dispatch)).toEqual({ kind: 'unconfirmed' });
  expect(await first.replay()).toEqual({ kind: 'unconfirmed' });
});

test('the same thread may admit another author but cannot outlive its share, Agent or provider approval', async () => {
  const file = freshFile();
  await reserve(file, 'first');
  for (const override of [
    { shareId: 'replacement' },
    { agent: { generation: 2 } },
    { compute: { generation: 2 } },
    { definitionFingerprint: `sha256:${'b'.repeat(64)}` },
    { computeDigest: 'other' },
  ]) {
    await expect(
      reserve(file, 'next', 'bob', thread, override),
    ).rejects.toMatchObject({
      receipt: { kind: 'refused', reason: 'thread' },
    });
  }
  const next = await reserve(file, 'next', 'bob');
  expect(await next.advance(place)).toEqual({
    kind: 'waiting',
    reason: 'predecessor',
  });
});

test('revocation during the authoritative publication read preserves a waiting request', async () => {
  const file = freshFile();
  const first = await reserve(file, 'first');
  const second = await reserve(file, 'second', 'bob');
  const prepared = await first.advance(place);
  if (prepared.kind !== 'prepared') throw new Error('Missing preparation');
  const { inferenceDigest } = prepared;
  expect(
    await first.advance({ kind: 'dispatch', inferenceDigest }),
  ).toMatchObject({ kind: 'dispatch' });
  const answer = publish('Shared response');
  expect(
    await first.advance({
      kind: 'settle',
      inferenceDigest,
      publication: { kind: 'published', reference: answer.reference },
      authoritative,
    }),
  ).toEqual({ kind: 'settled' });
  let active = true;
  expect(
    await second.advance(
      {
        ...place,
        readPublished: async () => {
          active = false;
          return answer;
        },
      },
      { current: () => active },
    ),
  ).toEqual({ kind: 'denied', reason: 'access' });
  expect(await second.replay()).toMatchObject({ state: 'waiting' });
  expect(
    await second.advance({ ...place, readPublished: async () => answer }),
  ).toMatchObject({ kind: 'prepared', history: [answer] });
});
