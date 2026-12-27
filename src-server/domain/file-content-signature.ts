import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

/**
 * Identifies the exact bytes a save was derived from, or null when the file is
 * absent. File times alone are not enough: an edit of the same size in the
 * same clock tick leaves every one of them unchanged, and the save would then
 * overwrite it. Use this where a save depends on the answer. A cache that only
 * needs refreshing can compare file times.
 *
 * Reads at most `maxBytes`. The owners refuse a larger file, so it is told
 * apart by its file times alone.
 */
export function fileContentSignature(
  path: string,
  maxBytes: number,
  flags = 0,
): string | null {
  let descriptor: number;
  try {
    descriptor = openSync(
      path,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | flags,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stats = fstatSync(descriptor, { bigint: true });
    const times = [
      stats.dev,
      stats.ino,
      stats.size,
      stats.mtimeNs,
      stats.ctimeNs,
    ].join(':');
    if (!stats.isFile() || stats.size > maxBytes) return times;
    const hash = createHash('sha256');
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    while (total <= maxBytes) {
      const read = readSync(descriptor, chunk, 0, chunk.length, total);
      if (read === 0) break;
      hash.update(chunk.subarray(0, read));
      total += read;
    }
    return `${times}:${hash.digest('hex')}`;
  } finally {
    closeSync(descriptor);
  }
}
