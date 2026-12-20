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
import * as pinned from '../project-library-directory.js';
import {
  ProjectLibraryPathError,
  ProjectLibraryUploads,
} from '../project-library-uploads.js';

const makeTempDir = trackTempDirs();
const failure = new Error('injected upload I/O failure');
let failAt: 'writeFile' | 'sync' | 'close' | undefined;
let beforeExclusiveOpen: (() => Promise<void>) | undefined;
let afterExclusiveOpen: (() => Promise<void>) | undefined;

vi.mock('../project-library-directory.js', async (importOriginal) => {
  const real = await importOriginal<typeof pinned>();
  return {
    ...real,
    withLibraryDirectory: (
      ...[root, path, use]: Parameters<typeof pinned.withLibraryDirectory>
    ) =>
      real.withLibraryDirectory(root, path, (directory, identity) =>
        use(
          {
            ...directory,
            async createUpload() {
              await beforeExclusiveOpen?.();
              const handle = await directory.createUpload();
              await afterExclusiveOpen?.();
              if (!failAt) return handle;
              const method = failAt;
              return {
                ...handle,
                [method]: async () => {
                  if (method === 'close') await handle.close();
                  throw failure;
                },
              };
            },
          },
          identity,
        ),
      ),
  };
});

afterEach(() => {
  failAt = undefined;
  beforeExclusiveOpen = undefined;
  afterExclusiveOpen = undefined;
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
  expect(await readdir(parked)).toEqual(['report.txt']);
});

test.skipIf(process.platform === 'win32')(
  'staging follows the held Library directory during a folder move and is cleared on refusal',
  async () => {
    const library = new ProjectLibraryUploads({
      homeDir: makeTempDir('library-held-staging-'),
    });
    await library.write(
      'project',
      'notes/report.txt',
      Buffer.from('Saved report'),
    );
    const root = library.folderFor('project');
    const parent = join(root, 'notes');
    const parked = join(root, 'parked');
    let duringStaging: string[] = [];
    beforeExclusiveOpen = async () => {
      await rename(parent, parked);
      await mkdir(parent);
      await writeFile(join(parent, 'keep.txt'), 'Independent file');
    };
    afterExclusiveOpen = async () => {
      duringStaging = await readdir(parked);
    };

    await expect(
      library.write(
        'project',
        'notes/report.txt',
        Buffer.from('Unpublished replacement'),
      ),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);

    expect(duringStaging).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^\.upload-.*\.tmp$/),
        'report.txt',
      ]),
    );
    expect(await readdir(parked)).toEqual(['report.txt']);
    expect(await readFile(join(parked, 'report.txt'), 'utf8')).toBe(
      'Saved report',
    );
    expect(await readdir(parent)).toEqual(['keep.txt']);
    expect(await readFile(join(parent, 'keep.txt'), 'utf8')).toBe(
      'Independent file',
    );
  },
);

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

test.each(['EINVAL', 'EACCES', 'ENOTEMPTY'] as const)(
  'an upload interrupted by %s returns a Library refusal',
  async (code) => {
    const library = new ProjectLibraryUploads({
      homeDir: makeTempDir('library-interrupted-'),
    });
    beforeExclusiveOpen = async () => {
      throw Object.assign(new Error('injected filesystem error'), { code });
    };
    await expect(
      library.write('project', 'report.txt', Buffer.from('Draft')),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);
    expect(await readdir(library.folderFor('project'))).toEqual([]);
  },
);

test('a new Library service clears abandoned artifacts in the active Project and preserves quarantined contents', async () => {
  const homeDir = makeTempDir('library-artifact-sweep-');
  const library = new ProjectLibraryUploads({ homeDir });
  const active = library.folderFor('project');
  const other = library.folderFor('other-project');
  const notes = join(active, 'notes');
  await mkdir(notes, { recursive: true });
  await mkdir(other, { recursive: true });
  const artifactId = '00000000-0000-4000-8000-000000000001';
  const upload = `.upload-${artifactId}.tmp`;
  const quarantine = `.remove-${artifactId}`;
  await writeFile(join(notes, upload), 'Partial upload');
  await writeFile(join(notes, quarantine), 'Previous document');
  await writeFile(join(notes, '.upload-owner.txt'), 'Unrelated hidden file');
  await writeFile(join(other, upload), 'Other project upload');
  await symlink(other, join(notes, 'linked'), 'junction');
  await symlink(
    join(other, upload),
    join(notes, `.upload-${artifactId}-abcd12.tmp`),
    'file',
  );

  await library.write('project', 'current.txt', Buffer.from('New document'));

  const recovered = `Recovered Library file ${artifactId}`;
  expect((await readdir(notes)).sort()).toEqual([
    `.upload-${artifactId}-abcd12.tmp`,
    '.upload-owner.txt',
    recovered,
    'linked',
  ]);
  expect(await readFile(join(notes, recovered), 'utf8')).toBe(
    'Previous document',
  );
  expect(await readFile(join(other, upload), 'utf8')).toBe(
    'Other project upload',
  );
});
