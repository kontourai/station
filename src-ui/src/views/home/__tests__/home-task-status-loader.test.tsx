// @vitest-environment jsdom

import type { TaskListRecord } from '@kontourai/station-sdk';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  loadedHomeTaskStatus,
  useHomeTaskStatus,
} from '../home-task-status-loader';
import { buildHomeWorkItems } from '../home-view-model';

const chunk = vi.hoisted(() => ({ requests: 0, failNext: false }));

// Stands in for the lazily loaded chunk: counts each time it is requested and
// can refuse one request the way an unreachable asset does.
vi.mock('../home-task-status', async (importOriginal) => {
  chunk.requests += 1;
  if (chunk.failNext) {
    chunk.failNext = false;
    throw new Error('Failed to fetch dynamically imported module');
  }
  return importOriginal();
});

afterEach(cleanup);

const task = (id: string): TaskListRecord => ({
  id,
  projectId: 'station',
  title: `Task ${id}`,
  description: '',
  priority: 'normal',
  status: 'todo',
  createdBy: 'user',
  createdAt: '2026-07-13T00:00:00Z',
  updatedAt: '2026-07-14T00:00:00Z',
});

test('Home holds Tasks back until their wording loads, and never loads it without a Task', async () => {
  // No Task: nothing to word, so the derivation is never requested.
  const { result, rerender } = renderHook(
    ({ tasks }: { tasks: TaskListRecord[] | undefined }) =>
      useHomeTaskStatus(tasks),
    { initialProps: { tasks: undefined as TaskListRecord[] | undefined } },
  );
  rerender({ tasks: [] });
  expect(result.current).toEqual({
    status: undefined,
    pending: false,
    failed: false,
  });
  expect(chunk.requests).toBe(0);
  const tasks = [task('first')];
  // Before it loads, Home lists no Task rows: as if Tasks were still reading.
  expect(
    buildHomeWorkItems({ chats: {}, sessions: [], tasks, agents: [] }),
  ).toEqual([]);

  // The first refusal is reported, not taken for an empty list.
  chunk.failNext = true;
  rerender({ tasks });
  expect(result.current.pending).toBe(true);
  await waitFor(() => expect(result.current.failed).toBe(true));
  expect(result.current.pending).toBe(false);
  expect(loadedHomeTaskStatus()).toBeUndefined();

  // The next Tasks try again and the rows are worded by the board.
  rerender({ tasks: [...tasks] });
  expect(result.current).toMatchObject({ pending: true, failed: false });
  await waitFor(() => expect(result.current.status).toBeDefined());
  expect(result.current).toMatchObject({ pending: false, failed: false });
  expect(chunk.requests).toBe(2);
  expect(
    buildHomeWorkItems({ chats: {}, sessions: [], tasks, agents: [] }),
  ).toEqual([
    expect.objectContaining({
      id: 'first',
      kind: 'task',
      kindLabel: 'Task · To do',
      lifecycleLabel: 'Ready',
    }),
  ]);
});
