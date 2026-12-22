import type {
  PeerEnrollment,
  PeerEnrollmentInput,
} from '@kontourai/station-contracts/environment-security';
import {
  type UseQueryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { envelopeError } from '../client/api-error-message';
import { type ApiRequestScope, authenticatedFetch } from '../client/http';
import {
  cancelPeerEnrollment,
  completePeerEnrollment,
  getPeerEnrollment,
  startPeerEnrollment,
} from '../client/peer-enrollments';
import type { QueryConfig } from '../query-core';

export const peerEnrollmentQueries = {
  detail: (apiBase: string, id: string, requestScope?: ApiRequestScope) => ({
    queryKey: [
      'peer-enrollments',
      apiBase,
      requestScope?.authorityKey ?? 'unscoped',
      id,
    ] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      getPeerEnrollment(apiBase, id, { signal, requestScope }),
    retry: false,
    staleTime: 0,
  }),
};

export function usePeerEnrollmentQuery(
  apiBase: string,
  id: string | undefined,
  requestScope?: ApiRequestScope,
  config?: Omit<QueryConfig<PeerEnrollment>, 'refetchInterval'> &
    Pick<UseQueryOptions<PeerEnrollment>, 'refetchInterval'>,
) {
  return useQuery<PeerEnrollment>({
    ...peerEnrollmentQueries.detail(apiBase, id ?? '', requestScope),
    ...config,
    enabled: Boolean(id) && (config?.enabled ?? true),
  });
}

function useEnrollmentMutation<TInput>(
  apiBase: string,
  requestScope: ApiRequestScope | undefined,
  mutate: (input: TInput) => Promise<PeerEnrollment>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: mutate,
    retry: false,
    onSuccess: async (enrollment) => {
      queryClient.setQueryData(
        peerEnrollmentQueries.detail(apiBase, enrollment.id, requestScope)
          .queryKey,
        enrollment,
      );
      if (enrollment.status === 'connected')
        await queryClient.invalidateQueries({ queryKey: ['peer-credentials'] });
    },
  });
}

export function useStartPeerEnrollmentMutation(
  apiBase: string,
  requestScope?: ApiRequestScope,
) {
  return useEnrollmentMutation(
    apiBase,
    requestScope,
    (input: PeerEnrollmentInput) =>
      startPeerEnrollment(apiBase, input, { requestScope }),
  );
}

export function useCompletePeerEnrollmentMutation(
  apiBase: string,
  requestScope?: ApiRequestScope,
) {
  return useEnrollmentMutation(apiBase, requestScope, (id: string) =>
    completePeerEnrollment(apiBase, id, { requestScope }),
  );
}

export function useCancelPeerEnrollmentMutation(
  apiBase: string,
  requestScope?: ApiRequestScope,
) {
  return useEnrollmentMutation(apiBase, requestScope, (id: string) =>
    cancelPeerEnrollment(apiBase, id, { requestScope }),
  );
}

/** The operator must confirm the same row on the same sending Station. */
export function useRemovePeerCredentialMutation() {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async ({
      environmentId,
      removalRevision,
      requestScope,
    }: {
      environmentId: string;
      removalRevision: string;
      requestScope: ApiRequestScope;
    }) => {
      if (
        !environmentId ||
        environmentId === '.' ||
        environmentId === '..' ||
        !/^[A-Za-z0-9_-]{43}$/.test(removalRevision)
      )
        throw new Error('Review this connection again before removing it.');
      const response = await authenticatedFetch(
        `${requestScope.apiBase}/api/environments/peers/${encodeURIComponent(environmentId)}/revisions/${removalRevision}`,
        { method: 'DELETE', requestScope, redirect: 'error' },
      );
      const fallback = 'Could not remove this connection.';
      if (!response.ok) throw envelopeError(response, undefined, fallback);
      const result = (await response.json()) as { success?: boolean } | null;
      if (result?.success !== true) throw new Error(fallback);
    },
    onSuccess: async (_, { environmentId }) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['peer-credentials'] }),
        client.invalidateQueries({
          predicate: ({ queryKey }) =>
            queryKey[0] === 'orchestration-delegation-options' &&
            queryKey[2] === environmentId,
          refetchType: 'none',
        }),
      ]);
    },
  });
}
