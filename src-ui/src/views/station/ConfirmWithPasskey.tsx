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
  onClose,
}: {
  stationName: string;
  /** Already checked against the Station's own consent origin. */
  reviewUrl: string;
  asksForNumber?: string;
  onClose: () => void;
}) {
  return (
    <Dialog
      title="Confirm it’s you"
      closeLabel="Close confirmation"
      overlayClassName="responsive-sheet"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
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
        {asksForNumber
          ? `${stationName} opens a page. Type the number shown on ${asksForNumber}, then confirm with your passkey.`
          : `${stationName} opens a page where you confirm with your passkey.`}
      </p>
      <p>To cancel, choose Cancel on that page.</p>
      <p role="status" className="station-passkey__status">
        Waiting for your confirmation…
      </p>
    </Dialog>
  );
}
