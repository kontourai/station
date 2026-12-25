/**
 * The copies of this home that failed updates left (station-home-kept-data.ts)
 * for the update status: Station deletes none itself, so somebody has to be
 * told that they take up room.
 */
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { keptHomeDataRoot } from '@kontourai/station-shared/station-home-kept-data';
import { isOperatorInPersonNotAgent } from '../../security/coding-authority.js';

export interface KeptHomeDataSummary {
  path: string;
  bytes: number;
}

async function names(path: string): Promise<string[]> {
  try {
    return (await readdir(path)).sort();
  } catch {
    return [];
  }
}

async function measure(path: string): Promise<number> {
  const stats = await lstat(path);
  if (!stats.isDirectory()) return stats.size;
  let bytes = 0;
  // One at a time: a copy can be as large as the home, and this can wait.
  for (const name of await readdir(path))
    bytes += await measure(join(path, name));
  return bytes;
}

/** A copy never changes, so each is measured once. */
const measured = new Map<string, number>();

/** For the owner only: it names a folder on their computer. */
export async function keptHomeDataSummary(
  request: Request,
  homeDir: string,
): Promise<KeptHomeDataSummary | undefined> {
  if (!isOperatorInPersonNotAgent(request)) return undefined;
  const root = keptHomeDataRoot(homeDir);
  let bytes = 0;
  for (const id of await names(root))
    for (const name of await names(join(root, id))) {
      // Its records; see `listKeptHomeData`.
      if (name.startsWith('record.')) continue;
      const path = join(root, id, name);
      try {
        const size = measured.get(path) ?? (await measure(path));
        measured.set(path, size);
        bytes += size;
      } catch {
        // Deleted meanwhile.
      }
    }
  return bytes > 0 ? { path: root, bytes } : undefined;
}
