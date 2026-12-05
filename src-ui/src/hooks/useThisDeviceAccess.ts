import { describeDeviceScope } from '@kontourai/station-connect';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import { getJson } from '@kontourai/station-sdk/client';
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
 * uses ("Standard", "Read-only"), and whether the Station lets this browser
 * invite another device.
 *
 * `level` is `undefined` for the operator credential (which is no device),
 * for a device that may invite, until the Station has answered, and while
 * `enabled` is false.
 *
 * `canInvite` follows the Station's own rule, not the credential's label. The
 * operator credential may invite. A device credential may only when the
 * Station's pairing authority accepts it: the browser session the launcher
 * signed in on the Station's own computer is a device grant holding
 * `access:manage`, and an owner's own paired device holds the same standing,
 * while a remote phone with the same scope is refused. So the device case asks
 * the pairing route the invitation itself uses (the address suggestions read,
 * which changes nothing) and offers the invitation only on its yes. An
 * unanswered, refused or failed read is not an invitation.
 */
export function useThisDeviceAccess(enabled: boolean): {
  level: string | undefined;
  canInvite: boolean;
} {
  const scope = useHostRequestAuthorityScope();
  const grant = useThisDeviceGrant(enabled);
  const isDevice = grant?.kind === 'device';
  const pairingAuthority = useQuery({
    queryKey: [
      'station-this-device-pairing-authority',
      scope?.apiBase,
      scope?.authorityKey,
    ],
    enabled: enabled && isDevice && Boolean(scope?.isCurrent()),
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!scope?.isCurrent())
        throw new Error('Reconnect to this Station first.');
      const response = await getJson(
        `${scope.apiBase}/api/pairing/endpoint-suggestions`,
        { requestScope: scope, signal },
      );
      return response.ok;
    },
  });
  const canInvite =
    grant?.kind === 'operator' || (isDevice && pairingAuthority.data === true);
  return {
    // A device that may invite is the Station's own browser, not a phone with
    // a level to state; one whose standing is still being asked says nothing
    // yet rather than a line it then takes back.
    level:
      isDevice && !pairingAuthority.isPending && !canInvite
        ? describeDeviceScope(grant.grantedScopes.join(' '))
        : undefined,
    canInvite,
  };
}
