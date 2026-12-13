import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import {
  LOCAL_OPERATOR_PROVIDER,
  LOCAL_OPERATOR_SUBJECT,
} from '@kontourai/station-contracts/principal';
import type { ReactNode } from 'react';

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

export function StationSettingFields({
  readOnly,
  label,
  children,
}: {
  readOnly: boolean;
  label: string;
  children: ReactNode;
}) {
  return readOnly ? (
    <fieldset
      disabled
      aria-label={label}
      className="settings-overview__station-fields"
    >
      {children}
    </fieldset>
  ) : (
    children
  );
}
