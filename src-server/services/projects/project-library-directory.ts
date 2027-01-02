import { randomUUID } from 'node:crypto';
import {
  type BigIntStats,
  close,
  constants,
  fstat,
  fsync,
  read,
  writeFile,
} from 'node:fs';
import {
  type FileHandle,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  readdir,
  readlink,
  rename,
  rmdir,
  stat,
  statfs,
  unlink,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, sep } from 'node:path';
import { getSystemErrorName, promisify } from 'node:util';
import {
  assertWindowsFileAt,
  withWindowsPlainAncestors,
} from '@kontourai/station-shared/windows-file-security';

/** Why the Library cannot verify files on this host. */
export type ProjectLibraryUnavailableReason =
  /** Linux without a working `/proc/self/fd`. */
  | 'proc-unavailable'
  /** A filesystem the Library does not trust to bind names (network, FUSE, …). */
  | 'filesystem-unsupported'
  /** A volume whose timestamps are too coarse for the ctime binding. */
  | 'coarse-timestamps';

/**
 * The host cannot verify Library files safely, so the Library refuses rather
 * than resolve names by path. `reason` says which requirement failed and
 * `fsType` names the filesystem when it is known.
 */
export class ProjectLibraryUnavailableError extends Error {
  constructor(
    message: string,
    readonly reason: ProjectLibraryUnavailableReason = 'filesystem-unsupported',
    readonly fsType?: string,
  ) {
    super(message);
  }
}

/**
 * What the Library reads from a stat. Identity fields are bigints, so large
 * file IDs (NTFS) keep their precision; `BigIntStats` satisfies it.
 */
export type LibraryStat = Pick<
  BigIntStats,
  | 'dev'
  | 'ino'
  | 'nlink'
  | 'size'
  | 'mtimeNs'
  | 'ctimeNs'
  | 'isFile'
  | 'isDirectory'
>;

/**
 * How a held directory proves that a name still names an open file, since a
 * handle's link count alone cannot (see `ProjectLibraryUploads.read`).
 * - `descriptor-path`: Linux. An open file's `/proc/self/fd/<fd>` link names
 *   the very entry it was opened through, and reads `… (deleted)` once that
 *   entry is unlinked, permanently, even if the name is linked again.
 * - `fine-ctime`: macOS on APFS and Windows on NTFS. Every link and unlink
 *   stamps the inode's ctime finely enough that an unchanged ctime means none
 *   completed in between.
 * A volume that offers neither (HFS+, FAT, exFAT, SMB on macOS) makes
 * `nameBinding` refuse with {@link ProjectLibraryUnavailableError}.
 */
export type LibraryNameBinding = 'descriptor-path' | 'fine-ctime';

/** A held directory that reads and listings use; it cannot change anything. */
export type LibraryReadDirectory = {
  /** How this directory binds names to open files; refuses when it cannot. */
  nameBinding(): Promise<LibraryNameBinding>;
  /**
   * `descriptor-path` only: whether `file` is still this directory's entry
   * `name`. It first waits for any change in progress in this directory, so
   * call it after the `stat` of `file` that it vouches for.
   */
  stillNamed(file: LibraryReadFile, name: string): Promise<boolean>;
  /**
   * `descriptor-path` only: each name opened without following links or
   * needing read access, then stated, and kept only if it is still that
   * entry after a wait for changes in progress here.
   */
  boundStats(names: string[]): Promise<Map<string, LibraryStat>>;
  /** Open an existing entry of this held directory for reading, never through a link. */
  openFile(name: string): Promise<LibraryReadFile>;
  /** The entry itself, never what a link names, without opening it. */
  stat(name: string): Promise<LibraryStat>;
  /**
   * Candidate entry names. On macOS they are read by path, so a caller must
   * verify each name through `stat` or `withDirectory` on this held directory
   * before using it; a redirected read can only omit entries.
   */
  entries(): Promise<string[]>;
  /** Open a child directory relative to this held one, without following links. */
  withDirectory<T>(
    name: string,
    use: (directory: LibraryReadDirectory, identity: LibraryStat) => Promise<T>,
  ): Promise<T>;
};

export type LibraryDirectory = Omit<LibraryReadDirectory, 'withDirectory'> & {
  withDirectory<T>(
    name: string,
    use: (directory: LibraryDirectory, identity: LibraryStat) => Promise<T>,
  ): Promise<T>;
  createUpload(): Promise<LibraryUploadFile>;
  /**
   * Give the file at `from` the free name `to`, never replacing an entry. On
   * macOS this is one no-replace rename, so the file never has two names.
   * Elsewhere it is a no-replace link and `from` remains for the caller to
   * clear ({@link LibraryDirectory.publishLeavesSource}).
   */
  publish(from: string, to: string): Promise<void>;
  /** Whether {@link LibraryDirectory.publish} leaves `from` as a second name. */
  readonly publishLeavesSource: boolean;
  /**
   * Give the folder at `from` the name `to` only if `to` is free, failing
   * with EEXIST (or ENOTEMPTY) otherwise and never replacing a non-empty
   * entry. macOS uses a no-replace rename. Windows' move never replaces a
   * folder. Linux first claims `to` as a new empty folder, so the only
   * thing a rename can then replace is an empty folder.
   */
  renameFolderToFree(from: string, to: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  link(from: string, to: string): Promise<void>;
  unlink(name: string): Promise<void>;
  rmdir(name: string): Promise<void>;
};

export type LibraryReadFile = {
  /** The open descriptor, where the platform exposes it. */
  readonly fd?: number;
  stat(): Promise<LibraryStat>;
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ): Promise<number>;
  close(): Promise<void>;
};

type LibraryUploadFile = {
  name: string;
  stat(): Promise<LibraryStat>;
  writeFile(bytes: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
};

const NOFOLLOW_FILE =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const DIRECTORY_FLAGS = NOFOLLOW_FILE | constants.O_DIRECTORY;
const DARWIN_AT_REMOVEDIR = 0x80;
const DARWIN_RENAME_EXCL = 0x4;
const DARWIN_AT_SYMLINK_NOFOLLOW = 0x20;
const DARWIN_O_CLOEXEC = 0x01000000;
const DARWIN_STAT_SIZE = 144;
const DARWIN_STATFS_SIZE = 2168;
const statFd = (fd: number) =>
  new Promise<BigIntStats>((resolve, reject) =>
    fstat(fd, { bigint: true }, (error, stats) =>
      error ? reject(error) : resolve(stats),
    ),
  );
const writeFd = promisify(writeFile);
const syncFd = promisify(fsync);
const closeFd = promisify(close);
const readFd = promisify(read);
const DIRECTORY_MODE = 0o777;

function fdReadFile(fd: number): LibraryReadFile {
  return {
    fd,
    stat: () => statFd(fd),
    read: async (buffer, offset, length, position) =>
      (await readFd(fd, buffer, offset, length, position)).bytesRead,
    close: () => closeFd(fd),
  };
}

/** `struct stat` with 64-bit inodes, as `fstatat` fills it on macOS. */
function darwinStat(buffer: Buffer): LibraryStat {
  const type = buffer.readUInt16LE(4) & 0o170000;
  return {
    // dev_t is signed; Node widens it the same way.
    dev: BigInt.asUintN(64, BigInt(buffer.readInt32LE(0))),
    ino: buffer.readBigUInt64LE(8),
    nlink: BigInt(buffer.readUInt16LE(6)),
    size: buffer.readBigInt64LE(96),
    ctimeNs:
      buffer.readBigInt64LE(64) * 1_000_000_000n + buffer.readBigInt64LE(72),
    mtimeNs:
      buffer.readBigInt64LE(48) * 1_000_000_000n + buffer.readBigInt64LE(56),
    isFile: () => type === 0o100000,
    isDirectory: () => type === 0o040000,
  };
}

function readOnly(directory: LibraryDirectory): LibraryReadDirectory {
  return {
    nameBinding: () => directory.nameBinding(),
    stillNamed: (file, name) => directory.stillNamed(file, name),
    boundStats: (names) => directory.boundStats(names),
    openFile: (name) => directory.openFile(name),
    stat: (name) => directory.stat(name),
    entries: () => directory.entries(),
    withDirectory: (name, use) =>
      directory.withDirectory(name, (child, identity) =>
        use(readOnly(child), identity),
      ),
  };
}

/** Linux resolves a held directory through /proc; refuse when it cannot. */
async function assertHeldPaths(handle: FileHandle) {
  const [resolved, held] = await Promise.all([
    stat(`/proc/self/fd/${handle.fd}`, { bigint: true }).catch(() => undefined),
    handle.stat({ bigint: true }),
  ]);
  if (!resolved || resolved.dev !== held.dev || resolved.ino !== held.ino)
    throw new ProjectLibraryUnavailableError(
      'Held directory paths are unavailable',
      'proc-unavailable',
    );
}

function coarseTimestamps(fsType?: string): never {
  throw new ProjectLibraryUnavailableError(
    'Library volume timestamps are too coarse to verify files',
    'coarse-timestamps',
    fsType,
  );
}

/**
 * The binding a macOS volume offers. Only APFS stamps ctime in nanoseconds
 * and gives every link and unlink a distinct, increasing time; HFS+ and the
 * FAT and network filesystems stamp whole seconds or coarser.
 */
export function darwinVolumeBinding(fsType: string): LibraryNameBinding {
  if (fsType === 'apfs') return 'fine-ctime';
  return coarseTimestamps(fsType || 'unknown');
}

/**
 * The binding a Windows volume offers. NTFS stamps ctime (ChangeTime) in 100
 * ns units on every link and unlink; FAT and exFAT have no such time, and
 * their stamps fall on whole 10 ms. A folder whose ctime and mtime both fall
 * on whole 10 ms is treated as coarse; on NTFS that happens about once in
 * 10^10 folders and only makes the Library refuse, never pass.
 */
export function windowsVolumeBinding(
  folder: Pick<LibraryStat, 'ctimeNs' | 'mtimeNs'>,
): LibraryNameBinding {
  const tick = 10_000_000n;
  if (folder.ctimeNs % tick === 0n && folder.mtimeNs % tick === 0n)
    return coarseTimestamps();
  return 'fine-ctime';
}

/**
 * Wait for any link, unlink or rename in progress in `directory`. Linux holds
 * a directory's lock exclusively from removing an entry until its dentry is
 * marked deleted; reading entries takes that lock shared, so it returns only
 * after such a change has finished.
 *
 * This relies on how current Linux kernels lock directories: `do_unlinkat`
 * and `do_renameat2` hold the parent's `i_rwsem` exclusively across
 * `vfs_unlink`/`vfs_rename` (which unhash the dentry), and `iterate_dir`
 * takes it shared. It is not a documented system-call guarantee. A kernel
 * that let a directory read overlap an in-progress unlink would weaken the
 * binding back to a narrow timing window; the descriptor test in
 * project-library-directory.test.ts checks the observable behavior on Linux.
 */
async function directoryBarrier(directory: string) {
  const dir = await opendir(directory, { bufferSize: 1 });
  try {
    await dir.read();
  } finally {
    await dir.close();
  }
}

/**
 * Whether the descriptor `fd` is still `directory`'s entry `name` (Linux).
 * `/proc/self/fd/<fd>` names the entry the descriptor was opened through and
 * reads `… (deleted)` once that entry is unlinked; a rename shows the new
 * name. Both links are read after a {@link directoryBarrier}.
 */
export async function descriptorStillNamed(
  directory: string,
  fd: number,
  name: string,
  io: {
    barrier(directory: string): Promise<void>;
    readlink(path: string): Promise<Buffer>;
  } = {
    barrier: directoryBarrier,
    readlink: (path) => readlink(path, { encoding: 'buffer' }),
  },
): Promise<boolean> {
  await io.barrier(directory);
  const [opened, parent] = await Promise.all([
    io.readlink(`/proc/self/fd/${fd}`),
    io.readlink(directory),
  ]);
  return linkNamesEntry(opened, parent, name);
}

/** Linux's mark for an unlinked file or folder in a `/proc/self/fd` link. */
const DELETED_MARK = Buffer.from(' (deleted)');
const SLASH = Buffer.from('/');

function endsWithBytes(value: Buffer, suffix: Buffer) {
  return (
    value.length >= suffix.length &&
    value.subarray(value.length - suffix.length).equals(suffix)
  );
}

/**
 * Whether a descriptor link `opened` names `parent`'s entry `name`. Linux
 * marks an unlinked entry by appending " (deleted)" to its last name, which
 * is no longer the name it was opened under after a rename. So an attacker
 * can open `x (deleted)`, rename it to `x` and unlink it, and the link reads
 * exactly `…/x (deleted)` again. A link ending in the mark never counts as
 * named, and the Library refuses such names (`projectLibraryUploadPath`).
 */
export function linkNamesEntry(opened: Buffer, parent: Buffer, name: string) {
  if (
    endsWithBytes(opened, DELETED_MARK) ||
    endsWithBytes(parent, DELETED_MARK)
  )
    return false;
  // Compare bytes, never decoded text: names that are not valid UTF-8 decode
  // to the same replacement characters, so as strings two different names
  // could match. `name` comes from decoded directory entries, so such a name
  // never matches its raw link and is never served.
  const expected = Buffer.concat([
    parent.equals(SLASH) ? Buffer.alloc(0) : parent,
    SLASH,
    Buffer.from(name, 'utf8'),
  ]);
  return opened.equals(expected);
}

/**
 * Linux filesystems whose `/proc/self/fd` links and directory locking behave
 * as the descriptor binding needs, by `statfs` magic number: local disk
 * filesystems, tmpfs and overlayfs. Network filesystems (NFS, CIFS/SMB, 9p,
 * virtiofs), FUSE and anything unlisted refuse, since another host or a
 * user-space server can change entries without this kernel's directory lock.
 *
 * overlayfs (container roots) is accepted: its entries change only through
 * this kernel's overlay inodes, so the directory lock and `/proc/self/fd`
 * links behave as on its upper filesystem. Copy-up can split a hard link
 * that was baked into a lower image layer (the copied name gets its own
 * inode), which only makes a count of one fail to match and refuse; it never
 * merges an outside name into a Library file.
 */
const LINUX_LOCAL_FILESYSTEMS = new Map<number, string>([
  [0xef53, 'ext2/ext3/ext4'],
  [0x58465342, 'xfs'],
  [0x9123683e, 'btrfs'],
  [0x01021994, 'tmpfs'],
  [0xf2f52010, 'f2fs'],
  [0x2fc12fc1, 'zfs'],
  [0x3153464a, 'jfs'],
  [0x52654973, 'reiserfs'],
  [0xca451a4e, 'bcachefs'],
  [0x794c7630, 'overlayfs'],
]);

/** The binding a Linux volume offers, by its `statfs` type. */
export function linuxVolumeBinding(type: number): LibraryNameBinding {
  if (LINUX_LOCAL_FILESYSTEMS.has(type)) return 'descriptor-path';
  throw new ProjectLibraryUnavailableError(
    'Library folders on this filesystem cannot be verified',
    'filesystem-unsupported',
    `0x${type.toString(16)}`,
  );
}

/**
 * Linux `O_PATH`: open an entry to identify it, without read access. Node does
 * not export it; the value is the same on every Linux architecture Station
 * ships for (x64 and arm64).
 */
const LINUX_O_PATH = 0o10000000;
const BOUND_STATS_BATCH = 64;

/** Timestamp bindings already decided, by volume. */
const VOLUME_BINDINGS = new Map<bigint, LibraryNameBinding>();

function unsupported(): never {
  throw new ProjectLibraryUnavailableError(
    'This platform binds names through timestamps, not descriptors',
    'proc-unavailable',
  );
}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

async function tolerateExisting(pending: Promise<unknown>) {
  try {
    await pending;
  } catch (error) {
    // A concurrent writer may create it first; the no-follow open re-checks it.
    if ((error as NodeJS.ErrnoException | undefined)?.code !== 'EEXIST')
      throw error;
  }
}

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
    mkdir: call<[number, string, number]>(
      system.func('int mkdirat(int, const char *, uint16_t)').async,
    ),
    create: call<[number, Buffer, number, number]>(
      system.func('int mkostempsat_np(int, _Inout_ char *, int, int)').async,
    ),
    rename: call<[number, string, number, string]>(
      system.func('int renameat(int, const char *, int, const char *)').async,
    ),
    renameExclusive: call<[number, string, number, string, number]>(
      system.func(
        'int renameatx_np(int, const char *, int, const char *, unsigned int)',
      ).async,
    ),
    link: call<[number, string, number, string, number]>(
      system.func('int linkat(int, const char *, int, const char *, int)')
        .async,
    ),
    unlink: call<[number, string, number]>(
      system.func('int unlinkat(int, const char *, int)').async,
    ),
    fstatfs: call<[number, Buffer]>(
      system.func(
        process.arch === 'x64' ? 'fstatfs$INODE64' : 'fstatfs',
        'int',
        ['int', 'void *'],
      ).async,
    ),
    // x64 keeps the 32-bit-inode `fstatat`; the 64-bit one carries a suffix.
    fstatat: call<[number, string, Buffer, number]>(
      system.func(
        process.arch === 'x64' ? 'fstatat$INODE64' : 'fstatat',
        'int',
        ['int', 'const char *', 'void *', 'int'],
      ).async,
    ),
  };
}

let mac: ReturnType<typeof darwinCalls> | undefined;

function darwinDirectory(
  fd: number,
  calls: ReturnType<typeof darwinCalls>,
  path: string,
): LibraryDirectory {
  return {
    async nameBinding() {
      const { dev } = await statFd(fd);
      const known = VOLUME_BINDINGS.get(dev);
      if (known) return known;
      // struct statfs (64-bit inodes): f_fstypename is 16 bytes at offset 72.
      const buffer = Buffer.alloc(DARWIN_STATFS_SIZE);
      await calls.fstatfs(fd, buffer);
      const fsType = buffer.toString('utf8', 72, 88).replace(/\0.*$/s, '');
      const binding = darwinVolumeBinding(fsType);
      VOLUME_BINDINGS.set(dev, binding);
      return binding;
    },
    stillNamed: async () => unsupported(),
    boundStats: async () => unsupported(),
    // macOS has no descriptor path for listing a directory; names are only candidates.
    entries: () => readdir(path),
    async withDirectory(name, use) {
      const child = await calls.open(fd, name, DIRECTORY_FLAGS);
      try {
        return await use(
          darwinDirectory(child, calls, join(path, name)),
          await statFd(child),
        );
      } finally {
        await closeFd(child);
      }
    },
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
    async openFile(name) {
      return fdReadFile(await calls.open(fd, name, NOFOLLOW_FILE));
    },
    async stat(name) {
      const buffer = Buffer.alloc(DARWIN_STAT_SIZE);
      await calls.fstatat(fd, name, buffer, DARWIN_AT_SYMLINK_NOFOLLOW);
      return darwinStat(buffer);
    },
    publish: async (from, to) => {
      await calls.renameExclusive(fd, from, fd, to, DARWIN_RENAME_EXCL);
    },
    publishLeavesSource: false,
    renameFolderToFree: async (from, to) => {
      await calls.renameExclusive(fd, from, fd, to, DARWIN_RENAME_EXCL);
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

/**
 * `held` is the directory's final path on Windows. A name is opened by its
 * whole path there, so each opened file is asked where it really is.
 */
function pathDirectory(directory: string, held?: string): LibraryDirectory {
  const openHere = async (
    name: string,
    flags: string | number,
    mode?: number,
  ) => {
    const handle = await open(join(directory, name), flags, mode);
    try {
      if (held !== undefined) assertWindowsFileAt(handle.fd, held, name);
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  };
  return {
    async nameBinding() {
      const folder = await stat(directory, { bigint: true });
      if (process.platform !== 'win32') {
        const known = VOLUME_BINDINGS.get(folder.dev);
        if (known) return known;
        // `directory` is a /proc/self/fd link, so this is the held folder's volume.
        const binding = linuxVolumeBinding(
          Number((await statfs(directory)).type),
        );
        VOLUME_BINDINGS.set(folder.dev, binding);
        return binding;
      }
      const known = VOLUME_BINDINGS.get(folder.dev);
      if (known) return known;
      const binding = windowsVolumeBinding(folder);
      VOLUME_BINDINGS.set(folder.dev, binding);
      return binding;
    },
    async stillNamed(file, name) {
      if (process.platform === 'win32' || file.fd === undefined)
        return unsupported();
      return descriptorStillNamed(directory, file.fd, name);
    },
    async boundStats(names) {
      if (process.platform === 'win32') return unsupported();
      const bound = new Map<string, LibraryStat>();
      for (let start = 0; start < names.length; start += BOUND_STATS_BATCH) {
        const batch = names.slice(start, start + BOUND_STATS_BATCH);
        // Open and state every entry of the batch, each on its own.
        const settled = await Promise.allSettled(
          batch.map(async (name) => {
            const handle = await open(
              join(directory, name),
              LINUX_O_PATH | constants.O_NOFOLLOW,
            );
            try {
              return {
                name,
                handle,
                stat: await handle.stat({ bigint: true }),
              };
            } catch (error) {
              await handle.close().catch(() => undefined);
              throw error;
            }
          }),
        );
        const opened = settled.flatMap((result) =>
          result.status === 'fulfilled' ? [result.value] : [],
        );
        try {
          // Every stat above came first; now wait for changes in progress.
          await directoryBarrier(directory);
          const parent = await readlink(directory, { encoding: 'buffer' });
          const links = await Promise.all(
            opened.map(({ handle }) =>
              readlink(`/proc/self/fd/${handle.fd}`, {
                encoding: 'buffer',
              }).catch(() => undefined),
            ),
          );
          opened.forEach(({ name, stat }, index) => {
            const link = links[index];
            if (link !== undefined && linkNamesEntry(link, parent, name))
              bound.set(name, stat);
          });
        } finally {
          // Close every handle, whatever happens to the others.
          await Promise.allSettled(opened.map(({ handle }) => handle.close()));
        }
      }
      return bound;
    },
    entries: () => readdir(directory),
    async withDirectory(name, use) {
      const child = join(directory, name);
      if (process.platform === 'win32')
        return withWindowsPlainAncestors(join(child, 'entry'), async (held) =>
          use(pathDirectory(child, held), await lstat(child, { bigint: true })),
        );
      const handle = await open(child, DIRECTORY_FLAGS);
      try {
        return await use(
          pathDirectory(`/proc/self/fd/${handle.fd}`),
          await handle.stat({ bigint: true }),
        );
      } finally {
        await handle.close();
      }
    },
    async createUpload() {
      const name = `.upload-${randomUUID()}.tmp`;
      const handle = await openHere(name, 'wx', 0o600);
      return {
        name,
        stat: () => handle.stat({ bigint: true }),
        writeFile: (bytes) => handle.writeFile(bytes),
        sync: () => handle.sync(),
        close: () => handle.close(),
      };
    },
    async openFile(name) {
      const handle = await openHere(name, NOFOLLOW_FILE);
      return {
        fd: handle.fd,
        stat: () => handle.stat({ bigint: true }),
        read: async (buffer, offset, length, position) =>
          (await handle.read(buffer, offset, length, position)).bytesRead,
        close: () => handle.close(),
      };
    },
    stat: (name) => lstat(join(directory, name), { bigint: true }),
    // Node has no no-replace rename here, and koffi is not shipped on Linux.
    publish: (from, to) => link(join(directory, from), join(directory, to)),
    publishLeavesSource: true,
    renameFolderToFree: (from, to) =>
      whenLetGo(() => renameFolderToFreeByPath(directory, from, to)),
    rename: (from, to) =>
      whenLetGo(() => rename(join(directory, from), join(directory, to))),
    link: (from, to) => link(join(directory, from), join(directory, to)),
    unlink: (name) => unlink(join(directory, name)),
    rmdir: (name) => whenLetGo(() => rmdir(join(directory, name))),
  };
}

/**
 * Windows refuses to move or remove a folder while anybody uses it or a file
 * in it, also a listing of Station's own. Waits a moment for them to finish.
 * It answers EBUSY for the folder itself, but EPERM for a file in it, which can
 * mean a missing permission just as well, so both are passed on as they are.
 */
async function whenLetGo(change: () => Promise<void>): Promise<void> {
  if (process.platform !== 'win32') return change();
  const until = Date.now() + 2_000;
  while (true) {
    try {
      return await change();
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== 'EBUSY' && code !== 'EPERM') throw error;
      if (Date.now() >= until) throw error;
      await new Promise((done) => setTimeout(done, 50));
    }
  }
}

/**
 * {@link LibraryDirectory.renameFolderToFree} where only path calls exist.
 * Linux claims `to` as a new empty folder first, so the rename can replace
 * only that claim. If the rename then fails, the claim is removed again while
 * it is still empty, so it cannot block a later restore; a non-empty folder
 * there is someone else's and is kept. Windows' move never replaces a folder,
 * so it needs no claim.
 */
export async function renameFolderToFreeByPath(
  directory: string,
  from: string,
  to: string,
  platform: NodeJS.Platform = process.platform,
) {
  const target = join(directory, to);
  const claim = platform !== 'win32';
  if (claim) await mkdir(target, 0o700);
  try {
    await rename(join(directory, from), target);
  } catch (error) {
    if (claim) await rmdir(target).catch(() => undefined);
    throw error;
  }
}

/**
 * Hold the checked parent for the whole quarantine and its rollback. A path
 * lookup after opening it is only a freshness check, never the mutation target.
 *
 * Every step resolves one name from the directory already held, never a whole
 * path, so moving or replacing a directory partway cannot redirect the walk:
 * - macOS calls `openat`/`mkdirat` on the held descriptor with `O_NOFOLLOW`.
 * - Linux opens `/proc/self/fd/<held>/<name>` with `O_NOFOLLOW`; the kernel
 *   resolves the held descriptor itself. Each walk first checks that
 *   `/proc/self/fd/<root>` is the held root, and refuses with
 *   `ProjectLibraryUnavailableError` instead of falling back to names.
 * - Windows keeps the last directory open without delete sharing, refuses any
 *   reparse point, and asks the held directory where it really is, so the held
 *   names cannot move while in use. Each file it opens is asked as well.
 */
export function withLibraryDirectory<T>(
  root: string,
  path: string,
  use: (directory: LibraryDirectory, identity: LibraryStat) => Promise<T>,
): Promise<T> {
  return walkLibraryDirectory(root, path, use, false);
}

/**
 * The same held walk for reads and listings, handing out a read-only view:
 * a read can list, stat, open and descend, never rename, link or remove.
 */
export function withLibraryReadDirectory<T>(
  root: string,
  path: string,
  use: (directory: LibraryReadDirectory, identity: LibraryStat) => Promise<T>,
): Promise<T> {
  return walkLibraryDirectory(
    root,
    path,
    (directory, identity) => use(readOnly(directory), identity),
    false,
  );
}

/**
 * Make each missing directory below `root` one level at a time inside its
 * held parent, never with a recursive by-name `mkdir`. Each new directory is
 * reopened from that parent without following links before the walk descends.
 */
export async function createLibraryDirectories(
  root: string,
  path: string,
): Promise<void> {
  await walkLibraryDirectory(root, path, async () => undefined, true);
}

async function walkLibraryDirectory<T>(
  root: string,
  path: string,
  use: (directory: LibraryDirectory, identity: LibraryStat) => Promise<T>,
  create: boolean,
): Promise<T> {
  const steps = relative(root, path).split(sep).filter(Boolean);
  if (steps.includes('..') || isAbsolute(relative(root, path)))
    throw Object.assign(new Error('Library directory is outside its root'), {
      code: 'EINVAL',
    });
  if (process.platform === 'win32') {
    if (create) {
      let parent = root;
      for (const step of steps) {
        const child = join(parent, step);
        await withWindowsPlainAncestors(join(parent, 'entry'), () =>
          tolerateExisting(mkdir(child, DIRECTORY_MODE)),
        );
        parent = child;
      }
    }
    return withWindowsPlainAncestors(join(path, 'entry'), async (held) =>
      use(pathDirectory(path, held), await lstat(path, { bigint: true })),
    );
  }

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
          const parent = fd;
          const next = () => calls.open(parent, step, DIRECTORY_FLAGS);
          fd = await next().catch(async (error: unknown) => {
            if (!create || !isMissing(error)) throw error;
            await tolerateExisting(calls.mkdir(parent, step, DIRECTORY_MODE));
            return next();
          });
          opened.push(fd);
          if (!(await statFd(fd)).isDirectory())
            throw Object.assign(new Error('Library path is not a directory'), {
              code: 'ENOTDIR',
            });
        }
        return await use(darwinDirectory(fd, calls, path), await statFd(fd));
      } finally {
        for (const fd of opened.reverse()) await closeFd(fd);
      }
    }

    await assertHeldPaths(handle);
    const opened: (typeof handle)[] = [];
    try {
      let parent = handle;
      for (const step of steps) {
        const child = `/proc/self/fd/${parent.fd}/${step}`;
        const next = () => open(child, DIRECTORY_FLAGS);
        parent = await next().catch(async (error: unknown) => {
          if (!create || !isMissing(error)) throw error;
          await tolerateExisting(mkdir(child, DIRECTORY_MODE));
          return next();
        });
        opened.push(parent);
        if (!(await parent.stat({ bigint: true })).isDirectory())
          throw Object.assign(new Error('Library path is not a directory'), {
            code: 'ENOTDIR',
          });
      }
      return await use(
        pathDirectory(`/proc/self/fd/${parent.fd}`),
        await parent.stat({ bigint: true }),
      );
    } finally {
      for (const fd of opened.reverse()) await fd.close();
    }
  } finally {
    await handle.close();
  }
}
