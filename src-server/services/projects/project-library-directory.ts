import { randomUUID } from 'node:crypto';
import { close, constants, fstat, fsync, type Stats, writeFile } from 'node:fs';
import { link, lstat, open, rename, rmdir, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, relative, sep } from 'node:path';
import { getSystemErrorName, promisify } from 'node:util';
import { withWindowsPlainAncestors } from '@kontourai/station-shared/windows-file-security';

export type LibraryDirectory = {
  createUpload(): Promise<LibraryUploadFile>;
  stat(name: string): Promise<Stats>;
  rename(from: string, to: string): Promise<void>;
  link(from: string, to: string): Promise<void>;
  unlink(name: string): Promise<void>;
  rmdir(name: string): Promise<void>;
};

type LibraryUploadFile = {
  name: string;
  stat(): Promise<Stats>;
  writeFile(bytes: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
};

const NOFOLLOW_FILE =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const DIRECTORY_FLAGS = NOFOLLOW_FILE | constants.O_DIRECTORY;
const DARWIN_AT_REMOVEDIR = 0x80;
const DARWIN_O_CLOEXEC = 0x01000000;
const statFd = promisify(fstat);
const writeFd = promisify(writeFile);
const syncFd = promisify(fsync);
const closeFd = promisify(close);

function darwinCalls() {
  const koffi: typeof import('koffi') = createRequire(import.meta.url)('koffi');
  const system = koffi.load('/usr/lib/libSystem.B.dylib');
  type NativeCall<T extends unknown[]> = (
    ...args: [...T, (error: Error | null, result: number) => void]
  ) => void;
  const call =
    <T extends unknown[]>(native: NativeCall<T>) =>
    (...args: T): Promise<number> =>
      new Promise((resolve, reject) => {
        native(...args, (error, result) => {
          // Koffi restores the worker's errno only for this callback.
          if (error) reject(error);
          else if (result >= 0) resolve(result);
          else {
            const errno = koffi.errno();
            const code = errno > 0 ? getSystemErrorName(-errno) : 'UNKNOWN';
            reject(
              Object.assign(new Error('Library directory operation failed'), {
                code,
              }),
            );
          }
        });
      });
  return {
    open: call<[number, string, number]>(
      system.func('int openat(int, const char *, int)').async,
    ),
    create: call<[number, Buffer, number, number]>(
      system.func('int mkostempsat_np(int, _Inout_ char *, int, int)').async,
    ),
    rename: call<[number, string, number, string]>(
      system.func('int renameat(int, const char *, int, const char *)').async,
    ),
    link: call<[number, string, number, string, number]>(
      system.func('int linkat(int, const char *, int, const char *, int)')
        .async,
    ),
    unlink: call<[number, string, number]>(
      system.func('int unlinkat(int, const char *, int)').async,
    ),
  };
}

let mac: ReturnType<typeof darwinCalls> | undefined;

function darwinDirectory(
  fd: number,
  calls: ReturnType<typeof darwinCalls>,
): LibraryDirectory {
  return {
    async createUpload() {
      // This fixed-arity native call creates a mode-0600 exclusive file at fd.
      const template = Buffer.from(`.upload-${randomUUID()}-XXXXXX.tmp\0`);
      const child = await calls.create(fd, template, 4, DARWIN_O_CLOEXEC);
      return {
        name: template.toString('utf8', 0, template.length - 1),
        stat: () => statFd(child),
        writeFile: (bytes) => writeFd(child, bytes),
        sync: () => syncFd(child),
        close: () => closeFd(child),
      };
    },
    async stat(name) {
      const child = await calls.open(fd, name, NOFOLLOW_FILE);
      try {
        return await statFd(child);
      } finally {
        await closeFd(child);
      }
    },
    rename: async (from, to) => {
      await calls.rename(fd, from, fd, to);
    },
    link: async (from, to) => {
      await calls.link(fd, from, fd, to, 0);
    },
    unlink: async (name) => {
      await calls.unlink(fd, name, 0);
    },
    async rmdir(name) {
      await calls.unlink(fd, name, DARWIN_AT_REMOVEDIR);
    },
  };
}

function pathDirectory(directory: string): LibraryDirectory {
  return {
    async createUpload() {
      const name = `.upload-${randomUUID()}.tmp`;
      const handle = await open(join(directory, name), 'wx', 0o600);
      return {
        name,
        stat: () => handle.stat(),
        writeFile: (bytes) => handle.writeFile(bytes),
        sync: () => handle.sync(),
        close: () => handle.close(),
      };
    },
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
      mac ??= darwinCalls();
      const calls = mac;
      const opened: number[] = [];
      try {
        let fd = handle.fd;
        for (const step of steps) {
          fd = await calls.open(fd, step, DIRECTORY_FLAGS);
          opened.push(fd);
        }
        return await use(darwinDirectory(fd, calls), await statFd(fd));
      } finally {
        for (const fd of opened.reverse()) await closeFd(fd);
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
