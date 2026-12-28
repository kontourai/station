/**
 * #5069: the lifecycle route, Delete's preview, and Delete itself, over real
 * Project storage and the real `ProjectLifecycleService`. The orchestration
 * is a fake set of running turns that only `interruptTurn` empties.
 */
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ProjectDeletionChannels } from '@kontourai/station-contracts/project-deletion';
import { describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { putProject } from '../../../domain/__tests__/file-storage-test-helpers.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectDeletionCleanup } from '../../../services/projects/project-deletion-cleanup.js';
import {
  ProjectLibraryBusyError,
  ProjectLibraryPathError,
  ProjectLibraryUploads,
} from '../../../services/projects/project-library-uploads.js';
import { ProjectLifecycleService } from '../../../services/projects/project-lifecycle-service.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { createProjectRoutes } from '../projects.js';

const temp = trackTempDirs();

async function harness(
  options: {
    previewOn?: boolean;
    member?: boolean;
    stuck?: string;
    duringStop?: (storage: FileStorageAdapter) => Promise<void>;
    duringScheduleRead?: (storage: FileStorageAdapter) => Promise<void>;
    failedCleanup?: boolean;
    library?: boolean;
    channels?: () => ProjectDeletionChannels;
  } = {},
) {
  const previewOn = options.previewOn ?? true;
  const home = temp('station-lifecycle-routes-');
  const storage = new FileStorageAdapter(home);
  const projects = new ProjectService(storage);
  await putProject(storage, {
    id: 'id-atlas',
    slug: 'atlas',
    name: 'Atlas',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  });
  const running = new Set(['a1', 'a2', 'a3']);
  const interrupted: string[] = [];
  const lifecycle = new ProjectLifecycleService({
    readProject: (slug) => projects.getProject(slug),
    listProjects: () => projects.listProjects(),
    writeLifecycle: (slug, next) => projects.setProjectLifecycle(slug, next),
    listActiveTurnThreadIds: () => [...running],
    resolveSessionProjectSlug: () => 'atlas',
    interruptTurn: async (threadId) => {
      interrupted.push(threadId);
      if (threadId === options.stuck) throw new Error('Engine unavailable');
      if (threadId === 'a1' && options.duringStop)
        await options.duringStop(storage);
      running.delete(threadId);
    },
    // Only a chat that never stops should run into it.
    stopWaitMs: options.stuck ? 50 : 5_000,
    pollMs: 1,
  });
  const library = options.library
    ? new ProjectLibraryUploads({ homeDir: home })
    : undefined;
  const jobs = new Map([
    ['digest', 'id-atlas'],
    ['report', 'id-atlas'],
    ['elsewhere', 'id-birch'],
  ]);
  const endProjectTerminals = vi.fn(async (_projectId: string) => 1);
  const app = createProjectRoutes(projects, storage, home, {
    endProjectTerminals,
    listAgents: async () => [],
    memberProjectAdmission: async () => (options.member ? null : undefined),
    projectLifecycle: lifecycle,
    projectLifecyclePreview: {
      select: (branches) =>
        previewOn ? branches.enabled() : branches.disabled(),
    },
    projectSchedules: {
      list: async (projectId) => {
        await options.duringScheduleRead?.(storage);
        return [...jobs]
          .filter(([, id]) => id === projectId)
          .map(([name]) => ({
            name,
            provider: 'built-in',
            unattendedPrincipal: { kind: 'scheduled-job', jobId: `${name}-id` },
          }));
      },
    },
    deletionCleanup: new ProjectDeletionCleanup(home, {
      steps: [
        {
          name: 'schedules',
          run: ({ jobIds = [] }) => {
            if (options.failedCleanup) throw new Error('Schedule unavailable');
            for (const id of jobIds) jobs.delete(id.replace(/-id$/, ''));
          },
        },
      ],
      report: vi.fn(),
    }),
    countProjectTasks: () => 7,
    countProjectSessions: () => 12,
    ...(library ? { libraryUploads: library } : {}),
    ...(options.channels ? { projectChannels: options.channels } : {}),
  });
  return {
    app,
    home,
    projects,
    endProjectTerminals,
    storage,
    running,
    interrupted,
    jobs,
    lifecycle,
    library,
  };
}

const post = (body: unknown) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

describe('POST /:slug/lifecycle', () => {
  test('Pause stops every running chat, stores the state, and Resume clears it', async () => {
    const { app, running, interrupted, storage, lifecycle } = await harness();

    const paused = await app.request(
      '/atlas/lifecycle',
      post({ action: 'pause' }),
    );
    expect(paused.status).toBe(200);
    expect(await json(paused)).toMatchObject({
      success: true,
      data: {
        lifecycle: { state: 'paused' },
        interrupted: 3,
        stillRunning: 0,
      },
    });
    expect(interrupted.sort()).toEqual(['a1', 'a2', 'a3']);
    expect(running.size).toBe(0);
    expect(storage.getProject('atlas').lifecycle?.state).toBe('paused');
    expect(lifecycle.admitTurn({ threadId: 'a1' }).allowed).toBe(false);
    // The Project list carries it, so the sidebar and banner can read it.
    expect(
      storage.listProjects().find((p) => p.slug === 'atlas')?.lifecycle,
    ).toMatchObject({ state: 'paused' });

    const resumed = await app.request(
      '/atlas/lifecycle',
      post({ action: 'resume' }),
    );
    expect(resumed.status).toBe(200);
    expect(storage.getProject('atlas').lifecycle).toBeUndefined();
    expect(lifecycle.admitTurn({ threadId: 'a1' }).allowed).toBe(true);
  });

  test('Archive and restore work with the preview off, while Pause is refused', async () => {
    const { app, interrupted, storage } = await harness({ previewOn: false });
    const refused = await app.request(
      '/atlas/lifecycle',
      post({ action: 'pause' }),
    );
    expect(refused.status).toBe(404);
    expect(await json(refused)).toMatchObject({
      code: 'feature_preview_disabled',
      previewId: 'project-pause-archive',
    });
    expect(interrupted).toEqual([]);

    const archived = await app.request(
      '/atlas/lifecycle',
      post({ action: 'archive' }),
    );
    expect(archived.status).toBe(200);
    expect(storage.getProject('atlas').lifecycle?.state).toBe('archived');
    expect(interrupted).toEqual(['a1', 'a2', 'a3']);

    const restored = await app.request(
      '/atlas/lifecycle',
      post({ action: 'unarchive' }),
    );
    expect(restored.status).toBe(200);
    expect(storage.getProject('atlas').lifecycle).toBeUndefined();
  });

  test.each([true, false])(
    'a member Archive is 404 whether Pause preview is %s',
    async (previewOn) => {
      const { app, storage, interrupted } = await harness({
        previewOn,
        member: true,
      });
      const response = await app.request(
        '/atlas/lifecycle',
        post({ action: 'archive' }),
      );
      expect(response.status).toBe(404);
      expect(await json(response)).toEqual({
        success: false,
        error: 'Project not found',
      });
      expect(storage.getProject('atlas').lifecycle).toBeUndefined();
      expect(interrupted).toEqual([]);
    },
  );

  test('refuses an unknown action and an unknown Project', async () => {
    const { app } = await harness();
    expect(
      (await app.request('/atlas/lifecycle', post({ action: 'freeze' })))
        .status,
    ).toBe(400);
    expect(
      (await app.request('/nowhere/lifecycle', post({ action: 'pause' })))
        .status,
    ).toBe(404);
  });

  test('the ordinary update and create cannot write the state', async () => {
    const { app, storage } = await harness();
    const update = await app.request('/atlas', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lifecycle: { state: 'paused', changedAt: '2026-11-01T00:00:00.000Z' },
      }),
    });
    expect(update.status).toBe(400);
    expect(storage.getProject('atlas').lifecycle).toBeUndefined();
    const create = await app.request(
      '/',
      post({
        name: 'Birch',
        lifecycle: { state: 'archived', changedAt: '2026-11-01T00:00:00.000Z' },
      }),
    );
    expect(create.status).toBe(400);
  });
});

describe('Delete', () => {
  test('refuses a member before holding work or removing schedules', async () => {
    const { app, storage, interrupted, jobs } = await harness({ member: true });
    const response = await app.request('/atlas', { method: 'DELETE' });
    expect(response.status).toBe(404);
    expect(storage.getProject('atlas').lifecycle).toBeUndefined();
    expect(interrupted).toEqual([]);
    expect(jobs.size).toBe(3);
  });

  test('keeps the Project and schedules held until a running chat ends and Delete is retried', async () => {
    const { app, storage, lifecycle, running, jobs, interrupted } =
      await harness({ stuck: 'a2' });
    const response = await app.request('/atlas', { method: 'DELETE' });
    expect(response.status).toBe(409);
    expect((await json(response)).error).toContain('still running');
    expect(storage.getProject('atlas').lifecycle?.state).toBe('paused');
    expect(lifecycle.admitTurn({ threadId: 'a1' }).allowed).toBe(false);
    expect([...running]).toEqual(['a2']);
    expect([...jobs.keys()]).toEqual(['digest', 'report', 'elsewhere']);

    running.delete('a2');
    expect((await app.request('/atlas', { method: 'DELETE' })).status).toBe(
      200,
    );
    expect((await app.request('/atlas')).status).toBe(404);
    expect(interrupted).toEqual(['a1', 'a2', 'a3']);
    expect([...jobs.keys()]).toEqual(['elsewhere']);
  });

  test('an edit while chats stop preserves the edited Project and all schedules', async () => {
    const { app, storage, jobs, running } = await harness({
      duringStop: async (store) => {
        const revision = store.projectRevision('atlas');
        await revision.replace({ ...revision.value, name: 'Edited Atlas' });
      },
    });
    const response = await app.request('/atlas', { method: 'DELETE' });
    expect(running.size).toBe(0);
    expect(response.status).toBe(409);
    expect(storage.getProject('atlas').name).toBe('Edited Atlas');
    expect([...jobs.keys()]).toEqual(['digest', 'report', 'elsewhere']);
  });

  test('an edit while chats stop keeps the Library files with the edited Project', async () => {
    const { app, storage, jobs, library } = await harness({
      library: true,
      duringStop: async (store) => {
        const revision = store.projectRevision('atlas');
        await revision.replace({ ...revision.value, name: 'Edited Atlas' });
      },
    });
    await library!.write('id-atlas', 'notes/brief.md', Buffer.from('brief'));
    const response = await app.request('/atlas', { method: 'DELETE' });
    expect(response.status).toBe(409);
    expect(storage.getProject('atlas').name).toBe('Edited Atlas');
    expect(
      (await library!.list('id-atlas')).uploads.map((u) => u.relativePath),
    ).toEqual(['notes/brief.md']);
    expect([...jobs.keys()]).toEqual(['digest', 'report', 'elsewhere']);
  });

  test.each([
    ['holds the safety copy', 'standby' as const, /safety copy .* on Studio/],
    ['is moving its channels', 'moving' as const, /being moved/],
    [
      'waits for its copy to get the last messages',
      'unconfirmed' as const,
      /haven’t reached the copy on Studio yet/,
    ],
  ])(
    'Delete is refused while this Station %s, and nothing changes',
    async (_name, blocked, says) => {
      const { app, storage, running, jobs } = await harness({
        channels: () => ({
          messages: 3,
          byOtherPeople: 1,
          agentChats: 0,
          copies: [{ station: 'Studio', goesOn: true }],
          blocked,
          losingAccess: 0,
        }),
      });
      const response = await app.request('/atlas', { method: 'DELETE' });
      expect(response.status).toBe(409);
      expect((await json(response)).error).toMatch(says);
      expect(storage.getProject('atlas').lifecycle).toBeUndefined();
      expect(running.size).toBe(3);
      expect(jobs.size).toBe(3);
    },
  );

  test('of two Deletes at once one deletes, and the other says so and undoes nothing', async () => {
    let second: Response | undefined;
    const { app, jobs } = await harness({
      // While the first waits for a chat to stop.
      duringStop: async () => {
        second = await app.request('/atlas', { method: 'DELETE' });
      },
    });
    const first = await app.request('/atlas', { method: 'DELETE' });
    expect(second?.status).toBe(409);
    expect((await json(second!)).error).toContain('being deleted already');
    expect(first.status).toBe(200);
    expect((await json(first)).data).toEqual({ cleaned: true });
    expect([...jobs.keys()]).toEqual(['elsewhere']);
    // Nothing keeps a later Delete away.
    expect((await app.request('/atlas', { method: 'DELETE' })).status).toBe(
      404,
    );
  });

  test.each([
    ['usable before', undefined],
    ['paused before', 'paused'],
    ['archived before', 'archived'],
  ] as const)(
    'a Delete that fails leaves a Project %s as it was',
    async (_, before) => {
      let broken = true;
      const { app, projects, lifecycle, jobs, running } = await harness({
        duringScheduleRead: async () => {
          if (broken) throw new Error('The schedules could not be read');
        },
      });
      if (before) await lifecycle.hold('atlas', before);
      const stored = projects.getProject('atlas').lifecycle;
      expect(stored?.state).toBe(before);

      const response = await app.request('/atlas', { method: 'DELETE' });
      expect(response.status).toBe(400);
      expect((await json(response)).error).toContain('schedules');
      expect(projects.getProject('atlas').lifecycle).toEqual(stored);
      expect(lifecycle.heldProjectIds().has('id-atlas')).toBe(
        before !== undefined,
      );
      expect(jobs.size).toBe(3);

      broken = false;
      expect((await app.request('/atlas', { method: 'DELETE' })).status).toBe(
        200,
      );
      expect(running.size).toBe(0);
    },
  );

  test('a hold somebody else set meanwhile outlives a failed Delete', async () => {
    const { app, projects, lifecycle } = await harness({
      duringScheduleRead: async () => {
        await lifecycle.apply('atlas', 'resume');
        await lifecycle.hold('atlas', 'archived');
        throw new Error('The schedules could not be read');
      },
    });
    expect((await app.request('/atlas', { method: 'DELETE' })).status).toBe(
      400,
    );
    expect(projects.getProject('atlas').lifecycle?.state).toBe('archived');
  });

  test('says when a failed update left a copy, without its place', async () => {
    const { app, home } = await harness();
    const olderCopies = async () =>
      (await json(await app.request('/atlas/deletion-preview'))).data.keeps
        .olderCopies;
    const kept = join(home, 'service', 'kept-data', 'an-update');
    await mkdir(kept, { recursive: true });
    await writeFile(join(kept, 'record.json'), '{}');
    expect(await olderCopies()).toBe(false);
    await mkdir(join(kept, 'earlier'));
    expect(await olderCopies()).toBe('somewhere');
  });

  test.each([
    ['its own checkout', 'atlas'],
    ['the checkout of another Project', 'pier'],
  ])(
    'while %s lies in its folder, nothing is deleted or stopped',
    async (_, owner) => {
      const { app, home, storage, running } = await harness();
      const checkout = join(home, 'projects', 'atlas', 'code');
      await mkdir(checkout, { recursive: true });
      await writeFile(join(checkout, 'README.md'), 'Only here');
      await putProject(storage, {
        ...(owner === 'atlas'
          ? storage.getProject('atlas')
          : {
              id: 'id-pier',
              slug: 'pier',
              name: 'Pier',
              createdAt: '2026-11-01T00:00:00.000Z',
              updatedAt: '2026-11-01T00:00:00.000Z',
            }),
        workingDirectory: checkout,
      });
      const preview = await app.request('/atlas/deletion-preview');
      expect((await json(preview)).data.guests).toEqual([checkout]);

      const response = await app.request('/atlas', { method: 'DELETE' });

      expect(response.status).toBe(409);
      expect((await json(response)).error).toContain(`${checkout} lies in`);
      expect(await readFile(join(checkout, 'README.md'), 'utf8')).toBe(
        'Only here',
      );
      expect(storage.getProject('atlas').lifecycle).toBeUndefined();
      expect(running.size).toBe(3);
    },
  );

  test.each([
    ['is deleted', [], 200],
    ['stays while something unknown lies in its folder', ['code'], 409],
  ] as const)(
    'beside a damaged Project, another one %s',
    async (_, inside, status) => {
      const { app, home } = await harness();
      await mkdir(join(home, 'projects', 'broken'), { recursive: true });
      await writeFile(
        join(home, 'projects', 'broken', 'project.json'),
        '{"id"',
      );
      for (const name of inside)
        await mkdir(join(home, 'projects', 'atlas', name));
      const response = await app.request('/atlas', { method: 'DELETE' });
      expect(response.status).toBe(status);
    },
  );

  test('a Project that isn’t there answers so, whatever its channels say', async () => {
    const { app } = await harness({
      channels: () => {
        throw new Error('Not found');
      },
    });
    expect((await app.request('/pier', { method: 'DELETE' })).status).toBe(404);
  });

  test('a damaged list of deletions leaves the Project off hold and deletes it', async () => {
    const { app, home } = await harness();
    const list = join(home, 'config', 'project-deletions.json');
    await mkdir(dirname(list), { recursive: true });
    await writeFile(list, '[{"id":');
    expect((await app.request('/atlas', { method: 'DELETE' })).status).toBe(
      200,
    );
  });

  test('while no note can be written, nothing is held or stopped', async () => {
    const { app, home, storage, running } = await harness();
    await mkdir(join(home, 'config', 'project-deletions.json'), {
      recursive: true,
    });
    expect((await app.request('/atlas', { method: 'DELETE' })).ok).toBe(false);
    expect(storage.getProject('atlas').lifecycle).toBeUndefined();
    expect(running.size).toBe(3);
  });

  test('channels that cannot be read are neither counted as none nor deleted', async () => {
    const { app, storage } = await harness({
      channels: () => {
        throw new Error('Damaged');
      },
    });
    const preview = await app.request('/atlas/deletion-preview');
    expect((await json(preview)).data.channels).toBeNull();
    const response = await app.request('/atlas', { method: 'DELETE' });
    expect(response.status).toBe(409);
    expect(storage.getProject('atlas').name).toBe('Atlas');
  });

  test('a count that fails is unknown, and the others are still told', async () => {
    const { app, storage, library } = await harness({ library: true });
    vi.spyOn(storage, 'listLayouts').mockImplementation(() => {
      throw new Error('Views are unreadable');
    });
    vi.spyOn(library!, 'list').mockRejectedValue(new Error('Library is busy'));
    const preview = await app.request('/atlas/deletion-preview');
    expect(preview.status).toBe(200);
    expect((await json(preview)).data.removes).toMatchObject({
      layouts: null,
      libraryFiles: null,
      schedules: 2,
    });
  });

  test('Delete removes the counted Library files with the Project', async () => {
    const { app, library } = await harness({ library: true });
    await library!.write('id-atlas', 'notes/brief.md', Buffer.from('brief'));
    const preview = await app.request('/atlas/deletion-preview');
    expect((await json(preview)).data.removes).toMatchObject({
      libraryFiles: 1,
      schedules: 2,
    });
    const deleted = await app.request('/atlas', { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect((await app.request('/atlas')).status).toBe(404);
    expect((await library!.list('id-atlas')).uploads).toEqual([]);
  });

  test('a replaced Library folder after commit survives and does not block schedule or terminal cleanup', async () => {
    const { app, projects, library, jobs, lifecycle, endProjectTerminals } =
      await harness({ library: true });
    await library!.write('id-atlas', 'brief.md', Buffer.from('brief'));
    const root = dirname(library!.folderFor('id-atlas'));
    const remove = projects.deleteProject.bind(projects);
    let replacement = '';
    vi.spyOn(projects, 'deleteProject').mockImplementation(async (revision) => {
      await remove(revision);
      const [retired] = await readdir(root);
      const path = join(root, retired);
      await rename(path, join(root, 'moved'));
      await mkdir(path);
      replacement = join(path, 'keep.md');
      await writeFile(replacement, 'independent file');
    });

    const response = await app.request('/atlas', { method: 'DELETE' });
    expect((await app.request('/atlas')).status).toBe(404);
    expect(await readFile(replacement, 'utf8')).toBe('independent file');
    expect(await readFile(join(root, 'moved', 'brief.md'), 'utf8')).toBe(
      'brief',
    );
    expect({
      status: response.status,
      remainingJobs: [...jobs.keys()],
      ended: endProjectTerminals.mock.calls,
      held: !lifecycle.admitTurn({ threadId: 'a1' }).allowed,
    }).toEqual({
      status: 200,
      remainingJobs: ['elsewhere'],
      ended: [['id-atlas']],
      held: false,
    });
  });

  test('a delayed Delete cannot remove a replacement Project using the same slug', async () => {
    const { app, storage, jobs } = await harness({
      duringScheduleRead: async (store) => {
        const project = store.getProject('atlas');
        await store.deleteProject('atlas');
        await putProject(store, { ...project, id: 'new-atlas' });
      },
    });
    const response = await app.request('/atlas', { method: 'DELETE' });
    expect(response.status).toBe(409);
    expect(storage.getProject('atlas').id).toBe('new-atlas');
    expect([...jobs.keys()]).toEqual(['digest', 'report', 'elsewhere']);
  });

  test('a concurrent Resume preserves every schedule when Delete conflicts', async () => {
    const { app, storage, jobs } = await harness({
      duringScheduleRead: async (store) => {
        await new ProjectService(store).setProjectLifecycle('atlas', undefined);
      },
    });
    const response = await app.request('/atlas', { method: 'DELETE' });
    expect(response.status).toBe(409);
    expect(storage.getProject('atlas').lifecycle).toBeUndefined();
    expect([...jobs.keys()]).toEqual(['digest', 'report', 'elsewhere']);
  });

  test.each([
    [409, new ProjectLibraryPathError('Library path changed'), 'Try again.'],
    [
      503,
      new ProjectLibraryBusyError('Library folder busy'),
      "Somebody is using this Project's files right now",
    ],
  ] as const)(
    'a Library folder that cannot be moved refuses Delete, and leaves no order behind (%s)',
    async (status, refusal, says) => {
      const { app, home, storage, library, jobs } = await harness({
        library: true,
      });
      vi.spyOn(library!, 'removeProject').mockRejectedValue(refusal);
      const response = await app.request('/atlas', { method: 'DELETE' });
      expect(response.status).toBe(status);
      const { error } = await json(response);
      expect(error).toContain('nothing was deleted');
      expect(error).toContain(says);
      expect(storage.getProject('atlas').id).toBe('id-atlas');
      expect([...jobs.keys()]).toEqual(['digest', 'report', 'elsewhere']);
      expect(
        JSON.parse(
          await readFile(
            join(home, 'config', 'project-deletions.json'),
            'utf8',
          ),
        ),
      ).toEqual([]);
    },
  );

  test('a failed cleanup leaves Delete committed, and is written down for the next start', async () => {
    const { app, home, jobs } = await harness({ failedCleanup: true });
    const response = await app.request('/atlas', { method: 'DELETE' });
    expect(response.status).toBe(200);
    expect((await app.request('/atlas')).status).toBe(404);
    expect([...jobs.keys()]).toEqual(['digest', 'report', 'elsewhere']);
    expect(
      JSON.parse(
        await readFile(join(home, 'config', 'project-deletions.json'), 'utf8'),
      ),
    ).toEqual([
      {
        id: 'id-atlas',
        slug: 'atlas',
        jobIds: ['digest-id', 'report-id'],
        at: expect.any(String),
        removed: true,
      },
    ]);
  });

  test('the preview counts what the delete then removes, stops and keeps', async () => {
    const { app, jobs, running } = await harness();
    const layout = await app.request(
      '/atlas/layouts',
      post({ slug: 'main', name: 'Main', type: 'chat' }),
    );
    expect(layout.status).toBe(201);

    const preview = await app.request('/atlas/deletion-preview');
    expect(preview.status).toBe(200);
    expect((await json(preview)).data).toEqual({
      removes: {
        layouts: 1,
        // This Station was built without these readers: unknown, never 0.
        knowledgeDocuments: null,
        memoryNotes: 0,
        recordings: 0,
        skills: 0,
        appData: 0,
        knowledgeLibraries: 0,
        otherFiles: 0,
        workRecords: false,
        schedules: 2,
      },
      stops: { runningSessions: 3 },
      keeps: {
        tasks: 7,
        sessions: 12,
        automations: null,
        agents: 0,
        checkout: false,
        olderCopies: false,
        knowledgeLibraries: [],
      },
      guests: [],
    });

    const deleted = await app.request('/atlas', { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    // Exactly the counted schedules are gone; another Project's stays.
    expect([...jobs.keys()]).toEqual(['elsewhere']);
    // Exactly the counted running chats were stopped.
    expect(running.size).toBe(0);
    expect((await app.request('/atlas')).status).toBe(404);
  });
});
