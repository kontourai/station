import * as fs from 'node:fs/promises';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import * as pinned from '../project-library-directory.js';
import { ProjectLibraryUploads } from '../project-library-uploads.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, lstat: vi.fn(real.lstat), rename: vi.fn(real.rename) };
});

vi.mock('../project-library-directory.js', async (importOriginal) => {
  const real = await importOriginal<typeof pinned>();
  return { ...real, withLibraryDirectory: vi.fn(real.withLibraryDirectory) };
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
  const directory = vi.mocked(pinned.withLibraryDirectory);
  const withDirectory = directory.getMockImplementation()!;
  directory.mockImplementationOnce((root, path, use) =>
    withDirectory(root, path, (opened, identity) =>
      use(
        {
          ...opened,
          stat: async (name) =>
            name === 'note.txt' ? independentIdentity : opened.stat(name),
        },
        identity,
      ),
    ),
  );
  await expect(
    library.remove('project', 'note.txt', () => true),
  ).rejects.toThrow('Library path changed');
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
    const directory = vi.mocked(pinned.withLibraryDirectory);
    const withDirectory = directory.getMockImplementation()!;
    directory.mockImplementationOnce((root, path, use) =>
      withDirectory(root, path, (opened, identity) =>
        use(
          {
            ...opened,
            async rename(source, destination) {
              await fs.rename(filename, prior);
              await fs.rename(unrelated, filename);
              await opened.rename(source, destination);
            },
          },
          identity,
        ),
      ),
    );
    const result =
      operation === 'remove'
        ? library.remove('project', 'report.txt', () => true)
        : library.write('project', 'report.txt', Buffer.from('New contents'));
    await expect(result).rejects.toThrow('Library path changed');
    expect(await fs.readFile(filename, 'utf8')).toBe('Independent report');
    expect(await fs.readFile(prior, 'utf8')).toBe('Library report');
    expect((await fs.readdir(folder)).sort()).toEqual([
      'original.txt',
      'report.txt',
    ]);
  },
);

test.skipIf(process.platform === 'win32')(
  'Library deletion restores the original name when the checked directory moves after quarantine',
  async () => {
    const homeDir = makeTempDir('library-parent-move-');
    const library = new ProjectLibraryUploads({ homeDir });
    const folder = library.folderFor('project');
    const parent = join(folder, 'notes');
    const moved = join(folder, 'moved');
    await library.write(
      'project',
      'notes/report.txt',
      Buffer.from('Project notes'),
    );
    const directory = vi.mocked(pinned.withLibraryDirectory);
    const withDirectory = directory.getMockImplementation()!;
    directory.mockImplementationOnce((root, path, use) =>
      withDirectory(root, path, (opened, identity) =>
        use(
          {
            ...opened,
            async rename(source, destination) {
              await opened.rename(source, destination);
              await fs.rename(parent, moved);
            },
          },
          identity,
        ),
      ),
    );
    await expect(
      library.remove('project', 'notes/report.txt', () => true),
    ).rejects.toThrow('Library path changed');
    expect(await fs.readdir(moved)).toEqual(['report.txt']);
    expect(await fs.readFile(join(moved, 'report.txt'), 'utf8')).toBe(
      'Project notes',
    );
  },
);
