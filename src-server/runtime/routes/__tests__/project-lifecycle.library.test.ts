import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { projectAuthorityFixture } from './helpers/project-authority-fixture.js';

test('Delete counts Tasks by slug and ID, keeps them and removes only the selected Library', async () => {
  const f = await projectAuthorityFixture();
  const route = `/api/projects/${f.project.slug}`;
  const other = await f.projects.createProject({
    name: 'Review Project copy',
    slug: `${f.project.slug}-copy`,
  });
  const tasks = [];
  for (const projectId of [f.project.slug, f.project.id, other.slug]) {
    tasks.push(
      await f.graph.createTask({ projectId, title: 'Keep this Task' }),
    );
  }
  const otherRoute = `/api/projects/${other.slug}`;
  const otherUpload = await f.operatorRequest(
    `${otherRoute}/library/uploads?path=keep.md`,
    { method: 'PUT', body: '# Other notes' },
  );
  expect(otherUpload.status).toBe(201);
  const upload = await f.operatorRequest(
    `${route}/library/uploads?path=keep.md`,
    { method: 'PUT', body: '# Notes' },
  );
  expect(upload.status, await upload.clone().text()).toBe(201);
  const folder = join(f.home, 'project-library', f.project.id);
  expect(existsSync(folder)).toBe(true);
  const preview = await f.operatorRequest(`${route}/deletion-preview`);
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({
    data: { removes: { libraryFiles: 1 }, keeps: { tasks: 2 } },
  });
  const collision = await f.projects.createProject({
    name: 'Different Project',
    slug: f.project.id,
  });
  const unrelated = await f.operatorRequest(
    `/api/projects/${collision.slug}/deletion-preview`,
  );
  expect(unrelated.status).toBe(200);
  expect(await unrelated.json()).toMatchObject({
    data: { keeps: { tasks: 0 } },
  });
  const deleted = await f.operatorRequest(route, { method: 'DELETE' });
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  expect(existsSync(folder)).toBe(false);
  for (const task of tasks) expect(f.graph.readTask(task.id)).toEqual(task);
  const remaining = await f.operatorRequest(`${otherRoute}/deletion-preview`);
  expect(remaining.status).toBe(200);
  expect(await remaining.json()).toMatchObject({
    data: { removes: { libraryFiles: 1 }, keeps: { tasks: 1 } },
  });
});
