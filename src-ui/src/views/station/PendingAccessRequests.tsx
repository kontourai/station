import {
  DevicePairingRequestActionError,
  StationStepUpRequiredError,
  useConfirmDevicePairingRequestMutation,
  useDenyDevicePairingRequestMutation,
} from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { describeStationFailure } from '../../utils/stationFailure';
import { usePendingDeviceRequests } from './useStationData';

/** Why a decision did not go through, in the words the approver can act on. */
function decisionError(error: unknown, action: 'approve' | 'deny'): string {
  if (error instanceof StationStepUpRequiredError)
    return 'Confirm it’s you with your passkey to finish. Nothing is applied until you do.';
  if (error instanceof DevicePairingRequestActionError) {
    if (error.status === 401)
      return 'This device’s access to this Station needs review. Reconnect it, then try again.';
    if (error.status === 403 && action === 'approve')
      return 'This device can’t approve access requests. Approve it from the Station’s own computer, or ask the operator.';
    if (error.status === 404 || error.status === 410)
      return 'That request has already expired or been removed.';
  }
  return describeStationFailure(error).body;
}

/**
 * Devices asking for access, at the top of the page. It is the existing
 * pairing approval: Approve and Deny go to the same routes, and the Station's
 * own checks decide who may. A request that needs a person's account linked
 * opens the full review in the connect dialog.
 */
export function PendingAccessRequests() {
  const requests = usePendingDeviceRequests();
  const confirm = useConfirmDevicePairingRequestMutation();
  const deny = useDenyDevicePairingRequestMutation();
  if (requests.length === 0) return null;
  const busy = confirm.isPending || deny.isPending;
  return (
    <ul className="station-requests" aria-label="Devices asking for access">
      {requests.map((request) => (
        <li key={request.source.requestId} className="station-request">
          <div className="station-request__text">
            <strong className="station-request__title">
              {request.deviceName} asks for access
            </strong>
            <span className="station-request__detail">
              Approve it only if you started this on that device.
            </span>
            {confirm.isError && confirm.variables ? (
              <span role="alert" className="station-request__error">
                {decisionError(confirm.error, 'approve')}
              </span>
            ) : null}
            {deny.isError ? (
              <span role="alert" className="station-request__error">
                {decisionError(deny.error, 'deny')}
              </span>
            ) : null}
          </div>
          <div className="station-request__actions">
            <Button
              size="sm"
              disabled={busy}
              onClick={() => deny.mutate(request.source.requestId)}
            >
              Deny
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => {
                if (request.requiresAccountBinding)
                  openConnectionsModal({ mode: 'pair-host' });
                else confirm.mutate(request.source.requestId);
              }}
            >
              {request.requiresAccountBinding ? 'Review' : 'Approve'}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}
