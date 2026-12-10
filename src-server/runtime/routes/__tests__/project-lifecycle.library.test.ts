import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { projectAuthorityFixture } from './helpers/project-authority-fixture.js';

test("Delete's preview lists Library uploads and deleting the Project removes its upload folder", async () => {
  const f = await projectAuthorityFixture();
  const route = `/api/projects/${f.project.slug}`;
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
    data: { removes: { libraryFiles: 1 } },
  });
  const deleted = await f.operatorRequest(route, { method: 'DELETE' });
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  expect(existsSync(folder)).toBe(false);
});
