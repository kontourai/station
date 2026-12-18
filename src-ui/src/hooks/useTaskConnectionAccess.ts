import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import { PAIRING_SCOPE_ACCESS_MANAGE } from '@kontourai/station-contracts/environment-security';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import {
  canReviewPeerEnrollment,
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
} from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

// Inventory access never implies authority to enroll a destination.
export function taskConnectionAccess(
  observation?: AuthorityObservation | null,
) {
  const grant = observation?.grant;
  const operator = grant?.kind === 'operator';
  const canRead =
    operator ||
    (grant?.kind === 'device' &&
      grant.grantedScopes.includes(PAIRING_SCOPE_ACCESS_MANAGE));
  return { operator, canRead };
}

// Connection recovery lives outside the workspace's authority provider so it
// can survive a switch. Ask the captured sender, never the next workspace.
export function useTaskConnectionAccess(
  scope: ReturnType<typeof useHostRequestAuthorityScope>,
  enabled: boolean,
  known?: AuthorityObservation | null,
) {
  const { operator, canRead } = taskConnectionAccess(known);
  const query = useQuery({
    queryKey: [
      'task-connection-access',
      scope?.apiBase,
      scope?.authorityKey,
      known === undefined ? 'discover' : known?.grant.kind,
    ],
    enabled:
      enabled &&
      Boolean(scope?.isCurrent()) &&
      (known === undefined || (canRead && !operator)),
    queryFn: async ({ signal }) => {
      if (!scope?.isCurrent()) return false;
      const options = {
        requestScope: scope,
        signal,
        timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
      };
      const observation =
        known ?? (await getAuthorityObservation(scope.apiBase, options));
      const access = taskConnectionAccess(observation);
      if (!scope.isCurrent() || !access.canRead) return false;
      const allowed =
        access.operator ||
        (await canReviewPeerEnrollment(scope.apiBase, options));
      return scope.isCurrent() && allowed;
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: true,
  });
  return {
    ...query,
    canEnroll:
      enabled &&
      Boolean(scope?.isCurrent()) &&
      (operator ||
        ((known === undefined || canRead) &&
          query.isSuccess &&
          query.data === true)),
  };
}
