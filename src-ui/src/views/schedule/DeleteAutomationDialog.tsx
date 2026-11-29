import { useRef } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import './automation-page.css';

/**
 * Deleting says what it does and offers the reversible step beside it.
 * Deleting an automation removes only the automation: its chat and the runs
 * it recorded are not touched.
 */
export function DeleteAutomationDialog({
  label,
  canPause,
  pending,
  error,
  onPause,
  onDelete,
  onCancel,
}: {
  label: string;
  /** Pausing only means something for an automation that is on. */
  canPause: boolean;
  pending: boolean;
  error: string | null;
  onPause: () => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      title={`Delete “${label}”?`}
      closeLabel={`Close delete ${label}`}
      onClose={onCancel}
      role="alertdialog"
      size="sm"
      panelClassName="station-dialog--danger delete-automation"
      initialFocusRef={cancelRef}
      initialFocusPolicy="always"
      historyMode="none"
      footer={
        <>
          {canPause && (
            <Button
              variant="ghost"
              className="delete-automation__pause"
              disabled={pending}
              onClick={onPause}
            >
              Pause instead
            </Button>
          )}
          <Button ref={cancelRef} variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="danger"
            aria-busy={pending || undefined}
            disabled={pending}
            onClick={onDelete}
          >
            {pending ? 'Deleting…' : 'Delete'}
          </Button>
        </>
      }
    >
      <p className="station-dialog__message">
        It won’t run again. Its chat and past results stay where they are.
      </p>
      {canPause && (
        <p className="delete-automation__hint">
          To stop it for a while, pause it instead.
        </p>
      )}
      {error && (
        <p className="editor-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
