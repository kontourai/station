import type { ReactNode } from 'react';

export { settingsStationAccess } from '../../hooks/useStationPolicyReadOnly';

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
