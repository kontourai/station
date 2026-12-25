/**
 * Where a Project's folder goes at the moment it is deleted. Its name begins
 * with the Project's ID. The emptied folder stays until the deletion has
 * written down that it happened, so it proves that by itself: a Project that
 * is only missing, on a disk that isn't there for example, has none.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

const trashOf = (home: string) => join(home, '.storage-transactions', 'trash');

/** A new place there for the Project whose record is `recordPath`. */
export function projectTrashPath(home: string, recordPath: string): string {
  let id: unknown;
  try {
    id = JSON.parse(readFileSync(recordPath, 'utf8'))?.id;
  } catch {
    // Damaged. It can go all the same, only without the proof.
  }
  const name =
    typeof id === 'string' && /^[\w-]+$/.test(id) ? `${id}.` : 'unnamed.';
  return join(trashOf(home), `${name}${randomUUID()}`);
}

async function trashed(home: string): Promise<string[]> {
  try {
    return await readdir(trashOf(home));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export async function isInProjectTrash(
  home: string,
  id: string,
): Promise<boolean> {
  return (await trashed(home)).some((name) => name.startsWith(`${id}.`));
}

/** Removes what lies there of these Projects. Throws when something stays. */
export async function emptyProjectTrash(
  home: string,
  which: (id: string) => boolean,
): Promise<void> {
  for (const name of await trashed(home))
    if (which(name.split('.', 1)[0]!))
      await rm(join(trashOf(home), name), { recursive: true, force: true });
}

/** Removes everything in it, and leaves the empty folder. */
export async function clearTrashedProject(path: string): Promise<void> {
  for (const name of await readdir(path))
    await rm(join(path, name), { recursive: true, force: true });
}
