import { realpath } from 'node:fs/promises';
import type { WorkspaceFileCollision } from '@kontourai/station-contracts/orchestration';
import { mapWithConcurrency } from '../../utils/bounded-async.js';
import { execGit } from '../../utils/git-exec.js';
import { readWorkspaceChangedPaths } from './coding-git-actions.js';
import { readProjectRepository } from './git-read-repository.js';

const MAX_OTHER_WORKTREES = 12;
const MAX_PATHS = 100;
const TIMEOUT_MS = 2_000;

interface WriterWorkspace {
  sessionId: string;
  cwd: string;
  baseCommit?: string;
}

async function readChanges(workspace: WriterWorkspace) {
  try {
    const cwd = await realpath(workspace.cwd);
    const result = await readProjectRepository(
      cwd,
      cwd,
      { timeoutMs: TIMEOUT_MS },
      async (repository) => {
        const git = async (args: string[]) =>
          (
            await execGit([...repository.repoArgs, ...args], {
              cwd: repository.top,
              encoding: 'utf-8',
              timeout: TIMEOUT_MS,
              maxBuffer: 256 * 1024,
            })
          ).stdout;
        const paths = new Set(
          (await readWorkspaceChangedPaths(git)).map(({ path }) => path),
        );
        if (
          workspace.baseCommit &&
          /^[a-f0-9]{40,64}$/u.test(workspace.baseCommit)
        ) {
          const committed = await git([
            'diff',
            '--name-only',
            '--no-renames',
            '--no-ext-diff',
            '-z',
            '--end-of-options',
            workspace.baseCommit,
            'HEAD',
            '--',
          ]);
          for (const path of committed.split('\0').filter(Boolean))
            paths.add(path);
        }
        return { commonDir: repository.commonDir, paths };
      },
    );
    return result.ok ? { root: result.top, ...result.value } : undefined;
  } catch {
    return undefined;
  }
}

export async function readWorkspaceFileCollisions(
  current: WriterWorkspace,
  others: readonly WriterWorkspace[],
): Promise<WorkspaceFileCollision[]> {
  const candidates = others
    .filter(
      ({ sessionId, cwd }) =>
        sessionId !== current.sessionId && cwd !== current.cwd,
    )
    .slice(0, MAX_OTHER_WORKTREES);
  if (candidates.length === 0) return [];
  const own = await readChanges(current);
  if (!own?.paths.size) return [];
  const changes = await mapWithConcurrency(candidates, 3, readChanges);
  return changes.flatMap((other, index) => {
    if (!other || own.root === other.root || own.commonDir !== other.commonDir)
      return [];
    const paths = [...other.paths]
      .filter((path) => own.paths.has(path))
      .sort()
      .slice(0, MAX_PATHS);
    return paths.length
      ? [{ otherSessionId: candidates[index]!.sessionId, paths }]
      : [];
  });
}
