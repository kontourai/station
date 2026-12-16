import { lstat, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { withinDeadline } from '../../utils/bounded-async.js';
import { execGit } from '../../utils/git-exec.js';
import { isMissingPathError } from '../../utils/path-containment.js';
import {
  WORKTREE_PROBE_MS,
  type WorktreeFilesystemBudget,
} from '../../utils/worktree-fs-budget.js';
import { readSmallRegularFile } from './git-directory-confinement.js';
import {
  type ProjectRepositoryForRead,
  resolveProjectRepositoryForRead,
} from './git-read-repository.js';
import { parseWorktreeList } from './worktree-list-porcelain.js';

/** Enough for any real set of session worktrees; bounds a hostile one. */
const WORKTREE_LIST_LIMIT = 256;

export class WorktreeListingChangedError extends Error {}

function memoizePathProbe<T>() {
  const inFlight = new Map<string, Promise<T>>();
  return (
    key: string,
    probe: (signal: AbortSignal) => Promise<T>,
    onTimeout: () => T,
  ) => {
    const pending = inFlight.get(key);
    if (pending) return pending;
    const controller = new AbortController();
    const physical = probe(controller.signal).finally(() =>
      inFlight.delete(key),
    );
    const answer = withinDeadline(physical, WORKTREE_PROBE_MS, () => {
      controller.abort();
      return onTimeout();
    });
    inFlight.set(key, answer);
    return answer;
  };
}

export function createWorktreePathProbes(budget: WorktreeFilesystemBudget) {
  const paths = memoizePathProbe<string>();
  const stats = memoizePathProbe<Awaited<ReturnType<typeof lstat>>>();
  const verifications = memoizePathProbe<LeadBack>();
  const timedOut = () => {
    throw new Error('Worktree path probe timed out');
  };
  const probeKey = (path: string) =>
    process.platform === 'win32' ? path.replaceAll('/', '\\') : path;
  const resolvePath = (path: string) =>
    paths(
      probeKey(path),
      (signal) => budget.run(() => realpath(path), signal),
      timedOut,
    );
  return {
    realpath: resolvePath,
    lstat: (path: string) =>
      stats(
        probeKey(path),
        (signal) => budget.run(() => lstat(path), signal),
        timedOut,
      ),
    verify: (path: string, common: string, confirmRegistration = false) =>
      verifications(
        JSON.stringify([path, common, confirmRegistration]),
        (signal) =>
          leadsBackTo(
            path,
            common,
            resolvePath,
            (call) => budget.run(call, signal),
            signal,
            confirmRegistration,
          ),
        () => ({ state: 'unreadable', path }),
      ),
  };
}

/**
 * The checkouts git reports as worktrees of the repository containing
 * `projectRoot` (the main checkout included), each realpath-resolved, bounded
 * by a deadline and {@link WORKTREE_LIST_LIMIT} (#2412 review).
 *
 * `git worktree list` reads `.git/worktrees/<name>/gitdir`, which the
 * repository's own writers control, so a listing alone would let them name
 * any folder. A listed checkout counts only when its own `.git` leads back
 * to this repository: the main checkout's `.git` IS the common directory,
 * and a linked one's `.git` file names a `gitdir` inside
 * `<common>/worktrees/`. Claiming a folder that way takes writing into that
 * folder, which the claimant could then already do. Anything unreadable is
 * left out.
 *
 * "The repository containing `projectRoot`" is itself only trusted when it
 * is the Project's own (`resolveProjectRepositoryForRead`): a `.git` planted
 * at the Project's root naming another repository would otherwise make that
 * repository's checkouts "worktrees of the Project". Such a Project has no
 * worktrees. git is then asked with that repository named, not discovered,
 * and the listing is dropped if the repository changed while it was read.
 */
export async function listVerifiedWorktrees(
  projectRoot: string,
  timeoutMs: number,
): Promise<readonly string[]> {
  try {
    const repository = await resolveProjectRepositoryForRead(
      projectRoot,
      projectRoot,
      { timeoutMs },
    );
    return repository.ok
      ? (await readVerifiedWorktrees(repository, timeoutMs)).entries.map(
          ({ path }) => path,
        )
      : [];
  } catch {
    return [];
  }
}

/** A verified Git registration, with the main checkout marked by Git's order. */
export async function readVerifiedWorktrees(
  repository: Extract<ProjectRepositoryForRead, { ok: true }>,
  timeoutMs: number,
  verify?: (path: string, common: string) => Promise<LeadBack>,
  signal?: AbortSignal,
): Promise<{
  entries: Array<{ path: string; branch: string | null; main: boolean }>;
  unverified: ReadonlySet<string>;
  truncated: boolean;
}> {
  signal?.throwIfAborted();
  const { stdout } = await execGit(
    [...repository.repoArgs, 'worktree', 'list', '--porcelain', '-z'],
    {
      cwd: repository.top,
      encoding: 'utf-8',
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    },
  );
  signal?.throwIfAborted();
  if (!(await repository.unchanged()))
    throw new WorktreeListingChangedError(
      'Project repository changed while listing worktrees',
    );

  const verified = [];
  const unverified = new Set<string>();
  const entries = parseWorktreeList(stdout);
  for (const [index, entry] of entries
    .slice(0, WORKTREE_LIST_LIMIT)
    .entries()) {
    signal?.throwIfAborted();
    if (entry.prunable && !verify) continue;
    const result = await (verify ?? leadsBackTo)(
      entry.path,
      repository.commonDir,
    );
    if (result.state === 'leads-back' && !entry.prunable)
      verified.push({
        path: result.path,
        branch: entry.branch ?? null,
        main: index === 0,
      });
    if (result.state === 'unreadable') {
      unverified.add(entry.path);
      unverified.add(result.path);
    }
  }
  return {
    entries: verified,
    unverified,
    truncated: entries.length > WORKTREE_LIST_LIMIT,
  };
}

type LeadBack =
  | { state: 'leads-back' | 'unreadable'; path: string }
  | { state: 'not' };

/**
 * `path` is whatever the repository's writers registered, so its `.git` is
 * read as a member-controlled file: not followed if it is a link, not
 * waited on if it is a FIFO, not read if it is not small.
 */
async function leadsBackTo(
  path: string,
  common: string,
  resolvePath: (path: string) => Promise<string> = realpath,
  read: <T>(operation: () => Promise<T>) => Promise<T> = (operation) =>
    operation(),
  signal?: AbortSignal,
  confirmRegistration = false,
): Promise<LeadBack> {
  let checkout = path;
  try {
    checkout = await resolvePath(path);
    const dotGit = join(checkout, '.git');
    const stats = await read(() => lstat(dotGit));
    if (stats.isDirectory()) {
      signal?.throwIfAborted();
      return (await resolvePath(dotGit)) === common
        ? { state: 'leads-back', path: checkout }
        : { state: 'not' };
    }
    if (!stats.isFile()) return { state: 'not' };
    const pointer = /^gitdir: ([^\r\n]+)/.exec(
      (await read(() => readSmallRegularFile(dotGit, 8 * 1024)))?.toString(
        'utf8',
      ) ?? '',
    );
    if (!pointer) return { state: 'not' };
    signal?.throwIfAborted();
    const gitdir = await resolvePath(resolve(checkout, pointer[1].trim()));
    if (dirname(gitdir) !== join(common, 'worktrees')) return { state: 'not' };
    // A reused listing may name a checkout Git has since moved or repaired.
    if (confirmRegistration) {
      const back = await read(() =>
        readSmallRegularFile(join(gitdir, 'gitdir'), 8 * 1024),
      );
      if (
        !back ||
        (await resolvePath(resolve(gitdir, back.toString('utf8').trim()))) !==
          dotGit
      )
        return { state: 'not' };
    }
    return { state: 'leads-back', path: checkout };
  } catch (error) {
    return isMissingPathError(error)
      ? { state: 'not' }
      : { state: 'unreadable', path: checkout };
  }
}
