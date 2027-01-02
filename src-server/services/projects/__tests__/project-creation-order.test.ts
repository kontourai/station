import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ProjectPortableIdentity } from '@kontourai/station-contracts/project-identity';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectManifestStore } from '../project-manifest-store.js';
import { type ProjectCreate, ProjectService } from '../project-service.js';
import { stationShortNames } from '../project-short-names.js';

const temp = trackTempDirs();

/**
 * Real files, identities and short names. `failOnce` stops the next publishing
 * of that short name when both files are written but not yet in their place.
 */
function station(options: { failOnce?: string } = {}) {
  const home = temp('project-creation-order-');
  const steps: string[] = [];
  let failing = options.failOnce;
  const storage = new FileStorageAdapter(home, {
    afterProjectCreatePrepared: async (slug) => {
      steps.push(`${slug} begins`);
      // Time for another creation to overtake this one, if it could.
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (failing !== slug) return;
      failing = undefined;
      steps.push(`${slug} fails`);
      throw new Error('The disk is full');
    },
    afterProjectCreateCommit: (path) =>
      steps.push(`${basename(path)} is there`),
  });
  const manifests = new ProjectManifestStore(home, storage, {
    readRemotes: async () => ({ ok: true, remotes: [] }),
  });
  const projects = new ProjectService(
    storage,
    manifests,
    undefined,
    stationShortNames({
      homeDir: home,
      events: { chatProjects: async () => [] },
      tasks: () => [],
      report: vi.fn(),
    }),
  );
  return {
    steps,
    storage,
    projects,
    /** What a person can see: the listed Projects, and their folders. */
    slugs: () =>
      storage
        .listProjects()
        .map(({ slug }) => slug)
        .sort(),
    folders: () => {
      const root = join(home, 'projects');
      return existsSync(root) ? readdirSync(root).sort() : [];
    },
    leftovers: () =>
      readdirSync(home, { recursive: true, encoding: 'utf8' }).filter((path) =>
        path.includes('initial-project-'),
      ),
    identity: (slug: string) => manifests.readRecord(slug)?.id,
  };
}

/** Only a name: Station makes the short name from it. */
const PIER: ProjectCreate = { name: 'Pier', slug: '' };
const PORTABLE: ProjectPortableIdentity = {
  schemaVersion: 1,
  id: 'prj_shared',
  repos: [],
  createdAt: '2026-12-26T00:00:00.000Z',
  updatedAt: '2026-12-26T00:00:00.000Z',
};

test('two Projects of one name at the same moment: the second waits until the first is whole', async () => {
  const f = station();
  const [first, second] = await Promise.all([
    f.projects.createProject(PIER),
    f.projects.createProject(PIER),
  ]);
  expect([first.slug, second.slug]).toEqual(['pier', 'pier-2']);
  expect(f.steps).toEqual([
    'pier begins',
    'pier is there',
    'pier-2 begins',
    'pier-2 is there',
  ]);
  expect(f.identity('pier')).toEqual(expect.any(String));
  expect(f.identity('pier-2')).toEqual(expect.any(String));
  expect(f.identity('pier-2')).not.toBe(f.identity('pier'));
});

test('two that ask for one short name at the same moment: one is made, the other refused', async () => {
  const f = station();
  const [first, second] = await Promise.allSettled([
    f.projects.createProject({ name: 'Pier', slug: 'pier' }),
    f.projects.createProject({ name: 'Another pier', slug: 'pier' }),
  ]);
  expect(first.status).toBe('fulfilled');
  expect(second).toMatchObject({
    status: 'rejected',
    reason: { message: expect.stringMatching(/already exists/) },
  });
  expect(f.slugs()).toEqual(['pier']);
  expect(f.storage.getProject('pier').name).toBe('Pier');
});

test('one that fails half-way leaves nothing, and the next one gets its name', async () => {
  const f = station({ failOnce: 'pier' });
  const failed = f.projects.createProject(PIER);
  const next = f.projects.createProject(PIER);
  // What the failed one left is read before the next one is whole.
  const seen = await failed.then(
    () => 'it did not fail',
    () => ({ slugs: f.slugs(), folders: f.folders() }),
  );
  expect(seen).toEqual({ slugs: [], folders: [] });
  expect((await next).slug).toBe('pier');
  expect(f.steps).toEqual([
    'pier begins',
    'pier fails',
    'pier begins',
    'pier is there',
  ]);
  expect(f.slugs()).toEqual(['pier']);
  expect(f.folders()).toEqual(['pier']);
  expect(f.leftovers()).toEqual([]);
  expect(f.identity('pier')).toEqual(expect.any(String));
});

test('an attached Project that fails half-way doesn’t hold up the next creation', async () => {
  const f = station({ failOnce: 'pier' });
  const [attached, next] = await Promise.allSettled([
    f.projects.createAttachedProject({ name: 'Pier', slug: 'pier' }, PORTABLE),
    f.projects.createProject(PIER),
  ]);
  expect(attached.status).toBe('rejected');
  expect(next).toMatchObject({ status: 'fulfilled', value: { slug: 'pier' } });
  expect(f.folders()).toEqual(['pier']);
  expect(f.leftovers()).toEqual([]);
  expect(f.identity('pier')).not.toBe(PORTABLE.id);
});
