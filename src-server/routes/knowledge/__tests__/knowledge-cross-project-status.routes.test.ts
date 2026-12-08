import { expect, test } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { createCrossProjectKnowledgeRoutes } from '../knowledge-cross-project.js';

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
