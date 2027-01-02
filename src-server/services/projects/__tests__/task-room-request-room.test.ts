import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TaskRoomContextSnapshot } from '@kontourai/station-contracts/task-room-work';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createTaskRoomContext } from '../task-room-context.js';
import {
  TaskRoomWorkModule,
  type TaskRoomWorkScope,
} from '../task-room-work-module.js';

/** Checking a Brief hashes it, on the thread that answers everybody. */
const checks = vi.hoisted(() => ({ briefs: 0 }));
vi.mock('../task-room-context.js', async (original) => {
  const real = await original<typeof import('../task-room-context.js')>();
  const counted: typeof real.validTaskRoomContext = (
    value,
    scope,
  ): value is TaskRoomContextSnapshot => {
    checks.briefs += 1;
    return real.validTaskRoomContext(value, scope);
  };
  return { ...real, validTaskRoomContext: counted };
});

const makeTempDir = trackTempDirs();
const taskCreatedAt = '2026-09-30T12:00:00.000Z';
const scope: TaskRoomWorkScope = {
  projectId: 'project',
  projectSlug: 'demo',
  roomProjectId: 'room-project',
  taskCreatedAt,
  requesterId: 'alice',
};
const authorize = async () => scope;
const starts = () => vi.fn(async (sessionId: string) => ({ sessionId }));
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const brief = (taskId: string, text: string, revision = 'r1') =>
  createTaskRoomContext(
    { projectId: 'project', taskId, taskCreatedAt },
    { title: 'Tide table', description: '', documentRevision: revision, text },
  )!;

/** A request as Station stored it before each Task had its own file. */
function before(
  n: number,
  taskId: string,
  extra: { state?: string; context?: TaskRoomContextSnapshot } = {},
) {
  return {
    version: 'station.task-room-work/v1',
    taskId,
    projectId: 'project',
    taskCreatedAt,
    operationId: `request-${n}`,
    ownerId: 'alice',
    agentId: 'researcher',
    prompt: `Question ${n}`,
    sessionId: `task:${uuid(n)}`,
    createdAt: new Date(Date.UTC(2026, 9, 1, 0, 0, n)).toISOString(),
    state: 'dispatched',
    ...extra,
  };
}
async function stationWith(records: unknown[], shared?: unknown[]) {
  const path = join(makeTempDir('task-request-room-'), 'task-room-work.json');
  await writeFile(
    path,
    JSON.stringify({
      version: shared
        ? 'station.task-room-work-store/v5'
        : 'station.task-room-work-store/v2',
      records,
      ...(shared ? { shared } : {}),
    }),
  );
  return { path, module: new TaskRoomWorkModule(path) };
}
const ask = (operationId: string, prompt = 'One more') => ({
  operationId,
  agentId: 'researcher',
  prompt,
});
const listed = async (module: TaskRoomWorkModule, taskId: string) => {
  const list = await module.list(taskId, authorize);
  if (list.kind !== 'available') throw new Error('Expected a readable list');
  return list.records;
};

test('a Station with 256 requests goes on asking agents, and shows every old one', async () => {
  const { module } = await stationWith(
    Array.from({ length: 256 }, (_, n) => before(n, `task-${n % 4}`)),
  );
  const start = starts();
  expect(
    await module.submit('task-0', 'alice', ask('new'), authorize, start),
  ).toMatchObject({ kind: 'recorded', record: { state: 'dispatched' } });
  expect(start).toHaveBeenCalledOnce();
  expect((await listed(module, 'task-0')).map((r) => r.prompt)).toEqual([
    ...Array.from({ length: 64 }, (_, n) => `Question ${n * 4}`),
    'One more',
  ]);
  for (const taskId of ['task-1', 'task-2', 'task-3'])
    expect(await listed(module, taskId)).toHaveLength(64);
});

test('an old request is still recognised, and is not started again', async () => {
  const { module } = await stationWith([
    before(1, 'task', { state: 'indeterminate' }),
    before(2, 'task'),
  ]);
  const start = starts();
  for (const [n, state] of [
    [1, 'indeterminate'],
    [2, 'dispatched'],
  ] as const)
    expect(
      await module.submit(
        'task',
        'alice',
        ask(`request-${n}`, `Question ${n}`),
        authorize,
        start,
      ),
    ).toMatchObject({
      kind: 'recorded',
      replayed: true,
      record: { state, sessionId: `task:${uuid(n)}` },
    });
  expect(start).not.toHaveBeenCalled();
});

test('a move that was cut off is finished without losing or doubling anything', async () => {
  const records = Array.from({ length: 6 }, (_, n) =>
    before(n, `task-${n % 2}`),
  );
  const { path, module } = await stationWith(records);
  await listed(module, 'task-0');
  // As if Station had stopped before it emptied the old list.
  await writeFile(
    path,
    JSON.stringify({ version: 'station.task-room-work-store/v2', records }),
  );
  const next = new TaskRoomWorkModule(path);
  for (const taskId of ['task-0', 'task-1'])
    expect(await listed(next, taskId)).toHaveLength(3);
  expect(JSON.parse(await readFile(path, 'utf8')).records).toEqual([]);
});

test('requests of guests stay where they are', async () => {
  const shared = [{ kept: 'as it is' }];
  const { path, module } = await stationWith([before(1, 'task')], shared);
  expect(await listed(module, 'task')).toHaveLength(1);
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
    version: 'station.task-room-work-store/v5',
    records: [],
    shared,
  });
});

test('the same Brief is stored once, and each request still shows its own', async () => {
  const text = 'High water at the harbour mouth. '.repeat(400);
  const { path, module } = await stationWith([]);
  const start = starts();
  const first = brief('task', text);
  const second = brief('task', `${text}Changed.`, 'r2');
  for (let n = 0; n < 12; n += 1) {
    const context = n < 11 ? first : second;
    await module.submit(
      'task',
      'alice',
      {
        ...ask(`request-${n}`),
        context: { version: context.version, digest: context.digest },
      },
      authorize,
      start,
      async () => context,
    );
  }
  const folder = join(path, '..', 'task-room-work');
  const [file] = (await readdir(folder)).filter((name) =>
    name.endsWith('.json'),
  );
  const stored = await readFile(join(folder, file!), 'utf8');
  expect(stored.split('High water').length - 1).toBe(2 * 400);
  checks.briefs = 0;
  const records = await listed(module, 'task');
  expect(checks.briefs).toBe(2);
  expect(records[0]!.context).toEqual(first);
  expect(records[11]!.context).toEqual(second);

  // A Brief that was changed in the file is noticed, also under a digest
  // that another entry has made good.
  const forged = JSON.parse(stored);
  forged.contexts[second.digest] = { ...second, digest: first.digest };
  await writeFile(join(folder, file!), JSON.stringify(forged));
  await expect(listed(module, 'task')).rejects.toThrow('corrupt');
});

test('a Task that is really full says so, and holds up no other Task', async () => {
  const { module } = await stationWith([]);
  const start = starts();
  // The largest Brief and question there can be, so that few requests fill it.
  const text = (n: number) => `${n} ${'潮'.repeat(15_000)}`;
  let refused: unknown;
  let last = '';
  for (let n = 0; n < 200 && !refused; n += 1) {
    const context = brief('task', text(n), `r${n}`);
    const outcome = await module.submit(
      'task',
      'alice',
      {
        ...ask(`request-${n}`, '潮'.repeat(11_500)),
        context: { version: context.version, digest: context.digest },
      },
      authorize,
      start,
      async () => context,
    );
    if (outcome.kind === 'refused') refused = outcome;
    else if (outcome.kind === 'recorded') last = outcome.record.sessionId;
  }
  expect(refused).toEqual({ kind: 'refused', reason: 'capacity' });
  // What it took in still ends properly, and can be answered.
  expect((await listed(module, 'task')).at(-1)!.state).toBe('dispatched');
  for (let n = 0; n < 10; n += 1)
    expect(
      await module.admitReply({
        taskId: 'task',
        sessionId: last,
        operationId: `reply-${n}`,
        scope,
      }),
    ).toMatchObject({
      clientTurnId: expect.stringMatching(/^room-reply:/),
      appendix: '',
      includesPlan: false,
    });
  expect(
    await module.submit('another', 'alice', ask('first'), authorize, start),
  ).toMatchObject({ kind: 'recorded' });
}, 60_000);
