/**
 * Files only this user may read, under a Station home (#6019): the host
 * identity certificate, the published pinned-listener port and host
 * enrollment requests. Shared by the host and the CLI so both apply the same
 * checks.
 *
 * Every read refuses a link, a file with more than one name, a file or
 * directory another user owns or may access, and a path that changed between
 * the check and the open: the checks run again on the opened descriptor and
 * the content is read from that descriptor.
 *
 * On Windows there is no owner or mode to read from Node. The host protects
 * these directories with a current-user access list when it starts
 * (`windows-path-trust`); this file still refuses links, reparse points and
 * identity changes there.
 */
import { randomBytes } from 'node:crypto';
import {
  type BigIntStats,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { renameFileSyncRetrying } from './fs-windows-compat.js';

const POSIX = process.platform !== 'win32';
const OWNER_ONLY_DIRECTORY_MODE = 0o700;
const OWNER_ONLY_FILE_MODE = 0o600;

export type OwnerOnlyFileFailure = 'missing' | 'unsafe' | 'too-large';

/** Carries the path and the kind of failure, never file content. */
export class OwnerOnlyFileError extends Error {
  constructor(
    readonly reason: OwnerOnlyFileFailure,
    readonly path: string,
    detail: string,
  ) {
    super(`${path}: ${detail}`);
    this.name = 'OwnerOnlyFileError';
  }
}

function unsafe(path: string, detail: string): OwnerOnlyFileError {
  return new OwnerOnlyFileError('unsafe', path, detail);
}

function lstatOrThrow(path: string): BigIntStats {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new OwnerOnlyFileError('missing', path, 'does not exist');
    }
    throw unsafe(path, 'could not be inspected');
  }
}

function ownedByThisUser(info: BigIntStats): boolean {
  if (!POSIX) return true;
  return info.uid === BigInt(process.getuid?.() ?? -1);
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function assertDirectory(
  path: string,
  forbiddenModeBits: bigint,
  what: string,
): void {
  const info = lstatOrThrow(path);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw unsafe(path, 'is not a directory');
  }
  if (!ownedByThisUser(info)) {
    throw unsafe(path, 'belongs to another user');
  }
  if (POSIX && (info.mode & forbiddenModeBits) !== 0n) {
    throw unsafe(path, what);
  }
}

/**
 * Refuses unless `directory` is private to this user and nothing between it
 * and `home` could be replaced by someone else. `directory` itself must
 * grant no group or other access; each directory above it, up to and
 * including `home`, must belong to this user and be writable by no one else.
 * `home` may be reached through a link; nothing below it may be one.
 */
export function assertOwnerOnlyDirectorySync(
  directory: string,
  home: string,
): void {
  let root: string;
  try {
    root = realpathSync(home);
  } catch {
    throw new OwnerOnlyFileError('missing', home, 'does not exist');
  }
  const below = relative(home, directory);
  if (below === '..' || below.startsWith(`..${sep}`) || isAbsolute(below)) {
    throw unsafe(directory, 'is outside the Station home');
  }
  const parts = below === '' ? [] : below.split(sep);
  assertDirectory(
    root,
    parts.length === 0 ? 0o077n : 0o022n,
    'is writable or readable by other users',
  );
  let current = root;
  parts.forEach((part, index) => {
    current = join(current, part);
    const last = index === parts.length - 1;
    assertDirectory(
      current,
      last ? 0o077n : 0o022n,
      last ? 'is accessible to other users' : 'is writable by other users',
    );
  });
}

/**
 * Creates `directory` (and anything missing above it) for this user only,
 * then applies {@link assertOwnerOnlyDirectorySync}. On Windows the caller
 * protects it with `ensureWindowsDirectoriesTrusted` before placing a file.
 */
export function ensureOwnerOnlyDirectorySync(
  directory: string,
  home: string,
): void {
  mkdirSync(directory, { recursive: true, mode: OWNER_ONLY_DIRECTORY_MODE });
  assertOwnerOnlyDirectorySync(directory, home);
}

interface OpenedOwnerOnlyFile {
  descriptor: number;
  info: BigIntStats;
}

function openOwnerOnlyFile(
  path: string,
  maxBytes: number,
): OpenedOwnerOnlyFile {
  const link = lstatOrThrow(path);
  const check = (info: BigIntStats) => {
    if (info.isSymbolicLink() || !info.isFile()) {
      throw unsafe(path, 'is not a regular file');
    }
    if (info.nlink !== 1n) throw unsafe(path, 'has more than one name');
    if (!ownedByThisUser(info)) throw unsafe(path, 'belongs to another user');
    if (POSIX && (info.mode & 0o077n) !== 0n) {
      throw unsafe(path, 'is accessible to other users');
    }
    if (info.size > BigInt(maxBytes)) {
      throw new OwnerOnlyFileError('too-large', path, 'is too large');
    }
  };
  check(link);
  let descriptor: number;
  try {
    descriptor = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new OwnerOnlyFileError('missing', path, 'does not exist');
    }
    throw unsafe(path, 'could not be opened');
  }
  try {
    const info = fstatSync(descriptor, { bigint: true });
    check(info);
    if (!sameFile(link, info)) throw unsafe(path, 'changed while opening');
    return { descriptor, info };
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

function readDescriptor(descriptor: number, size: number): Buffer {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const read = readSync(descriptor, bytes, offset, size - offset, offset);
    if (read === 0) break;
    offset += read;
  }
  return bytes.subarray(0, offset);
}

/**
 * The content of a file private to this user, at most `maxBytes` long.
 * Throws {@link OwnerOnlyFileError}; the caller checks the directory with
 * {@link assertOwnerOnlyDirectorySync} first.
 */
export function readOwnerOnlyFileSync(path: string, maxBytes: number): Buffer {
  const { descriptor, info } = openOwnerOnlyFile(path, maxBytes);
  try {
    return readDescriptor(descriptor, Number(info.size));
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Takes a private file for exactly one reader. The file is opened and
 * checked, then renamed to a new private name beside it; of several callers
 * only the one whose rename succeeds continues, and only if the renamed file
 * is the one it opened. The content is read from the opened descriptor and
 * the file is deleted before this returns.
 */
export function claimOwnerOnlyFileSync(path: string, maxBytes: number): Buffer {
  const { descriptor, info } = openOwnerOnlyFile(path, maxBytes);
  const claimed = `${path}.claimed-${randomBytes(16).toString('hex')}`;
  try {
    try {
      renameSync(path, claimed);
    } catch {
      throw new OwnerOnlyFileError('missing', path, 'was already taken');
    }
    try {
      if (!sameFile(info, lstatOrThrow(claimed))) {
        throw unsafe(path, 'changed while being taken');
      }
      return readDescriptor(descriptor, Number(info.size));
    } finally {
      rmSync(claimed, { force: true });
    }
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Writes `bytes` to a new file for this user only, through a temporary file
 * that is flushed before it takes the final name. With `exclusive`, an
 * existing file is an error (`EEXIST`) and is left untouched.
 *
 * `protect` runs on the still-empty temporary file, before any content is
 * written: on Windows the host uses it to give the file its access list.
 */
export function writeOwnerOnlyFileSync(
  path: string,
  bytes: Uint8Array,
  options: {
    exclusive?: boolean;
    protect?: (temporaryPath: string) => void;
  } = {},
): void {
  const temporaryPath = join(
    dirname(path),
    `.${randomBytes(16).toString('hex')}.tmp`,
  );
  let descriptor: number | undefined;
  try {
    descriptor = openSync(
      temporaryPath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      OWNER_ONLY_FILE_MODE,
    );
    if (POSIX) fchmodSync(descriptor, OWNER_ONLY_FILE_MODE);
    options.protect?.(temporaryPath);
    let offset = 0;
    while (offset < bytes.byteLength) {
      offset += writeSync(descriptor, bytes, offset, bytes.byteLength - offset);
    }
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    if (options.exclusive) {
      try {
        // A hard link takes the name only if nothing holds it.
        linkSync(temporaryPath, path);
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error;
      }
      // No hard links on this file system: check, then rename.
      let present = true;
      try {
        lstatSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        present = false;
      }
      if (present) {
        throw Object.assign(new Error(`${path} already exists`), {
          code: 'EEXIST',
        });
      }
    }
    renameFileSyncRetrying(temporaryPath, path);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    rmSync(temporaryPath, { force: true });
  }
}
