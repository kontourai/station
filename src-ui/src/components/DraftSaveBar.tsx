import type { WriteState } from '../hooks/useConfirmedWrite';
import { ActionRow } from './ActionRow';
import { Button } from './Button';
import { StatusChip } from './StatusChip';
import { WriteOutcome } from './WriteOutcome';
import './DraftSaveBar.css';

export function DraftSaveBar({
  dirty,
  state,
  onSave,
  onDiscard,
  onCheck,
  onRetry,
  onFix,
  saveBlockedReason,
  placement,
}: {
  dirty: boolean;
  state: WriteState;
  onSave(): void;
  onDiscard(): void;
  onCheck?(): void;
  onRetry?(): void;
  onFix?(): void;
  saveBlockedReason?: string;
  placement: 'header' | 'footer';
}) {
  if (!dirty && state.kind === 'idle') return null;
  const pending = state.kind === 'saving' || state.kind === 'checking';
  return (
    <div className={`draft-save-bar draft-save-bar--${placement}`}>
      {dirty && <StatusChip tone="caution">Unsaved changes</StatusChip>}
      <WriteOutcome state={state} onCheck={onCheck} onRetry={onRetry} />
      {dirty && (
        <ActionRow
          overflowLabel="More draft actions"
          secondary={
            <Button variant="ghost" disabled={pending} onClick={onDiscard}>
              Discard
            </Button>
          }
          primary={
            <Button
              variant="primary"
              disabled={
                pending || !!saveBlockedReason || state.kind === 'unconfirmed'
              }
              onClick={onSave}
            >
              Save
            </Button>
          }
        />
      )}
      {state.kind === 'refused' && (
        <span aria-hidden="true" className="editor-hint">
          {state.said}
        </span>
      )}
      {dirty && saveBlockedReason && (
        <span className="editor-hint">
          {saveBlockedReason}{' '}
          {onFix && (
            <Button variant="ghost" onClick={onFix}>
              Review your changes
            </Button>
          )}
        </span>
      )}
    </div>
  );
}
