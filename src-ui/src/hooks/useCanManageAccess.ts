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

export function useCanManageAccess(enabled = true) {
  const { scope, authority } = useHostAuthorityObservation(enabled);
  const grant = authority.data?.grant;
  return (
    enabled &&
    scope?.isCurrent() === true &&
    authority.isSuccess &&
    (grant?.kind === 'operator' ||
      grant?.grantedScopes.includes('access:manage') === true)
  );
}
