import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { expect, test, vi } from 'vitest';
import { readableTasks } from '../runtime-readable-tasks.js';

const task = (id: string, extra: Partial<TaskRecord> = {}) =>
  ({
    id,
    projectId: 'web',
    status: 'blocked',
    createdAt: '2026-12-23T10:00:00.000Z',
    ...extra,
  }) as TaskRecord;
const request = new Request('http://station.test/api/attention');
const read = (
  tasks: TaskRecord[],
  deps: Partial<Parameters<typeof readableTasks>[0]> = {},
) =>
  readableTasks({
    tasks: () => tasks,
    mayRead: () => true,
    projects: () => [{ id: 'p-1', slug: 'web' }],
    prepareQuestions: async () => undefined,
    countQuestions: () => new Map(),
    ...deps,
  })(request);

test('holds only live Tasks this request may read', async () => {
  const mayRead = vi.fn((_: Request, id: string) => id !== 'private');
  const tasks = await read(
    [
      task('mine'),
      task('private'),
      task('done', { status: 'done' }),
      task('canceled', { status: 'canceled' }),
    ],
    { mayRead },
  );
  expect(tasks.map(({ id }) => id)).toEqual(['mine']);
  expect(mayRead).toHaveBeenCalledWith(request, 'private');
});

test('names the Project by its slug, whichever way the Task recorded it', async () => {
  const tasks = await read([
    task('by-slug'),
    task('by-id', { projectId: 'p-1' }),
    task('gone', { projectId: 'deleted' }),
  ]);
  expect(tasks.map(({ projectSlug }) => projectSlug)).toEqual([
    'web',
    'web',
    undefined,
  ]);
});

test('counts the questions this person may answer', async () => {
  const mark = { runId: 'r1', waitId: 'w1' };
  const answers = async (mayAnswer: boolean) =>
    (
      await read([task('asks')], {
        prepareQuestions: async () => () => mayAnswer,
        countQuestions: (_, include) =>
          new Map(include?.('asks', mark) ? [['asks', 1]] : []),
      })
    )[0]?.openQuestionCount;
  expect(await answers(true)).toBe(1);
  expect(await answers(false)).toBeUndefined();
});

test('questions that cannot be read leave blocked Tasks listed', async () => {
  const tasks = await read([task('blocked')], {
    countQuestions: () => {
      throw new Error('unreadable');
    },
  });
  expect(tasks.map(({ id }) => id)).toEqual(['blocked']);
});
