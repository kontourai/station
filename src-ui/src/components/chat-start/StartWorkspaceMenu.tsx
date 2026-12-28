import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { ArrowDownGlyph } from '../icons/Glyph';

const WORKSPACE_LABELS: Record<WorkspaceIsolationMode, string> = {
  shared: 'The folder',
  worktree: 'Separate copy',
};

export interface StartWorkspaceChoice {
  mode: WorkspaceIsolationMode;
  lockedReason?: string;
  unavailableReason?: string;
  /** The reason in a few words, for the menu beside the choice. */
  unavailableHint?: string;
  onChange: (mode: WorkspaceIsolationMode) => void;
}

/** Reuse the start bar's menu so the very first press can choose a workspace. */
export function StartWorkspaceMenu({
  workspace,
  pendingReasonId,
  workspaceReasonId,
}: {
  workspace: StartWorkspaceChoice;
  pendingReasonId?: string;
  workspaceReasonId?: string;
}) {
  const label = WORKSPACE_LABELS[workspace.mode];
  const disabled = Boolean(pendingReasonId || workspace.lockedReason);
  return (
    <ActionOverflowMenu
      label={`Workspace, ${label}`}
      menuLabel="Workspace"
      triggerClassName="choice-trigger start-composer__workspace"
      triggerGlyph={
        <>
          <span>{label}</span>
          {!disabled && <ArrowDownGlyph className="choice-caret" />}
        </>
      }
      triggerProps={{
        'aria-describedby': pendingReasonId ?? workspaceReasonId,
        onKeyDown: (event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.currentTarget.click();
          }
        },
      }}
      disabled={disabled}
      showIndicators
      actions={(['shared', 'worktree'] as const).map((mode) => ({
        key: mode,
        label: WORKSPACE_LABELS[mode],
        checked: workspace.mode === mode,
        exclusive: true,
        disabled: mode === 'worktree' && Boolean(workspace.unavailableReason),
        disabledReason:
          workspace.unavailableHint ?? workspace.unavailableReason,
        onSelect: () => workspace.onChange(mode),
      }))}
    />
  );
}
