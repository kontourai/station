import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectCreationService } from '../project-creation-service.js';
import { ProjectService } from '../project-service.js';

const makeTempDir = trackTempDirs();
function fixture() {
  const home = makeTempDir('station-project-creation-');
  const workspace = join(home, 'workspace');
  mkdirSync(workspace);
  const storage = new FileStorageAdapter(home);
  const projects = new ProjectService(storage, undefined, async () => 'shared');
  const service = new ProjectCreationService(home, storage);
  const request = {
    name: 'Research',
    slug: 'research',
    workingDirectory: workspace,
  };
  return { home, storage, projects, service, request };
}

test('concurrent creation joins one reserved Project identity and restart returns the retained result', async () => {
  const f = fixture();
  const id = randomUUID();
  let publications = 0;
  const publish = async (projectId: string) => {
    publications += 1;
    return f.projects.createProject(f.request, projectId);
  };
  const [first, duplicate] = await Promise.all([
    f.service.create(id, f.request, publish),
    new ProjectCreationService(f.home, f.storage).create(
      id,
      f.request,
      publish,
    ),
  ]);
  expect(first.phase).toBe('created');
  expect(duplicate.project?.id).toBe(first.projectId);
  expect(publications).toBe(1);
  expect(f.storage.listProjects()).toHaveLength(1);
  const restarted = new ProjectCreationService(f.home, f.storage);
  expect(restarted.get(id)?.project?.id).toBe(first.projectId);
  await expect(
    restarted.create(id, { ...f.request, name: 'Changed' }, publish),
  ).rejects.toThrow('different Project inputs');
  expect(publications).toBe(1);
});

test('publication before a lost response is recovered without recreating, and deletion never replays the intent', async () => {
  const f = fixture();
  const id = randomUUID();
  let publications = 0;
  await expect(
    f.service.create(id, f.request, async (projectId) => {
      publications += 1;
      await f.projects.createProject(f.request, projectId);
      throw new Error('response lost after publication');
    }),
  ).rejects.toThrow('response lost');
  const restarted = new ProjectCreationService(f.home, f.storage);
  expect(restarted.get(id)?.phase).toBe('created');
  const recovered = await restarted.create(id, f.request, async () => {
    throw new Error('must not replay');
  });
  expect(recovered.project?.id).toBe(recovered.projectId);
  expect(publications).toBe(1);
  await f.projects.deleteProject('research');
  expect(restarted.get(id)?.phase).toBe('unavailable');
  expect(
    (
      await restarted.create(id, f.request, async () => {
        throw new Error('must not resurrect');
      })
    ).phase,
  ).toBe('unavailable');
  expect(f.storage.listProjects()).toHaveLength(0);
  // Once the deletion is cleaned up, the receipt no longer says what was
  // asked for, and still doesn't make the Project again.
  await restarted.forgetProject(recovered.projectId);
  const receipt = join(f.home, 'project-creation-requests', id);
  for (const name of ['operation.json', 'operation.json.previous'])
    expect(readFileSync(join(receipt, name), 'utf8')).not.toContain('research');
  expect(restarted.get(id)?.phase).toBe('unavailable');
  expect(
    (
      await restarted.create(id, f.request, async () => {
        throw new Error('must not resurrect');
      })
    ).phase,
  ).toBe('unavailable');
});

test('a held attempt without visible Project never silently retries or overwrites a corrupt intent', async () => {
  const f = fixture();
  const id = randomUUID();
  await expect(
    f.service.create(id, f.request, async () => {
      throw new Error('interrupted');
    }),
  ).rejects.toThrow('interrupted');
  expect(f.service.get(id)?.phase).toBe('uncertain');
  expect(
    (
      await f.service.create(id, f.request, async () => {
        throw new Error('unexpected retry');
      })
    ).phase,
  ).toBe('uncertain');
  const receipt = join(
    f.home,
    'project-creation-requests',
    id,
    'operation.json',
  );
  writeFileSync(receipt, '{broken');
  await expect(
    f.service.create(id, f.request, async () => {
      throw new Error('unexpected retry');
    }),
  ).rejects.toThrow();
  expect(readFileSync(receipt, 'utf8')).toBe('{broken');
});

test('a completed receipt cannot recreate a deleted Project or bind a replacement with the same slug', async () => {
  const f = fixture();
  const id = randomUUID();
  const created = await f.service.create(id, f.request, (projectId) =>
    f.projects.createProject(f.request, projectId),
  );
  await f.projects.deleteProject('research');
  const replacement = await f.projects.createProject(f.request);
  expect(replacement.id).not.toBe(created.projectId);
  const result = await f.service.create(id, f.request, async () => {
    throw new Error('must not replay');
  });
  expect(result.phase).toBe('unavailable');
  expect(result.project).toBeUndefined();
  expect(f.storage.getProject('research').id).toBe(replacement.id);
});

async function starterFixture() {
  const f = fixture();
  const id = randomUUID();
  await f.service.create(
    id,
    { ...f.request, starterLayoutId: 'builtin:coding' },
    (projectId) => f.projects.createProject(f.request, projectId),
  );
  const publish = async (layoutId: string) => {
    const now = new Date().toISOString();
    const layout = {
      id: layoutId,
      projectSlug: f.request.slug,
      slug: 'coding',
      name: 'Coding',
      type: 'coding' as const,
      config: {},
      createdAt: now,
      updatedAt: now,
    };
    await f.storage.createLayout(f.request.slug, layout);
    return layout;
  };
  return { ...f, id, publish };
}

test('starter publication is recovered by its reserved identity after a lost result without another layout', async () => {
  const f = await starterFixture();
  await expect(
    f.service.applyStarter(
      f.id,
      f.request.slug,
      'builtin:coding',
      async (layoutId) => {
        await f.publish(layoutId);
        throw new Error('response lost after layout publication');
      },
    ),
  ).rejects.toThrow('response lost');
  const restarted = new ProjectCreationService(f.home, f.storage);
  expect(restarted.get(f.id)?.starter).toMatchObject({
    phase: 'applied',
    layoutSlug: 'coding',
  });
  const recovered = await restarted.applyStarter(
    f.id,
    f.request.slug,
    'builtin:coding',
    async () => {
      throw new Error('must not duplicate');
    },
  );
  expect(recovered.id).toBe(restarted.get(f.id)?.starter?.layoutId);
  expect(f.storage.listLayouts(f.request.slug)).toHaveLength(1);
  await f.storage.deleteLayout(f.request.slug, 'coding');
  await expect(
    restarted.applyStarter(
      f.id,
      f.request.slug,
      'builtin:coding',
      f.publish,
      true,
    ),
  ).rejects.toThrow('unresolved or unavailable');
  expect(f.storage.listLayouts(f.request.slug)).toHaveLength(0);
});

test('an uncertain starter requires deliberate retry and cannot change Project or selected starter', async () => {
  const f = await starterFixture();
  await expect(
    f.service.applyStarter(f.id, f.request.slug, 'builtin:review', f.publish),
  ).rejects.toThrow('did not select');
  await expect(
    f.service.applyStarter(
      f.id,
      'another-project',
      'builtin:coding',
      f.publish,
    ),
  ).rejects.toThrow('unavailable');
  await expect(
    f.service.applyStarter(f.id, f.request.slug, 'builtin:coding', async () => {
      throw new Error('interrupted before publication');
    }),
  ).rejects.toThrow('interrupted');
  await expect(
    f.service.applyStarter(f.id, f.request.slug, 'builtin:coding', f.publish),
  ).rejects.toThrow('unresolved');
  expect(f.storage.listLayouts(f.request.slug)).toHaveLength(0);
  const retry = await f.service.applyStarter(
    f.id,
    f.request.slug,
    'builtin:coding',
    f.publish,
    true,
  );
  expect(retry.id).toBe(f.service.get(f.id)?.starter?.layoutId);
  expect(f.storage.listLayouts(f.request.slug)).toHaveLength(1);
});
