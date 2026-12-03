import { describeDeviceScope } from '@kontourai/station-connect';
import {
  DevicePairingRequestActionError,
  StationStepUpRequiredError,
  useConfirmDevicePairingRequestMutation,
  useDenyDevicePairingRequestMutation,
} from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { consentReviewUrl } from '../../utils/consentReviewUrl';
import { describeStationFailure } from '../../utils/stationFailure';
import { ConfirmWithPasskey } from './ConfirmWithPasskey';
import { usePendingDeviceRequests } from './useStationData';

/** Why a decision did not go through, in the words the approver can act on. */
function decisionError(error: unknown, action: 'approve' | 'deny'): string {
  if (error instanceof DevicePairingRequestActionError) {
    if (error.status === 401)
      return 'This device’s access to this Station needs review. Reconnect it, then try again.';
    if (error.status === 403)
      return action === 'approve'
        ? 'This device can’t approve access requests. Approve it from the Station’s own computer, or ask the operator.'
        : 'This device can’t deny access requests. Deny it from the Station’s own computer, or ask the operator.';
    if (error.status === 404 || error.status === 410)
      return 'That request has already expired or been removed.';
  }
  return describeStationFailure(error).body;
}

/**
 * Devices asking for access, at the top of the page. It is the existing
 * pairing approval: Approve and Deny go to the same routes, and the Station's
 * own checks decide who may. Only a viewer the Station says can decide is
 * shown a request (the Station withholds the rest, and so does this list), and
 * what a device asks for is shown before Approve. A Station that wants a
 * passkey first answers with its confirmation page, which "Confirm with
 * passkey" opens; a request that needs a person's account linked opens the full
 * review in the connect dialog.
 */
export function PendingAccessRequests() {
  const { apiBase } = useApiBase();
  const stationName = useThisStationName() ?? 'This Station';
  const requests = usePendingDeviceRequests().filter(
    (request) => request.viewerCanDecide,
  );
  const confirm = useConfirmDevicePairingRequestMutation();
  const deny = useDenyDevicePairingRequestMutation();
  if (requests.length === 0) return null;
  const busy = confirm.isPending || deny.isPending;
  // The one request a passkey confirmation is open for, and only while that
  // request is still waiting: once it is decided it leaves the list.
  const stepUp =
    confirm.error instanceof StationStepUpRequiredError
      ? confirm.error
      : undefined;
  const stepUpRequestId =
    typeof confirm.variables === 'string' ? confirm.variables : undefined;
  const reviewUrl = stepUp
    ? consentReviewUrl(apiBase, stepUp.transaction.reviewUrl)
    : undefined;
  const reviewing =
    reviewUrl &&
    requests.some((item) => item.source.requestId === stepUpRequestId)
      ? reviewUrl
      : undefined;
  return (
    <>
      <ul className="station-requests" aria-label="Devices asking for access">
        {requests.map((request) => {
          const requestId = request.source.requestId;
          const confirmError =
            confirm.isError &&
            confirm.variables === requestId &&
            !(confirm.error instanceof StationStepUpRequiredError)
              ? decisionError(confirm.error, 'approve')
              : null;
          const denyError =
            deny.isError && deny.variables === requestId
              ? decisionError(deny.error, 'deny')
              : null;
          const stepUpError =
            stepUp && stepUpRequestId === requestId && !reviewUrl
              ? 'The Station sent an invalid confirmation address. Nothing was applied.'
              : null;
          return (
            <li key={requestId} className="station-request">
              <div className="station-request__text">
                <strong className="station-request__title">
                  {request.deviceName} asks for access
                </strong>
                {request.requestedScope ? (
                  <span className="station-request__detail">
                    Asks for {describeDeviceScope(request.requestedScope)}.
                    Approve it only if you started this on that device.
                  </span>
                ) : (
                  <span className="station-request__detail">
                    Approve it only if you started this on that device.
                  </span>
                )}
                {confirmError || denyError || stepUpError ? (
                  <span role="alert" className="station-request__error">
                    {confirmError ?? denyError ?? stepUpError}
                  </span>
                ) : null}
              </div>
              <div className="station-request__actions">
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    confirm.reset();
                    deny.mutate(requestId);
                  }}
                >
                  Deny
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => {
                    deny.reset();
                    if (request.requiresAccountBinding)
                      openConnectionsModal({ mode: 'pair-host' });
                    else confirm.mutate(requestId);
                  }}
                >
                  {request.requiresAccountBinding ? 'Review' : 'Approve'}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {reviewing ? (
        <ConfirmWithPasskey
          stationName={stationName}
          reviewUrl={reviewing}
          onCancel={() => confirm.reset()}
        />
      ) : null}
    </>
  );
}
