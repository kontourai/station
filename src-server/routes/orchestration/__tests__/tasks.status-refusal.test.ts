import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { createTaskRoutes } from '../tasks.js';

const makeTempDir = trackTempDirs();

test('a forbidden move gives both status codes and both 409 refusals leave the store unchanged', async () => {
  const home = makeTempDir('task-status-refusal-');
  const path = join(home, 'task-graph.json');
  const graph = new TaskGraphService(home, {
    resolveProjectWorkspace: () => home,
  });
  const ended = await graph.createTask({
    projectId: 'project-fixture',
    title: 'Private fixture title',
  });
  const starting = await graph.createTask({
    projectId: ended.projectId,
    title: 'Start work',
  });
  await graph.updateTaskStatus(ended.id, 'canceled');
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  const seed = stored.tasks.find((task: TaskRecord) => task.id === starting.id);
  const now = Date.now();
  const reservedAt = new Date(now).toISOString();
  seed.status = 'in_progress';
  seed.sessionId = `task:${starting.id}:1`;
  seed.dispatchedAt = reservedAt;
  seed.updatedAt = reservedAt;
  seed.dispatchReservation = {
    generation: '99999999-9999-4999-8999-999999999999',
    phase: 'pre_provider',
    sessionId: `task:${starting.id}:1`,
    reservedAt,
    expiresAt: new Date(now + 5 * 60_000).toISOString(),
    priorStatus: starting.status,
  };
  const before = JSON.stringify(stored);
  writeFileSync(path, before);
  const route = createTaskRoutes(
    new TaskGraphService(home, { resolveProjectWorkspace: () => home }),
    {
      taskDispatcher: {
        dispatch: vi.fn(async () => ({
          kind: 'failed' as const,
          reason: 'Fixture dispatcher',
        })),
      },
    },
  );
  const change = (id: string) =>
    route.request(`/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'in_progress' }),
    });

  const transition = await change(ended.id);
  expect(transition.status).toBe(409);
  expect(await transition.json()).toEqual({
    success: false,
    persisted: false,
    code: 'task_status_transition_refused',
    details: { from: 'canceled', to: 'in_progress' },
    error: "This Task can't move from Canceled to In progress.",
  });
  const lock = await change(starting.id);
  expect(lock.status).toBe(409);
  expect(await lock.json()).toEqual({
    success: false,
    persisted: false,
    code: 'task_status_locked',
    error: "Status can't change while this Task starts.",
  });
  expect(readFileSync(path, 'utf8')).toBe(before);
  const current = await route.request(`/${starting.id}/graph`);
  expect(current.status).toBe(200);
  const projected = await current.json();
  expect(projected).toMatchObject({ data: { task: { statusLocked: true } } });
  expect(projected).not.toHaveProperty('data.task.dispatchReservation');
  const opened = await route.request(`/${starting.id}`);
  expect(opened.status).toBe(200);
  const detail = await opened.json();
  expect(detail).toMatchObject({
    data: { id: starting.id, statusLocked: true },
  });
  expect(detail).not.toHaveProperty('data.dispatchReservation');

  const missing = await change('missing-fixture');
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({
    success: false,
    error: 'Task not found.',
  });
  writeFileSync(path, 'invalid task graph fixture');
  const unavailable = await change(starting.id);
  expect(unavailable.status).toBe(500);
  expect(await unavailable.json()).toEqual({
    success: false,
    error: 'Task status is unavailable.',
  });
});
