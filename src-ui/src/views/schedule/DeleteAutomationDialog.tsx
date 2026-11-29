import { useRef } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { useIsMobile } from '../../hooks/useIsMobile';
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
  // On a phone the link keeps its look and gains a 44px touch area.
  const touch = useIsMobile();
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
        <>
          <p className="delete-automation__hint">
            To stop it for a while, pause it instead.
          </p>
          <Button
            variant="link"
            className={
              touch
                ? 'delete-automation__pause delete-automation__pause--touch'
                : 'delete-automation__pause'
            }
            disabled={pending}
            onClick={onPause}
          >
            Pause instead
          </Button>
        </>
      )}
      {error && (
        <p className="editor-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
