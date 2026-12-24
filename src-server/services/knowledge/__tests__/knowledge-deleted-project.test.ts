import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { ProjectNotFoundError } from '../../../domain/project-file-transactions.js';
import { LanceDBProvider } from '../../../providers/lancedb-provider.js';
import { tracesInHome } from '../../../runtime/routes/__tests__/helpers/traces-in-home.js';
import { KnowledgeService } from '../knowledge-service.js';

/**
 * Preparing a document for search can take seconds, and its Project can be
 * deleted meanwhile. Nothing of the document may be left then: a new Project
 * with the same name would have it.
 */
const temp = trackTempDirs();
const WORD = 'qxzimtlaterne';
const TEXT = `The ${WORD} hangs above gate 3.`;

async function station() {
  const home = temp('station-deleted-');
  const chosen = temp('station-chosen-');
  const storage = new FileStorageAdapter(home);
  const index = new LanceDBProvider({ dataDir: join(home, 'vectordb') });
  const make = (id: string) =>
    storage.createProject({
      id,
      slug: 'pier',
      name: 'Pier',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      knowledgeNamespaces: [
        {
          id: 'field',
          label: 'Field',
          behavior: 'rag',
          storageDir: join(chosen, 'field'),
        },
      ],
    });
  /** What Delete does with a Project's documents and their search index. */
  const remove = async () => {
    const indexes = await knowledge.indexesOf('pier');
    await storage.deleteProject('pier');
    await knowledge.removeIndexes(indexes, false);
  };
  /** Runs while a document is being prepared for search. */
  let meanwhile = async () => {};
  const knowledge = new KnowledgeService(
    () => index,
    () =>
      ({
        embed: async (texts: string[]) => {
          const now = meanwhile;
          meanwhile = async () => {};
          await now();
          return texts.map(() => [1, 0]);
        },
      }) as never,
    home,
    storage,
  );
  await make('first');
  return {
    knowledge,
    index,
    make,
    remove,
    during: (run: () => Promise<void>) => {
      meanwhile = run;
    },
    left: () => [
      ...tracesInHome(home, [WORD]),
      ...tracesInHome(chosen, [WORD]),
    ],
  };
}

const upload = (knowledge: KnowledgeService, category: string) =>
  knowledge.uploadDocument('pier', `${WORD}.md`, TEXT, 'upload', category);

test.each([['default'], ['field']])(
  'a Project deleted while its document is prepared for search leaves nothing (%s)',
  async (category) => {
    const s = await station();
    s.during(s.remove);
    await expect(upload(s.knowledge, category)).rejects.toThrow(
      ProjectNotFoundError,
    );
    expect(s.left()).toEqual([]);
  },
);

test('neither does one deleted after the document was saved and before its search text was', async () => {
  const s = await station();
  const add = s.index.addDocuments.bind(s.index);
  s.index.addDocuments = async (...input) => {
    await s.remove();
    return add(...input);
  };
  await expect(upload(s.knowledge, 'default')).rejects.toThrow(
    ProjectNotFoundError,
  );
  expect(s.left()).toEqual([]);
});

test('a new Project with the same name doesn’t get the document of the first one', async () => {
  const s = await station();
  s.during(async () => {
    await s.remove();
    await s.make('second');
  });
  await expect(upload(s.knowledge, 'default')).rejects.toThrow(
    ProjectNotFoundError,
  );
  expect(await s.knowledge.listDocuments('pier')).toEqual([]);
  expect(s.left()).toEqual([]);
});

test('reading a Project that is gone doesn’t make its folder again', async () => {
  const s = await station();
  await upload(s.knowledge, 'default');
  await s.remove();
  await expect(s.knowledge.listDocuments('pier')).rejects.toThrow(
    ProjectNotFoundError,
  );
  expect(s.left()).toEqual([]);
});
