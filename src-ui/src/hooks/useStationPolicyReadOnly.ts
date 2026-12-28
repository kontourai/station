import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import {
  LOCAL_OPERATOR_PROVIDER,
  LOCAL_OPERATOR_SUBJECT,
} from '@kontourai/station-contracts/principal';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';

/** Whether this viewer is the Station's operator ('Owner') or someone else. */
export function settingsStationAccess(
  observation: AuthorityObservation | null,
) {
  if (!observation) return undefined;
  return observation.grant.kind === 'operator' ||
    observation.principal.id ===
      `human:${LOCAL_OPERATOR_PROVIDER}:${LOCAL_OPERATOR_SUBJECT}`
    ? 'Owner'
    : 'Member';
}

/**
 * Authority model v2 (RD-7): true only when this viewer is KNOWN to be
 * someone other than the Station's owner, a Project member. A read of
 * something that is the owner's skips on it, so a member's screens never
 * meet the refusal; while the viewer is unknown it reads false, so the
 * owner of a one-person Station never waits for it.
 */
export function useIsStationMember(): boolean {
  const { observation } = useAuthorityPersistence();
  return settingsStationAccess(observation) === 'Member';
}

/** Until confirmed, a paired device acts as itself. */
export function deviceWaitsForOwner(observation: AuthorityObservation | null) {
  return (
    observation?.grant.kind === 'device' &&
    observation.principal.id === `human:device:${observation.grant.deviceId}`
  );
}

export function useDeviceWaitsForOwner() {
  return deviceWaitsForOwner(useAuthorityPersistence().observation);
}
