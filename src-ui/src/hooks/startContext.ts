import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import type { RefetchOptions } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { resolveNewChatInitialContext } from '../components/modals/new-chat-modal-utils';
import type { ProjectMetadata } from '../contexts/ProjectsContext';

/**
 * The context a start opens in, from the project the start defaults to: a
 * project slug, `GLOBAL_CONTEXT`, or `undefined` while it cannot be known.
 *
 * Unknown is a real state (#3350): on a first launch the dock can name a
 * project before the project list has loaded, and
 * `resolveNewChatInitialContext` reads an unloaded list as "no such project"
 * and answers global, so a start in that window ran global with the global
 * Model. Both start surfaces wait instead: their chips show a skeleton and
 * Start stays unavailable until the list arrives.
 */
export function resolveStartContextFromProjectSlug(
  defaultProjectSlug: string | null | undefined,
  projects: ProjectMetadata[],
  projectsLoaded: boolean,
): string | undefined {
  if (defaultProjectSlug && !projectsLoaded) return undefined;
  return resolveNewChatInitialContext(defaultProjectSlug, projects);
}

export function useStartWorkspaceChoice(
  context: string,
  enabled: boolean,
  defaults: ProjectChatDefaultsView | undefined,
  initial?: WorkspaceIsolationMode,
) {
  const [choice, setChoice] = useState({ context, mode: initial });
  const availability = enabled ? defaults?.workspaceChoice : undefined;
  const selected = choice.context === context ? choice.mode : undefined;
  const mode = availability && !availability.locked ? selected : undefined;
  const currentMode = mode ?? availability?.defaultMode;
  const disabledReason = availability?.locked
    ? 'Workspace is managed by your organization.'
    : currentMode === 'shared'
      ? worktreeUnavailableReason(availability?.worktreeBase)
      : undefined;
  return {
    mode,
    reset: () => setChoice({ context, mode: undefined }),
    control: currentMode
      ? {
          mode: currentMode,
          disabledReason,
          toggle: () =>
            setChoice({
              context,
              mode: currentMode === 'shared' ? 'worktree' : 'shared',
            }),
        }
      : undefined,
  };
}

function worktreeUnavailableReason(
  base?: NonNullable<
    ProjectChatDefaultsView['workspaceChoice']
  >['worktreeBase'],
): string | undefined {
  switch (base) {
    case 'no-commits':
      return 'Make a first commit to start in a new worktree.';
    case 'not-git':
      return 'A new worktree requires a Git repository.';
    case 'unchecked':
      return 'Station could not check this repository.';
    default:
      return undefined;
  }
}

export function worktreeBaseNoteForStation(
  defaults: ProjectChatDefaultsView | undefined,
  stationId: string,
  mode?: WorkspaceIsolationMode,
): string | undefined {
  if (stationId !== 'current' || mode === 'shared') return undefined;
  if (defaults?.worktreeBase === 'no-commits')
    return 'This Project’s current branch has no commit yet. Make a first commit to start in a separate folder.';
  const choice = defaults?.workspaceChoice;
  return choice && (mode ?? choice.defaultMode) === 'worktree'
    ? worktreeUnavailableReason(choice.worktreeBase)
    : undefined;
}

export function useWorktreeBaseRefresh(
  blocked: boolean,
  refetch: ((options: RefetchOptions) => Promise<unknown>) | undefined,
): void {
  useEffect(() => {
    if (!blocked || !refetch) return;
    const recheck = () => {
      if (document.visibilityState === 'visible')
        void refetch({ cancelRefetch: false });
    };
    const interval = window.setInterval(recheck, 2_000);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [blocked, refetch]);
}
