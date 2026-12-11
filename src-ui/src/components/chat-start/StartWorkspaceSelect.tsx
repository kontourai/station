import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import { Select } from '@kontourai/ui/react';
import './StartWorkspaceSelect.css';

export interface StartWorkspaceChoice {
  mode: WorkspaceIsolationMode;
  lockedReason?: string;
  unavailableReason?: string;
  onChange: (mode: WorkspaceIsolationMode) => void;
}

export default function StartWorkspaceSelect({
  mode,
  lockedReason,
  unavailableReason,
  onChange,
  disabled,
  reasonId,
}: StartWorkspaceChoice & { disabled?: boolean; reasonId?: string }) {
  return (
    <Select
      className="start-composer__workspace"
      aria-label="Workspace"
      aria-describedby={reasonId}
      disabled={disabled || Boolean(lockedReason)}
      value={mode}
      onChange={({ target }) =>
        onChange(target.value === 'worktree' ? 'worktree' : 'shared')
      }
    >
      <option value="shared">Current checkout</option>
      <option value="worktree" disabled={Boolean(unavailableReason)}>
        New worktree
      </option>
    </Select>
  );
}
