import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { projectAuthorityFixture } from './helpers/project-authority-fixture.js';

const json = (method: string, body: unknown) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

test('stores preferences, refuses invalid slugs and member edits, and prunes only the deleted view', async () => {
  const f = await projectAuthorityFixture();
  const path = `/api/projects/${f.project.slug}`;
  const file = join(f.home, 'projects', f.project.slug, 'project.json');
  const [member, admin] = f.people;
  const added = await f.operatorRequest(
    `${path}/layouts`,
    json('POST', { slug: 'notes', name: 'Notes' }),
  );
  expect(added.status, await added.clone().text()).toBe(201);
  const views = {
    order: ['notes', 'tasks', 'later'],
    hidden: ['notes', 'later'],
  };
  const create = await f.operatorRequest(
    '/api/projects',
    json('POST', {
      name: 'View fixture',
      slug: 'view-fixture',
      workingDirectory: f.checkout,
      views,
    }),
  );
  expect(create.status).toBe(400);
  expect(await create.json()).toMatchObject({ persisted: false });
  expect(
    f.projects.listProjects().some(({ slug }) => slug === 'view-fixture'),
  ).toBe(false);
  const saved = await f.operatorRequest(path, json('PUT', { views }));
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toMatchObject({ data: { views } });
  const bytes = readFileSync(file);
  for (const invalid of [
    { order: ['overview'] },
    { hidden: ['files'] },
    { hidden: ['notes', 'notes'] },
    { order: ['../escape'] },
    { order: Array.from({ length: 65 }, (_, index) => `view-${index}`) },
  ]) {
    const denied = await f.operatorRequest(
      path,
      json('PUT', { views: invalid }),
    );
    expect(denied.status).toBe(400);
    expect(await denied.json()).toMatchObject({ persisted: false });
  }
  expect(
    (await f.request(member, path, json('PUT', { views: { hidden: [] } })))
      .status,
  ).toBe(403);
  const memberRead = await f.request(member, path);
  expect(memberRead.status).toBe(200);
  expect(await memberRead.json()).not.toHaveProperty('data.views');
  expect(readFileSync(file)).toEqual(bytes);
  const before = f.storage.projectRevision(f.project.slug).value;
  const removed = await f.request(admin, `${path}/layouts/notes`, {
    method: 'DELETE',
  });
  expect(removed.status, await removed.clone().text()).toBe(200);
  expect(f.storage.projectRevision(f.project.slug).value).toEqual({
    ...before,
    views: { order: ['tasks', 'later'], hidden: ['later'] },
  });
});
