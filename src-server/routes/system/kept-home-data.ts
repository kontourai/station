/**
 * The copies of this home that failed updates left (station-home-kept-data.ts)
 * for the update status: Station deletes none itself, so somebody has to be
 * told that they take up room.
 */
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { keptHomeDataRoot } from '@kontourai/station-shared/station-home-kept-data';
import { isOperatorActingInPerson } from '../../security/narrowed-operator-device.js';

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

async function* keptCopies(homeDir: string): AsyncGenerator<string> {
  const root = keptHomeDataRoot(homeDir);
  // Not its records; see `listKeptHomeData`.
  for (const id of await names(root))
    for (const name of await names(join(root, id)))
      if (!name.startsWith('record.')) yield join(root, id, name);
}

/** For the owner only: it names a folder on their computer. */
export async function keptHomeDataSummary(
  request: Request,
  homeDir: string,
): Promise<KeptHomeDataSummary | undefined> {
  if (!isOperatorActingInPerson(request)) return undefined;
  let bytes = 0;
  for await (const path of keptCopies(homeDir))
    try {
      const size = measured.get(path) ?? (await measure(path));
      measured.set(path, size);
      bytes += size;
    } catch {
      // Deleted meanwhile.
    }
  return bytes > 0 ? { path: keptHomeDataRoot(homeDir), bytes } : undefined;
}

/**
 * Whether such copies are there, for whoever is about to delete something that
 * they can still contain. Measures nothing, and names no place: `in-updates`
 * when Updates shows this person where they are.
 */
export async function keptHomeDataFor(
  request: Request,
  homeDir: string,
): Promise<'in-updates' | 'somewhere' | false> {
  for await (const _ of keptCopies(homeDir))
    return isOperatorActingInPerson(request) ? 'in-updates' : 'somewhere';
  return false;
}
