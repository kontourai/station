/**
 * Not for Windows: every test here is skipped there, and a focused run fails for
 * a file in which nothing passes. Windows' own cases are in
 * `project-library-uploads.test.ts`.
 */
import {
  chmod,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, join } from 'node:path';
import {
  setTimeout as sleep,
  setImmediate as yieldToLoop,
} from 'node:timers/promises';
import {
  PROJECT_LIBRARY_LIST_MAX_UPLOADS,
  PROJECT_LIBRARY_MAX_UPLOAD_BYTES,
} from '@kontourai/station-contracts/project-library';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { renameFolderToFreeByPath } from '../project-library-directory.js';
import {
  ProjectLibraryFullError,
  ProjectLibraryNotFoundError,
  ProjectLibraryPathError,
  ProjectLibraryPermissionError,
  ProjectLibraryUploads,
} from '../project-library-uploads.js';

/**
 * A local process that can write inside a Project's Library folder races the
 * real Library service. It swaps Library directories and files with links to a
 * sentinel folder beside the Library and places a hard link to a sentinel file.
 * No operation may return sentinel bytes or create, change or remove anything
 * in the sentinel folder, and every refusal must be a typed Library refusal.
 */

const makeTempDir = trackTempDirs();
const RACE_MS = 1_500;
/** The longest a race goes on while it has not yet seen what it must see. */
const RACE_LIMIT_MS = 15_000;
const SENTINEL = Buffer.from('SENTINEL-BYTES-OUTSIDE-THE-LIBRARY');
const INSIDE = Buffer.from('inside the Library');

type Swap = (a: string, b: string) => Promise<void>;

/** An atomic two-name exchange, as an attacker would use, where available. */
async function atomicSwap(): Promise<Swap | undefined> {
  try {
    // A module import, not a path read, so the path-read pin scanner has
    // nothing unresolvable to report for this suite.
    const koffi = (await import('koffi')).default;
    const native =
      process.platform === 'darwin'
        ? {
            fn: koffi
              .load('/usr/lib/libSystem.B.dylib')
              .func(
                'int renameatx_np(int, const char *, int, const char *, unsigned int)',
              ),
            // AT_FDCWD and RENAME_SWAP
            cwd: -2,
            flag: 0x2,
          }
        : process.platform === 'linux'
          ? {
              fn: koffi
                .load('libc.so.6')
                .func(
                  'int renameat2(int, const char *, int, const char *, unsigned int)',
                ),
              // AT_FDCWD and RENAME_EXCHANGE
              cwd: -100,
              flag: 0x2,
            }
          : undefined;
    if (!native) return undefined;
    return (a, b) =>
      new Promise((resolve, reject) => {
        native.fn.async(
          native.cwd,
          a,
          native.cwd,
          b,
          native.flag,
          (error: Error | null, result: number) => {
            if (error) reject(error);
            else if (result !== 0) reject(new Error('swap failed'));
            else resolve();
          },
        );
      });
  } catch {
    return undefined;
  }
}

const swap = await atomicSwap();

async function snapshot(directory: string) {
  const self = await lstat(directory);
  const entries = (await readdir(directory, { recursive: true })).sort();
  return {
    self: [self.ino, self.mtimeMs],
    entries: await Promise.all(
      entries.map(async (name) => {
        const info = await lstat(join(directory, name));
        return [
          name,
          info.ino,
          info.mtimeMs,
          info.nlink,
          info.isFile()
            ? (await readFile(join(directory, name))).toString('hex')
            : 'directory',
        ];
      }),
    ),
  };
}

async function fixture(prefix: string) {
  const home = makeTempDir(prefix);
  const outside = join(home, 'outside');
  await mkdir(join(outside, 'b'), { recursive: true });
  await writeFile(join(outside, 'b', 'file.txt'), SENTINEL);
  await writeFile(join(outside, 'file.txt'), SENTINEL);
  const library = new ProjectLibraryUploads({ homeDir: home });
  await library.write('project', 'a/b/file.txt', INSIDE);
  const folder = library.folderFor('project');
  return { home, outside, library, folder, before: await snapshot(outside) };
}

function isTypedRefusal(error: unknown) {
  return (
    error instanceof ProjectLibraryPathError ||
    error instanceof ProjectLibraryNotFoundError
  );
}

/**
 * Run `operation` repeatedly while `churn` keeps changing the Library tree.
 * Each churn step must leave the tree as it found it once it completes.
 * The race lasts RACE_MS. On a busy machine that can be too few operations to
 * see each outcome in `mustSee`, so it goes on until it has, for at most
 * RACE_LIMIT_MS; `expectSeen` then fails for an outcome that never came.
 */
async function race(
  operation: (index: number) => Promise<Buffer | undefined>,
  churn: () => Promise<void>,
  mustSee: readonly ('insideReads' | 'refusals')[] = [],
) {
  const result = {
    churns: 0,
    operations: 0,
    insideReads: 0,
    leaks: 0,
    refusals: 0,
    untyped: [] as string[],
  };
  const start = Date.now();
  const racing = () => {
    const elapsed = Date.now() - start;
    if (elapsed < RACE_MS) return true;
    return (
      elapsed < RACE_LIMIT_MS &&
      mustSee.some((outcome) => result[outcome] === 0)
    );
  };
  const churning = (async () => {
    while (racing()) {
      await churn();
      result.churns += 1;
      if (result.churns % 32 === 0) await yieldToLoop();
    }
  })();
  while (racing()) {
    result.operations += 1;
    try {
      const bytes = await operation(result.operations);
      if (bytes?.equals(SENTINEL)) result.leaks += 1;
      if (bytes?.equals(INSIDE)) result.insideReads += 1;
    } catch (error) {
      if (isTypedRefusal(error)) result.refusals += 1;
      else
        result.untyped.push(
          (error as NodeJS.ErrnoException).code ??
            (error as Error).constructor.name,
        );
    }
  }
  await churning;
  return result;
}

/** A race that never saw this outcome proves nothing, so it must not pass. */
function expectSeen(
  result: Awaited<ReturnType<typeof race>>,
  outcome: 'insideReads' | 'refusals',
) {
  expect(
    result[outcome],
    `the race saw no ${outcome} in ${result.operations} operations within ${RACE_LIMIT_MS} ms, so it proved nothing`,
  ).toBeGreaterThan(0);
}

/** Swap two names, then swap them back, so the tree ends where it began. */
function swapPair(a: string, b: string) {
  const exchange = swap as Swap;
  return async () => {
    await exchange(a, b);
    await exchange(a, b);
  };
}

/** Move a directory aside, put a link in its place, then restore it. */
function renameChurn(target: string, parked: string, outside: string) {
  return async () => {
    await rename(target, parked);
    try {
      await symlink(outside, target, 'dir');
      await rm(target);
    } finally {
      await rename(parked, target);
    }
  };
}

async function expectSentinelUnchanged(
  outside: string,
  before: Awaited<ReturnType<typeof snapshot>>,
) {
  expect(await snapshot(outside)).toEqual(before);
}

test.skipIf(process.platform === 'win32' || !swap)(
  'reads never return outside bytes while a parent directory is atomically swapped with a link',
  async () => {
    const { outside, library, folder, before } = await fixture(
      'library-integrity-parent-swap-',
    );
    const link = join(folder, '.swap-link');
    await symlink(outside, link, 'dir');

    const result = await race(
      async () => (await library.read('project', 'a/b/file.txt')).bytes,
      swapPair(join(folder, 'a'), link),
      ['insideReads', 'refusals'],
    );

    expect(result.churns).toBeGreaterThan(0);
    expect(result.untyped).toEqual([]);
    expect(result.leaks).toBe(0);
    expectSeen(result, 'insideReads');
    expectSeen(result, 'refusals');
    await expectSentinelUnchanged(outside, before);
    expect(
      (await library.read('project', 'a/b/file.txt')).bytes.equals(INSIDE),
    ).toBe(true);
  },
);

test.skipIf(process.platform === 'win32' || !swap)(
  'reads never return outside bytes while the file is atomically swapped with a link',
  async () => {
    const { outside, library, folder, before } = await fixture(
      'library-integrity-file-swap-',
    );
    const link = join(folder, 'a', 'b', '.swap-link');
    await symlink(join(outside, 'b', 'file.txt'), link, 'file');

    const swapFile = swapPair(join(folder, 'a', 'b', 'file.txt'), link);
    const result = await race(async () =>
      (await library.read('project', 'a/b/file.txt')).bytes, async () => {
      await swapFile();
      // Every rename changes the file's ctime, so a read overlapping one is
      // refused. Pause past one read's settle so some reads can finish.
      await sleep(80);
    }, ['insideReads']);

    expect(result.churns).toBeGreaterThan(0);
    expect(result.untyped).toEqual([]);
    expect(result.leaks).toBe(0);
    expectSeen(result, 'insideReads');
    await expectSentinelUnchanged(outside, before);
  },
);

test.skipIf(process.platform === 'win32')(
  'reads during rename churn of a parent directory end in Library bytes or a typed refusal',
  async () => {
    const { outside, library, folder, before } = await fixture(
      'library-integrity-rename-churn-',
    );

    const result = await race(
      async () => (await library.read('project', 'a/b/file.txt')).bytes,
      renameChurn(join(folder, 'a'), join(folder, 'parked'), outside),
      ['refusals'],
    );

    expect(result.churns).toBeGreaterThan(0);
    expect(result.untyped).toEqual([]);
    expect(result.leaks).toBe(0);
    expectSeen(result, 'refusals');
    await expectSentinelUnchanged(outside, before);
  },
);

test.skipIf(process.platform === 'win32')(
  'new directories are never created outside the Library while a parent is replaced by a link',
  async () => {
    const { outside, library, folder, before } = await fixture(
      'library-integrity-create-',
    );
    const link = join(folder, '.swap-link');
    await symlink(outside, link, 'dir');
    const churn = swap
      ? swapPair(join(folder, 'a'), link)
      : renameChurn(join(folder, 'a'), join(folder, 'parked'), outside);

    const result = await race(async (index) => {
      const path = `a/new-${index}/file.txt`;
      await library.write('project', path, INSIDE);
      await library.remove('project', path, () => true);
      return undefined;
    }, churn);

    expect(result.churns).toBeGreaterThan(0);
    expect(result.operations).toBeGreaterThan(0);
    expect(result.untyped).toEqual([]);
    await expectSentinelUnchanged(outside, before);
    expect((await readdir(outside)).sort()).toEqual(['b', 'file.txt']);
    // Creation still works once nothing interferes.
    await library.write('project', 'a/fresh/deeper/file.txt', INSIDE);
    expect(
      (await library.read('project', 'a/fresh/deeper/file.txt')).bytes,
    ).toEqual(INSIDE);
  },
);

test.skipIf(process.platform === 'win32')(
  'listings never include an outside name, size or time while a parent directory is replaced by a link',
  async () => {
    const { outside, library, folder, before } = await fixture(
      'library-integrity-list-',
    );
    const inside = await lstat(join(folder, 'a', 'b', 'file.txt'));
    const link = join(folder, '.swap-link');
    await symlink(outside, link, 'dir');
    const churn = swap
      ? swapPair(join(folder, 'a'), link)
      : renameChurn(join(folder, 'a'), join(folder, 'parked'), outside);

    const result = await race(
      async () => {
        const { uploads } = await library.list('project');
        // The only Library file is a/b/file.txt; anything else came from outside.
        const foreign = uploads.filter(
          (upload) =>
            upload.relativePath !== 'a/b/file.txt' ||
            upload.byteLength !== INSIDE.byteLength ||
            upload.modifiedAt !== inside.mtime.toISOString(),
        );
        if (foreign.length) return SENTINEL;
        return uploads.length ? INSIDE : undefined;
      },
      churn,
      ['insideReads'],
    );

    expect(result.churns).toBeGreaterThan(0);
    expect(result.untyped).toEqual([]);
    expect(result.leaks).toBe(0);
    expectSeen(result, 'insideReads');
    await expectSentinelUnchanged(outside, before);
    expect((await library.list('project')).uploads).toEqual([
      expect.objectContaining({
        relativePath: 'a/b/file.txt',
        byteLength: INSIDE.byteLength,
      }),
    ]);
  },
);

test.skipIf(process.platform === 'win32')(
  'reads during repeated overwrites return whole versions or a typed refusal, and a read after each write returns it',
  async () => {
    const { library } = await fixture('library-integrity-overwrite-');
    const versions = [
      Buffer.from('first version'),
      Buffer.from('the second, longer version'),
    ];
    const seen = { whole: 0, torn: 0, refusals: 0, untyped: [] as string[] };
    let writing = true;
    const reader = (async () => {
      while (writing) {
        try {
          const { bytes } = await library.read('project', 'a/b/file.txt');
          if ([INSIDE, ...versions].some((version) => version.equals(bytes)))
            seen.whole += 1;
          else seen.torn += 1;
        } catch (error) {
          if (isTypedRefusal(error)) seen.refusals += 1;
          else seen.untyped.push((error as NodeJS.ErrnoException).code ?? '');
        }
        await yieldToLoop();
      }
    })();
    const stop = Date.now() + RACE_MS;
    let writes = 0;
    try {
      while (Date.now() < stop) {
        const version = versions[writes % 2];
        await library.write('project', 'a/b/file.txt', version);
        writes += 1;
        // Overwrites are serialized per Project, so this read follows the write.
        expect(
          (await library.read('project', 'a/b/file.txt')).bytes.equals(version),
        ).toBe(true);
      }
    } finally {
      writing = false;
      await reader;
    }

    expect(writes).toBeGreaterThan(0);
    expect(seen.torn).toBe(0);
    expect(seen.untyped).toEqual([]);
    expect(seen.whole).toBeGreaterThan(0);
  },
);

test.skipIf(process.platform === 'win32')(
  'a Library file hard-linked to a file elsewhere is refused without its bytes',
  async () => {
    const { home, outside, library, folder } = await fixture(
      'library-integrity-hardlink-',
    );
    await link(
      join(outside, 'b', 'file.txt'),
      join(folder, 'a', 'b', 'linked.txt'),
    );
    const linked = await snapshot(outside);

    await expect(
      library.read('project', 'a/b/linked.txt'),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);
    // Its size and time belong to the outside file, so it is not listed either.
    expect(
      (await library.list('project')).uploads.map(
        (upload) => upload.relativePath,
      ),
    ).toEqual(['a/b/file.txt']);
    await expectSentinelUnchanged(outside, linked);

    // A Library file that later gains a second name elsewhere is refused too.
    const elsewhere = join(home, 'elsewhere.txt');
    await link(join(folder, 'a', 'b', 'file.txt'), elsewhere);
    await expect(
      library.read('project', 'a/b/file.txt'),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);
    await rm(elsewhere);
    expect(
      (await library.read('project', 'a/b/file.txt')).bytes.equals(INSIDE),
    ).toBe(true);
  },
);

test.skipIf(process.platform === 'win32')(
  'a link or a missing entry at the final name is a typed refusal',
  async () => {
    const { outside, library, folder } = await fixture(
      'library-integrity-final-link-',
    );
    await symlink(
      join(outside, 'b', 'file.txt'),
      join(folder, 'a', 'b', 'link.txt'),
      'file',
    );
    await expect(
      library.read('project', 'a/b/link.txt'),
    ).rejects.toBeInstanceOf(ProjectLibraryNotFoundError);
    await expect(
      library.read('project', 'a/missing/file.txt'),
    ).rejects.toBeInstanceOf(ProjectLibraryNotFoundError);
    await expect(
      library.read('project', 'a/b/file.txt/child.txt'),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);
  },
);

let stages = 0;

/** Build a Project tree away from the churned names, then move it into place. */
async function placeProjectTree(home: string, folder: string, outside: string) {
  stages += 1;
  const stage = join(home, `stage-${stages}`);
  await mkdir(join(stage, 'a', 'b'), { recursive: true });
  await mkdir(join(stage, 'a', 'c'));
  for (let index = 0; index < 5; index += 1)
    await writeFile(join(stage, 'a', 'b', `inside-${index}.txt`), INSIDE);
  await writeFile(join(stage, 'a', 'c', 'inside.txt'), INSIDE);
  await symlink(outside, join(stage, '.swap-link'), 'dir');
  await mkdir(join(folder, '..'), { recursive: true });
  await rename(stage, folder);
}

test.skipIf(process.platform === 'win32')(
  'deleting a Project never follows a link swapped into its folder, and leaves nothing it cannot clean up',
  async () => {
    const home = makeTempDir('library-integrity-remove-project-');
    const outside = join(home, 'outside');
    await mkdir(join(outside, 'b'), { recursive: true });
    for (let index = 0; index < 30; index += 1)
      await writeFile(
        join(outside, index < 15 ? 'b' : '', `file-${index}.txt`),
        SENTINEL,
      );
    const before = await snapshot(outside);
    const library = new ProjectLibraryUploads({ homeDir: home });
    const folder = library.folderFor('project');
    const root = join(folder, '..');
    await placeProjectTree(home, folder, outside);

    // Follow the folder through its retiring and deleted names.
    const result = await race(async () => {
      await library.removeProject('project', async () => undefined);
      await placeProjectTree(home, folder, outside);
      return INSIDE;
    }, async () => {
      for (const name of await readdir(root).catch(() => [] as string[])) {
        const current = join(root, name);
        try {
          if (swap)
            await swapPair(join(current, 'a'), join(current, '.swap-link'))();
          else
            await renameChurn(
              join(current, 'a'),
              join(current, 'parked'),
              outside,
            )();
        } catch {
          // The folder moved or was removed meanwhile.
        }
      }
    }, ['insideReads']);

    expectSeen(result, 'insideReads');
    expect(result.untyped).toEqual([]);
    await expectSentinelUnchanged(outside, before);
    // A later delete sweeps any folder an interrupted removal left behind.
    await library.removeProject('project', async () => undefined);
    await library.removeProject('other', async () => undefined);
    expect(await readdir(root)).toEqual([]);
    await expectSentinelUnchanged(outside, before);
  },
);

test.skipIf(process.platform === 'win32')(
  'a Project delete that fails restores the Library folder, and a refused retire deletes nothing',
  async () => {
    const { library, folder } = await fixture(
      'library-integrity-delete-fails-',
    );
    const failure = new Error('record delete failed');
    await expect(
      library.removeProject('project', async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await readdir(join(folder, '..'))).toEqual(['project']);
    expect((await library.read('project', 'a/b/file.txt')).bytes).toEqual(
      INSIDE,
    );

    await rm(folder, { recursive: true });
    await writeFile(folder, 'not a folder');
    let deleted = false;
    await expect(
      library.removeProject('project', async () => {
        deleted = true;
      }),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);
    expect(deleted).toBe(false);
  },
);

test.skipIf(process.platform === 'win32')(
  'cleanup of a deleted Project folder removes links without following them',
  async () => {
    const { home, outside, library, before } = await fixture(
      'library-integrity-retired-sweep-',
    );
    const root = join(library.folderFor('project'), '..');
    const leftover = join(
      root,
      '.deleted-00000000-0000-4000-8000-000000000002',
    );
    await mkdir(join(leftover, 'a'), { recursive: true });
    await writeFile(join(leftover, 'a', 'inside.txt'), INSIDE);
    await symlink(outside, join(leftover, 'linked'), 'dir');
    await symlink(join(outside, 'b'), join(leftover, 'a', 'linked-b'), 'dir');
    await link(join(outside, 'file.txt'), join(leftover, 'a', 'hard.txt'));
    const linked = await snapshot(outside);

    await library.removeProject('other', async () => undefined);

    expect(await readdir(root)).toEqual(['project']);
    // Only the hard link's count changed back; every outside byte and name stays.
    const after = await snapshot(outside);
    expect(after.entries).toEqual(before.entries);
    expect(linked.entries).not.toEqual(before.entries);
    expect(await readFile(join(home, 'outside', 'file.txt'))).toEqual(SENTINEL);
  },
);

test.skipIf(process.platform === 'win32')(
  'a socket or an unreadable file in the Library does not break listing or uploads',
  async () => {
    const { library, folder } = await fixture('library-integrity-socket-');
    // A short directory: a socket path must stay under the platform limit.
    const short = makeTempDir('sock-');
    const server = createServer();
    try {
      await new Promise<void>((resolve) =>
        server.listen(join(short, 's.sock'), resolve),
      );
      await rename(join(short, 's.sock'), join(folder, 'a', 'socket'));
      await library.write('project', 'a/locked.txt', Buffer.from('locked'));
      await chmod(join(folder, 'a', 'locked.txt'), 0);

      const listed = (await library.list('project')).uploads;
      expect(listed.map((upload) => upload.relativePath)).toEqual([
        'a/b/file.txt',
        'a/locked.txt',
      ]);
      expect(listed[1].byteLength).toBe(6);
      expect(
        (await library.write('project', 'a/new.txt', INSIDE))?.relativePath,
      ).toBe('a/new.txt');
      if (process.getuid?.() !== 0)
        await expect(
          library.read('project', 'a/locked.txt'),
        ).rejects.toBeInstanceOf(ProjectLibraryPathError);
    } finally {
      server.close();
      await chmod(join(folder, 'a', 'locked.txt'), 0o600).catch(() => {});
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'overwriting a hard-linked file counts it as a new file of full size against the quota',
  async () => {
    const { home, library, folder } = await fixture('library-integrity-quota-');
    // Listed files fill the size quota to just below the cap.
    const filler = join(folder, 'filler.bin');
    await writeFile(filler, '');
    await truncate(
      filler,
      PROJECT_LIBRARY_MAX_UPLOAD_BYTES - INSIDE.byteLength - 1_000,
    );
    // A large file elsewhere, hard-linked in, is not listed.
    const elsewhere = join(home, 'elsewhere.bin');
    await writeFile(elsewhere, '');
    await truncate(elsewhere, 10_000);
    await link(elsewhere, join(folder, 'linked.bin'));
    await expect(
      library.write('project', 'linked.bin', Buffer.alloc(2_000)),
    ).rejects.toBeInstanceOf(ProjectLibraryFullError);
    expect((await lstat(elsewhere)).nlink).toBe(2);

    await rm(filler);
    for (let index = 1; index < PROJECT_LIBRARY_LIST_MAX_UPLOADS; index += 1)
      await writeFile(join(folder, `file-${index}.txt`), '');
    // 2,000 listed files: replacing the unlisted name would add a 2,001st.
    await expect(
      library.write('project', 'linked.bin', Buffer.from('x')),
    ).rejects.toBeInstanceOf(ProjectLibraryFullError);
    expect(
      (await library.write('project', 'file-1.txt', Buffer.from('x')))
        ?.relativePath,
    ).toBe('file-1.txt');
  },
);

test.skipIf(process.platform === 'win32')(
  'an outside hard link renamed back and forth with a staging name is never read or listed',
  async () => {
    const { outside, library, folder, before } = await fixture(
      'library-integrity-rename-twin-',
    );
    const parent = join(folder, 'a', 'b');
    const visible = join(parent, 'foo.txt');
    const staging = join(
      parent,
      '.upload-00000000-0000-4000-8000-000000000004.tmp',
    );
    await link(join(outside, 'b', 'file.txt'), visible);
    const linked = await snapshot(outside);

    let reads = 0;
    const result = await race(
      async (index) => {
        if (index % 2) {
          reads += 1;
          return (await library.read('project', 'a/b/foo.txt')).bytes;
        }
        const { uploads } = await library.list('project');
        // foo.txt only ever names the outside file.
        return uploads.some((upload) => upload.relativePath === 'a/b/foo.txt')
          ? SENTINEL
          : undefined;
      },
      async () => {
        try {
          await rename(visible, staging);
        } finally {
          await rename(staging, visible);
        }
      },
    );

    expect(reads).toBeGreaterThan(0);
    expect(result.churns).toBeGreaterThan(0);
    expect(result.untyped).toEqual([]);
    expect(result.leaks).toBe(0);
    await expectSentinelUnchanged(outside, linked);
    await rm(visible);
    await expectSentinelUnchanged(outside, before);
  },
);

test.skipIf(process.platform === 'win32')(
  'a staging name left beside a file is never accepted as its second name, and the next access clears it',
  async () => {
    const { home, library, folder } = await fixture(
      'library-integrity-staging-leftover-',
    );
    const staging = '.upload-00000000-0000-4000-8000-000000000003.tmp';
    await link(
      join(folder, 'a', 'b', 'file.txt'),
      join(folder, 'a', 'b', staging),
    );
    // This service already swept, so the leftover stays until the next sweep.
    await expect(
      library.read('project', 'a/b/file.txt'),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);
    expect((await library.list('project')).uploads).toEqual([]);

    // A restarted service sweeps on its first access, then reads normally.
    const restarted = new ProjectLibraryUploads({ homeDir: home });
    expect(
      (await restarted.read('project', 'a/b/file.txt')).bytes.equals(INSIDE),
    ).toBe(true);
    expect(await readdir(join(folder, 'a', 'b'))).toEqual(['file.txt']);
  },
);

test.skipIf(process.platform === 'win32')(
  'a delete interrupted while the folder was retiring is restored if the Project exists and removed if not',
  async () => {
    const home = makeTempDir('library-integrity-retiring-');
    const root = join(home, 'project-library');
    const retiring = (projectId: string, index: number) =>
      join(
        root,
        `.retiring-${projectId}-00000000-0000-4000-8000-00000000001${index}`,
      );
    // Crash before the record delete: the Project still exists.
    await mkdir(join(retiring('kept', 1), 'notes'), { recursive: true });
    await writeFile(join(retiring('kept', 1), 'notes', 'a.txt'), INSIDE);
    // Crash after the record delete: the Project is gone.
    await mkdir(join(retiring('gone', 2), 'notes'), { recursive: true });
    await writeFile(join(retiring('gone', 2), 'notes', 'b.txt'), INSIDE);
    // The Project exists but its name was reused: keep the folder for review.
    await mkdir(retiring('busy', 3), { recursive: true });
    await mkdir(join(root, 'busy'));
    const library = new ProjectLibraryUploads({
      homeDir: home,
      projectExists: (projectId) => projectId !== 'gone',
    });

    await library.removeProject('other', async () => undefined);
    // Restores run in each Project's own queue; these reads queue after them.
    await library.list('kept');
    await library.list('busy');

    expect((await readdir(root)).sort()).toEqual([
      '.retiring-busy-00000000-0000-4000-8000-000000000013',
      'busy',
      'kept',
    ]);
    expect((await library.read('kept', 'notes/a.txt')).bytes).toEqual(INSIDE);

    // Without a way to ask, cleanup keeps every retiring folder.
    const unaware = new ProjectLibraryUploads({ homeDir: home });
    await mkdir(retiring('gone', 4));
    await unaware.removeProject('other', async () => undefined);
    expect(await readdir(root)).toContain(
      '.retiring-gone-00000000-0000-4000-8000-000000000014',
    );
  },
);

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'a Library folder Station may not move refuses the delete as a permission problem and deletes nothing',
  async () => {
    const { library, folder } = await fixture('library-integrity-permission-');
    const root = join(folder, '..');
    let deleted = false;
    await chmod(root, 0o555);
    try {
      await expect(
        library.removeProject('project', async () => {
          deleted = true;
        }),
      ).rejects.toBeInstanceOf(ProjectLibraryPermissionError);
    } finally {
      await chmod(root, 0o755);
    }
    expect(deleted).toBe(false);
    expect(await readdir(root)).toEqual(['project']);
  },
);

test.skipIf(process.platform === 'win32')(
  'a Project folder replaced by a link to an outside folder is never listed or read through',
  async () => {
    const { outside, library, folder } = await fixture(
      'library-integrity-folder-link-',
    );
    await rename(folder, join(folder, '..', 'parked'));
    await symlink(outside, folder, 'dir');
    await expect(library.list('project')).rejects.toBeInstanceOf(
      ProjectLibraryPathError,
    );
    await expect(library.read('project', 'file.txt')).rejects.toBeInstanceOf(
      ProjectLibraryPathError,
    );
  },
);

test.skipIf(process.platform === 'win32')(
  'a Project with a 240-character id is deleted, and its interrupted retire is kept rather than guessed',
  async () => {
    const home = makeTempDir('library-integrity-long-id-');
    const projectId = `p${'x'.repeat(239)}`;
    const library = new ProjectLibraryUploads({
      homeDir: home,
      projectExists: () => false,
    });
    await library.write(projectId, 'notes/a.txt', INSIDE);
    let deleted = false;
    await library.removeProject(projectId, async () => {
      deleted = true;
    });
    expect(deleted).toBe(true);
    const root = join(home, 'project-library');
    expect(await readdir(root)).toEqual([]);

    // A crash leaves a hashed name; cleanup cannot ask about it, so keeps it.
    const hashed = join(
      root,
      `.retiring-~${'0'.repeat(40)}-00000000-0000-4000-8000-000000000020`,
    );
    await mkdir(join(hashed, 'notes'), { recursive: true });
    await library.removeProject('other', async () => undefined);
    expect(await readdir(root)).toEqual([basename(hashed)]);
  },
);

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'an upload or removal the host refuses is a permission refusal and changes nothing',
  async () => {
    const { library, folder } = await fixture('library-integrity-write-perm-');
    const parent = join(folder, 'a', 'b');
    await chmod(parent, 0o555);
    try {
      await expect(
        library.write('project', 'a/b/new.txt', INSIDE),
      ).rejects.toBeInstanceOf(ProjectLibraryPermissionError);
      await expect(
        library.remove('project', 'a/b/file.txt', () => true),
      ).rejects.toBeInstanceOf(ProjectLibraryPermissionError);
    } finally {
      await chmod(parent, 0o755);
    }
    expect(await readdir(parent)).toEqual(['file.txt']);
    expect(await readFile(join(parent, 'file.txt'))).toEqual(INSIDE);
  },
);

test.skipIf(process.platform === 'win32')(
  'a crash-left folder is not restored to a Project that the delete it waited behind removed',
  async () => {
    const home = makeTempDir('library-integrity-restore-after-delete-');
    const root = join(home, 'project-library');
    const leftover = join(
      root,
      '.retiring-project-00000000-0000-4000-8000-000000000030',
    );
    await mkdir(join(leftover, 'notes'), { recursive: true });
    await writeFile(join(leftover, 'notes', 'old.txt'), INSIDE);
    let exists = true;
    const library = new ProjectLibraryUploads({
      homeDir: home,
      projectExists: () => exists,
    });
    // The delete's own sweep queues a restore behind the delete itself.
    await library.removeProject('project', async () => {
      exists = false;
    });
    // This read queues after that restore and runs the next sweep.
    await library.list('project');
    expect(await readdir(root)).toEqual([]);
  },
);

test.skipIf(process.platform === 'win32')(
  'a restore that claims its name but cannot move the folder releases the claim',
  async () => {
    const parent = makeTempDir('library-integrity-claim-');
    // The folder to restore is gone: the claim must not stay behind.
    await expect(
      renameFolderToFreeByPath(parent, 'missing', 'project', 'linux'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(parent)).toEqual([]);
    // A name already taken is never claimed or replaced.
    await mkdir(join(parent, 'retiring'));
    await mkdir(join(parent, 'project'));
    await writeFile(join(parent, 'project', 'kept.txt'), INSIDE);
    await expect(
      renameFolderToFreeByPath(parent, 'retiring', 'project', 'linux'),
    ).rejects.toMatchObject({ code: 'EEXIST' });
    expect((await readdir(parent)).sort()).toEqual(['project', 'retiring']);
    expect(await readFile(join(parent, 'project', 'kept.txt'))).toEqual(INSIDE);
    // And a free name takes the folder.
    await rm(join(parent, 'project'), { recursive: true });
    await renameFolderToFreeByPath(parent, 'retiring', 'project', 'linux');
    expect(await readdir(parent)).toEqual(['project']);
  },
);

test.skipIf(process.platform === 'win32')(
  'a file whose name ends in the Linux deleted mark is never listed or read',
  async () => {
    const { library, folder } = await fixture(
      'library-integrity-deleted-mark-',
    );
    await writeFile(join(folder, 'a', 'b', 'x (deleted)'), INSIDE);
    await mkdir(join(folder, 'old (deleted)'));
    await writeFile(join(folder, 'old (deleted)', 'y.txt'), INSIDE);
    expect(
      (await library.list('project')).uploads.map(
        (upload) => upload.relativePath,
      ),
    ).toEqual(['a/b/file.txt']);
    await expect(
      library.read('project', 'a/b/x (deleted)'),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);
    await expect(
      library.write('project', 'a/b/z (deleted)', INSIDE),
    ).rejects.toBeInstanceOf(ProjectLibraryPathError);
  },
);
