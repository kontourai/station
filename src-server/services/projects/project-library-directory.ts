import { closeSync, constants, fstatSync, type Stats } from 'node:fs';
import { link, lstat, open, rename, rmdir, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, relative, sep } from 'node:path';
import { getSystemErrorName } from 'node:util';
import { withWindowsPlainAncestors } from '@kontourai/station-shared/windows-file-security';

export type LibraryDirectory = {
  stat(name: string): Stats | Promise<Stats>;
  rename(from: string, to: string): void | Promise<void>;
  link(from: string, to: string): void | Promise<void>;
  unlink(name: string): void | Promise<void>;
  rmdir(name: string): void | Promise<void>;
};

const NOFOLLOW_FILE =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const DIRECTORY_FLAGS = NOFOLLOW_FILE | constants.O_DIRECTORY;
const DARWIN_AT_REMOVEDIR = 0x80;

function darwinCalls() {
  const koffi: typeof import('koffi') = createRequire(import.meta.url)('koffi');
  const system = koffi.load('/usr/lib/libSystem.B.dylib');
  return {
    errno: koffi.errno,
    open: system.func('int openat(int, const char *, int, int)'),
    rename: system.func('int renameat(int, const char *, int, const char *)'),
    link: system.func('int linkat(int, const char *, int, const char *, int)'),
    unlink: system.func('int unlinkat(int, const char *, int)'),
  };
}

let mac: ReturnType<typeof darwinCalls> | undefined;

function checkDarwinResult(
  calls: ReturnType<typeof darwinCalls>,
  result: number,
) {
  if (result >= 0) return result;
  const code = getSystemErrorName(-calls.errno());
  throw Object.assign(new Error('Library directory operation failed'), {
    code,
  });
}

function darwinDirectory(
  fd: number,
  calls: ReturnType<typeof darwinCalls>,
): LibraryDirectory {
  return {
    stat(name) {
      const child = checkDarwinResult(
        calls,
        calls.open(fd, name, NOFOLLOW_FILE, 0),
      );
      try {
        return fstatSync(child);
      } finally {
        closeSync(child);
      }
    },
    rename: (from, to) => {
      checkDarwinResult(calls, calls.rename(fd, from, fd, to));
    },
    link: (from, to) => {
      checkDarwinResult(calls, calls.link(fd, from, fd, to, 0));
    },
    unlink: (name) => {
      checkDarwinResult(calls, calls.unlink(fd, name, 0));
    },
    rmdir(name) {
      checkDarwinResult(calls, calls.unlink(fd, name, DARWIN_AT_REMOVEDIR));
    },
  };
}

function pathDirectory(directory: string): LibraryDirectory {
  return {
    stat: (name) => lstat(join(directory, name)),
    rename: (from, to) => rename(join(directory, from), join(directory, to)),
    link: (from, to) => link(join(directory, from), join(directory, to)),
    unlink: (name) => unlink(join(directory, name)),
    rmdir: (name) => rmdir(join(directory, name)),
  };
}

/**
 * Hold the checked parent for the whole quarantine and its rollback. A path
 * lookup after opening it is only a freshness check, never the mutation target.
 */
export async function withLibraryDirectory<T>(
  root: string,
  path: string,
  use: (directory: LibraryDirectory, identity: Stats) => Promise<T>,
): Promise<T> {
  if (process.platform === 'win32')
    return withWindowsPlainAncestors(join(path, 'entry'), async () =>
      use(pathDirectory(path), await lstat(path)),
    );

  const steps = relative(root, path).split(sep).filter(Boolean);
  const handle = await open(root, DIRECTORY_FLAGS);
  try {
    // Resolve each component from the already opened parent without following links.
    if (process.platform === 'darwin') {
      const calls = (mac ??= darwinCalls());
      const opened: number[] = [];
      try {
        let fd = handle.fd;
        for (const step of steps) {
          fd = checkDarwinResult(
            calls,
            calls.open(fd, step, DIRECTORY_FLAGS, 0),
          );
          opened.push(fd);
        }
        return await use(darwinDirectory(fd, calls), fstatSync(fd));
      } finally {
        for (const fd of opened.reverse()) closeSync(fd);
      }
    }

    const opened: (typeof handle)[] = [];
    try {
      let parent = handle;
      for (const step of steps) {
        parent = await open(
          `/proc/self/fd/${parent.fd}/${step}`,
          DIRECTORY_FLAGS,
        );
        opened.push(parent);
      }
      return await use(
        pathDirectory(`/proc/self/fd/${parent.fd}`),
        await parent.stat(),
      );
    } finally {
      for (const fd of opened.reverse()) await fd.close();
    }
  } finally {
    await handle.close();
  }
}
