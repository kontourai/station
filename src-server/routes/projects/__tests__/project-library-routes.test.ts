import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_LIBRARY_V1 } from '@kontourai/station-contracts/project-library';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { composeProjectLibraryRoutes } from '../../../runtime/routes/runtime-project-library.js';

import {
  PROJECT,
  libraryStation as station,
} from './helpers/project-library-fixture.js';

const makeTempDir = trackTempDirs();

async function json(response: Response) {
  return (await response.json()) as {
    success: boolean;
    data?: any;
    code?: string;
  };
}

describe('Project Library routes', () => {
  test('a kept Task output is listed with its Task, and shows as orphaned once the Task is deleted', async () => {
    const { app, workspace, tasks, outputs } = station();
    // Tasks name their Project by slug (the Project page's own create path).
    tasks.set('task-a', {
      id: 'task-a',
      projectId: PROJECT.slug,
      createdAt: '2026-11-01T00:00:00.000Z',
      title: 'Write the report',
    });
    writeFileSync(join(workspace, 'report.txt'), 'quarterly findings');
    const kept = await outputs.create('task-a', {
      operationId: 'keep-report',
      relativePath: 'report.txt',
      title: 'Report',
      declaredMediaType: 'text/plain',
    });

    const before = await json(
      await app.request('/api/projects/research/library'),
    );
    expect(before.success).toBe(true);
    expect(before.data.version).toBe(PROJECT_LIBRARY_V1);
    expect(before.data.items).toEqual([
      expect.objectContaining({
        kind: 'task-output',
        outputId: kept.id,
        taskId: 'task-a',
        task: { state: 'present', title: 'Write the report' },
      }),
    ]);

    tasks.delete('task-a');
    const after = await json(
      await app.request('/api/projects/research/library'),
    );
    expect(after.data.items).toEqual([
      expect.objectContaining({
        kind: 'task-output',
        outputId: kept.id,
        task: { state: 'orphaned' },
      }),
    ]);
    // Orphaned, not gone: its bytes are still readable from the Library.
    const content = await app.request(
      `/api/projects/research/library/outputs/${kept.id}/content`,
    );
    expect(content.status).toBe(200);
    expect(await content.text()).toBe('quarterly findings');
  });

  test('a Task recreated under a reused id does not adopt the deleted Task’s files', async () => {
    const { app, workspace, tasks, outputs } = station();
    tasks.set('task-a', {
      id: 'task-a',
      projectId: PROJECT.slug,
      createdAt: '2026-11-01T00:00:00.000Z',
      title: 'First',
    });
    writeFileSync(join(workspace, 'a.txt'), 'a');
    await outputs.create('task-a', {
      operationId: 'keep-a',
      relativePath: 'a.txt',
      title: 'A',
    });
    tasks.set('task-a', {
      id: 'task-a',
      projectId: PROJECT.slug,
      createdAt: '2026-11-02T00:00:00.000Z',
      title: 'Second',
    });
    const page = await json(
      await app.request('/api/projects/research/library'),
    );
    expect(page.data.items[0].task).toEqual({ state: 'orphaned' });
  });

  test('uploads keep a folder layout, skip hidden files and node_modules, and can be removed', async () => {
    const { app } = station();
    const put = (path: string, body: string) =>
      app.request(
        `/api/projects/research/library/uploads?path=${encodeURIComponent(path)}`,
        { method: 'PUT', body },
      );
    expect((await put('notes/brief.md', '# Brief')).status).toBe(201);
    expect((await put('notes/.env', 'SECRET=1')).status).toBe(400);
    expect((await put('app/node_modules/x/index.js', 'x')).status).toBe(400);
    expect((await put('../escape.txt', 'x')).status).toBe(400);

    const page = await json(
      await app.request('/api/projects/research/library'),
    );
    expect(page.data.items).toEqual([
      expect.objectContaining({
        kind: 'upload',
        relativePath: 'notes/brief.md',
      }),
    ]);
    const content = await app.request(
      '/api/projects/research/library/uploads/content?path=notes%2Fbrief.md',
    );
    expect(await content.text()).toBe('# Brief');

    const removed = await app.request(
      '/api/projects/research/library/uploads?path=notes%2Fbrief.md',
      { method: 'DELETE' },
    );
    expect(removed.status).toBe(200);
    const empty = await json(
      await app.request('/api/projects/research/library'),
    );
    expect(empty.data.items).toEqual([]);
  });

  test('the first file of a Project is added, also into a folder of its own', async () => {
    for (const path of ['note.txt', 'notes/brief.md']) {
      // Each into a Library that has no folder yet.
      const { app } = station();
      const uploads = '/api/projects/research/library/uploads';
      const query = `path=${encodeURIComponent(path)}`;
      expect(
        (await json(await app.request('/api/projects/research/library'))).data
          .items,
      ).toEqual([]);
      const added = await app.request(`${uploads}?${query}`, {
        method: 'PUT',
        body: 'First words',
      });
      expect(added.status, await added.clone().text()).toBe(201);
      const read = await app.request(`${uploads}/content?${query}`);
      expect(await read.text()).toBe('First words');
      expect(
        (await app.request(`${uploads}?${query}`, { method: 'DELETE' })).status,
      ).toBe(200);
      const listed = await json(
        await app.request('/api/projects/research/library'),
      );
      expect(listed.data.items).toEqual([]);
    }
  });

  test.each([
    ['a way up', '../note.txt'],
    ['a way up in the middle', 'notes/../../note.txt'],
    ['a way up as Windows writes it', '..\\note.txt'],
    ['an absolute path', '/note.txt'],
    ['a drive', 'C:\\note.txt'],
    ['a drive without a slash', 'C:note.txt'],
    ['a network folder', '\\\\server\\share\\note.txt'],
    ['a second stream', 'note.txt:hidden'],
    ['a dot at the end', 'note.'],
    ['a space at the end', 'note.txt '],
    ['a hidden file', '.env'],
  ])('%s is refused, and nothing is written', async (_, path) => {
    const { app, home } = station();
    const before = readdirSync(home, { recursive: true });
    const refused = await app.request(
      `/api/projects/research/library/uploads?path=${encodeURIComponent(path)}`,
      { method: 'PUT', body: 'x' },
    );
    expect(refused.status).toBe(400);
    expect(await json(refused)).toMatchObject({ code: 'library-path-invalid' });
    expect(readdirSync(home, { recursive: true })).toEqual(before);
  });

  test('a name Windows keeps for itself is refused there, and is a name like any other elsewhere', async () => {
    const { app } = station();
    for (const path of ['con.txt', 'notes/NUL', 'COM1/note.txt']) {
      const answer = await app.request(
        `/api/projects/research/library/uploads?path=${encodeURIComponent(path)}`,
        { method: 'PUT', body: 'x' },
      );
      if (process.platform === 'win32') {
        expect(answer.status).toBe(400);
        expect(await json(answer)).toMatchObject({
          code: 'library-name-reserved',
          error:
            'Windows doesn’t allow this name. Rename the file and add it again.',
        });
      } else expect(answer.status).toBe(201);
    }
  });

  test('a folder in the Library that leads outside takes no file', async () => {
    const { app, home, workspace } = station();
    const folder = join(home, 'project-library', PROJECT.id);
    mkdirSync(folder, { recursive: true });
    // Windows makes a junction without asking for rights; others, a link.
    symlinkSync(workspace, join(folder, 'out'), 'junction');
    const refused = await app.request(
      '/api/projects/research/library/uploads?path=out%2Fnote.txt',
      { method: 'PUT', body: 'x' },
    );
    expect(refused.status).toBe(400);
    expect(readdirSync(workspace)).toEqual([]);
  });

  test('a link placed in the Library folder is never followed', async (context) => {
    const { app, home } = station();
    const outside = makeTempDir('station-library-outside-');
    writeFileSync(join(outside, 'secret.txt'), 'outside');
    const folder = join(home, 'project-library', PROJECT.id);
    mkdirSync(folder, { recursive: true });
    try {
      symlinkSync(outside, join(folder, 'linked'), 'junction');
    } catch {
      context.skip();
    }
    const page = await json(
      await app.request('/api/projects/research/library'),
    );
    expect(page.data.items).toEqual([]);
    const read = await app.request(
      '/api/projects/research/library/uploads/content?path=linked%2Fsecret.txt',
    );
    expect(read.status).not.toBe(200);
  });

  test('a Project the caller cannot open is not found', async () => {
    const { app } = station();
    expect((await app.request('/api/projects/other/library')).status).toBe(404);
  });

  test('a new Session in the Project reads an uploaded file through station-control', async () => {
    const { app, sessionRequest } = station();
    await app.request(
      '/api/projects/research/library/uploads?path=data%2Fplan.txt',
      {
        method: 'PUT',
        body: 'ship the library',
      },
    );
    const caller = {
      localProjectId: PROJECT.id,
      projectIdSource: 'session-record' as const,
    };
    const listed = await json(
      await sessionRequest(
        '/api/orchestration/station-control/project-library',
        caller,
      ),
    );
    expect(listed.data.items).toEqual([
      expect.objectContaining({
        kind: 'upload',
        relativePath: 'data/plan.txt',
      }),
    ]);
    const read = await json(
      await sessionRequest(
        '/api/orchestration/station-control/project-library/file?path=data%2Fplan.txt',
        caller,
      ),
    );
    expect(read.data).toEqual(
      expect.objectContaining({ encoding: 'utf-8', text: 'ship the library' }),
    );
  });

  test('a Session whose Project was only looked up by slug, or that has none, is refused', async () => {
    const { sessionRequest } = station();
    const lookedUp = await sessionRequest(
      '/api/orchestration/station-control/project-library',
      { localProjectId: PROJECT.id, projectIdSource: 'slug-lookup' },
    );
    expect(lookedUp.status).toBe(409);
    expect((await json(lookedUp)).code).toBe('no_project');
    const none = await sessionRequest(
      '/api/orchestration/station-control/project-library',
      {},
    );
    expect(none.status).toBe(409);
  });

  test('the Session route answers only Station’s own internal requests', async () => {
    const { app } = station();
    const response = await app.request(
      '/api/orchestration/station-control/project-library',
    );
    expect(response.status).toBe(404);
  });

  test('a hosted Station composes no Library', () => {
    expect(
      composeProjectLibraryRoutes({
        hosted: true,
        homeDir: makeTempDir('station-library-hosted-'),
        readTask: () => null,
        isInternalRequest: () => false,
        projectById: () => undefined,
        authorize: async () => undefined,
      }),
    ).toBeUndefined();
  });
});
