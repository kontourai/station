import { describeDeviceScope } from '@kontourai/station-connect';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import { useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

/**
 * What the Station says about the credential this browser's requests carry:
 * the operator credential, or a paired device with its public id and granted
 * scope tokens. `undefined` until the Station has answered, so nothing marks
 * a row or states a level on a guess.
 */
export function useThisDeviceGrant(enabled = true) {
  const scope = useHostRequestAuthorityScope();
  const observation = useQuery({
    queryKey: ['station-this-device', scope?.apiBase, scope?.authorityKey],
    enabled: enabled && Boolean(scope?.isCurrent()),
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
  return observation.data?.grant;
}

/**
 * What this device's own credential grants, in the words the Devices page
 * uses ("Standard", "Read-only"), and whether the Station confirmed this
 * browser may invite another device.
 *
 * `level` is `undefined` for the operator credential (which is no device),
 * until the Station has answered, and while `enabled` is false. `canInvite` is
 * true only once the Station has answered that this is the operator
 * credential: an unanswered question is not an invitation.
 */
export function useThisDeviceAccess(enabled: boolean): {
  level: string | undefined;
  canInvite: boolean;
} {
  const grant = useThisDeviceGrant(enabled);
  return {
    level:
      grant?.kind === 'device'
        ? describeDeviceScope(grant.grantedScopes.join(' '))
        : undefined,
    canInvite: grant?.kind === 'operator',
  };
}
