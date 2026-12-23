import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectMemoryStore } from '../../../services/projects/project-memory-store.js';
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

/** Every file and folder under `root`, so a removal nobody planned for shows up. */
function everything(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true }).map(
    (entry) => relative(root, join(entry.parentPath, entry.name)),
  );
}

test('the question before Delete names everything that Delete takes away', async () => {
  const f = await projectAuthorityFixture();
  const { slug, id } = f.project;
  const route = `/api/projects/${slug}`;
  const folder = join(f.home, 'projects', slug);
  const json = (body: unknown) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const send = async (path: string, init: RequestInit, status = 201) => {
    const response = await f.operatorRequest(path, init);
    expect(response.status, await response.clone().text()).toBe(status);
    return response;
  };

  const chosen = join(f.home, 'chosen-folder');
  await send(
    `${route}/knowledge/namespaces`,
    json({
      id: 'field',
      label: 'Field notes',
      behavior: 'rag',
      storageDir: chosen,
    }),
  );
  for (const [at, filename] of [
    ['knowledge', 'opening.md'],
    ['knowledge', 'refunds.md'],
    ['knowledge/ns/rules', 'project-rules.md'],
    ['knowledge/ns/field', 'stays.md'],
  ])
    await send(
      `${route}/${at}/upload`,
      json({ filename, content: `Words of ${filename}` }),
    );
  await new ProjectMemoryStore(f.home).createNote(
    slug,
    { title: 'Launch', body: 'Moved to 14 March.' },
    { kind: 'person', label: 'Operator' },
  );
  await send(`${route}/library/uploads?path=keep.md`, {
    method: 'PUT',
    body: '# Notes',
  });
  await send(
    `${route}/layouts`,
    json({ slug: 'main', name: 'Main', type: 'chat' }),
  );
  for (const path of [
    'walkthroughs/9868ad69-8b8b-4e1c-94bf-226fed473f89',
    'walkthroughs/.task-clips/1f0a6d0e-5a57-4d7a-9a35-0f0d9a1f7c11',
    'skills/check-the-tide',
    'plugin-data/tide-table',
    'knowledge-store/records',
    // Something this version of Station has never heard of.
    'a-new-kind-of-content',
  ])
    mkdirSync(join(folder, path), { recursive: true });
  const root = (name: string, storeRoot: string) => ({
    id: `root:${name}`,
    scope: { kind: 'project' as const, projectSlug: slug },
    projectId: id,
    adapterId: 'kit-default-store',
    storeRoot,
    displayName: name,
    createdAt: '2026-12-01T00:00:00.000Z',
  });
  const kept = join(f.home, 'knowledge', 'projects', id, 'store');
  mkdirSync(kept, { recursive: true });
  await f.storage.saveKnowledgeStoreRoot(
    root('Old library', join(folder, 'knowledge-store')),
  );
  await f.storage.saveKnowledgeStoreRoot(root('Pier library', kept));

  const response = await send(`${route}/deletion-preview`, {}, 200);
  const { removes, keeps } = (await response.json()).data;
  expect(removes).toEqual({
    layouts: 1,
    knowledgeDocuments: 3,
    memoryNotes: 1,
    recordings: 2,
    skills: 1,
    appData: 1,
    knowledgeLibraries: 1,
    libraryFiles: 1,
    // The fixture has no scheduler: unknown, not none.
    schedules: null,
    otherFiles: 1,
  });
  expect(keeps).toMatchObject({
    channelMessages: 0,
    automations: null,
    knowledgeLibraries: ['Pier library'],
  });

  const before = everything(f.home);
  await send(route, { method: 'DELETE' }, 200);
  const after = new Set(everything(f.home));
  // Where a removed path may be, and the count that speaks for it. A path
  // that is in none of these places went without being named.
  const spokenFor = [
    [join('projects', slug), 'the entries counted above'],
    [join('project-library', id), 'libraryFiles'],
    [join('vectordb', `project-${slug}`), 'knowledgeDocuments'],
  ];
  const unnamed = before.filter(
    (path) =>
      !after.has(path) && !spokenFor.some(([place]) => path.startsWith(place)),
  );
  expect(unnamed).toEqual([]);
  expect(existsSync(folder)).toBe(false);
  expect(readdirSync(join(f.home, 'vectordb'))).toEqual([]);
  expect(existsSync(join(chosen, 'files', 'stays.md'))).toBe(true);
  expect(existsSync(kept)).toBe(true);
});
