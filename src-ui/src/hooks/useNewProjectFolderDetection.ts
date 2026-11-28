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

/**
 * What the server found in the folder the person chose: whether it is a Git
 * repository, and if so its branch and how many files differ from the last
 * commit. Nothing is claimed for a folder that is not a repository root, and
 * nothing for a folder other than the one in the field: a paste-over leaves
 * the previous answer describing a path the field no longer holds.
 */
export function useNewProjectFolderDetection({
  enabled,
  normalizedDirectory,
  partition,
}: {
  enabled: boolean;
  normalizedDirectory: string;
  partition?: string;
}) {
  const settledDirectory = useSettledDirectory(
    normalizedDirectory,
    FOLDER_DETECTION_IDLE_MS,
    partition,
  );
  const discovery = useReposQuery(
    settledDirectory ? { workingDir: settledDirectory } : null,
    { enabled: enabled && looksLikeWorkspacePath(settledDirectory) },
  );
  const current =
    enabled &&
    Boolean(normalizedDirectory) &&
    settledDirectory === normalizedDirectory;
  const data = current ? discovery.data : undefined;
  if (!data?.workspaceIsRepo) return null;
  const workspaceRoot = data.repos.find((repo) => repo.relativePath === '.');
  const branch = data.workspaceStatus?.branch || workspaceRoot?.branch || '';
  return {
    branch,
    uncommittedChanges: data.workspaceStatus?.uncommittedChanges,
  };
}
