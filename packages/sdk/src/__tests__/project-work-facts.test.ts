import { afterEach, expect, test, vi } from 'vitest';
import {
  getProjectWorkFacts,
  getWorkReviewSelection,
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

test('selection is scoped, explicit and never inferred from legacy Work map or unknown orders', async () => {
  let current = true;
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: { ...scope, isCurrent: () => current },
  }));
  const choice = {
    name: 'daily',
    author: 'Team',
    version: '1.0.0',
    question: 'Which first?',
    order: 'oldest-first',
    packageDigest: `sha256:${'a'.repeat(64)}`,
  };
  const fetch = vi.fn(async () =>
    Response.json({ success: true, data: choice }),
  );
  vi.stubGlobal('fetch', fetch);
  await expect(getWorkReviewSelection(scope)).resolves.toEqual(choice);
  expect(fetch).toHaveBeenCalledWith(
    scope.apiBase +
      '/api/pull-request-feedback/work-map?projection=review-selection',
    expect.objectContaining({ method: 'GET' }),
  );
  for (const data of [
    { items: [] },
    { ...choice, order: 'unsupported' },
    { ...choice, packageDigest: '' },
  ]) {
    fetch.mockImplementation(async () =>
      Response.json({ success: true, data }),
    );
    await expect(getWorkReviewSelection(scope)).rejects.toThrow(/incompatible/);
  }
  fetch.mockImplementation(async () =>
    Response.json({ success: true, data: null }),
  );
  await expect(getWorkReviewSelection(scope)).resolves.toBeNull();
  current = false;
  await expect(getWorkReviewSelection(scope)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(5);
});
