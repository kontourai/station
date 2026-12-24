import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  darwinVolumeBinding,
  descriptorStillNamed,
  linkNamesEntry,
  linuxVolumeBinding,
  ProjectLibraryUnavailableError,
  windowsVolumeBinding,
  withLibraryReadDirectory,
} from '../project-library-directory.js';

const makeTempDir = trackTempDirs();

test.each(['hfs', 'msdos', 'exfat', 'smbfs', 'nfs', ''])(
  'a macOS volume of type "%s" refuses to bind names',
  (fsType) => {
    expect(() => darwinVolumeBinding(fsType)).toThrow(
      ProjectLibraryUnavailableError,
    );
  },
);

test('an APFS volume binds names through ctime', () => {
  expect(darwinVolumeBinding('apfs')).toBe('fine-ctime');
});

test('a Windows folder stamped on whole 10 ms refuses; an NTFS-precise one binds through ctime', () => {
  const tick = 10_000_000n;
  expect(() =>
    windowsVolumeBinding({
      ctimeNs: 1_700_000_000n * tick,
      mtimeNs: 42n * tick,
    }),
  ).toThrow(ProjectLibraryUnavailableError);
  expect(
    windowsVolumeBinding({
      ctimeNs: 1_700_000_000n * tick + 1_234_500n,
      mtimeNs: 42n * tick,
    }),
  ).toBe('fine-ctime');
});

test.skipIf(process.platform !== 'darwin')(
  'the Library on this APFS volume binds names through ctime',
  async () => {
    const root = makeTempDir('library-binding-');
    await mkdir(join(root, 'project'));
    await withLibraryReadDirectory(
      root,
      join(root, 'project'),
      async (folder) => {
        expect(await folder.nameBinding()).toBe('fine-ctime');
      },
    );
  },
);

/** A `/proc/self/fd` stand-in: each descriptor link answers what the test says. */
function procLinks(links: Record<string, string | Buffer>) {
  const calls: string[] = [];
  return {
    calls,
    io: {
      async barrier(directory: string) {
        calls.push(`barrier ${directory}`);
      },
      async readlink(path: string) {
        calls.push(`readlink ${path}`);
        const target = links[path];
        if (target === undefined)
          throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        return Buffer.isBuffer(target) ? target : Buffer.from(target);
      },
    },
  };
}

test.each([
  ['still the entry it was opened through', '/library/notes/report.txt', true],
  [
    'unlinked after it was opened',
    '/library/notes/report.txt (deleted)',
    false,
  ],
  ['renamed to another name', '/library/notes/moved.txt', false],
  ['moved to another folder', '/outside/report.txt', false],
])('a Linux descriptor %s', async (_case, opened, expected) => {
  const { calls, io } = procLinks({
    '/proc/self/fd/7': opened,
    '/proc/self/fd/5': '/library/notes',
  });
  expect(
    await descriptorStillNamed('/proc/self/fd/5', 7, 'report.txt', io),
  ).toBe(expected);
  // The barrier comes before either link is read.
  expect(calls[0]).toBe('barrier /proc/self/fd/5');
  expect(calls.slice(1).sort()).toEqual([
    'readlink /proc/self/fd/5',
    'readlink /proc/self/fd/7',
  ]);
});

test('a Linux descriptor whose folder was removed is not still named', async () => {
  const { io } = procLinks({
    '/proc/self/fd/7': '/library/notes/report.txt',
    '/proc/self/fd/5': '/library/notes (deleted)',
  });
  expect(
    await descriptorStillNamed('/proc/self/fd/5', 7, 'report.txt', io),
  ).toBe(false);
});

test('a Linux descriptor directly under the filesystem root is matched without a doubled slash', async () => {
  const { io } = procLinks({
    '/proc/self/fd/7': '/report.txt',
    '/proc/self/fd/5': '/',
  });
  expect(
    await descriptorStillNamed('/proc/self/fd/5', 7, 'report.txt', io),
  ).toBe(true);
});

test.skipIf(process.platform !== 'linux')(
  'on Linux a real descriptor stops being named once its entry is unlinked, even after a relink',
  async () => {
    const root = makeTempDir('library-descriptor-');
    await mkdir(join(root, 'notes'));
    await writeFile(join(root, 'notes', 'report.txt'), 'Report');
    await withLibraryReadDirectory(
      root,
      join(root, 'notes'),
      async (folder) => {
        expect(await folder.nameBinding()).toBe('descriptor-path');
        const file = await folder.openFile('report.txt');
        try {
          expect(await folder.stillNamed(file, 'report.txt')).toBe(true);
          const { link, unlink } = await import('node:fs/promises');
          await link(
            join(root, 'notes', 'report.txt'),
            join(root, 'notes', 'kept.txt'),
          );
          await unlink(join(root, 'notes', 'report.txt'));
          expect(await folder.stillNamed(file, 'report.txt')).toBe(false);
          await link(
            join(root, 'notes', 'kept.txt'),
            join(root, 'notes', 'report.txt'),
          );
          expect(await folder.stillNamed(file, 'report.txt')).toBe(false);
          expect([...(await folder.boundStats(['report.txt'])).keys()]).toEqual(
            ['report.txt'],
          );
        } finally {
          await file.close();
        }
      },
    );
  },
);

test.each([
  [0xef53, 'ext4'],
  [0x58465342, 'xfs'],
  [0x9123683e, 'btrfs'],
  [0x01021994, 'tmpfs'],
  [0xf2f52010, 'f2fs'],
  [0x794c7630, 'overlayfs'],
])('a Linux %s volume (%s) binds names through descriptors', (type) => {
  expect(linuxVolumeBinding(type)).toBe('descriptor-path');
});

test.each([
  [0x6969, 'NFS'],
  [0xff534d42, 'CIFS'],
  [0xfe534d42, 'SMB2'],
  [0x65735546, 'FUSE'],
  [0x01021994 + 1, 'unknown'],
  [0x01021997, '9p'],
  // virtiofs reports FUSE's magic, so the FUSE case covers it.
])('a Linux %s volume (%s) refuses to bind names', (type) => {
  expect(() => linuxVolumeBinding(type)).toThrow(
    ProjectLibraryUnavailableError,
  );
});

test('a descriptor link ending in the deleted mark never counts as named, even when it matches the name', () => {
  // Opened as `x (deleted)`, renamed to `x`, then unlinked: the link reads
  // exactly the expected path again.
  const bytes = (value: string) => Buffer.from(value);
  expect(
    linkNamesEntry(
      bytes('/library/notes/x (deleted)'),
      bytes('/library/notes'),
      'x (deleted)',
    ),
  ).toBe(false);
  expect(
    linkNamesEntry(
      bytes('/library/old (deleted)/x'),
      bytes('/library/old (deleted)'),
      'x',
    ),
  ).toBe(false);
  expect(
    linkNamesEntry(bytes('/library/notes/x'), bytes('/library/notes'), 'x'),
  ).toBe(true);
});

test('a Linux descriptor opened as a name ending in the deleted mark is not still named', async () => {
  const { io } = procLinks({
    '/proc/self/fd/7': '/library/notes/x (deleted)',
    '/proc/self/fd/5': '/library/notes',
  });
  expect(
    await descriptorStillNamed('/proc/self/fd/5', 7, 'x (deleted)', io),
  ).toBe(false);
});

test.skipIf(process.platform !== 'linux')(
  'on Linux a descriptor opened as "x (deleted)" is not still named after it is renamed to x and unlinked',
  async () => {
    const root = makeTempDir('library-deleted-mark-');
    const notes = join(root, 'notes');
    await mkdir(notes);
    const outside = join(root, 'outside.txt');
    await writeFile(outside, 'Outside');
    const { link, rename, unlink } = await import('node:fs/promises');
    await link(outside, join(notes, 'x (deleted)'));
    await withLibraryReadDirectory(root, notes, async (folder) => {
      const file = await folder.openFile('x (deleted)');
      try {
        await rename(join(notes, 'x (deleted)'), join(notes, 'x'));
        await unlink(join(notes, 'x'));
        // The outside name is now the only one, and the link reads
        // ".../x (deleted)" exactly as the opened name would.
        expect((await file.stat()).nlink).toBe(1n);
        expect(await folder.stillNamed(file, 'x (deleted)')).toBe(false);
      } finally {
        await file.close();
      }
      await link(outside, join(notes, 'y (deleted)'));
      expect((await folder.boundStats(['y (deleted)'])).size).toBe(0);
    });
  },
);

test('a descriptor link is compared as bytes, so a name that is not valid UTF-8 never matches', () => {
  // Two different raw names, \xff and \xfe, both decode to U+FFFD. As text
  // they would match; as bytes neither matches the decoded entry name.
  const parent = Buffer.from('/library/notes');
  const opened = Buffer.concat([parent, Buffer.from([0x2f, 0xff, 0x2e, 0x74])]);
  const decoded = Buffer.from([0xfe, 0x2e, 0x74]).toString('utf8');
  expect(opened.toString('utf8')).toBe(`/library/notes/${decoded}`);
  expect(linkNamesEntry(opened, parent, decoded)).toBe(false);
  // Valid UTF-8, including non-ASCII, still matches exactly.
  expect(
    linkNamesEntry(
      Buffer.from('/library/notes/résumé.txt'),
      parent,
      'résumé.txt',
    ),
  ).toBe(true);
});

test('each refusal carries its reason and, where known, the filesystem', () => {
  for (const [check, reason, fsType] of [
    [() => linuxVolumeBinding(0x6969), 'filesystem-unsupported', '0x6969'],
    [() => darwinVolumeBinding('hfs'), 'coarse-timestamps', 'hfs'],
  ] as const) {
    try {
      check();
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ProjectLibraryUnavailableError);
      expect(error).toMatchObject({ reason, fsType });
    }
  }
});
