import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { putProject } from '../../../domain/__tests__/file-storage-test-helpers.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { LanceDBProvider } from '../../../providers/lancedb-provider.js';
import { KnowledgeService } from '../knowledge-service.js';

/**
 * With **Write files** off, the search index holds the only copy of a
 * document's text. It goes only when the list of documents says so, and never
 * because there is no list.
 */
const temp = trackTempDirs();
afterEach(() => vi.unstubAllEnvs());
const TEXT = 'The harbour office opens at six.';

async function station(options: { writeFiles: boolean; index?: string }) {
  const home = temp('station-text-');
  const folder = join(temp('station-chosen-'), 'field');
  const storage = new FileStorageAdapter(home);
  const useFolder = (storageDir: string) =>
    putProject(storage, {
      id: `id-${home}`,
      slug: 'pier',
      name: 'Pier',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      knowledgeNamespaces: [
        {
          id: 'field',
          label: 'Field notes',
          behavior: 'rag',
          storageDir,
          writeFiles: options.writeFiles,
        },
      ],
    });
  await useFolder(folder);
  /** A Station that has just started, so its first search looks for lost text. */
  const start = () => {
    vi.stubEnv('STATION_HOME', home);
    const index = new LanceDBProvider({
      dataDir: options.index ?? join(home, 'vectordb'),
    });
    return new KnowledgeService(
      () => index,
      () =>
        ({
          embed: async (texts: string[]) => texts.map(() => [1, 0]),
        }) as never,
      home,
      storage,
    );
  };
  const found = async () =>
    (await start().searchDocuments('pier', 'harbour', 5, 'field')).map(
      ({ text }) => text,
    );
  return { folder, useFolder, start, found };
}

test.each([
  ['only in the index', false],
  ['also in files', true],
])(
  'text that is %s survives a folder that is away for a while',
  async (_, writeFiles) => {
    const { folder, start, found } = await station({ writeFiles });
    await start().uploadDocument('pier', 'opening.md', TEXT, 'upload', 'field');
    expect(await found()).toEqual([TEXT]);
    // Another branch, or a backup without it.
    renameSync(folder, `${folder}-away`);
    await found();
    if (existsSync(folder)) rmSync(folder, { recursive: true });
    renameSync(`${folder}-away`, folder);
    expect(await found()).toEqual([TEXT]);
  },
);

test('text that is only in the index survives another folder in Settings', async () => {
  const { folder, useFolder, start, found } = await station({
    writeFiles: false,
  });
  await start().uploadDocument('pier', 'opening.md', TEXT, 'upload', 'field');
  await useFolder(`${folder}-new`);
  await found();
  await useFolder(folder);
  expect(await found()).toEqual([TEXT]);
});

test('a removed document leaves no text, and the others keep theirs', async () => {
  const { start, found } = await station({ writeFiles: false });
  const add = (name: string, text: string) =>
    start().uploadDocument('pier', name, text, 'upload', 'field');
  const gone = await add('gone.md', 'Gone tomorrow.');
  await add('opening.md', TEXT);
  await start().deleteDocument('pier', gone.id, 'field');
  expect(await found()).toEqual([TEXT]);
});

test.each([
  [false, 1],
  [true, 0],
])(
  'counts a document in a chosen folder when its text goes with the Project (files: %s)',
  async (writeFiles, count) => {
    const { start } = await station({ writeFiles });
    await start().uploadDocument('pier', 'opening.md', TEXT, 'upload', 'field');
    expect(await start().countDocumentsInProject('pier')).toBe(count);
  },
);

test('another Station with a Project of the same name keeps its text in a shared index', async () => {
  const index = temp('station-shared-index-');
  const here = await station({ writeFiles: false, index });
  const there = await station({ writeFiles: false, index });
  const other = 'The other office opens at nine.';
  await there
    .start()
    .uploadDocument('pier', 'other.md', other, 'upload', 'field');
  await here
    .start()
    .uploadDocument('pier', 'opening.md', TEXT, 'upload', 'field');
  expect(await there.found()).toEqual([other]);
  expect(await here.found()).toEqual([TEXT]);

  await here.start().removeIndexes(await here.start().indexesOf('pier'), false);

  expect(await there.found()).toEqual([other]);
  expect(
    readFileSync(join(index, 'project-pier:field', 'vectors.json'), 'utf8'),
  ).not.toContain(TEXT);
});
