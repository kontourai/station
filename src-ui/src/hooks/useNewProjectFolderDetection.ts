import { useReposQuery } from '@kontourai/station-sdk';
import { useEffect } from 'react';
import { looksLikeWorkspacePath } from '../components/modals/project-form-utils';
import { useProjectDraftState } from './useProjectDraftState';

/** How long typing has to stop before the folder becomes a question. */
const FOLDER_DETECTION_IDLE_MS = 400;

/**
 * The folder value once typing has settled.
 *
 * The form holds the field in per-keystroke state, so asking about every
 * path that looks complete would put one request on every character. This
 * changes only WHEN the question is asked, never the answer: the value it
 * settles on is the value the field holds.
 */
function useSettledDirectory(
  value: string,
  delayMs: number,
  partition?: string,
): string {
  const [settled, setSettled] = useProjectDraftState(value, partition);
  useEffect(() => {
    if (value === settled) return;
    const timer = window.setTimeout(() => setSettled(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, settled, value, setSettled]);
  return settled;
}

/** What the server said about the folder in the field. */
type FolderDetection =
  /** No folder is chosen, or this source does not ask. */
  | { state: 'idle' }
  /** Still typing, or the question is out. Nothing is claimed. */
  | { state: 'pending' }
  /** A repository root: git itself answered with its branch and changes. */
  | {
      state: 'repo';
      branch: string;
      versionControl?: 'jj';
      uncommittedChanges: number;
    }
  /** A folder that is not a repository root, and whether it holds some. */
  | { state: 'plain'; nestedRepositories: boolean }
  /** The server says there is no such folder. */
  | { state: 'missing' }
  /**
   * The server could not answer, or named a repository it could not read:
   * claim nothing about git, and do not stand in the way of naming.
   */
  | { state: 'unanswered' };

/**
 * What the server found in the folder the person chose. The line about git
 * is made only from git's own answer for a repository root; a `.git` entry
 * the server could not read through git is not claimed as a repository. And
 * nothing is claimed for a folder other than the one in the field: a
 * paste-over leaves the previous answer describing a path the field no
 * longer holds.
 */
export function useNewProjectFolderDetection({
  enabled,
  normalizedDirectory,
  partition,
}: {
  enabled: boolean;
  normalizedDirectory: string;
  partition?: string;
}): FolderDetection {
  const settledDirectory = useSettledDirectory(
    normalizedDirectory,
    FOLDER_DETECTION_IDLE_MS,
    partition,
  );
  const discovery = useReposQuery(
    settledDirectory ? { workingDir: settledDirectory } : null,
    { enabled: enabled && looksLikeWorkspacePath(settledDirectory) },
  );
  if (!enabled || !normalizedDirectory) return { state: 'idle' };
  if (settledDirectory !== normalizedDirectory) return { state: 'pending' };
  if (discovery.isError) return { state: 'unanswered' };
  const data = discovery.data;
  if (!data) return { state: 'pending' };
  if (data.folderMissing) return { state: 'missing' };
  if (data.answered === false) return { state: 'unanswered' };
  if (data.workspaceIsRepo) {
    return data.workspaceStatus
      ? {
          state: 'repo',
          branch: data.workspaceStatus.branch,
          versionControl: data.workspaceStatus.versionControl,
          uncommittedChanges: data.workspaceStatus.uncommittedChanges,
        }
      : { state: 'unanswered' };
  }
  return { state: 'plain', nestedRepositories: data.repos.length > 0 };
}
