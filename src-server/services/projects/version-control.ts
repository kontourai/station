import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isMissingPathError } from '../../utils/path-containment.js';

async function marker(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissingPathError(error)) return undefined;
    // An unreadable boundary cannot authorize a write in a parent repository.
    throw new Error('Could not check which repository owns this folder.');
  }
}

/**
 * The nearest jj (Jujutsu) workspace, without opening its store or config.
 *
 * jj keeps its own records in `.jj` where the repository begins, usually
 * beside a `.git` it shares with git. Git's reads stay right there, but its
 * writes do not: jj leaves git on no branch, a commit made with git stays
 * beside the person's own jj change, and a git worktree has no `.jj`.
 *
 * The first folder upwards that holds either record decides, so a git
 * repository inside a jj one, or a worktree git made of it, is git's own.
 */
export async function jjWorkspace(folder: string, stopBefore?: string) {
  for (let at = folder; at !== stopBefore; at = dirname(at)) {
    const [jj, git] = await Promise.all([
      marker(join(at, '.jj')),
      marker(join(at, '.git')),
    ]);
    if (jj?.isDirectory()) return { root: at, colocated: !!git };
    if (git || dirname(at) === at) break;
  }
  return undefined;
}

/** Best-effort guidance only. Reads and writes use the strict jjWorkspace check. */
export async function usesJj(folder: string): Promise<boolean> {
  return !!(await jjWorkspace(folder).catch(() => undefined));
}

/** The part of a repository's description that says jj is used in it. */
export async function versionControlFact(
  top: string,
): Promise<{ versionControl?: 'jj' }> {
  return (await jjWorkspace(top)) ? { versionControl: 'jj' } : {};
}
