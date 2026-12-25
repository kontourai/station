/**
 * Where the recordings of Tasks lie: beside the Projects, one folder per Task.
 * A Task outlives its Project, and so do its recordings.
 */
import { lstat, mkdir, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { isWalkthroughId } from '@kontourai/station-contracts/walkthrough';
import { fsyncDirectorySync } from '@kontourai/station-shared/fs-windows-compat';

export const taskRecordingsRoot = (home: string) =>
  join(home, 'task-recordings');

/** `undefined` when it isn't there or is only a link to somewhere else. */
async function folder(path: string): Promise<string[] | undefined> {
  try {
    return (await lstat(path)).isDirectory() ? await readdir(path) : undefined;
  } catch (error) {
    // ENOTDIR: something else lies there, such as the .DS_Store of a Mac.
    if (['ENOENT', 'ENOTDIR'].includes((error as { code: string }).code))
      return undefined;
    throw error;
  }
}

/**
 * They lay inside the Project's folder before. Moves those of one Project, and
 * throws when one can't be moved: the folder must not be deleted then.
 */
export async function moveTaskRecordings(
  home: string,
  projectDirectory: string,
): Promise<void> {
  const walkthroughs = join(projectDirectory, 'walkthroughs');
  if (!(await folder(walkthroughs))) return;
  const from = join(walkthroughs, '.task-clips');
  for (const task of (await folder(from)) ?? []) {
    if (!/^[0-9a-f]{64}$/.test(task)) continue;
    const recordings = ((await folder(join(from, task))) ?? []).filter(
      isWalkthroughId,
    );
    if (!recordings.length) continue;
    const to = join(taskRecordingsRoot(home), task);
    await mkdir(to, { recursive: true, mode: 0o700 });
    for (const id of recordings)
      await rename(join(from, task, id), join(to, id));
    fsyncDirectorySync(to);
    fsyncDirectorySync(taskRecordingsRoot(home));
  }
}

/**
 * The same for every Project of this Station. One that fails is reported, and
 * holds up neither the others nor the recordings that are in their place.
 */
export async function moveAllTaskRecordings(
  home: string,
  failed: (error: unknown) => void,
): Promise<void> {
  const projects = join(home, 'projects');
  for (const slug of (await folder(projects).catch(failed)) ?? [])
    await moveTaskRecordings(home, join(projects, slug)).catch(failed);
}
