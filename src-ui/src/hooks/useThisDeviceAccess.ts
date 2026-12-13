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
 * for a device that may invite, while the Station has not answered, while its
 * answer is unavailable, and while `enabled` is false. It is stated only for a
 * device the Station definitively refused.
 *
 * `canInvite` follows the Station's own rule, not the credential's label. The
 * operator credential may invite. A device credential may only when the
 * Station's pairing authority accepts it: the browser session the launcher
 * signed in on the Station's own computer is a device grant holding
 * `access:manage`, and an owner's own paired device holds the same standing,
 * while a remote phone with the same scope is refused. So the device case asks
 * the pairing route the invitation itself uses (the address suggestions read,
 * which changes nothing) and offers the invitation only on its yes.
 *
 * That yes must be newer than the moment the menu opened: the read is repeated
 * on every open, and an earlier answer is not shown while it runs or while the
 * browser is offline and cannot run it, so a credential the Station has since
 * refused (or cannot be asked about) never keeps an invitation. Three outcomes stay apart: accepted (the invitation),
 * denied (403 `insufficient_scope`: no invitation, and the device's level is
 * stated) and unavailable (pending, a server error or no answer: no invitation
 * and nothing said about the level, since that is no knowledge of it).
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
    // Asked afresh on every open: a cached answer is evidence of an earlier
    // moment, and the default of not refetching on mount would keep it.
    staleTime: 0,
    refetchOnMount: 'always',
    retry: false,
    queryFn: async ({ signal }): Promise<'accepted' | 'denied'> => {
      if (!scope?.isCurrent())
        throw new Error('Reconnect to this Station first.');
      const response = await getJson(
        `${scope.apiBase}/api/pairing/endpoint-suggestions`,
        { requestScope: scope, signal },
      );
      if (response.ok) return 'accepted';
      // 403 (`insufficient_scope`) is the Station's no. Any other status says
      // the Station could not be asked, which is not a no.
      if (response.status === 403) return 'denied';
      throw new Error(`The Station could not be asked (${response.status}).`);
    },
  });
  // Only an answer that arrived after this menu opened counts. A refetch under
  // way, a failed one, or one paused because the browser is offline leaves the
  // earlier data in place (a paused fetch is neither fetching nor an error), so
  // the data counts only once this observer has seen a new result.
  const answer =
    pairingAuthority.isFetching ||
    pairingAuthority.isError ||
    !pairingAuthority.isFetchedAfterMount
      ? undefined
      : pairingAuthority.data;
  const canInvite =
    grant?.kind === 'operator' || (isDevice && answer === 'accepted');
  return {
    level:
      isDevice && answer === 'denied'
        ? describeDeviceScope(grant.grantedScopes.join(' '))
        : undefined,
    canInvite,
  };
}
