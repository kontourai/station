/**
 * Windows filesystem compatibility helpers.
 *
 * Node's fs APIs assume POSIX durability/permission semantics in a few
 * places that don't hold on Windows. Centralizing the platform checks here
 * means new code reaches for one documented helper instead of rediscovering
 * each gotcha (and its EPERM error message) independently.
 */

import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  openSync,
  type RmOptions,
  renameSync,
  rmSync,
  type Stats,
  statSync,
} from 'node:fs';

/**
 * fsync a directory, honoring an optional identity check.
 *
 * Fsyncing a directory after a rename into it is a POSIX durability idiom
 * (it ensures the directory-entry update survives a crash). Windows has no
 * equivalent, and fsyncSync on a directory descriptor there fails with
 * EPERM - so the fsync itself is a no-op on win32. `checkIdentity` (e.g. a
 * dev/ino comparison against a snapshot taken before the caller's atomic
 * rename) still runs on every platform - only the fsync is conditional.
 */
export function fsyncDirectorySync(
  path: string,
  checkIdentity?: (stat: Stats) => void,
): void {
  const descriptor = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const stat = fstatSync(descriptor);
    checkIdentity?.(stat);
    if (process.platform !== 'win32') {
      fsyncSync(descriptor);
    }
  } finally {
    closeSync(descriptor);
  }
}

/**
 * fsync a file's data. Windows flushes a file (FlushFileBuffers) only through
 * a handle opened for writing, and a read-only handle fails with EPERM (it
 * failed every supervised update's home backup on Windows, #2675 W3). A file
 * carrying the read-only attribute cannot be opened for writing at all: only
 * that case is left unflushed, and reported through `onUnflushed`, rather
 * than having its attributes changed. Any other refusal still throws.
 * Elsewhere the file is opened read-only and never through a symbolic link.
 */
export function fsyncFileSync(
  path: string,
  platform: NodeJS.Platform = process.platform,
  onUnflushed: (message: string) => void = (message) => console.warn(message),
): void {
  let descriptor: number;
  if (platform === 'win32') {
    try {
      descriptor = openSync(path, constants.O_RDWR);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EACCES') throw error;
      let readOnly = false;
      try {
        readOnly = (statSync(path).mode & 0o200) === 0;
      } catch {
        // Unreadable too: not the read-only case.
      }
      if (!readOnly) throw error;
      onUnflushed(
        `${path} is read-only, so it was not flushed to disk (Windows flushes only through a writable handle)`,
      );
      return;
    }
  } else {
    descriptor = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
  }
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function retryWindowsOperation(
  operation: () => void,
  attempts: number,
  delayMs: number,
  codes: readonly string[],
  wait: (milliseconds: number) => void = (ms) =>
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
): void {
  let first: unknown;
  for (let attempt = 1; ; attempt++) {
    try {
      operation();
      return;
    } catch (error) {
      first ??= error;
      if (
        attempt >= attempts ||
        !codes.includes((error as NodeJS.ErrnoException)?.code ?? '')
      )
        throw first;
      wait(delayMs);
    }
  }
}

const lockErrors = ['EPERM', 'EACCES', 'EBUSY'];
const removalErrors = [...lockErrors, 'ENOTEMPTY', 'EMFILE', 'ENFILE'];

/**
 * Node 24's Windows rmSync can report permission_denied as EPERM after
 * excluding it from native retries. Own the whole retry budget on Windows
 * so a briefly held handle gets a real delay and retries never multiply.
 * With force: false, a missing path is still an error. If it disappears
 * between attempts, report the first refusal that triggered the retry.
 */
export function rmDirSyncRetrying(path: string, options: RmOptions = {}): void {
  const settings = { recursive: true, force: true, ...options };
  const { maxRetries = 10, retryDelay = 200 } = settings;
  if (
    process.platform !== 'win32' ||
    !settings.recursive ||
    !Number.isSafeInteger(maxRetries) ||
    maxRetries <= 0
  ) {
    rmSync(path, settings);
    return;
  }
  retryWindowsOperation(
    () => rmSync(path, { ...settings, maxRetries: 0 }),
    maxRetries + 1,
    retryDelay,
    removalErrors,
  );
}

/**
 * Renames a file or directory, retrying a refusal Windows gives while
 * another process (an antivirus scanner, the search indexer) briefly holds a
 * handle inside it: EPERM, EACCES or EBUSY, up to `attempts` tries `delayMs`
 * apart (10 over about 4.5 s by default), then the first error is thrown.
 * Any other error, and every error off Windows, is thrown at once (#3363).
 */
export function renamePathSyncRetrying(
  source: string,
  destination: string,
  options: {
    platform?: NodeJS.Platform;
    attempts?: number;
    delayMs?: number;
    rename?: (source: string, destination: string) => void;
    wait?: (milliseconds: number) => void;
  } = {},
): void {
  const rename = options.rename ?? renameSync;
  if ((options.platform ?? process.platform) !== 'win32') {
    rename(source, destination);
    return;
  }
  retryWindowsOperation(
    () => rename(source, destination),
    options.attempts ?? 10,
    options.delayMs ?? 500,
    lockErrors,
    options.wait,
  );
}

/** Preserve atomic replacement when a Windows reader briefly holds the target.
 * Never unlink the destination. Permanent faults still throw, after at most
 * 75ms of waiting; POSIX failures are propagated immediately. */
export function renameFileSyncRetrying(
  source: string,
  destination: string,
  platform: NodeJS.Platform = process.platform,
): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(source, destination);
      return;
    } catch (error) {
      if (
        platform !== 'win32' ||
        attempt === 4 ||
        !['EPERM', 'EACCES', 'EBUSY'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        throw error;
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)),
        0,
        0,
        5 * 2 ** attempt,
      );
    }
  }
}
