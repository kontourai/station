import {
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import * as pinned from '../project-library-directory.js';
import {
  namesWindowsDevice,
  ProjectLibraryPathError,
  ProjectLibraryPermissionError,
  ProjectLibraryUnavailableError,
  ProjectLibraryUploads,
} from '../project-library-uploads.js';

const makeTempDir = trackTempDirs();
const failure = new Error('injected upload I/O failure');
let failAt: 'writeFile' | 'sync' | 'close' | undefined;
let beforeExclusiveOpen: (() => Promise<void>) | undefined;
let afterExclusiveOpen: (() => Promise<void>) | undefined;
// Publish as a link, as on Linux and Windows, and run this before staging clears.
let duringLinkPublish: (() => Promise<void>) | undefined;
// Run after a read opens the file, and after its first chunk of bytes.
let afterReadOpen: (() => Promise<void>) | undefined;
let afterFirstRead: (() => Promise<void>) | undefined;
// Replace a read's lookup of a name with what the test says the kernel saw.
// Report the volume as one whose timestamps are too coarse to bind names.
let coarseVolume = false;
let duringLookup:
  | ((
      name: string,
      real: () => Promise<pinned.LibraryStat>,
    ) => Promise<pinned.LibraryStat>)
  | undefined;

/** A read directory, and every child it opens, that runs the hooks above. */
function observedReads(
  directory: pinned.LibraryReadDirectory,
): pinned.LibraryReadDirectory {
  return {
    ...directory,
    nameBinding: () =>
      coarseVolume
        ? Promise.reject(
            new pinned.ProjectLibraryUnavailableError('coarse timestamps'),
          )
        : directory.nameBinding(),
    stat: (name) =>
      duringLookup
        ? duringLookup(name, () => directory.stat(name))
        : directory.stat(name),
    withDirectory: (name, use) =>
      directory.withDirectory(name, (child, identity) =>
        use(observedReads(child), identity),
      ),
    async openFile(name) {
      const file = await directory.openFile(name);
      await afterReadOpen?.();
      let reads = 0;
      return {
        ...file,
        async read(buffer, offset, length, position) {
          const bytes = await file.read(buffer, offset, length, position);
          reads += 1;
          if (reads === 1) await afterFirstRead?.();
          return bytes;
        },
      };
    },
  };
}

vi.mock('../project-library-directory.js', async (importOriginal) => {
  const real = await importOriginal<typeof pinned>();
  return {
    ...real,
    withLibraryReadDirectory: (
      ...[root, path, use]: Parameters<typeof pinned.withLibraryReadDirectory>
    ) =>
      real.withLibraryReadDirectory(root, path, (directory, identity) =>
        use(observedReads(directory), identity),
      ),
    withLibraryDirectory: (
      ...[root, path, use]: Parameters<typeof pinned.withLibraryDirectory>
    ) =>
      real.withLibraryDirectory(root, path, (directory, identity) =>
        use(
          {
            ...directory,
            ...(duringLinkPublish
              ? {
                  publishLeavesSource: true,
                  async publish(from: string, to: string) {
                    await directory.link(from, to);
                    await duringLinkPublish?.();
                  },
                }
              : {}),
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
  duringLinkPublish = undefined;
  afterReadOpen = undefined;
  afterFirstRead = undefined;
  duringLookup = undefined;
  coarseVolume = false;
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

test('a Project can be deleted before anybody has put a file into a Library', async () => {
  const homeDir = makeTempDir('station-library-unused-');
  const uploads = new ProjectLibraryUploads({ homeDir });
  const deleteProject = vi.fn(async () => {});
  await uploads.removeProject('never-used', deleteProject);
  expect(deleteProject).toHaveBeenCalledOnce();
  expect(await readdir(homeDir)).toEqual([]);
});

// Windows refuses to move a folder that is in use
// (project-library-directory.windows.test.ts).
test.skipIf(process.platform === 'win32')(
  'a changed upload folder leaves no temporary files beside the independent file',
  async () => {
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
  },
);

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

test.skipIf(process.platform === 'win32')(
  'an upload whose parent disappears during exclusive open returns a Library refusal',
  async () => {
    const homeDir = makeTempDir('library-missing-parent-');
    const library = new ProjectLibraryUploads({ homeDir });
    const folder = library.folderFor('project');
    beforeExclusiveOpen = () =>
      rename(join(folder, 'notes'), join(folder, 'parked'));
    await expect(
      library.write('project', 'notes/report.txt', Buffer.from('Draft')),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);
    expect(await readdir(join(folder, 'parked'))).toEqual([]);
  },
);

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

test.skipIf(process.platform === 'win32')(
  'where publishing is a link, only the file this process is publishing may briefly have a second name',
  async () => {
    const homeDir = makeTempDir('library-link-publish-');
    const library = new ProjectLibraryUploads({ homeDir });
    const folder = library.folderFor('project');
    await library.write('project', 'notes/report.txt', Buffer.from('Saved'));
    await writeFile(join(homeDir, 'outside.txt'), 'Outside');
    await link(
      join(homeDir, 'outside.txt'),
      join(folder, 'notes', 'linked.txt'),
    );
    let during: string | undefined;
    let linkedDuring: unknown;
    let listedDuring: string[] = [];
    duringLinkPublish = async () => {
      during = (
        await library.read('project', 'notes/report.txt')
      ).bytes.toString('utf8');
      linkedDuring = await library
        .read('project', 'notes/linked.txt')
        .catch((error: unknown) => error);
      listedDuring = (await library.list('project')).uploads.map(
        (upload) => upload.relativePath,
      );
    };

    await library.write(
      'project',
      'notes/report.txt',
      Buffer.from('Replacement'),
    );
    duringLinkPublish = undefined;

    expect(during).toBe('Replacement');
    expect(linkedDuring).toBeInstanceOf(ProjectLibraryPathError);
    expect(listedDuring).toEqual(['notes/report.txt']);
    expect((await readdir(join(folder, 'notes'))).sort()).toEqual([
      'linked.txt',
      'report.txt',
    ]);
    expect(
      (await library.read('project', 'notes/report.txt')).bytes.toString(
        'utf8',
      ),
    ).toBe('Replacement');
  },
);

test.each(['EACCES', 'EPERM'] as const)(
  'an upload the host refuses with %s is a permission refusal, not a changed path',
  async (code) => {
    const library = new ProjectLibraryUploads({
      homeDir: makeTempDir('library-permission-'),
    });
    beforeExclusiveOpen = async () => {
      throw Object.assign(new Error('injected filesystem error'), { code });
    };
    await expect(
      library.write('project', 'report.txt', Buffer.from('Draft')),
    ).rejects.toBeInstanceOf(ProjectLibraryPermissionError);
    expect(await readdir(library.folderFor('project'))).toEqual([]);
  },
);

test('a read refuses an outside file whose Library name is unlinked after it is opened', async () => {
  const homeDir = makeTempDir('library-unlinked-name-');
  const library = new ProjectLibraryUploads({ homeDir });
  const folder = library.folderFor('project');
  await library.write('project', 'notes/keep.txt', Buffer.from('Keep'));
  const outside = join(homeDir, 'outside.txt');
  await writeFile(outside, 'Outside bytes');
  const name = join(folder, 'notes', 'linked.txt');
  await link(outside, name);
  // Unlinking the Library name leaves the outside name as the only one, so
  // the open file now counts a single link.
  afterReadOpen = () => unlink(name);
  await expect(
    library.read('project', 'notes/linked.txt'),
  ).rejects.toBeInstanceOf(ProjectLibraryPathError);
  expect(await readFile(outside, 'utf8')).toBe('Outside bytes');
});

// Windows never lets this happen: see the next test.
test.skipIf(process.platform === 'win32')(
  'a read refuses bytes whose Library name now names another file',
  async () => {
    const homeDir = makeTempDir('library-replaced-name-');
    const library = new ProjectLibraryUploads({ homeDir });
    const folder = library.folderFor('project');
    await library.write('project', 'notes/report.txt', Buffer.from('Original'));
    afterFirstRead = async () => {
      await writeFile(join(folder, 'notes', 'other.txt'), 'Replacement');
      await rename(
        join(folder, 'notes', 'other.txt'),
        join(folder, 'notes', 'report.txt'),
      );
    };
    await expect(
      library.read('project', 'notes/report.txt'),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);
    afterFirstRead = undefined;
    expect(
      (await library.read('project', 'notes/report.txt')).bytes.toString(
        'utf8',
      ),
    ).toBe('Replacement');
  },
);

test.runIf(process.platform === 'win32')(
  'Windows keeps another file from replacing one while it is read',
  async () => {
    const homeDir = makeTempDir('library-replace-refused-');
    const library = new ProjectLibraryUploads({ homeDir });
    const folder = library.folderFor('project');
    await library.write('project', 'notes/report.txt', Buffer.from('Original'));
    const other = join(folder, 'notes', 'other.txt');
    await writeFile(other, 'Replacement');
    let refusal: unknown;
    afterFirstRead = async () => {
      refusal = await rename(other, join(folder, 'notes', 'report.txt')).then(
        () => 'replaced',
        (error: NodeJS.ErrnoException) => error.code,
      );
    };
    const { bytes } = await library.read('project', 'notes/report.txt');
    expect(refusal).toBe('EPERM');
    expect(bytes.toString('utf8')).toBe('Original');
  },
);

test('a read refuses bytes whose file was moved aside for another one', async () => {
  const homeDir = makeTempDir('library-moved-aside-');
  const library = new ProjectLibraryUploads({ homeDir });
  const folder = library.folderFor('project');
  await library.write('project', 'notes/report.txt', Buffer.from('Original'));
  const report = join(folder, 'notes', 'report.txt');
  await writeFile(join(folder, 'notes', 'other.txt'), 'Replacement');
  let swapped = false;
  afterFirstRead = async () => {
    await rename(report, join(folder, 'notes', 'old.txt'));
    await rename(join(folder, 'notes', 'other.txt'), report);
    swapped = true;
  };
  await expect(
    library.read('project', 'notes/report.txt'),
  ).rejects.toBeInstanceOf(ProjectLibraryPathError);
  // The refusal is Station's, not one of the two moves failing.
  expect(swapped).toBe(true);
  afterFirstRead = undefined;
  expect(
    (await library.read('project', 'notes/report.txt')).bytes.toString('utf8'),
  ).toBe('Replacement');
});

test('a read refuses an outside file even when a lookup reports one link because an unlink landed mid-lookup', async () => {
  const homeDir = makeTempDir('library-torn-lookup-');
  const library = new ProjectLibraryUploads({ homeDir });
  const folder = library.folderFor('project');
  await library.write('project', 'notes/keep.txt', Buffer.from('Keep'));
  const outside = join(homeDir, 'outside.txt');
  await writeFile(outside, 'Outside bytes');
  const name = join(folder, 'notes', 'linked.txt');
  await link(outside, name);
  // The handle's link count drops to one once the Library name is unlinked.
  afterReadOpen = () => unlink(name);
  let lookups = 0;
  duringLookup = async (entry, real) => {
    lookups += 1;
    // The first lookup is the one before opening; later ones are the checks.
    if (entry !== 'linked.txt' || lookups === 1) return real();
    // The kernel finds the relinked entry, then an unlink lands before it
    // reads the inode: the name looks present with a single link.
    await link(outside, name);
    const found = await real();
    await unlink(name);
    const inode = await lstat(outside, { bigint: true });
    return {
      dev: found.dev,
      ino: found.ino,
      nlink: inode.nlink,
      size: found.size,
      mtimeNs: inode.mtimeNs,
      ctimeNs: inode.ctimeNs,
      isFile: () => true,
      isDirectory: () => false,
    };
  };
  await expect(
    library.read('project', 'notes/linked.txt'),
  ).rejects.toBeInstanceOf(ProjectLibraryPathError);
  // Linux binds through the descriptor instead of looking the name up again.
  if (process.platform !== 'linux') expect(lookups).toBeGreaterThan(1);
  expect(await readFile(outside, 'utf8')).toBe('Outside bytes');
});

test('a listing leaves out an outside file whose lookups report one link because unlinks land mid-lookup', async () => {
  const homeDir = makeTempDir('library-torn-listing-');
  const library = new ProjectLibraryUploads({ homeDir });
  const folder = library.folderFor('project');
  await library.write('project', 'notes/keep.txt', Buffer.from('Keep'));
  const outside = join(homeDir, 'outside.txt');
  await writeFile(outside, 'Outside bytes');
  const name = join(folder, 'notes', 'linked.txt');
  await link(outside, name);
  let torn = 0;
  // Every lookup of the name: the entry is (re)linked and found, then an
  // unlink lands before the kernel reads the inode.
  duringLookup = async (entry, real) => {
    if (entry !== 'linked.txt') return real();
    torn += 1;
    await link(outside, name).catch(() => undefined);
    const found = await real();
    await unlink(name);
    const inode = await lstat(outside, { bigint: true });
    return {
      dev: found.dev,
      ino: found.ino,
      nlink: inode.nlink,
      size: found.size,
      mtimeNs: inode.mtimeNs,
      ctimeNs: inode.ctimeNs,
      isFile: () => true,
      isDirectory: () => false,
    };
  };
  const listed = (await library.list('project')).uploads.map(
    (upload) => upload.relativePath,
  );
  duringLookup = undefined;
  expect(torn).toBeGreaterThan(0);
  expect(listed).toEqual(['notes/keep.txt']);
});

test('on a volume whose timestamps are too coarse to bind names, reads and listings refuse instead of weakening', async () => {
  const homeDir = makeTempDir('library-coarse-volume-');
  const library = new ProjectLibraryUploads({ homeDir });
  await library.write('project', 'notes/report.txt', Buffer.from('Report'));
  coarseVolume = true;
  await expect(
    library.read('project', 'notes/report.txt'),
  ).rejects.toBeInstanceOf(ProjectLibraryUnavailableError);
  await expect(library.list('project')).rejects.toBeInstanceOf(
    ProjectLibraryUnavailableError,
  );
  // Uploads check the quota through a listing, so they refuse too.
  await expect(
    library.write('project', 'notes/other.txt', Buffer.from('Other')),
  ).rejects.toBeInstanceOf(ProjectLibraryUnavailableError);
  coarseVolume = false;
  expect(
    (await library.read('project', 'notes/report.txt')).bytes.toString('utf8'),
  ).toBe('Report');
});

test.each([
  ['CON', true],
  ['con.txt', true],
  ['nul .txt', true],
  ['notes/Aux.md', true],
  ['com1/note.txt', true],
  ['LPT\u00b2', true],
  ['CONIN$', true],
  ['console.txt', false],
  ['com10.txt', false],
  ['com.txt', false],
  ['notes/my con.txt', false],
  ['null.txt', false],
])('%s is a Windows device: %s', (path, device) => {
  expect(namesWindowsDevice(path)).toBe(device);
});
