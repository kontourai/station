import {
  mkdir,
  readdir,
  readFile,
  rename,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  ProjectLibraryPathError,
  ProjectLibraryUploads,
} from '../project-library-uploads.js';

const makeTempDir = trackTempDirs();
const failure = new Error('injected upload I/O failure');
let failAt: 'writeFile' | 'sync' | 'close' | undefined;
let beforeExclusiveOpen: (() => Promise<void>) | undefined;

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (args[1] === 'wx') await beforeExclusiveOpen?.();
      const handle = await actual.open(...args);
      if (args[1] !== 'wx') return handle;
      if (failAt === 'writeFile') {
        vi.spyOn(handle, 'writeFile').mockRejectedValueOnce(failure);
      } else if (failAt === 'sync') {
        vi.spyOn(handle, 'sync').mockRejectedValueOnce(failure);
      } else if (failAt === 'close') {
        const close = handle.close.bind(handle);
        vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
          await close();
          throw failure;
        });
      }
      return handle;
    },
  };
});

afterEach(() => {
  failAt = undefined;
  beforeExclusiveOpen = undefined;
});

test.each(['writeFile', 'sync', 'close'] as const)(
  'cleans up a failed replacement after %s while preserving existing files',
  async (operation) => {
    const library = new ProjectLibraryUploads({
      homeDir: makeTempDir('station-library-upload-'),
    });
    const projectId = 'project-1';
    const folder = library.folderFor(projectId);
    const target = 'brief.md';
    const otherUpload = '.upload-other.tmp';
    await library.write(projectId, target, Buffer.from('original'));
    await writeFile(join(folder, otherUpload), 'another upload');

    failAt = operation;
    await expect(
      library.write(projectId, target, Buffer.from('replacement')),
    ).rejects.toBe(failure);

    expect(await readFile(join(folder, target), 'utf8')).toBe('original');
    expect(await readFile(join(folder, otherUpload), 'utf8')).toBe(
      'another upload',
    );
    expect((await readdir(folder)).sort()).toEqual([otherUpload, target]);
  },
);

test('a changed upload folder leaves no temporary files beside the independent file', async () => {
  const homeDir = makeTempDir('library-exclusive-open-');
  const library = new ProjectLibraryUploads({ homeDir });
  const folder = library.folderFor('project');
  const parent = join(folder, 'notes');
  const parked = join(folder, 'parked');
  const separate = join(homeDir, 'separate');
  await library.write(
    'project',
    'notes/report.txt',
    Buffer.from('Library report'),
  );
  await mkdir(separate);
  await writeFile(join(separate, 'report.txt'), 'Independent report');
  beforeExclusiveOpen = async () => {
    await rename(parent, parked);
    await symlink(separate, parent, 'dir');
  };
  await expect(
    library.write('project', 'notes/report.txt', Buffer.from('New contents')),
  ).rejects.toThrow('Library path');
  expect(await readdir(separate)).toEqual(['report.txt']);
  expect(await readFile(join(separate, 'report.txt'), 'utf8')).toBe(
    'Independent report',
  );
  expect(await readFile(join(parked, 'report.txt'), 'utf8')).toBe(
    'Library report',
  );
});

test('an upload whose parent disappears during exclusive open returns a Library refusal', async () => {
  const homeDir = makeTempDir('library-missing-parent-');
  const library = new ProjectLibraryUploads({ homeDir });
  const folder = library.folderFor('project');
  beforeExclusiveOpen = () =>
    rename(join(folder, 'notes'), join(folder, 'parked'));
  await expect(
    library.write('project', 'notes/report.txt', Buffer.from('Draft')),
  ).rejects.toBeInstanceOf(ProjectLibraryPathError);
  expect(await readdir(join(folder, 'parked'))).toEqual([]);
});
