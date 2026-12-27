import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';
import type { TaskStatus } from '@kontourai/station-contracts/task-graph';
import { expect, test } from 'vitest';
import { firstSharedTasks, newIn } from '../shared-tasks';

const task = (id: string, status: TaskStatus, day: number) =>
  ({
    shareId: id,
    sharedAt: `2026-12-${day}T10:00:00.000Z`,
    task: { id, title: id, status, createdAt: '2026-12-01T10:00:00.000Z' },
  }) as ProjectSharedTaskSummary;
const ids = (tasks: readonly ProjectSharedTaskSummary[]) =>
  firstSharedTasks(tasks).shown.map(({ shareId }) => shareId);

test('three open Tasks: those in progress first, then the latest shared', () => {
  const tasks = [
    task('old', 'todo', 10),
    task('done', 'done', 24),
    task('new', 'review', 23),
    task('busy', 'in_progress', 11),
    task('middle', 'blocked', 15),
    task('left', 'canceled', 22),
  ];
  expect(ids(tasks)).toEqual(['busy', 'new', 'middle']);
  // The way to the rest counts every shared one, done ones too.
  expect(firstSharedTasks(tasks).all).toBe(6);
  expect(firstSharedTasks([task('one', 'todo', 10)]).all).toBeUndefined();
  expect(firstSharedTasks([task('done', 'done', 10)])).toEqual({
    shown: [],
    all: undefined,
  });
});

test('says where something is new, and nothing when nothing is', () => {
  expect(newIn([])).toBeUndefined();
  expect(newIn(['general'])).toBe('New in #general');
  expect(newIn(['general', 'design'])).toBe('New in 2 channels');
});
