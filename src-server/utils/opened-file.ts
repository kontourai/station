import { type FileHandle, lstat, readlink, realpath } from 'node:fs/promises';
import { isWindowsFileAt } from '@kontourai/station-shared/windows-file-security';

/**
 * Whether the open file is the one at `path`, and `path` still leads there
 * without a link. `path` is a real path that was checked before it was opened.
 *
 * This narrows the time in which a folder on the way could be exchanged; it
 * doesn't close it everywhere.
 */
export async function isOpenedFileAt(
  handle: FileHandle,
  path: string,
): Promise<boolean> {
  try {
    // Windows and Linux can say where the open file itself is. A name alone
    // doesn't settle it: Linux adds " (deleted)" to one that is gone, and two
    // names can differ in case only. So its number is compared as well.
    let there: boolean;
    if (process.platform === 'win32') there = isWindowsFileAt(handle.fd, path);
    else {
      const own = await readlink(`/proc/self/fd/${handle.fd}`).catch(
        () => null,
      );
      there = (own ?? (await realpath(path))) === path;
    }
    if (!there) return false;
    // BigInt: a file number doesn't always fit a Number exactly.
    const opened = await handle.stat({ bigint: true });
    const named = await lstat(path, { bigint: true });
    return named.dev === opened.dev && named.ino === opened.ino;
  } catch {
    return false;
  }
}
