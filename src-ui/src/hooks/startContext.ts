import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import type { RefetchOptions } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { resolveNewChatInitialContext } from '../components/modals/new-chat-modal-utils';
import type { ProjectMetadata } from '../contexts/ProjectsContext';

/**
 * Said wherever a separate copy could be chosen in a jj repository. It lives
 * here because the start page loads this file anyway: from a file of its own it
 * would cost one more request there.
 */
export const NO_COPIES_WITH_JJ = 'Separate copies don’t work with jj yet.';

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
  const lockedReason = availability?.locked
    ? 'Workspace is managed by your organization.'
    : undefined;
  const unavailableReason = worktreeUnavailableReason(
    availability?.worktreeBase,
  );
  return {
    mode,
    reset: () => setChoice({ context, mode: undefined }),
    control: currentMode
      ? {
          mode: currentMode,
          lockedReason,
          unavailableReason,
          unavailableHint: worktreeUnavailableHint(availability?.worktreeBase),
          onChange: (mode: WorkspaceIsolationMode) =>
            setChoice({ context, mode }),
        }
      : undefined,
  };
}

/** The same in the menu, behind the choice it stands beside. */
function worktreeUnavailableHint(
  base?: NonNullable<
    ProjectChatDefaultsView['workspaceChoice']
  >['worktreeBase'],
): string | undefined {
  switch (base) {
    case 'no-commits':
      return 'needs a first commit';
    case 'not-git':
      return 'needs a Git repository';
    case 'jj':
      return 'not with jj yet';
    default:
      return undefined;
  }
}

function worktreeUnavailableReason(
  base?: NonNullable<
    ProjectChatDefaultsView['workspaceChoice']
  >['worktreeBase'],
): string | undefined {
  switch (base) {
    case 'no-commits':
      return 'Make a first commit to start in a separate copy.';
    case 'not-git':
      return 'A separate copy needs a Git repository.';
    case 'jj':
      return NO_COPIES_WITH_JJ;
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
    return 'This Project’s current branch has no commit yet. Make a first commit to start in a separate copy.';
  const choice = defaults?.workspaceChoice;
  // With no choice beside the message, the Project's setting is the way out.
  if (defaults?.worktreeBase === 'jj' && !choice)
    return `${NO_COPIES_WITH_JJ} Choose “Work in the folder” in the Project’s settings.`;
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
