import { join } from 'node:path';
import { expect, test } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { LanceDBProvider } from '../../../providers/lancedb-provider.js';
import { KnowledgeService } from '../../../services/knowledge/knowledge-service.js';
import { createCrossProjectKnowledgeRoutes } from '../knowledge-cross-project.js';

const temp = trackTempDirs();
type Doc = { chunkCount: number; createdAt: string; updatedAt?: string };

/** The status route over projects whose indexed files are the given ones. */
function statusRoute(projects: Record<string, { name: string; docs: Doc[] }>) {
  const app = createCrossProjectKnowledgeRoutes(
    {
      listDocuments: async (slug: string) => projects[slug]?.docs ?? [],
    } as never,
    {
      listProjects: () =>
        Object.entries(projects).map(([slug, { name }]) => ({ slug, name })),
    } as never,
    { listProviderConnections: () => [] } as never,
  );
  return async () =>
    (
      await readJson<{
        data: {
          stats: {
            totalDocuments: number;
            totalChunks: number;
            projectCount: number;
            indexedProjectCount: number;
            lastIndexedAt: string | null;
            lastIndexedProjectName: string | null;
          };
        };
      }>(await app.request('/status'))
    ).data.stats;
}

test('the status counts only the projects that hold indexed files, and names the latest change', async () => {
  const stats = await statusRoute({
    acme: {
      name: 'Acme Web',
      docs: [
        {
          chunkCount: 4,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-04T09:30:00.000Z',
        },
      ],
    },
    notes: {
      name: 'Notes API',
      docs: [
        { chunkCount: 2, createdAt: '2026-12-02T10:00:00.000Z' },
        { chunkCount: 1, createdAt: '2026-12-03T10:00:00.000Z' },
      ],
    },
    empty: { name: 'Empty Site', docs: [] },
  })();

  expect(stats.projectCount).toBe(3);
  expect(stats.indexedProjectCount).toBe(2);
  expect(stats.totalDocuments).toBe(3);
  expect(stats.totalChunks).toBe(7);
  // A file counts from its last edit when it has one, else from its creation:
  // the Dec 4 edit is later than the Dec 3 creation in the other project.
  expect(stats.lastIndexedAt).toBe('2026-12-04T09:30:00.000Z');
  expect(stats.lastIndexedProjectName).toBe('Acme Web');
});

test('the status says nothing about a last change when nothing is indexed', async () => {
  const stats = await statusRoute({
    empty: { name: 'Empty Site', docs: [] },
  })();

  expect(stats.indexedProjectCount).toBe(0);
  expect(stats.lastIndexedAt).toBeNull();
  expect(stats.lastIndexedProjectName).toBeNull();
});

test('a Project deleted since the list was read doesn’t stop the search in the others', async () => {
  const home = temp('station-across-');
  const storage = new FileStorageAdapter(home);
  for (const slug of ['boats', 'pier'])
    await storage.createProject({
      id: slug,
      slug,
      name: slug,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
  const index = new LanceDBProvider({ dataDir: join(home, 'vectordb') });
  const knowledge = new KnowledgeService(
    () => index,
    () =>
      ({ embed: async (texts: string[]) => texts.map(() => [1, 0]) }) as never,
    home,
    storage,
  );
  await knowledge.uploadDocument('pier', 'lamp.md', 'The lamp at gate 3.');
  const list = storage.listProjects();
  await storage.deleteProject('boats');
  const app = createCrossProjectKnowledgeRoutes(
    knowledge,
    { listProjects: () => list } as never,
    { listProviderConnections: () => [] } as never,
  );

  const found = await app.request('/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'lamp' }),
  });
  expect(found.status, await found.clone().text()).toBe(200);
  expect(
    (await readJson<{ data: { projectSlug: string }[] }>(found)).data.map(
      ({ projectSlug }) => projectSlug,
    ),
  ).toEqual(['pier']);
  const status = await app.request('/status');
  expect(status.status).toBe(200);
  expect(
    (await readJson<{ data: { stats: { totalDocuments: number } } }>(status))
      .data.stats.totalDocuments,
  ).toBe(1);
});
