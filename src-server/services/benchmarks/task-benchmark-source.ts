/**
 * The verified starting commit of a Task's benchmark case (#6583).
 *
 * The only authority is the Task's own worktree record: the `baseCommit`
 * Station resolved and stored when it created that Task-owned worktree
 * (`TaskWorktreeStore`, bound to the Task incarnation). Station never reads
 * a checkout's current `HEAD`, the worktree branch or the Task's final
 * commit for this, so finished work cannot stand in for the starting state.
 *
 * Verification reads the repository locally through the hardened git helper:
 * the commit must exist there, and one of its remotes must name a hosted
 * repository. Whether a remote-tracking ref contains the commit is reported
 * as of the repository's last fetch; Station does not contact the remote.
 */
import {
  OPEN_FACTORY_SHORTHAND_REPO_REF,
  type TaskBenchmarkStartingPoint,
} from '@kontourai/station-contracts/task-benchmark';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import { execGit } from '../../utils/git-exec.js';

const SHA = /^[0-9a-f]{40}$/;
const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
const SEGMENT = /^[A-Za-z0-9_.~-]{1,100}$/;
const GIT_TIMEOUT_MS = 5_000;

type TaskBenchmarkGit = (args: string[], cwd: string) => Promise<string>;

const defaultGit: TaskBenchmarkGit = async (args, cwd) =>
  (await execGit(args, { cwd, timeout: GIT_TIMEOUT_MS })).stdout;

/**
 * Host, owner and repository from a remote address. Credentials, ports,
 * queries and fragments are never kept. Local paths and `file:` remotes do
 * not name a hosted repository.
 */
export function hostedRepositoryFromRemote(
  remote: string,
): { host: string; owner: string; repo: string } | undefined {
  const value = remote.trim();
  if (!value || /\s/.test(value)) return undefined;
  let host: string;
  let path: string;
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.exec(value);
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return undefined;
    }
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol))
      return undefined;
    host = url.hostname;
    path = url.pathname;
  } else if (scp?.[1] && scp[2]) {
    host = scp[1];
    path = scp[2];
  } else return undefined;
  host = host.toLowerCase();
  const segments = path
    .replace(/[?#].*$/s, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/, '')
    .split('/');
  if (
    !HOST.test(host) ||
    segments.length < 2 ||
    segments.some((segment) => !SEGMENT.test(segment) || /^\.+$/.test(segment))
  )
    return undefined;
  const repo = segments.pop() as string;
  return { host, owner: segments.join('/'), repo };
}

function remoteFor(
  baseRef: string,
  remotes: readonly string[],
): string | undefined {
  const prefix = baseRef.split('/', 1)[0];
  if (prefix && baseRef.includes('/') && remotes.includes(prefix))
    return prefix;
  if (remotes.includes('origin')) return 'origin';
  return remotes.length === 1 ? remotes[0] : undefined;
}

export async function resolveTaskBenchmarkStartingPoint(input: {
  /** The Task's own worktree record for this incarnation, if any. */
  worktree: WorktreeSessionMetadata | undefined;
  /** The Task worktree record exists but could not be read. */
  recordUnreadable?: boolean;
  git?: TaskBenchmarkGit;
}): Promise<TaskBenchmarkStartingPoint> {
  const git = input.git ?? defaultGit;
  if (input.recordUnreadable)
    return { state: 'unpinned', reason: 'worktree-record-unreadable' };
  const worktree = input.worktree;
  if (worktree?.owner?.kind !== 'task')
    return { state: 'unpinned', reason: 'no-task-worktree' };
  const commit = worktree.baseCommit?.trim().toLowerCase();
  if (!commit || !SHA.test(commit))
    return { state: 'unpinned', reason: 'base-commit-not-recorded' };
  const cwd = worktree.repoPath;
  try {
    await git(['cat-file', '-e', `${commit}^{commit}`], cwd);
  } catch {
    return { state: 'unpinned', reason: 'commit-not-found' };
  }
  let remotes: string[];
  try {
    remotes = (await git(['remote'], cwd))
      .split('\n')
      .map((name) => name.trim())
      // A remote name is passed as an argument; never one git could read as
      // an option.
      .filter((name) => /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(name));
  } catch {
    return { state: 'unpinned', reason: 'remote-not-recognized' };
  }
  const remote = remoteFor(worktree.baseRef, remotes);
  if (!remote) return { state: 'unpinned', reason: 'remote-not-recognized' };
  let repository: ReturnType<typeof hostedRepositoryFromRemote>;
  try {
    repository = hostedRepositoryFromRemote(
      await git(['remote', 'get-url', remote], cwd),
    );
  } catch {
    repository = undefined;
  }
  if (!repository)
    return { state: 'unpinned', reason: 'remote-not-recognized' };
  const ref = `${repository.host}:${repository.owner}/${repository.repo}@${commit}`;
  if (!OPEN_FACTORY_SHORTHAND_REPO_REF.test(ref))
    return { state: 'unpinned', reason: 'remote-not-recognized' };
  let seenOnRemote: 'yes' | 'no' | 'unknown';
  try {
    const containing = await git(
      [
        'for-each-ref',
        '--count=1',
        '--format=%(refname)',
        `--contains=${commit}`,
        `refs/remotes/${remote}/`,
      ],
      cwd,
    );
    seenOnRemote = containing.trim() ? 'yes' : 'no';
  } catch {
    seenOnRemote = 'unknown';
  }
  return {
    state: 'pinned',
    ref: {
      ref,
      ...repository,
      commit,
      source: 'task-worktree-record',
      seenOnRemote,
    },
  };
}
