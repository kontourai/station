import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { createProjectAnswers } from '../project-answers.js';
import {
  admitProjectLayoutWrite,
  projectFolderRefusal,
} from '../project-layout-admission.js';
import { createProjectRoutes } from '../projects.js';

const makeTempDir = trackTempDirs();
/** In the owner's folder, and in a field no version of Station knows yet. */
const FOLDER = 'maras-private-folder';
const LATER = 'Owner only: the engine plan';

type Asks = 'owner' | 'member' | 'nobody';

/**
 * The storage as a later version would have it: every Project it hands out
 * holds one more field. Today's storage refuses to save a field it doesn't
 * know, so the field is dropped on the way in.
 */
function withLaterField(storage: FileStorageAdapter): FileStorageAdapter {
  const later = (value: unknown): unknown => {
    if (value instanceof Promise) return value.then(later);
    if (Array.isArray(value)) return value.map(later);
    if (!value || typeof value !== 'object') return value;
    // A revision is frozen; its copy can be wrapped.
    if ('replace' in value && 'value' in value) return wrap({ ...value });
    return 'slug' in value && 'name' in value && !('type' in value)
      ? { ...value, inventedLater: LATER }
      : value;
  };
  const today = (value: unknown) => {
    if (!value || typeof value !== 'object' || !('inventedLater' in value))
      return value;
    const { inventedLater: _later, ...rest } = value;
    return rest;
  };
  const wrap = <T extends object>(target: T): T =>
    new Proxy(target, {
      get: (object, key) => {
        const member = Reflect.get(object, key, object);
        return typeof member === 'function'
          ? (...args: unknown[]) =>
              later(Reflect.apply(member, object, args.map(today)))
          : later(member);
      },
    });
  return wrap(storage);
}

async function setup(asks: Asks) {
  const home = makeTempDir('project-member-answers-');
  const folder = join(home, FOLDER);
  mkdirSync(folder);
  const stored = new FileStorageAdapter(home);
  const storage = withLaterField(stored);
  const projects = new ProjectService(storage);
  await projects.createProject({
    name: 'Pier',
    slug: 'pier',
    description: 'Paint and planks',
    workingDirectory: folder,
  });
  const revision = stored.projectRevision('pier');
  await revision.replace({
    ...revision.value,
    instructions: 'Owner only: how we work',
  });
  const app = createProjectRoutes(projects, storage, home, {
    listAgents: async () => [],
    memberProjectAdmission: async (_c, slug) =>
      asks === 'owner'
        ? undefined
        : asks === 'nobody'
          ? null
          : {
              scope: {
                stationId: 'station',
                localProjectId: storage.getProject(slug).id,
                portableProjectId: 'portable',
                localProjectSlug: slug,
              },
              actions: ['view', 'edit'],
            },
    memberProjectAdmissions: async () =>
      asks === 'owner'
        ? undefined
        : asks === 'nobody'
          ? []
          : [
              {
                scope: {
                  stationId: 'station',
                  localProjectId: storage.getProject('pier').id,
                  portableProjectId: 'portable',
                  localProjectSlug: 'pier',
                },
                actions: ['view', 'edit'],
              },
            ],
    // The access still stands when the list goes out.
    projectCatalogueCurrent: async () => true,
    roomCoordinatorPreview: { select: ({ enabled }) => enabled() },
  } as Parameters<typeof createProjectRoutes>[3]);
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
    });
  return { home, folder, stored, storage, send };
}

const board = {
  slug: 'planks',
  name: 'Planks',
  type: 'coding',
  config: { tabs: [] },
};
/** Every address that answers with a Project or with a folder of it. */
const ADDRESSES: readonly [
  method: string,
  path: string,
  body: unknown,
  status: number,
][] = [
  ['GET', '/', undefined, 200],
  ['GET', '/pier', undefined, 200],
  ['PUT', '/pier', { description: 'New paint' }, 200],
  ['PUT', '/order', { order: ['pier'] }, 200],
  ['POST', '/', { name: 'Harbour', slug: 'harbour' }, 201],
  ['PUT', '/pier/layout-policy', { personalLayouts: 'off' }, 200],
  [
    'PUT',
    '/pier/room-coordinator',
    {
      startWithoutAsking: false,
      maxConcurrentTasks: 1,
      pullRequests: 'when-asked',
    },
    200,
  ],
  ['PUT', '/pier/pull-request-watch', { enabled: true }, 200],
  ['POST', '/pier/layouts', board, 201],
  ['GET', '/pier/layouts', undefined, 200],
  ['GET', '/pier/layouts/planks', undefined, 200],
  ['PUT', '/pier/layouts/planks', { name: 'Boards' }, 200],
  // Refused, and the refusal says why without the folder.
  [
    'PUT',
    '/pier/layouts/planks',
    { config: { workingDirectory: '/elsewhere' } },
    400,
  ],
  [
    'POST',
    '/pier/layouts',
    { ...board, slug: 'other', config: { workingDirectory: '/elsewhere' } },
    400,
  ],
];

test.each([['member'], ['nobody']] as const)(
  'no answer to somebody who is a %s of the Project holds its folder or a field it does not know',
  async (asks) => {
    const f = await setup(asks);
    for (const [method, path, body, status] of ADDRESSES) {
      const response = await f.send(method, path, body);
      const text = await response.text();
      const at = `${method} ${path}`;
      // Otherwise the next lines would prove nothing.
      if (asks === 'member')
        expect(response.status, `${at}: ${text}`).toBe(status);
      expect(text, at).not.toContain(FOLDER);
      expect(text, at).not.toContain(f.home);
      expect(text, at).not.toContain('Owner only');
      expect(text, at).not.toContain('inventedLater');
    }
  },
);

test('what a member saves arrives, and the answer is what the Project page shows them', async () => {
  const f = await setup('member');
  const saved = await f.send('PUT', '/pier', { description: 'New paint' });
  const { data } = (await saved.json()) as { data: object };
  expect(data).toEqual({
    version: 'station.member-project/v1',
    kind: 'member-project',
    id: f.storage.getProject('pier').id,
    slug: 'pier',
    name: 'Pier',
    description: 'New paint',
    actions: ['view', 'edit'],
  });
  // Nothing of the owner's got lost by it.
  expect(f.storage.getProject('pier')).toMatchObject({
    description: 'New paint',
    workingDirectory: f.folder,
    instructions: 'Owner only: how we work',
  });
});

test('the owner still gets the whole record and the folder', async () => {
  const f = await setup('owner');
  for (const [method, path, body] of ADDRESSES.slice(0, 3)) {
    const text = await (await f.send(method, path, body)).text();
    expect(text, `${method} ${path}`).toContain(FOLDER);
    expect(text, `${method} ${path}`).toContain(LATER);
  }
  const created = await (await f.send('POST', '/pier/layouts', board)).text();
  expect(created).toContain(FOLDER);
});

test('an error that names a folder is told only to the owner', async () => {
  const full = `ENOSPC: no space left on device, write '/Users/mara/x'`;
  const tell = (admission: () => unknown) =>
    createProjectAnswers<null>(admission as never).message(null, 'pier', full);
  expect(await tell(() => undefined)).toBe(full);
  const others = 'The change could not be saved.';
  expect(await tell(() => ({ actions: [] }))).toBe(others);
  expect(await tell(() => null)).toBe(others);
  expect(
    await tell(() => {
      throw new Error('cannot tell');
    }),
  ).toBe(others);
  const f = await setup('member');
  f.stored.projectRevision = () => {
    throw new Error(full);
  };
  const refused = await f.send('PUT', '/pier/layout-policy', {
    personalLayouts: 'off',
  });
  expect(refused.status).toBe(400);
  expect(await refused.text()).not.toContain('mara');
});

test('moving a board into a Project is refused without naming its folder', () => {
  const refused = admitProjectLayoutWrite({
    project: { slug: 'pier' } as never,
    layout: {
      type: 'coding',
      config: { workingDirectory: '/elsewhere' },
    } as never,
    knownAgents: undefined,
    derivedWorkingDirectory: `/Users/mara/${FOLDER}`,
  });
  expect(refused).toEqual({
    ok: false,
    body: { success: false, error: projectFolderRefusal('pier', 'coding') },
  });
  expect(JSON.stringify(refused)).not.toContain(FOLDER);
});

test('no Project route sends the stored record by another way', () => {
  const source = readFileSync(
    new URL('../projects.ts', import.meta.url),
    'utf8',
  );
  // A new `data:` with a Project in it belongs into `answers.project`.
  expect(source).not.toMatch(
    /data: (?:updated|project|projects|revision\.value|projectRevision\.value)\b/,
  );
  // And an error about one Project belongs into `mutationMessage`.
  const aboutOneProject = source.slice(source.indexOf("    '/:slug',\n"));
  expect(aboutOneProject.length).toBeLessThan(source.length);
  expect(aboutOneProject).not.toContain('error: projectMutationMessage(');
});
