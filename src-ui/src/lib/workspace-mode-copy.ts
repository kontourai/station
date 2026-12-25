import {
  resolveWorkspaceIsolationMode,
  type WorkspaceIsolationMode,
} from '@kontourai/station-contracts/workspace-isolation';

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
