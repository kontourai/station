import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** `knowledgeVectorNamespace`: `project-<slug>`, or `project-<slug>:<category>`. */
const PROJECT_INDEX = /^project-([^:]+)(?::.+)?$/;

async function isFolder(path: string): Promise<boolean> {
  return (await lstat(path)).isDirectory();
}

/**
 * Removes the search indexes that Projects deleted by an earlier Station left
 * behind: they hold the words of the deleted documents. Returns their names.
 *
 * Only this home's own index folder is touched, because another folder may
 * serve other Stations. An index goes only when its Project's folder is
 * certainly not there. Any other answer, such as a folder that cannot be
 * read, keeps it.
 */
export async function removeDeletedProjectIndexes(
  homeDir: string,
): Promise<string[]> {
  const projects = join(homeDir, 'projects');
  const indexes = join(homeDir, 'vectordb');
  let names: string[];
  try {
    if (!(await isFolder(projects)) || !(await isFolder(indexes))) return [];
    await readdir(projects);
    names = await readdir(indexes);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const removed: string[] = [];
  for (const name of names) {
    const slug = PROJECT_INDEX.exec(name)?.[1];
    if (!slug || slug === '.' || slug === '..') continue;
    const path = join(indexes, name);
    if (!(await isFolder(path))) continue;
    const gone = await lstat(join(projects, slug)).then(
      () => false,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return true;
        throw error;
      },
    );
    if (!gone) continue;
    await rm(path, { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}
