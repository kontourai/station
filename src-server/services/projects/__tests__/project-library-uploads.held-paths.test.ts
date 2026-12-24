import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  ProjectLibraryUnavailableError,
  ProjectLibraryUploads,
} from '../project-library-uploads.js';

// Every /proc/self/fd path is missing, as on a Linux host without /proc.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const missing = (path: unknown) =>
    typeof path === 'string' && path.startsWith('/proc/self/fd');
  const refuse = () =>
    Promise.reject(
      Object.assign(new Error('no such file or directory'), { code: 'ENOENT' }),
    );
  const guard =
    <F extends (...args: never[]) => Promise<unknown>>(method: F) =>
    (...args: Parameters<F>) =>
      missing(args[0]) ? refuse() : method(...args);
  return {
    ...real,
    stat: guard(real.stat),
    lstat: guard(real.lstat),
    open: guard(real.open),
    mkdir: guard(real.mkdir),
    readdir: guard(real.readdir),
  };
});

const makeTempDir = trackTempDirs();

test.skipIf(process.platform === 'win32')(
  'without /proc/self/fd, Library reads, listings, uploads and deletes refuse instead of resolving names',
  async () => {
    const home = makeTempDir('library-held-paths-');
    const folder = join(home, 'project-library', 'project');
    await mkdir(join(folder, 'a'), { recursive: true });
    await writeFile(join(folder, 'a', 'file.txt'), 'inside');
    const library = new ProjectLibraryUploads({ homeDir: home });
    // macOS uses directory-relative calls; take the Linux path there too.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    if (process.platform === 'darwin')
      Object.defineProperty(process, 'platform', { value: 'linux' });
    let deleted = false;
    try {
      await expect(library.list('project')).rejects.toBeInstanceOf(
        ProjectLibraryUnavailableError,
      );
      await expect(
        library.read('project', 'a/file.txt'),
      ).rejects.toBeInstanceOf(ProjectLibraryUnavailableError);
      await expect(
        library.write('project', 'a/new.txt', Buffer.from('new')),
      ).rejects.toBeInstanceOf(ProjectLibraryUnavailableError);
      await expect(
        library.removeProject('project', async () => {
          deleted = true;
        }),
      ).rejects.toBeInstanceOf(ProjectLibraryUnavailableError);
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
    expect(deleted).toBe(false);
    expect(await readdir(join(folder, 'a'))).toEqual(['file.txt']);
    expect(await readFile(join(folder, 'a', 'file.txt'), 'utf8')).toBe(
      'inside',
    );
  },
);
