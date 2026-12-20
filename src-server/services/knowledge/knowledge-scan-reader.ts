import { type BigIntStats, constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

/**
 * How a directory scan holds on to the folder the operator chose while it
 * reads. The walk looks at a name, and the read happens later: between the two
 * a path component can become a link, and a link can lead anywhere on the
 * host. So every read opens the file once, asks that open handle what it is,
 * and refuses anything that is not the file the walk saw, or that now resolves
 * outside the folder.
 */

/** The walked entry's identity and change time, since a file number can be reused. */
export type ScanFileIdentity = Pick<
  BigIntStats,
  | 'dev'
  | 'ino'
  | 'ctimeNs'
  | 'size'
  | 'birthtime'
  | 'mtime'
  | 'mtimeNs'
  | 'nlink'
>;

/** Whether `candidate` is `root` or lies below it. Both must be real paths. */
export function isInsideScanRoot(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return (
    path === '' ||
    (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
  );
}

/**
 * The identity of a regular file, taken from its own directory entry (never
 * through a link), or `null` when the entry is a link, is not a regular file
 * or is gone.
 */
export async function scanFileIdentity(
  path: string,
): Promise<ScanFileIdentity | null> {
  try {
    const info = await lstat(path, { bigint: true });
    if (info.isSymbolicLink() || !info.isFile()) return null;
    return {
      dev: info.dev,
      ino: info.ino,
      ctimeNs: info.ctimeNs,
      size: info.size,
      nlink: info.nlink,
      birthtime: info.birthtime,
      mtime: info.mtime,
      mtimeNs: info.mtimeNs,
    };
  } catch {
    return null;
  }
}

/**
 * Points in a scan's reads where a test can change the tree, to prove what a
 * scan does when a path is swapped after the walk saw it. Production passes
 * none.
 */
export interface ScanReadHooks {
  /** Runs just before a file is opened for reading. */
  beforeOpen?(path: string): Promise<void> | void;
  /** Runs once a file is open and has passed its checks, before it is read. */
  beforeRead?(path: string): Promise<void> | void;
  /** Runs just before a directory's entries are read. */
  beforeOpenDirectory?(path: string): Promise<void> | void;
  /**
   * Answers in place of Git and the file system, whether `.gitignore` names
   * match without regard to case (`null`: cannot tell), so a test can pin the
   * answer a host's file system would otherwise fix.
   */
  decideIgnoreCase?(
    directory: string,
  ): Promise<boolean | null> | boolean | null;
}

export type ScanFileRead =
  /** The file's bytes, at most the bound, and the size the handle reported. */
  | { status: 'read'; bytes: Buffer; size: number }
  /** Not the file the walk saw, or resolves outside the folder. Nothing was read. */
  | { status: 'refused' }
  /** Larger than the bound, now or by the time it was read. */
  | { status: 'too-large' }
  /** Could not be opened or read. */
  | { status: 'unreadable' };

function sameFile(info: BigIntStats, expected: ScanFileIdentity): boolean {
  return (
    info.isFile() &&
    info.dev === expected.dev &&
    info.ino === expected.ino &&
    info.ctimeNs === expected.ctimeNs &&
    info.mtimeNs === expected.mtimeNs &&
    info.nlink === expected.nlink &&
    info.size === expected.size
  );
}

/**
 * Reads one file the walk found, holding it by handle.
 *
 * - The file is opened without following a final link where the host can say
 *   so, and the OPEN HANDLE is then checked: its device and file number, change time and size must
 *   match the walk's own `lstat`, so a path swapped for a link since
 *   the walk is a different file and is refused. A swap after the check cannot
 *   matter: the handle stays on the file that passed.
 * - The path's real location, resolved after the open, must lie inside
 *   `root`, the real path of the chosen folder resolved once when the scan
 *   began. A component above the file turned into a link or junction is caught
 *   here.
 * - At most `maxBytes` are read, into a buffer of that size, so a file that
 *   grew since its size was looked at is cut off and reported too large
 *   rather than read whole.
 *
 * `hooks` exist so a test can change the tree between the walk and the read,
 * and between the checks and the read.
 */
export async function readScanFile(
  path: string,
  expected: ScanFileIdentity,
  root: string,
  maxBytes: number,
  hooks: ScanReadHooks = {},
): Promise<ScanFileRead> {
  await hooks.beforeOpen?.(path);
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    // No final link followed, and no wait on a pipe a path was swapped for.
    handle = await open(
      path,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
  } catch {
    // A refused follow of a final link and a vanished file both land here.
    return { status: 'unreadable' };
  }
  try {
    const [info, canonical] = await Promise.all([
      handle.stat({ bigint: true }),
      realpath(path),
    ]);
    if (!sameFile(info, expected) || !isInsideScanRoot(root, canonical)) {
      return { status: 'refused' };
    }
    const size = Number(info.size);
    if (size > maxBytes) return { status: 'too-large' };
    await hooks.beforeRead?.(path);
    const buffer = Buffer.allocUnsafe(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > maxBytes) return { status: 'too-large' };
    return { status: 'read', bytes: buffer.subarray(0, length), size };
  } catch {
    return { status: 'unreadable' };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
