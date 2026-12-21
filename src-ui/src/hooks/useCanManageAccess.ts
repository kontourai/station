import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import { useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

export function useHostAuthorityObservation(enabled = true) {
  const scope = useHostRequestAuthorityScope();
  const authority = useQuery({
    queryKey: ['engine-account-authority', scope?.apiBase, scope?.authorityKey],
    queryFn: ({ signal }) => {
      if (!scope) throw new Error('Connect to this Station.');
      return getAuthorityObservation(scope.apiBase, {
        requestScope: scope,
        signal,
      });
    },
    enabled: enabled && !!scope && scope.isCurrent(),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  return { scope, authority };
}

/**
 * Whether this Station's grant holds `access:manage`, read from the host
 * authority: `pending` until the authority answers, so a caller can wait
 * rather than tell an admin the answer is admin-only.
 */
export function useAccessManagement(
  enabled = true,
): 'pending' | 'allowed' | 'denied' {
  const { scope, authority } = useHostAuthorityObservation(enabled);
  const grant = authority.data?.grant;
  if (!enabled || scope?.isCurrent() !== true || authority.isError)
    return 'denied';
  if (!authority.isSuccess) return 'pending';
  return grant?.kind === 'operator' ||
    grant?.grantedScopes.includes('access:manage') === true
    ? 'allowed'
    : 'denied';
}

export function useCanManageAccess(enabled = true) {
  return useAccessManagement(enabled) === 'allowed';
}
