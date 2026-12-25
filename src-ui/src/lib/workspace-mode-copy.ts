import {
  resolveWorkspaceIsolationMode,
  type WorkspaceIsolationMode,
} from '@kontourai/station-contracts/workspace-isolation';

/** Said wherever a separate copy could be chosen in a jj repository. */
export const NO_COPIES_WITH_JJ = 'Separate copies don’t work with jj yet.';

export const workspaceModeCopy = {
  shared: { label: 'Work in the folder', short: 'the folder' },
  worktree: {
    label: 'A separate copy per chat',
    short: 'a separate copy per chat',
  },
};

export function stationWorkspaceModeLabel(
  mode: WorkspaceIsolationMode | undefined,
  loaded: boolean,
) {
  return loaded
    ? `Station default (${workspaceModeCopy[resolveWorkspaceIsolationMode(undefined, mode)].short})`
    : 'Station default';
}
