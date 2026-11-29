import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  assertWindowsPathsTrusted,
  ensureWindowsDirectoriesTrusted,
  hardenWindowsPathsTrusted,
  runWindowsTrustCommand,
  type WindowsTrustCommandRunner,
} from './windows-path-trust.js';

const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;
const CONFIG_NAME = 'empty-gitconfig';

/** The private config could not be made or verified, so git must not run. */
export class PrivateGitConfigError extends Error {
  constructor(cause: unknown) {
    super(
      `Station could not make its private Git configuration safe, so it did not run Git: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    );
    this.name = 'PrivateGitConfigError';
  }
}

export interface PrivateGitConfigOptions {
  /** Runs the Windows trust program; tests inject one. */
  run?: WindowsTrustCommandRunner;
}

/** Owner-only by mode and owner, from an lstat (a link is never trusted). */
function posixOwnerOnly(
  info: ReturnType<typeof lstatSync>,
  kind: 'directory' | 'file',
): boolean {
  if (kind === 'directory' ? !info.isDirectory() : !info.isFile()) return false;
  if (typeof process.getuid === 'function' && info.uid !== process.getuid())
    return false;
  return (info.mode & 0o077) === 0;
}

/** Whether what is on disk now is exactly what git may be pointed at. */
function isTrusted(
  directory: string,
  file: string,
  run: WindowsTrustCommandRunner,
): boolean {
  try {
    const directoryInfo = lstatSync(directory);
    const fileInfo = lstatSync(file);
    // lstat: a symlink or junction is neither a directory nor a regular file.
    if (!directoryInfo.isDirectory() || !fileInfo.isFile()) return false;
    if (fileInfo.size !== 0 || fileInfo.nlink !== 1) return false;
    if (process.platform === 'win32') {
      assertWindowsPathsTrusted(run, [
        { kind: 'directory', path: directory },
        { kind: 'file', path: file },
      ]);
      return true;
    }
    return (
      posixOwnerOnly(directoryInfo, 'directory') &&
      posixOwnerOnly(fileInfo, 'file')
    );
  } catch {
    return false;
  }
}

/**
 * An empty config file only the current user can write, for
 * GIT_CONFIG_GLOBAL: git then reads no user configuration. The null device
 * cannot stand in for it, because Git for Windows cannot open it as a config
 * file (#5721).
 *
 * The file steers every git step that uses it (hooks paths, core.*, URL
 * rewrites), so it is checked on EVERY call, before git runs: a private
 * directory and an empty regular file, owner-only (a protected current-user
 * ACL on Windows through Station's own trust program; 0700 and 0600 plus an
 * ownership check elsewhere), never a link. Anything else is replaced from
 * scratch inside the private directory; if it still cannot be verified this
 * throws and the caller refuses to run git.
 */
export function ensurePrivateEmptyGitConfig(
  directory: string,
  options: PrivateGitConfigOptions = {},
): string {
  const run = options.run ?? runWindowsTrustCommand;
  const file = join(directory, CONFIG_NAME);
  if (isTrusted(directory, file, run)) return file;
  try {
    // A link where the directory should be is removed, never followed.
    try {
      if (lstatSync(directory).isSymbolicLink())
        rmSync(directory, { force: true });
    } catch {
      // Absent: made below.
    }
    mkdirSync(directory, { recursive: true, mode: DIRECTORY_MODE });
    // The directory is protected BEFORE the file exists, so the file is born
    // under a protected ACL and no handle opened earlier can reach it.
    if (process.platform === 'win32')
      ensureWindowsDirectoriesTrusted(run, [directory]);
    else chmodSync(directory, DIRECTORY_MODE);
    rmSync(file, { recursive: true, force: true });
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      const descriptor = openSync(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        FILE_MODE,
      );
      closeSync(descriptor);
      if (process.platform === 'win32')
        hardenWindowsPathsTrusted(run, [{ kind: 'file', path: temporary }]);
      else chmodSync(temporary, FILE_MODE);
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
  } catch (error) {
    throw new PrivateGitConfigError(error);
  }
  if (!isTrusted(directory, file, run))
    throw new PrivateGitConfigError(
      new Error('the file or its folder is not private to this user'),
    );
  return file;
}
