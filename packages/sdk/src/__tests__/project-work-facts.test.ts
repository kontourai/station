import { afterEach, expect, test, vi } from 'vitest';
import {
  getProjectWorkFacts,
  openProjectWorkTask,
  setClientCredentialResolver,
} from '../client';

const scope = { apiBase: 'https://station.test', authorityKey: 'a' };
const project = {
  audience: 'private' as const,
  projectId: 'p',
  projectSlug: 'example',
};
afterEach(() => {
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});
test('a legacy Work map, wrong audience and expired Station scope never become empty success', async () => {
  let current = true;
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: { ...scope, isCurrent: () => current },
  }));
  const fetch = vi.fn(async () =>
    Response.json({ success: true, data: { items: [], revision: 'v' } }),
  );
  vi.stubGlobal('fetch', fetch);
  await expect(getProjectWorkFacts(scope, project)).rejects.toThrow(
    /incompatible/,
  );
  const task = {
    taskId: 'task',
    taskCreatedAt: 'original',
    title: 'Title',
    status: 'ready',
    evidence: '/api/tasks/task',
  };
  const facts = {
    ...project,
    coverage: 'complete',
    revision: 'v',
    tasks: [task],
    observedAt: new Date().toISOString(),
    taskDependencies: 'unknown',
    claims: [],
    coordinatorSlots: null,
  };
  fetch.mockImplementation(async () =>
    Response.json({ success: true, data: facts }),
  );
  await expect(
    getProjectWorkFacts(scope, { ...project, audience: 'room' }),
  ).rejects.toThrow(/incompatible/);
  const page = await getProjectWorkFacts(scope, project);
  fetch.mockImplementation(async () =>
    Response.json({
      success: true,
      data: { id: 'task', projectId: 'p', createdAt: 'replacement' },
    }),
  );
  await expect(
    openProjectWorkTask(scope, page, page.tasks[0]!),
  ).rejects.toThrow(/changed/);
  current = false;
  await expect(getProjectWorkFacts(scope, project)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(4);
});
