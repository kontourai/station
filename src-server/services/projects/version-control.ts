import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Whether the repository a folder belongs to is worked with jj (Jujutsu).
 *
 * jj keeps its own records in `.jj` where the repository begins, usually
 * beside a `.git` it shares with git. Git's reads stay right there, but its
 * writes do not: jj leaves git on no branch, a commit made with git stays
 * beside the person's own jj change, and a git worktree has no `.jj`.
 *
 * The first folder upwards that holds either record decides, so a git
 * repository inside a jj one, or a worktree git made of it, is git's own.
 */
export async function usesJj(folder: string): Promise<boolean> {
  for (let at = folder; ; at = dirname(at)) {
    const [jj, git] = await Promise.all([
      lstat(join(at, '.jj')).catch(() => undefined),
      lstat(join(at, '.git')).catch(() => undefined),
    ]);
    if (jj?.isDirectory()) return true;
    if (git || dirname(at) === at) return false;
  }
}

/** The part of a repository's description that says jj is used in it. */
export async function versionControlFact(
  top: string,
): Promise<{ versionControl?: 'jj' }> {
  return (await usesJj(top)) ? { versionControl: 'jj' } : {};
}
