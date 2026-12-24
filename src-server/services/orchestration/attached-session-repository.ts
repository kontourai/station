/**
 * #3386 Phase A: which git repository an attached session's folder belongs
 * to, so a session that runs in a worktree OUTSIDE a project's folder (a
 * sibling `../<repo>-worktrees/<lane>`, or a worktree root another tool keeps
 * under the home directory) can still be attributed to the project
 * whose folder is a checkout of the same repository.
 *
 * Found the way git finds it, by reading the `.git` entry and its
 * `commondir` pointer (`locateGitDirectories`), never by running git: this
 * runs on the two-second attached-session poll.
 */
import { type BigIntStats, lstatSync, realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { expandTilde } from '../../utils/paths.js';
import {
  locateGitDirectories,
  readSmallRegularFile,
} from '../projects/git-directory-confinement.js';

/** Where a folder sits in its repository. */
export interface RepositoryLocation {
  /** The repository's common git directory, symlink-resolved: one per repository, shared by all its worktrees. */
  commonDir: string;
  /** The folder's path inside its worktree, `''` at the worktree root; compare with {@link isWithinRepositoryPath}. */
  pathInWorktree: string;
}

/**
 * What reading a folder said about its repository. `certain` is what tells
 * "in no repository" from "not known": it is true only when the folder is
 * there, every `.git` entry on the way up could be looked for, and the one
 * found is a checkout this lookup understands. A removed folder, one that did
 * not answer, a `.git` folder git itself would pass over, and a `.git` that is
 * unreadable or of another shape (a submodule's) are not certain, whatever
 * `location` says.
 */
export interface RepositoryAnswer {
  location?: RepositoryLocation;
  certain: boolean;
}

/** Looks up a folder's repository; `undefined` when it is in none (or no longer exists). */
export type RepositoryLookup = (
  path: string,
) => Promise<RepositoryLocation | undefined>;

/**
 * How many folders above the start a lookup climbs before giving up. Far
 * deeper than any real checkout; it only bounds a pathological path.
 */
const MAX_ANCESTORS = 128;

/** {@link readRepository} for a caller that only matches by repository. */
export async function locateRepository(
  path: string,
): Promise<RepositoryLocation | undefined> {
  return (await readRepository(path)).location;
}

/**
 * The repository `path` belongs to: the nearest folder at or above it with a
 * `.git` entry, as git would pick it. So a session in a nested repository
 * belongs to the nested one, not the outer one.
 *
 * A folder that no longer exists (a removed worktree) is not an error: its
 * missing ancestors simply have no `.git`, and the climb continues to the
 * first one that does, or ends with no location. A `.git` that names
 * nothing readable, or that {@link genuineCheckout} refuses, ends the climb
 * with none too, rather than skipping to an outer repository git
 * itself would not have chosen.
 *
 * The climb itself is synchronous `lstat` (#3386 review F2): it runs for
 * every folder no project contains on every poll, and an asynchronous
 * `lstat` per ancestor queued on libuv's four-thread pool made a poll of 256
 * such folders take seconds on a loaded host. Only a found `.git` is read
 * asynchronously. Discovery calls it in the path probe's helper process
 * (#3406, `attached-session-path-probe.ts`), where a folder on a hung mount
 * blocks that process instead of Station.
 */
export async function readRepository(path: string): Promise<RepositoryAnswer> {
  if (!path) return { certain: false };
  // Climb from the real folder, as git does from its real working directory:
  // a symlinked cwd belongs to the repository its target is in.
  const absolute = resolve(expandTilde(path));
  let start = absolute;
  let certain = true;
  try {
    start = realpathSync.native(absolute);
  } catch {
    // A removed folder keeps its lexical path; its ancestors are climbed.
    certain = false;
  }
  let folder = start;
  for (let depth = 0; depth <= MAX_ANCESTORS; depth += 1) {
    const dotGit = join(folder, '.git');
    let stats: BigIntStats | undefined;
    try {
      stats = lstatSync(dotGit, { bigint: true });
    } catch (error) {
      stats = undefined;
      // Only "there is none" is an answer; "may not look" is not.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') certain = false;
    }
    if (stats) {
      const located = await genuineCheckout(folder, dotGit, stats);
      if (!located) return { certain: false };
      if (stats.isDirectory() && !isGitDirectory(dotGit)) certain = false;
      return {
        location: {
          commonDir: located.commonDir,
          pathInWorktree: relative(folder, start),
        },
        certain,
      };
    }
    const parent = dirname(folder);
    if (parent === folder) return { certain };
    folder = parent;
  }
  return { certain: false };
}

/**
 * Whether git takes this folder for a repository's own directory. An empty or
 * damaged `.git` folder it passes over and looks further up, so the checkout
 * may be another repository's.
 */
function isGitDirectory(dotGit: string): boolean {
  return ['HEAD', 'objects', 'refs'].every((entry) => {
    try {
      return !!lstatSync(join(dotGit, entry));
    } catch {
      return false;
    }
  });
}

/**
 * #3386 review F3: the git directories `folder/.git` leads to, only when they
 * are what `git init`/`git clone` or `git worktree add` would have made there.
 * A `.git` FILE can name any repository, so without this a folder (a project's,
 * or a session's) could claim another repository's worktrees just by
 * containing one line. The same two shapes `gitDirectoryInsideProject`
 * accepts (`git-directory-confinement.ts`), without its member-writable
 * walk, which guards running git rather than naming a repository:
 *
 * - a main checkout: `.git` is a real directory that is its own common
 *   directory (no `commondir` pointing elsewhere);
 * - a linked worktree: `.git` is a file naming `<common>/worktrees/<name>`,
 *   whose `gitdir` back-pointer, written by git and outside this folder,
 *   names this very `.git`.
 *
 * Anything else, a symlinked `.git` and a submodule's `.git` file included
 * (its git directory has no back-pointer), is `null`: matched by folder only.
 */
async function genuineCheckout(
  folder: string,
  dotGit: string,
  stats: BigIntStats,
): Promise<{ commonDir: string } | null> {
  if (stats.isSymbolicLink()) return null;
  const located = await locateGitDirectories(folder, dotGit, stats);
  if (!located) return null;
  const { gitDir, commonDir } = located;
  if (stats.isDirectory()) return gitDir === commonDir ? { commonDir } : null;
  if (
    dirname(dirname(gitDir)) !== commonDir ||
    basename(dirname(gitDir)) !== 'worktrees'
  )
    return null;
  try {
    const backPointer = await readSmallRegularFile(
      join(gitDir, 'gitdir'),
      8 * 1024,
    );
    if (!backPointer) return null;
    // git writes it absolute, or relative to the entry it lives in.
    const named = await realpath(
      resolve(gitDir, backPointer.toString('utf8').trim()),
    );
    return named === (await realpath(dotGit)) ? { commonDir } : null;
  } catch {
    return null;
  }
}

/** Whether `candidate` is `root` or a folder inside it, both relative to their worktree. */
export function isWithinRepositoryPath(
  candidate: string,
  root: string,
): boolean {
  return (
    root === '' || candidate === root || candidate.startsWith(`${root}${sep}`)
  );
}

/**
 * A lookup that reads each folder once per poll. Deliberately not kept
 * across polls: a worktree can be added or removed between them, and a
 * persistent cache keyed by folder would keep answering for one that is
 * gone (`src-server/AGENTS.md`).
 */
export function createPollRepositoryLookup(
  locate: RepositoryLookup = locateRepository,
): RepositoryLookup {
  return createPollRepositories(async (path) => ({
    location: await locate(path),
    certain: true,
  })).locate;
}

/** Both views of one poll's lookups, answered by the same single read. */
export interface PollRepositories {
  locate: RepositoryLookup;
  answer: (path: string) => Promise<RepositoryAnswer>;
}

export function createPollRepositories(
  read: (path: string) => Promise<RepositoryAnswer> = readRepository,
): PollRepositories {
  const cache = new Map<string, Promise<RepositoryAnswer>>();
  const answer = (path: string) => {
    let found = cache.get(path);
    if (!found) {
      found = read(path).catch(() => ({ certain: false }));
      cache.set(path, found);
    }
    return found;
  };
  return { answer, locate: async (path) => (await answer(path)).location };
}
