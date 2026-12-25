import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import {
  ProjectCreationService,
  requestedProjectPublisher,
} from '../project-creation-service.js';
import {
  type DeletionStep,
  ProjectDeletionCleanup,
} from '../project-deletion-cleanup.js';
import {
  defaultedProjectWorkingDirectory,
  ProjectService,
} from '../project-service.js';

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
  // An attempt that could not be closed names the folder, and must not make
  // the Project again at the next start either.
  const attempt = files(f, id).attempt;
  writeFileSync(attempt, JSON.stringify({ makesFolder: '/work/research' }));
  await restarted.forgetProject(recovered.projectId);
  expect(existsSync(attempt)).toBe(false);
  await restarted.finishInterrupted(async (projectId) => {
    publications += 1;
    return f.projects.createProject(f.request, projectId);
  });
  expect(publications).toBe(1);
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

const files = (f: ReturnType<typeof fixture>, id: string) => {
  const root = join(f.home, 'project-creation-requests', id);
  return {
    receipt: join(root, 'operation.json'),
    attempt: join(root, 'attempt.json'),
  };
};

test('an attempt that failed leaves nothing behind, and the same request can then be sent again', async () => {
  const f = fixture();
  const id = randomUUID();
  await expect(
    f.service.create(id, f.request, async () => {
      throw new Error('disk full');
    }),
  ).rejects.toThrow('disk full');
  expect(f.service.get(id)).toBeNull();
  const again = await f.service.create(id, f.request, (projectId) =>
    f.projects.createProject(f.request, projectId),
  );
  expect(again.phase).toBe('created');
  expect(f.storage.listProjects()).toHaveLength(1);
  expect(existsSync(files(f, id).attempt)).toBe(false);
});

/** What is on disk when Station stops while it makes the Project. */
async function cutOff(
  f: ReturnType<typeof fixture>,
  id: string,
  request: Record<string, unknown>,
  before: (projectId: string) => Promise<unknown> = async () => {},
) {
  const { receipt, attempt } = files(f, id);
  let saved: [string, string] | undefined;
  await f.service
    .create(id, request, async (projectId) => {
      await before(projectId);
      saved = [readFileSync(receipt, 'utf8'), readFileSync(attempt, 'utf8')];
      throw new Error('Station stopped');
    })
    .catch(() => {});
  writeFileSync(receipt, saved![0]);
  writeFileSync(attempt, saved![1]);
  return JSON.parse(saved![0]).projectId as string;
}

test('the next start finishes an interrupted creation once, without being asked', async () => {
  const f = fixture();
  const id = randomUUID();
  const reserved = await cutOff(f, id, f.request);
  let published = 0;
  const publish = async (projectId: string) => {
    published += 1;
    return f.projects.createProject(f.request, projectId);
  };
  const restarted = new ProjectCreationService(f.home, f.storage);
  await restarted.finishInterrupted(publish);
  expect(restarted.get(id)).toMatchObject({
    phase: 'created',
    projectId: reserved,
    project: { id: reserved, slug: 'research' },
  });
  // Neither the page's own repeat nor another start makes a second one.
  expect((await restarted.create(id, f.request, publish)).projectId).toBe(
    reserved,
  );
  await restarted.finishInterrupted(publish);
  expect(published).toBe(1);
  expect(f.storage.listProjects()).toHaveLength(1);
});

test('a start between Delete and its cleanup never makes the deleted Project again', async () => {
  const f = fixture();
  const id = randomUUID();
  // The Project was made, but the mark of its creation could not be removed.
  const reserved = await cutOff(f, id, f.request);
  await f.projects.createProject(f.request, reserved);
  const cleanup = (steps: DeletionStep[]) =>
    new ProjectDeletionCleanup(f.home, { steps, report: () => {} });
  const deletion = cleanup([]);
  await deletion.begin({ id: reserved, slug: 'research' });
  await f.projects.deleteProject('research');
  await deletion.removed(reserved);
  // Station stops here: the note is there, and nothing is cleaned up.

  const restarted = new ProjectCreationService(f.home, f.storage);
  const publish = vi.fn((projectId: string) =>
    f.projects.createProject(f.request, projectId),
  );
  await restarted.finishInterrupted(publish);
  // Nor does the page's own repeat.
  await restarted.create(id, f.request, publish);
  expect(publish).not.toHaveBeenCalled();

  const forget: DeletionStep = {
    name: 'creation request',
    run: (project) => restarted.forgetProject(project.id),
  };
  await cleanup([forget]).finishAll();
  expect(existsSync(files(f, id).attempt)).toBe(false);
  await restarted.finishInterrupted(publish);
  expect(publish).not.toHaveBeenCalled();
  expect(f.storage.listProjects()).toHaveLength(0);
});

test.each([
  ['the mark was written', 'attempt'],
  ['the request was saved', 'request'],
  ['the folder was made', 'folder'],
  ['the Project was made', 'project'],
  ['the mark was removed', 'unmarked'],
] as const)(
  'Station stopped after %s: two repeats at once end in one Project',
  async (_, stoppedAfter) => {
    const f = fixture();
    vi.stubEnv('STATION_HOME', f.home);
    try {
      const id = randomUUID();
      const { workingDirectory: _folder, ...request } = f.request;
      const make = (projectId: string) =>
        f.projects.createProject(request, projectId);
      const folder = defaultedProjectWorkingDirectory('research', f.home);
      const reserved = await cutOff(f, id, request, async (projectId) => {
        if (stoppedAfter === 'project' || stoppedAfter === 'unmarked')
          await make(projectId);
      });
      const { receipt, attempt } = files(f, id);
      if (stoppedAfter === 'attempt') rmSync(receipt);
      if (stoppedAfter === 'folder') mkdirSync(folder, { recursive: true });
      if (stoppedAfter === 'unmarked') rmSync(attempt);

      // The start leaves what a repeat is already working on.
      const [, first, second] = await Promise.all([
        new ProjectCreationService(f.home, f.storage).finishInterrupted(make),
        new ProjectCreationService(f.home, f.storage).create(id, request, make),
        f.service.create(id, request, make),
      ]);
      expect(first.phase).toBe('created');
      expect(second.projectId).toBe(first.projectId);
      if (stoppedAfter !== 'attempt') expect(first.projectId).toBe(reserved);
      expect(f.storage.listProjects()).toHaveLength(1);
      expect(existsSync(folder)).toBe(true);
      expect(existsSync(attempt)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test('a Project that was made before Station stopped is found, and deleting it is final', async () => {
  const f = fixture();
  const id = randomUUID();
  await cutOff(f, id, f.request, (projectId) =>
    f.projects.createProject(f.request, projectId),
  );
  const never = async () => {
    throw new Error('must not make it again');
  };
  const restarted = new ProjectCreationService(f.home, f.storage);
  await restarted.finishInterrupted(never);
  expect(restarted.get(id)?.phase).toBe('created');
  await f.projects.deleteProject('research');
  await restarted.finishInterrupted(never);
  expect(f.storage.listProjects()).toHaveLength(0);
  expect((await restarted.create(id, f.request, never)).phase).toBe(
    'unavailable',
  );
});

test('a start that cannot finish removes the empty folder it made, and nothing else', async () => {
  const f = fixture();
  vi.stubEnv('STATION_HOME', f.home);
  try {
    const refuse = async () => {
      throw new Error('That name is taken.');
    };
    const { workingDirectory: _, ...request } = f.request;
    const made = defaultedProjectWorkingDirectory('research', f.home);
    const mkdirMade = async () => void mkdirSync(made, { recursive: true });

    const id = randomUUID();
    await cutOff(f, id, request, mkdirMade);
    mkdirSync(made, { recursive: true });
    await new ProjectCreationService(f.home, f.storage).finishInterrupted(
      refuse,
    );
    expect(existsSync(made)).toBe(false);
    expect(f.service.get(id)).toBeNull();

    // Somebody put a file in it meanwhile.
    const used = randomUUID();
    await cutOff(f, used, request, mkdirMade);
    mkdirSync(made, { recursive: true });
    writeFileSync(join(made, 'notes.md'), 'mine');
    await new ProjectCreationService(f.home, f.storage).finishInterrupted(
      refuse,
    );
    expect(readFileSync(join(made, 'notes.md'), 'utf8')).toBe('mine');

    // It was there before, and empty.
    rmSync(join(made, 'notes.md'));
    const older = randomUUID();
    await expect(f.service.create(older, request, refuse)).rejects.toThrow(
      'taken',
    );
    expect(existsSync(made)).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});

test('an unclear request from an older Station is never made by itself, and a broken one is kept', async () => {
  const f = fixture();
  const id = randomUUID();
  await cutOff(f, id, f.request);
  const { receipt, attempt } = files(f, id);
  // Older Stations saved the request only. Its Project may have been deleted.
  rmSync(attempt);
  const never = async () => {
    throw new Error('must not make it');
  };
  await f.service.finishInterrupted(never);
  expect((await f.service.create(id, f.request, never)).phase).toBe(
    'uncertain',
  );
  writeFileSync(receipt, '{broken');
  writeFileSync(attempt, '{}');
  await f.service.finishInterrupted(never);
  await expect(f.service.create(id, f.request, never)).rejects.toThrow();
  expect(readFileSync(receipt, 'utf8')).toBe('{broken');
});

test('a file in place of the saved requests never stops a start', async () => {
  const f = fixture();
  const requests = join(f.home, 'project-creation-requests');
  writeFileSync(requests, 'not a folder');
  await f.service.finishInterrupted(async () => {
    throw new Error('must not make it');
  });
  expect(readFileSync(requests, 'utf8')).toBe('not a folder');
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

test('a cloned repository named with ~ is found by its real folder', async () => {
  const projectSource = vi.fn(async (_id: string, directory?: string) => ({
    workingDirectory: directory!,
    repositorySource: { kind: 'git' } as never,
  }));
  const createProject = vi.fn(async (input: object) => input as never);
  const publish = requestedProjectPublisher({ createProject } as never, {
    projectSource,
  });
  const folder = join(homedir(), 'code', 'harbor');
  await publish('reserved', {
    name: 'Harbor',
    slug: 'harbor',
    repositoryAcquisitionId: 'clone-1',
    workingDirectory: '~/code/harbor',
  });
  expect(projectSource).toHaveBeenCalledWith('clone-1', folder);
  expect(createProject).toHaveBeenCalledWith(
    expect.objectContaining({ workingDirectory: folder }),
    'reserved',
    'chosen',
  );

  await publish('reserved', {
    name: 'Harbor',
    slug: 'harbor',
    repositoryAcquisitionId: 'clone-1',
  });
  expect(projectSource).toHaveBeenLastCalledWith('clone-1', undefined);
});
