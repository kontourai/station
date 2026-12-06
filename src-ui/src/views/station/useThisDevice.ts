import { useThisDeviceGrant } from '../../hooks/useThisDeviceAccess';

/**
 * The id this browser's own device record has on the Station, from the
 * Station's own answer about the credential this request carries. It is
 * `undefined` for the operator credential (which is no device) and until the
 * Station has answered, so the page never marks a row as "this device" on a
 * guess.
 */
export function useThisDeviceId(): string | undefined {
  const grant = useThisDeviceGrant();
  return grant?.kind === 'device' ? grant.deviceId : undefined;
}
