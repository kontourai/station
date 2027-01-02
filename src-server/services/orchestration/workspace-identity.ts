import { realpath } from 'node:fs/promises';
import { withinDeadline } from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import { execGit } from '../../utils/git-exec.js';
import { findGitEntryOnPath } from '../projects/checkout-remote-reader.js';
import { UNKNOWN_WORKSPACE_KEY } from './workspace-execution-barrier.js';

const RESOLVE_TIMEOUT_MS = 5_000;

export type WorkspaceIdentity =
  | { kind: 'git'; key: string; root: string }
  | { kind: 'directory'; key: string; root: string }
  /** Git gave no answer, so which folder this shares is not known. */
  | { kind: 'unknown'; key: typeof UNKNOWN_WORKSPACE_KEY; root: string }
  | { kind: 'remote' };

/**
 * Bounded canonical identity shared by turn admission and checkpoint restore.
 *
 * Only a restore needs to know which chats share a repository. So a missing,
 * failing or slow git never holds a message back: the turn runs as `unknown`,
 * and no restore starts beside it. Calling it a plain folder instead would let
 * a restore run beside a turn in the same repository.
 */
export async function resolveWorkspaceIdentity(
  cwd: string,
  executionOwner: 'local' | 'remote' = 'local',
): Promise<WorkspaceIdentity> {
  if (executionOwner === 'remote') return { kind: 'remote' };
  const root = await realpath(cwd);
  try {
    const gitRoot = (
      await execGit(['rev-parse', '--show-toplevel'], {
        cwd: root,
        timeout: RESOLVE_TIMEOUT_MS,
        encoding: 'utf-8',
      })
    ).stdout.trim();
    const canonicalGitRoot = await realpath(gitRoot);
    return {
      kind: 'git',
      key: `git:${canonicalGitRoot}`,
      root: canonicalGitRoot,
    };
  } catch (error) {
    const message = errorMessage(error);
    // Without a `.git` above it, a folder is no repository, whatever git says.
    // After a timeout nobody looks: the drive itself may hang, and this look
    // would stop all of Station.
    const timedOut = (error as { killed?: unknown }).killed === true;
    if (
      /not a git repository/i.test(message) ||
      (!timedOut && !findGitEntryOnPath(root))
    )
      return { kind: 'directory', key: `directory:${root}`, root };
    return { kind: 'unknown', key: UNKNOWN_WORKSPACE_KEY, root };
  }
}

/**
 * Where folders really are, or undefined for one that gives no answer in time:
 * a network drive that hangs must not hold up whoever waits for this.
 */
export function resolveFolders(
  folders: readonly string[],
  resolve: (folder: string) => Promise<string> = (folder) => realpath(folder),
  limitMs: number = RESOLVE_TIMEOUT_MS,
): Promise<(string | undefined)[]> {
  return Promise.all(
    folders.map((folder) =>
      withinDeadline(
        resolve(folder).catch(() => undefined),
        limitMs,
        () => undefined,
      ),
    ),
  );
}
