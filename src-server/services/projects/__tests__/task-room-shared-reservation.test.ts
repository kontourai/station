import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  isSharedThreadRef,
  type SharedAgentRequest,
  type SharedResultRef,
  type SharedThreadRef,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  TASK_ROOM_SHARED_RESULT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import { taskRoomModelOptionsDigest } from '@kontourai/station-sdk/client';
import { expect, test, vi } from 'vitest';
import { z } from 'zod/v3';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createTaskRoomContext } from '../task-room-context.js';
import type { SharedReservationRequest } from '../task-room-shared-reservation.js';
import {
  TaskRoomWorkAuthorityChangedError,
  TaskRoomWorkModule,
} from '../task-room-work-module.js';

const makeTempDir = trackTempDirs();
const path = () => join(makeTempDir('task-room-shared-'), 'work.json');
const task = {
  projectId: 'project',
  taskId: 'task',
  taskCreatedAt: '2026-11-05T16:00:00.000Z',
};
const thread = {
  ...task,
  conversationId: 'conversation',
  originSessionId: 'origin',
};
const brief = createTaskRoomContext(task, {
  title: 'Evaluate this approach',
  description: 'For the winter pilot',
  documentRevision: 'rev-1',
  text: 'Work in public.',
})!;
const bindingSchema = z
  .object({
    actorId: z.string(),
    agent: z.object({ generation: z.number() }).strict(),
    compute: z.object({ generation: z.number() }).strict(),
    definitionFingerprint: z.string(),
    computeDigest: z.string(),
    shareId: z.string(),
    thread: z.custom<SharedThreadRef>(isSharedThreadRef),
    standing: z.object({ id: z.string() }).strict(),
  })
  .strict();
type Binding = z.infer<typeof bindingSchema>;

function publication(markdown: string, sequence = 42) {
  const reference: SharedResultRef = {
    ...thread,
    version: TASK_ROOM_SHARED_RESULT_VERSION,
    sessionId: 'session',
    turnId: `turn-${sequence}`,
    sequence,
    proposalDigest: 'a'.repeat(64),
    contentDigest: createHash('sha256').update(markdown).digest('hex'),
  };
  return { reference, markdown };
}

const result = publication('Agreed 🌐\n\n_Answer shortened for the room._');

function request(
  actorId = 'alice',
  results = [result],
): SharedReservationRequest<Binding> {
  const intent: SharedAgentRequest = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId: actorId,
    taskCreatedAt: task.taskCreatedAt,
    operationId: 'op',
    agentId: 'editor',
    expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
    modelId: 'selected-model',
    target: { kind: 'thread', thread },
    prompt: 'Give the answer a better title.',
    context: {
      version: TASK_ROOM_SHARED_CONTEXT_VERSION,
      brief: { digest: brief.digest, documentRevision: brief.documentRevision },
      results: results.map((item) => item.reference),
    },
  };
  return {
    task,
    intent,
    actorId,
    validBinding: (value): value is Binding =>
      bindingSchema.safeParse(value).success,
    capture: async () => ({
      actorId,
      shareId: 'share',
      agent: { generation: 1 },
      compute: { generation: 1 },
      definitionFingerprint: `sha256:${'a'.repeat(64)}`,
      computeDigest: 'approved',
      thread,
      standing: { id: `standing-${actorId}` },
    }),
    current: (value) => value.standing.id === `standing-${actorId}`,
    readContext: async () => ({ brief, results }),
  };
}

test('independent writers reserve each author once and replay exact published bytes after restart without new standing', async () => {
  const file = path();
  const results = [result, publication('Second selection', 43)];
  const alice = request('alice', results);
  const capture = vi.fn(alice.capture);
  const readContext = vi.fn(alice.readContext);
  const reserve = () =>
    new TaskRoomWorkModule(file).reserveShared({
      ...alice,
      capture,
      readContext,
    });
  const receipts = await Promise.all([
    reserve(),
    new TaskRoomWorkModule(file).reserveShared(request('bob')),
    reserve(),
  ]);
  expect(capture).toHaveBeenCalledOnce();
  expect(readContext).toHaveBeenCalledOnce();
  const originals = receipts.filter(
    (r) => r.kind === 'reserved' && !r.replayed,
  );
  expect(originals).toHaveLength(2);
  expect(originals).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ ordinal: 1 }),
      expect.objectContaining({ ordinal: 2 }),
    ]),
  );
  const original = originals.find(
    (r) => r.kind === 'reserved' && r.binding.actorId === 'alice',
  );
  const published = {
    version: TASK_ROOM_SHARED_CONTEXT_VERSION,
    brief,
    results,
  };
  expect(original).toMatchObject({
    kind: 'reserved',
    replayed: false,
    intent: alice.intent,
    inputDigest: await taskRoomModelOptionsDigest(alice.intent),
    context: {
      ...published,
      digest: await taskRoomModelOptionsDigest(published),
    },
  });
  const retained = await readFile(file, 'utf8');
  const restarted = new TaskRoomWorkModule(file);
  const changed = createTaskRoomContext(task, {
    ...brief,
    title: 'New title',
  })!;
  const retry = {
    ...alice,
    capture: vi.fn(async () => undefined),
    readContext: vi.fn(async () => ({ brief: changed, results: [] })),
  };
  expect(await restarted.reserveShared(retry)).toEqual({
    ...original,
    replayed: true,
  });
  for (const patch of [
    { prompt: 'Altered request' },
    { agentId: 'other' },
    { expectedDefinitionFingerprint: `sha256:${'b'.repeat(64)}` },
    { modelId: 'replacement' },
    { target: { kind: 'new-thread' } as const },
    {
      context: {
        ...alice.intent.context,
        results: [...alice.intent.context.results].reverse(),
      },
    },
    {
      context: {
        ...alice.intent.context,
        brief: {
          documentRevision: changed.documentRevision,
          digest: changed.digest,
        },
      },
    },
  ]) {
    expect(
      await restarted.reserveShared({
        ...retry,
        intent: { ...alice.intent, ...patch },
      }),
    ).toEqual({ kind: 'refused', reason: 'conflict' });
  }
  expect(retry.capture).not.toHaveBeenCalled();
  expect(retry.readContext).not.toHaveBeenCalled();
  expect(await readFile(file, 'utf8')).toBe(retained);
});

test('a fresh thread freezes the submitted intent before awaiting its binding and keeps that binding on retry', async () => {
  const file = path();
  const input = request('alice', []);
  input.intent.target = { kind: 'new-thread' };
  const submitted = structuredClone(input.intent);
  const pending = new TaskRoomWorkModule(file).reserveShared(input);
  input.intent.prompt = 'Changed after send';
  const original = await pending;
  expect(original).toMatchObject({
    kind: 'reserved',
    intent: submitted,
    binding: { thread },
  });
  const capture = vi.fn(async () => undefined);
  const replay = await new TaskRoomWorkModule(file).reserveShared({
    ...input,
    intent: submitted,
    capture,
  });
  expect(replay).toEqual({ ...original, replayed: true });
  expect(capture).not.toHaveBeenCalled();
});

test('refuses unselected revisions, retargeted answers and unpublished tails before the first write', async () => {
  const file = path();
  const work = new TaskRoomWorkModule(file);
  const { reference, markdown } = result;
  for (const source of [
    {
      brief: createTaskRoomContext(task, { ...brief, title: 'New title' })!,
      results: [result],
    },
    { brief: { ...brief, text: 'Different bytes' }, results: [result] },
    { brief, results: [] },
    { brief, results: [{ reference, markdown: `${markdown}PRIVATE-TAIL` }] },
    {
      brief,
      results: [{ reference: { ...reference, turnId: 'other' }, markdown }],
    },
    {
      brief,
      results: [
        {
          reference: { ...reference, proposalDigest: 'b'.repeat(64) },
          markdown,
        },
      ],
    },
    { brief, results: [{ ...result, privateTranscript: 'PRIVATE-TAIL' }] },
  ]) {
    expect(
      await work.reserveShared({
        ...request(),
        readContext: async () => source,
      }),
    ).toEqual({ kind: 'refused', reason: 'context' });
  }
  expect(existsSync(file)).toBe(false);
});

test('binds actual actor, route Task and exact thread before reading any selected content', async () => {
  const file = path();
  const work = new TaskRoomWorkModule(file);
  const input = request();
  const readContext = vi.fn(input.readContext);
  const binding = (await input.capture())!;
  for (const patch of [
    { actorId: 'bob' },
    { task: { ...task, projectId: 'foreign' } },
    { task: { ...task, taskCreatedAt: '2026-11-05T17:00:00.000Z' } },
    { capture: async () => ({ ...binding, actorId: 'bob' }) },
    {
      capture: async () => ({
        ...binding,
        thread: { ...thread, originSessionId: 'foreign' },
      }),
    },
    {
      capture: async () => ({
        ...binding,
        standing: { ...binding.standing, secret: 'private' },
      }),
    },
    { current: () => false },
  ]) {
    expect(
      await work.reserveShared({ ...input, ...patch, readContext }),
    ).toMatchObject({ kind: 'refused' });
  }
  expect(readContext).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});

test('rechecks standing immediately before publication and withholds a durable result when acknowledgement loses access', async () => {
  const file = path();
  const work = new TaskRoomWorkModule(file);
  const input = request();
  let active = true;
  expect(
    await work.reserveShared({
      ...input,
      current: () => active,
      readContext: async () => {
        active = false;
        return input.readContext();
      },
    }),
  ).toEqual({ kind: 'refused', reason: 'access' });
  expect(existsSync(file)).toBe(false);
  expect(
    await work.reserveShared({ ...input, current: () => !existsSync(file) }),
  ).toEqual({ kind: 'unconfirmed' });
  const stored = await readFile(file, 'utf8');
  const restarted = new TaskRoomWorkModule(file);
  const capture = vi.fn(input.capture);
  expect(
    await restarted.reserveShared({
      ...input,
      capture,
      current: (binding) => binding.standing.id === 'successor',
    }),
  ).toEqual({ kind: 'unconfirmed' });
  expect(
    await restarted.reserveShared({
      ...input,
      capture,
      current: () => {
        throw new TaskRoomWorkAuthorityChangedError();
      },
    }),
  ).toEqual({ kind: 'unconfirmed' });
  expect(await restarted.reserveShared({ ...input, capture })).toMatchObject({
    kind: 'reserved',
    replayed: true,
    ordinal: 1,
  });
  expect(capture).not.toHaveBeenCalled();
  expect(await readFile(file, 'utf8')).toBe(stored);
});

test('a personal submission and reply preserve the private reservation without projecting its contents', async () => {
  const file = path();
  const work = new TaskRoomWorkModule(file);
  const authorize = async () => ({
    ...task,
    projectSlug: 'demo',
    roomProjectId: 'room-project',
    requesterId: 'alice',
  });
  const start = async (sessionId: string) => ({ sessionId });
  const submit = (operationId: string) =>
    work.submit(
      task.taskId,
      'alice',
      { agentId: 'agent', operationId, prompt: 'Personal' },
      authorize,
      start,
    );
  expect(await submit('before')).toMatchObject({ kind: 'recorded' });
  expect(await work.reserveShared(request())).toMatchObject({
    kind: 'reserved',
  });
  const [row] = JSON.parse(await readFile(file, 'utf8')).shared;
  expect(row.inferenceSpace).toHaveLength(192 * 1024);
  expect(row.terminalSpace).toHaveLength(4 * 1024);
  const after = await submit('after');
  if (after.kind !== 'recorded') throw new Error('Personal request failed');
  await work.admitReply({
    taskId: task.taskId,
    sessionId: after.record.sessionId,
    operationId: 'reply',
    scope: await authorize(),
  });
  const stored = JSON.parse(await readFile(file, 'utf8'));
  expect(stored.shared).toEqual([row]);
  expect(stored.version).toBe('station.task-room-work-store/v5');
  const list = await work.list(task.taskId, authorize);
  expect(list).toMatchObject({
    kind: 'available',
    records: [{ operationId: 'before' }, { operationId: 'after' }],
  });
  expect(JSON.stringify(list)).not.toContain('standing-alice');
  expect(JSON.stringify(list)).not.toContain(result.markdown.slice(0, 6));
  expect(
    await new TaskRoomWorkModule(file).reserveShared(request()),
  ).toMatchObject({ kind: 'reserved', replayed: true });
});

test('legacy reservations still replay but cannot authorize a new unbound request', async () => {
  const file = path();
  const input = request();
  expect(await new TaskRoomWorkModule(file).reserveShared(input)).toMatchObject(
    { kind: 'reserved' },
  );
  const stored = JSON.parse(await readFile(file, 'utf8'));
  const [row] = stored.shared;
  const { expectedDefinitionFingerprint: _choice, ...intent } = input.intent;
  row.original.intent = intent;
  row.original.inputDigest = await taskRoomModelOptionsDigest(intent);
  row.originalDigest = await taskRoomModelOptionsDigest(row.original);
  await writeFile(file, JSON.stringify(stored));
  const reopened = new TaskRoomWorkModule(file);
  expect(await reopened.reserveShared({ ...input, intent })).toMatchObject({
    kind: 'reserved',
    replayed: true,
    inputDigest: row.original.inputDigest,
  });
  expect(
    await reopened.reserveShared({
      ...input,
      intent: { ...intent, operationId: 'new' },
    }),
  ).toEqual({
    kind: 'refused',
    reason: 'definition',
  });
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(stored);
});

test('damaged retained bytes and unreadable source context cannot overwrite journal history', async () => {
  const file = path();
  const work = new TaskRoomWorkModule(file);
  const input = request();
  expect(await work.reserveShared(input)).toMatchObject({ kind: 'reserved' });
  const stored = JSON.parse(await readFile(file, 'utf8'));
  const readContext = vi.fn(async () => {
    throw Object.assign(new Error('source gone'), { code: 'ENOENT' });
  });
  expect(await work.reserveShared({ ...request('bob'), readContext })).toEqual({
    kind: 'unconfirmed',
  });
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(stored);
  const [row] = stored.shared;
  row.original.context.results[0].markdown += 'PRIVATE-TAIL';
  row.originalDigest = await taskRoomModelOptionsDigest(row.original);
  await writeFile(file, JSON.stringify(stored));
  expect(await work.reserveShared(input)).toEqual({ kind: 'unconfirmed' });
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(stored);
});

test('honors the shared and personal journal caps and counts the full UTF-8 selection before acceptance', async () => {
  const file = path();
  const work = new TaskRoomWorkModule(file);
  expect(
    await work.reserveShared(
      request('alice', [publication('🌐'.repeat(16_384))]),
    ),
  ).toEqual({ kind: 'refused', reason: 'capacity' });
  expect(existsSync(file)).toBe(false);
  const scope = {
    ...task,
    projectSlug: 'demo',
    requesterId: 'alice',
    roomProjectId: 'room-project',
  };
  const submit = () =>
    work.submit(
      task.taskId,
      'alice',
      { operationId: 'op', agentId: 'writer', prompt: 'Personal' },
      async () => scope,
      async (sessionId) => ({ sessionId }),
    );
  expect(await submit()).toMatchObject({ kind: 'recorded' });
  const store = JSON.parse(await readFile(file, 'utf8'));
  const records = Array.from({ length: 254 }, (_, index) => ({
    ...store.records[0],
    operationId: String(index),
    sessionId: `task:${randomUUID()}`,
  }));
  await writeFile(file, JSON.stringify({ ...store, records }));
  expect(await work.reserveShared(request())).toMatchObject({
    kind: 'reserved',
  });
  expect(await work.reserveShared(request('bob'))).toEqual({
    kind: 'refused',
    reason: 'capacity',
  });
  expect(await submit()).toMatchObject({ kind: 'recorded' });
  expect(await work.reserveShared(request('bob'))).toEqual({
    kind: 'refused',
    reason: 'capacity',
  });
  expect(await work.reserveShared(request())).toMatchObject({
    kind: 'reserved',
    replayed: true,
  });
  const large = records
    .slice(0, 120)
    .map((r) => ({ ...r, prompt: '界'.repeat(11_500) }));
  await writeFile(file, JSON.stringify({ ...store, records: large }));
  expect(await work.reserveShared(request())).toEqual({
    kind: 'refused',
    reason: 'capacity',
  });
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
    ...store,
    records: large,
  });
});
