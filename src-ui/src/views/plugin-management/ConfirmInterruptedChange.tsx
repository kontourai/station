import { useConfirmInterruptedPluginChangeMutation } from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { hostLabel } from '../../components/host-action/host-action-copy';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { userFacingErrorMessage } from '../../utils/errorText';

/**
 * Station's own 409 says which process is still running, or that the row is out
 * of date. The shared wording would replace it with "Try again in a moment."
 */
function confirmationRefusal(error: Error): string {
  return error instanceof StationHttpError && error.status === 409
    ? error.message
    : userFacingErrorMessage(error);
}

export const UNCONFIRMED_CHANGE =
  'Station can’t tell whether another Station is still working on this plugin.';

/**
 * Only a person can say that no other Station is changing this plugin, and
 * until they do every way out is refused. So this is asked first, and alone.
 */
export function ConfirmInterruptedChange({
  name,
  change,
  dataFolder,
}: {
  name: string;
  change: string;
  dataFolder?: string;
}) {
  const confirmation = useConfirmInterruptedPluginChangeMutation();
  const computer = hostLabel(useDevicePresentation());
  const [asking, setAsking] = useState(false);
  const [explained, setExplained] = useState(false);
  const explanation = useId();
  return (
    <>
      <Button variant="primary" onClick={() => setAsking(true)}>
        Confirm no other Station…
      </Button>
      <ConfirmModal
        isOpen={asking}
        title="Is Station open on another computer with this same data folder?"
        message="Close Station on the other computer first. If two of them change one plugin, it can be damaged."
        details={
          <div className="content-stack">
            <p>
              This Station runs on {computer}
              {dataFolder && (
                <>
                  {' '}
                  and keeps its data in <code>{dataFolder}</code>
                </>
              )}
              .
            </p>
            <DisclosureToggle
              expanded={explained}
              onToggle={() => setExplained((open) => !open)}
              controls={explanation}
            >
              I’m not sure
            </DisclosureToggle>
            {explained && (
              <p id={explanation}>
                Only if someone set it up, with this folder on a shared drive or
                in a container. If nobody did, choose “No, only here”.
              </p>
            )}
          </div>
        }
        confirmLabel="No, only here"
        pending={confirmation.isPending}
        error={
          confirmation.error ? confirmationRefusal(confirmation.error) : null
        }
        onCancel={() => {
          setAsking(false);
          setExplained(false);
          confirmation.reset();
        }}
        onConfirm={() =>
          confirmation.mutate(
            { name, change },
            { onSuccess: () => setAsking(false) },
          )
        }
      />
    </>
  );
}
