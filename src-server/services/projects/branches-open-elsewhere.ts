import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readSmallRegularFile } from './git-directory-confinement.js';

type Git = (args: string[]) => Promise<string>;

/** `HEAD`, or the branch a rebase will put back once it is done. */
const HOLDS_BRANCH = [
  'HEAD',
  join('rebase-merge', 'head-name'),
  join('rebase-apply', 'head-name'),
];

const MAX_WORKTREES = 1000;
const WORKTREES_AT_ONCE = 32;

/**
 * The branches other folders have open, and in which. Two folders on one
 * branch undo each other's commits, so git refuses the second; Station has to
 * look itself, because the common directory it hands git lists no other
 * worktrees, and its `HEAD` is this folder's own.
 */
export async function branchesOpenElsewhere(
  /** Without `gitDir`, the folder asking counts as well. */
  { gitDir, commonDir }: { gitDir?: string; commonDir: string },
  git: Git,
): Promise<Map<string, string>> {
  const small = async (path: string) =>
    (await readSmallRegularFile(path, 8192).catch(() => null))
      ?.toString('utf-8')
      .trim();
  const held = async (dir: string) =>
    dir === gitDir
      ? []
      : (
          await Promise.all(HOLDS_BRANCH.map((name) => small(join(dir, name))))
        ).flatMap(
          (head) => /^(?:ref: )?refs\/heads\/(.+)$/.exec(head ?? '')?.[1] ?? [],
        );
  const open = new Map<string, string>();
  // A bare repository's own HEAD is open nowhere.
  const main = basename(commonDir) === '.git' ? await held(commonDir) : [];
  if (
    main.length > 0 &&
    !(await git(['config', '--type=bool', '--get', 'core.bare'])
      .then((value) => value.trim() === 'true')
      .catch(() => false))
  )
    for (const branch of main) open.set(branch, dirname(commonDir));

  const entries = (
    await readdir(join(commonDir, 'worktrees')).catch(() => [])
  ).slice(0, MAX_WORKTREES);
  while (entries.length > 0)
    await Promise.all(
      entries.splice(0, WORKTREES_AT_ONCE).map(async (entry) => {
        const dir = join(commonDir, 'worktrees', entry);
        const branches = await held(dir);
        const pointer =
          branches.length > 0 && (await small(join(dir, 'gitdir')));
        // A folder that was deleted holds nothing, unless its entry was
        // locked to say it will be back (a drive that is not connected).
        if (
          pointer &&
          ((await small(pointer)) !== undefined ||
            (await small(join(dir, 'locked'))) !== undefined)
        )
          for (const branch of branches) open.set(branch, dirname(pointer));
      }),
    );
  return open;
}

/** Enough of a folder's path to know it by, without the rest of the host's. */
export function folderName(folder: string): string {
  return `${basename(dirname(folder))}/${basename(folder)}`;
}
