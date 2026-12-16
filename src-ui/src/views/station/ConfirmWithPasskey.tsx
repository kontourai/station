import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';

/**
 * "Confirm it's you": the step a Station asks for before it applies a change
 * that needs the operator's passkey. The Station opens its own confirmation
 * page; this sheet says so, offers the one button that opens it, and waits.
 * Nothing is applied until the person confirms there. On a phone the dialog
 * is the shared bottom sheet.
 */
export function ConfirmWithPasskey({
  stationName,
  reviewUrl,
  asksForNumber,
  onCancel,
}: {
  stationName: string;
  /** Already checked against the Station's own consent origin. */
  reviewUrl: string;
  asksForNumber?: string;
  onCancel: () => void;
}) {
  return (
    <Dialog
      title="Confirm it’s you"
      closeLabel="Cancel confirmation"
      overlayClassName="responsive-sheet"
      onClose={onCancel}
      footer={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => window.open(reviewUrl, '_blank', 'noopener')}
          >
            Confirm with passkey
          </Button>
        </>
      }
    >
      <p>
        {stationName} opens a page where you{' '}
        {asksForNumber ? <>type the number {asksForNumber} shows and </> : null}
        confirm with your passkey. Nothing is applied until you do.
      </p>
      <p role="status" className="station-passkey__status">
        Waiting for your confirmation…
      </p>
    </Dialog>
  );
}
