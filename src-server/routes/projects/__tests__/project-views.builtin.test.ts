import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LayoutConfig } from '@kontourai/station-contracts/layout';
import {
  resolveWorkspacePaneAvailability,
  type WorkspacePaneAvailabilityInput,
} from '@kontourai/station-contracts/workspace-pane-availability';
import { WORKSPACE_PLUGIN_DRAFT_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-plugin-draft-pane';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { createProjectRoutes } from '../projects.js';

const makeTempDir = trackTempDirs();

async function setup() {
  const home = makeTempDir('project-views-');
  const storage = new FileStorageAdapter(home);
  const projects = new ProjectService(
    storage,
    new ProjectManifestStore(home, storage),
  );
  await projects.createProject({
    name: 'Docs Site',
    slug: 'docs-site',
    workingDirectory: join(home, 'checkout'),
  });
  return { routes: createProjectRoutes(projects, storage, home), storage };
}

async function dataFrom<T>(response: Response): Promise<T> {
  const body = (await response.json()) as { success: boolean; data: T };
  expect(body.success).toBe(true);
  return body.data;
}

const listing = '/docs-site/layouts';
const tasks = `${listing}/tasks`;
const request = (method: string, body?: object) => ({
  method,
  ...(body
    ? {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    : {}),
});

test('an existing project lists the synthesized Tasks view without creating a record', async () => {
  const { routes, storage } = await setup();
  const list = await routes.request(listing);
  const detail = await routes.request(tasks);
  expect(list.status).toBe(200);
  expect(detail.status).toBe(200);
  const data = await dataFrom<LayoutConfig>(detail);
  expect(data).toMatchObject({
    slug: 'tasks',
    name: 'Tasks',
    origin: 'builtin',
    config: {},
  });
  expect(await dataFrom(list)).toMatchObject([
    { id: data.id, origin: 'builtin', slug: 'tasks' },
  ]);
  expect(storage.listLayouts('docs-site')).toEqual([]);
});

test('saving Tasks persists the first configuration and deletion restores the built-in view', async () => {
  const { routes, storage } = await setup();
  const original = await dataFrom<LayoutConfig>(await routes.request(tasks));
  const save = await routes.request(
    tasks,
    request('PUT', { ...original, name: 'Task board' }),
  );
  expect(save.status, await save.clone().text()).toBe(200);
  const detail = await dataFrom<LayoutConfig>(await routes.request(tasks));
  expect(detail).toMatchObject({
    id: original.id,
    name: 'Task board',
  });
  expect(detail).not.toHaveProperty('origin');
  expect(storage.listLayouts('docs-site')).toHaveLength(1);
  expect((await routes.request(tasks, request('DELETE'))).status).toBe(200);
  expect(await dataFrom(await routes.request(tasks))).toEqual(original);
  const removeDefault = await routes.request(tasks, request('DELETE'));
  expect(removeDefault.status).toBe(409);
  expect(await removeDefault.json()).toEqual({
    success: false,
    error: 'Tasks is built in. Hide it in Settings › Views.',
  });
});

test('applying built-in Tasks again returns the existing view and never creates tasks-2', async () => {
  const { routes, storage } = await setup();
  const apply = () =>
    routes.request(
      `${listing}/apply`,
      request('POST', { layoutId: 'builtin:tasks' }),
    );
  const first = await apply();
  expect(first.status).toBe(200);
  const data = await dataFrom<LayoutConfig>(first);
  expect(data).toMatchObject({ slug: 'tasks', origin: 'builtin' });
  expect(storage.listLayouts('docs-site')).toEqual([]);
  expect(
    (await routes.request(tasks, request('PUT', { name: 'Existing board' })))
      .status,
  ).toBe(200);
  expect(await dataFrom(await apply())).toMatchObject({
    id: data.id,
    name: 'Existing board',
  });
  expect(storage.listLayouts('docs-site').map((layout) => layout.slug)).toEqual(
    ['tasks'],
  );
});

test('an unknown project cannot read or persist its synthesized Tasks view', async () => {
  const { routes, storage } = await setup();
  for (const [path, method] of [
    ['/missing/layouts', 'GET'],
    ['/missing/layouts/tasks', 'GET'],
    ['/missing/layouts/tasks', 'PUT'],
    ['/missing/layouts/tasks', 'DELETE'],
  ] as const) {
    const response = await routes.request(
      path,
      request(method, method === 'PUT' ? { name: 'Tasks' } : undefined),
    );
    expect(response.status, `${method} ${path}`).toBe(404);
    expect(await response.json()).toEqual({
      success: false,
      error: 'Project not found',
    });
  }
  expect(storage.listLayouts('missing')).toEqual([]);
});

test('a plugin.json symlink pointing outside the folder does not satisfy the manifest requirement', async () => {
  const { routes, storage } = await setup();
  const root = storage.getProject('docs-site').workingDirectory!;
  mkdirSync(root, { recursive: true });
  const elsewhere = join(root, '..', 'outside-manifest.json');
  const manifest = join(root, 'plugin.json');
  writeFileSync(elsewhere, '{"name":"outside-plugin"}');
  symlinkSync(elsewhere, manifest);
  async function pluginAvailability() {
    const response = await routes.request('/docs-site/panes');
    expect(response.status).toBe(200);
    const data = await dataFrom<{
      availability: Array<{
        descriptorId: string;
        input: WorkspacePaneAvailabilityInput;
      }>;
    }>(response);
    const entry = data.availability.find(
      ({ descriptorId }) =>
        descriptorId === WORKSPACE_PLUGIN_DRAFT_PANE_DESCRIPTOR_ID,
    );
    if (!entry) throw new Error('Plugin preview is missing from the response');
    return resolveWorkspacePaneAvailability(
      {
        ...entry.input,
        renderer: 'present',
      },
      { project: true },
    );
  }
  expect(await pluginAvailability()).toMatchObject({
    reason: { code: 'missing-plugin-manifest' },
  });
  unlinkSync(manifest);
  writeFileSync(manifest, '{"name":"inside-plugin"}');
  expect(await pluginAvailability()).toMatchObject({
    state: 'available',
  });
});
