import { authenticatedFetch } from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

const SHELL_RECOVERY_QUERY = 'shell-recovery';
const endpoint = '/api/plugins/safe-mode';

/** Asked again after 0.5, 1, 2 and 4 s, then every 8 s. */
const retryDelay = (failures: number) => Math.min(500 * 2 ** failures, 8_000);
/**
 * Failed answers in a row before anybody is told: about 7.5 s of asking. Up to
 * then the wait looks like any other step of opening Station.
 */
const TELL_AFTER_FAILURES = 5;

/**
 * Whether this Station asked to open in Safe mode. Station can't open before
 * it knows, so it asks until it gets an answer; `unanswered` says that this is
 * taking long, never that it stopped.
 */
export function useShellRecovery(
  scope: ReturnType<typeof useHostRequestAuthorityScope>,
) {
  const queries = useQueryClient();
  const queryKey = [SHELL_RECOVERY_QUERY, scope?.apiBase, scope?.authorityKey];
  const query = useQuery({
    queryKey,
    enabled: Boolean(scope),
    retry: true,
    retryDelay,
    // A Station on this computer or network answers without the internet.
    networkMode: 'always',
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
  return {
    data: query.data,
    isPending: query.isPending,
    unanswered: query.isPending && query.failureCount >= TELL_AFTER_FAILURES,
    /** Ask now instead of after the current pause. */
    askNow: async () => {
      await queries.cancelQueries({ queryKey, exact: true });
      await query.refetch();
    },
  };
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
