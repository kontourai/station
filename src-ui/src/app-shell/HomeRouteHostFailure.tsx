import {
  type ConnectionFailureReason,
  connectionFailureCopy,
  usePendingPairingApproval,
} from '@kontourai/station-connect';
import { pairingStateCopy } from '@kontourai/station-contracts/pairing-copy';
import { Empty } from '../components/state';

export default function HomeRouteHostFailure({
  reason,
  host,
  address,
}: {
  reason: ConnectionFailureReason | null;
  host: string;
  address: string;
}) {
  // The header chip reads this same pending-request fact; without it the
  // card said "isn't accepting this device" (every probe 401s until approval)
  // while the header said "Awaiting approval".
  const pendingApproval = usePendingPairingApproval(address);
  if (pendingApproval) {
    return (
      <Empty
        variant="prominent"
        label={
          pairingStateCopy(
            pendingApproval.requestKind === 'code'
              ? 'waiting-for-code-approval'
              : 'waiting-for-approval',
            host,
            { matchNumber: pendingApproval.matchNumber },
          ).message
        }
        description="This device connects as soon as it is approved."
      />
    );
  }
  // archive#3711: this used to say "Workspace unavailable while offline" for
  // EVERY non-connected state — an authentication rejection or a version
  // mismatch became a false device-network claim. The connection layer
  // already derives a typed reason with actionable per-reason copy (archive#3297);
  // render that. `awaiting-approval` is not a failure to explain
  // (environmentProfiles' own contract) and null means no probe has produced
  // a verdict yet — both fall back to copy that claims nothing beyond
  // "unavailable to this app right now".
  const copy =
    reason && reason !== 'awaiting-approval'
      ? connectionFailureCopy(reason, host, address)
      : null;
  return (
    <Empty
      variant="prominent"
      label={copy ? copy.summary : 'This Station is unavailable right now'}
      description={
        copy ? copy.action : 'Station will keep retrying automatically.'
      }
    />
  );
}
