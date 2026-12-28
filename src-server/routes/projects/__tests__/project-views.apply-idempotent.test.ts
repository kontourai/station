import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { createProjectRoutes } from '../projects.js';

const makeTempDir = trackTempDirs();

test('rejecting an unknown app view before preparation leaves the Project alone', async () => {
  const home = makeTempDir('refuse-project-view-');
  const folder = join(home, 'workspace');
  mkdirSync(folder);
  const storage = new FileStorageAdapter(home);
  const projects = new ProjectService(storage);
  await projects.createProject({
    name: 'Project',
    slug: 'project',
    workingDirectory: folder,
  });
  const app = createProjectRoutes(projects, storage, home);
  const response = await app.request('/project/layouts/apply', {
    method: 'POST',
    body: JSON.stringify({ layoutId: 'plugin:missing:docs' }),
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    success: false,
    persisted: false,
  });
  expect(storage.listLayouts('project')).toEqual([]);
  const missing = await app.request('/gone', {
    method: 'PUT',
    body: JSON.stringify({ views: { hidden: [] } }),
  });
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ persisted: false });
});

test('applying the same plugin view twice keeps one record and uses the detail read projection for members', async () => {
  const home = makeTempDir('apply-project-view-');
  const folder = join(home, 'workspace');
  mkdirSync(folder);
  const pluginDir = join(home, 'plugins', 'fixture-docs');
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, 'plugin.json'),
    JSON.stringify({
      name: 'fixture-docs',
      version: '1.0.0',
      layout: { slug: 'docs', source: 'layout.json' },
    }),
  );
  writeFileSync(
    join(pluginDir, 'layout.json'),
    JSON.stringify({
      name: 'Docs',
      slug: 'docs',
      type: 'coding',
      workspaceBinding: 'repository',
      tabs: [],
    }),
  );
  const storage = new FileStorageAdapter(home);
  const projects = new ProjectService(storage);
  await projects.createProject({
    name: 'Project',
    slug: 'project',
    workingDirectory: folder,
  });
  const app = new Hono().route(
    '/',
    createProjectRoutes(projects, storage, home, {
      canSeePlugin: () => true,
      memberProjectAdmission: async (context) =>
        context.req.header('x-fixture-viewer') === 'member'
          ? {
              scope: {
                stationId: 'fixture',
                localProjectId: storage.getProject('project').id,
                localProjectSlug: 'project',
                portableProjectId: 'fixture-project',
              },
              actions: ['manage-layouts'],
            }
          : undefined,
    }),
  );
  const apply = (viewer: 'operator' | 'member') =>
    app.request('/project/layouts/apply', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-fixture-viewer': viewer,
      },
      body: JSON.stringify({ layoutId: 'plugin:fixture-docs:docs' }),
    });
  const created = await apply('operator');
  expect(created.status, await created.clone().text()).toBe(201);
  const first = (await created.json()) as { data: { id: string } };
  expect(first).toMatchObject({
    data: { slug: 'docs', config: { workingDirectory: folder } },
  });
  const repeated = await apply('member');
  expect(repeated.status, await repeated.clone().text()).toBe(200);
  const result = await repeated.json();
  expect(result).toMatchObject({ existing: true, data: { id: first.data.id } });
  expect(result).not.toHaveProperty('data.config.workingDirectory');
  expect(await (await apply('operator')).json()).toMatchObject({
    existing: true,
    data: first.data,
  });
  expect(storage.listLayouts('project').map(({ slug }) => slug)).toEqual([
    'docs',
  ]);
});
