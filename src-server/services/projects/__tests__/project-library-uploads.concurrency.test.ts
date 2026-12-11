import * as fs from 'node:fs/promises';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ProjectLibraryUploads } from '../project-library-uploads.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, lstat: vi.fn(real.lstat), rename: vi.fn(real.rename) };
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

test('an asynchronous operator check finishes before inspecting the Library path', async () => {
  const homeDir = makeTempDir('library-operator-check-');
  const library = new ProjectLibraryUploads({ homeDir });
  const project = library.folderFor('project');
  const parent = join(project, 'notes');
  const parked = join(project, 'parked');
  const outside = join(homeDir, 'separate');
  await library.write(
    'project',
    'notes/report.txt',
    Buffer.from('Library report'),
  );
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, 'report.txt'), 'Separate report');
  const observed = vi.mocked(fs.lstat);
  observed.mockClear();
  let inspectedBeforeAuthority = false;
  await expect(
    library.remove('project', 'notes/report.txt', async () => {
      inspectedBeforeAuthority = observed.mock.calls.some(
        ([path]) => path === parent,
      );
      await fs.rename(parent, parked);
      await fs.symlink(outside, parent, 'dir');
      return true;
    }),
  ).rejects.toThrow('Library path');
  expect(inspectedBeforeAuthority).toBe(false);
  expect(await fs.readFile(join(outside, 'report.txt'), 'utf8')).toBe(
    'Separate report',
  );
  expect(await fs.readFile(join(parked, 'report.txt'), 'utf8')).toBe(
    'Library report',
  );
});

test.each(['remove', 'overwrite'] as const)(
  'Library %s restores a different file moved to quarantine',
  async (operation) => {
    const library = new ProjectLibraryUploads({
      homeDir: makeTempDir('library-quarantine-'),
    });
    const folder = library.folderFor('project');
    const filename = join(folder, 'report.txt');
    const prior = join(folder, 'original.txt');
    const unrelated = join(folder, 'replacement.txt');
    await library.write('project', 'report.txt', Buffer.from('Library report'));
    await fs.writeFile(unrelated, 'Independent report');
    const move = vi.mocked(fs.rename);
    const rename = move.getMockImplementation()!;
    move.mockImplementationOnce(async (source, destination) => {
      await rename(source, prior);
      await rename(unrelated, source);
      await rename(source, destination);
    });
    try {
      const result =
        operation === 'remove'
          ? library.remove('project', 'report.txt', () => true)
          : library.write('project', 'report.txt', Buffer.from('New contents'));
      await expect(result).rejects.toThrow('Library path changed');
    } finally {
      move.mockImplementation(rename);
    }
    expect(await fs.readFile(filename, 'utf8')).toBe('Independent report');
    expect(await fs.readFile(prior, 'utf8')).toBe('Library report');
    expect((await fs.readdir(folder)).sort()).toEqual([
      'original.txt',
      'report.txt',
    ]);
  },
);
