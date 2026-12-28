import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_TERMINAL_OPERATE,
} from '@kontourai/station-contracts/environment-security';
import {
  LOCAL_OPERATOR_PROVIDER,
  LOCAL_OPERATOR_SUBJECT,
} from '@kontourai/station-contracts/principal';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';

// Kept apart from useStationPolicyReadOnly, which screens at the start read:
// only the answer controls, which load later, need this check and sentence.
const OPERATOR_ID = `human:${LOCAL_OPERATOR_PROVIDER}:${LOCAL_OPERATOR_SUBJECT}`;

/**
 * Owner decision RD-1: a paired device's preset narrows its principal and
 * never widens it. True when this viewer is the operator through a paired
 * device without owner standing (orchestration plus the host shell), which
 * Station refuses what only the operator does in person: answering a
 * pending request, among others. The server decides
 * (`security/narrowed-operator-device.ts`); this mirrors it from the scopes
 * the observation reports, so the app shows where to act instead of a
 * button that would be refused.
 */
export function operatorNarrowedByDevice(
  observation: AuthorityObservation | null,
): boolean {
  if (!observation || observation.grant.kind !== 'device') return false;
  if (observation.principal.id !== OPERATOR_ID) return false;
  const scopes = observation.grant.grantedScopes;
  return !(
    scopes.includes(PAIRING_SCOPE_ORCHESTRATION_OPERATE) &&
    scopes.includes(PAIRING_SCOPE_TERMINAL_OPERATE)
  );
}

export function useOperatorNarrowedByDevice(): boolean {
  const { observation } = useAuthorityPersistence();
  return operatorNarrowedByDevice(observation);
}

/** Where a narrowed device's viewer answers what it cannot. */
export const ANSWER_ON_OWNER_DEVICE =
  'Answer this on the computer running Station, or on a device paired with standard access.';
