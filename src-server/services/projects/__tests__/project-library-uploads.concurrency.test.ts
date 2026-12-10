import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ProjectLibraryUploads } from '../project-library-uploads.js';

const makeTempDir = trackTempDirs();

test('concurrent writes to the same upload end with one complete file', async () => {
  const library = new ProjectLibraryUploads({
    homeDir: makeTempDir('library-concurrent-'),
  });
  await Promise.all([
    library.write('project', 'file.txt', Buffer.alloc(64 * 1024, 'a')),
    library.write('project', 'file.txt', Buffer.alloc(16 * 1024, 'b')),
  ]);
  const folder = library.folderFor('project');
  expect(await readdir(folder)).toEqual(['file.txt']);
  expect(await readFile(join(folder, 'file.txt'))).toEqual(
    Buffer.alloc(16 * 1024, 'b'),
  );
});
