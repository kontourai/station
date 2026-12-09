import { authenticatedFetch } from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

const SHELL_RECOVERY_QUERY = 'shell-recovery';
const endpoint = '/api/plugins/safe-mode';

export function useShellRecovery(
  scope: ReturnType<typeof useHostRequestAuthorityScope>,
) {
  return useQuery({
    queryKey: [SHELL_RECOVERY_QUERY, scope?.apiBase, scope?.authorityKey],
    enabled: Boolean(scope),
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (!scope) throw new Error('Station access is unavailable.');
      const response = await authenticatedFetch(`${scope.apiBase}${endpoint}`, {
        signal,
        requestScope: scope,
      });
      if (response.status === 404) return { kind: 'unsupported' as const };
      if (!response.ok) throw new Error('Could not check Station recovery.');
      const data: unknown = await response.json();
      if (
        !data ||
        typeof data !== 'object' ||
        !('bootRequested' in data) ||
        typeof data.bootRequested !== 'boolean' ||
        !('canManage' in data) ||
        typeof data.canManage !== 'boolean'
      )
        throw new Error('Station returned an invalid recovery response.');
      return {
        kind: 'supported' as const,
        bootRequested: data.bootRequested,
        canManage: data.canManage,
      };
    },
  });
}

export function useChangeShellRecovery() {
  const scope = useHostRequestAuthorityScope();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: async (
      input: { action: 'leave' } | { name: string; enabled: boolean },
    ) => {
      if (!scope) throw new Error('Station access is unavailable.');
      const result = await authenticatedFetch(`${scope.apiBase}${endpoint}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        requestScope: scope,
      });
      if (!result.ok)
        throw new Error('Station could not save the recovery change.');
    },
    onSuccess: async (_, input) => {
      if ('action' in input) return;
      await queries.invalidateQueries({ queryKey: ['plugins'] });
    },
  });
}
