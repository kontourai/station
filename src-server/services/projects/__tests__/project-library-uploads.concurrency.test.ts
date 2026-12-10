import * as fs from 'node:fs/promises';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ProjectLibraryUploads } from '../project-library-uploads.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, lstat: vi.fn(real.lstat) };
});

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

test('Library delete refuses a different file identity and keeps the checked bytes', async () => {
  const library = new ProjectLibraryUploads({
    homeDir: makeTempDir('library-identity-'),
  });
  await library.write('project', 'note.txt', Buffer.from('Original note'));
  await library.write('project', 'other.txt', Buffer.from('Independent note'));
  const original = join(library.folderFor('project'), 'note.txt');
  const other = join(library.folderFor('project'), 'other.txt');
  const independentIdentity = await fs.lstat(other);
  const observed = vi.mocked(fs.lstat);
  const lstat = observed.getMockImplementation()!;
  let checks = 0;
  observed.mockImplementation((...args) =>
    args[0] === original && ++checks > 1
      ? Promise.resolve(independentIdentity)
      : lstat(...args),
  );
  try {
    await expect(
      library.remove('project', 'note.txt', () => true),
    ).rejects.toThrow('Library path changed');
  } finally {
    observed.mockImplementation(lstat);
  }
  expect(await readFile(original, 'utf8')).toBe('Original note');
  expect(await readFile(other, 'utf8')).toBe('Independent note');
});
