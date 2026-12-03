import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import { useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

/**
 * The id this browser's own device record has on the Station, from the
 * Station's own answer about the credential this request carries. It is
 * `undefined` for the operator credential (which is no device) and until the
 * Station has answered, so the page never marks a row as "this device" on a
 * guess.
 */
export function useThisDeviceId(): string | undefined {
  const scope = useHostRequestAuthorityScope();
  const observation = useQuery({
    queryKey: ['station-this-device', scope?.apiBase, scope?.authorityKey],
    enabled: Boolean(scope?.isCurrent()),
    staleTime: 60_000,
    retry: false,
    queryFn: ({ signal }) => {
      if (!scope?.isCurrent())
        throw new Error('Reconnect to this Station first.');
      return getAuthorityObservation(scope.apiBase, {
        requestScope: scope,
        signal,
      });
    },
  });
  const grant = observation.data?.grant;
  return grant?.kind === 'device' ? grant.deviceId : undefined;
}
