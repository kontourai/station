import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { expect, test } from 'vitest';
import { tasksWithChats } from '../runtime-tasks-with-chats.js';

const task = (id: string, extra: Partial<TaskRecord> = {}) =>
  ({ id, status: 'blocked', ...extra }) as TaskRecord;
const request = new Request('http://station.test/api/conversations/work-state');
const over = (tasks: TaskRecord[]) =>
  tasksWithChats({
    tasks: () => tasks,
    task: (id) => tasks.find((candidate) => candidate.id === id) ?? null,
    mayRead: (_, id) => id !== 'private',
    conversationOf: (id) => (id === 'deleted' ? undefined : `chat-of-${id}`),
  });

test('lists only live Tasks this request may read, each with its chat', () => {
  const tasks = over([
    task('with-chat', { sessionId: 's1' }),
    task('chat-deleted', { sessionId: 'deleted' }),
    task('no-chat'),
    task('private'),
    task('done', { status: 'done' }),
    task('canceled', { status: 'canceled' }),
  ]).live(request);
  expect(tasks.map(({ id, conversationId }) => [id, conversationId])).toEqual([
    ['with-chat', 'chat-of-s1'],
    ['chat-deleted', undefined],
    ['no-chat', undefined],
  ]);
});

test('reads one Task whatever its state, but never one this request may not see', () => {
  const { read } = over([task('done', { status: 'done' }), task('private')]);
  expect(read(request, 'done')?.id).toBe('done');
  expect(read(request, 'private')).toBeUndefined();
  expect(read(request, 'missing')).toBeUndefined();
});
