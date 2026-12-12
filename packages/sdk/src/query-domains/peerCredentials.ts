import type { PeerStationReadiness } from '@kontourai/station-contracts/environment-security';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import { apiErrorMessage, envelopeError } from '../client/api-error-message';
import {
  type ApiRequestScope,
  authenticatedFetch,
  rethrowDeadline,
} from '../client/http';
import type { QueryConfig } from '../query-core';
/**
 * Outbound peer-credential summary (station#1123 slice 2,
 * `src-server/services/peers/peer-credential-store.ts`'s
 * `PeerCredentialSummary`) — never carries the raw credential.
 */
export interface PeerCredentialSummary {
  environmentId: string;
  /** Bare origin (`https://host:port`) the peer is reached at directly. */
  apiBase: string;
  /** Space-delimited PairingScope string the peer granted us. */
  scope: string;
  label: string | null;
  createdAt: number;
  updatedAt: number;
  /** Operator-only precondition for removing this exact saved connection. */
  removalRevision?: string;
  /**
   * How the peer's public handshake last answered this Station
   * (`online`/`recovering`/`unconfirmed`/`unreachable`). Absent from an
   * older host, which does not probe its peers: treat absent as unknown,
   * never as not ready.
   */
  readiness?: PeerStationReadiness;
}

interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
}

/**
 * station#settings-revamp slice 5 (docs/design/settings-architecture.md §3
 * S5): the UI inventory of the outbound peer-credential
 * store (`GET /api/environments/peers`). That route is `access:manage`-gated
 * for a REMOTE caller (`pairing-route-scopes.ts`), so a browser reaching this
 * Station over the network without an operator-tier credential gets a 403 —
 * callers must treat that as "hide the section", never a hard error (see
 * `KnownEnvironmentsSection.tsx`).
 */
export async function fetchPeerCredentials(options?: {
  requestScope?: ApiRequestScope;
  signal?: AbortSignal;
}): Promise<PeerCredentialSummary[]> {
  const apiBase = options?.requestScope?.apiBase ?? (await _getApiBase());
  const response = await authenticatedFetch(
    `${apiBase}/api/environments/peers`,
    options,
  );
  const fallback = 'Peer credentials request failed';
  let result: ApiEnvelope<PeerCredentialSummary[]>;
  try {
    result = await response.json();
  } catch (error: unknown) {
    rethrowDeadline(error);
    if (!response.ok) throw envelopeError(response, undefined, fallback);
    throw error;
  }
  if (!response.ok) throw envelopeError(response, result, fallback);
  if (!result.success || result.data === undefined) {
    throw new Error(apiErrorMessage(result, fallback));
  }
  return result.data;
}

export const peerCredentialQueries = {
  list: (requestScope?: ApiRequestScope) => ({
    queryKey: requestScope
      ? ([
          'peer-credentials',
          requestScope.apiBase,
          requestScope.authorityKey,
        ] as const)
      : (['peer-credentials'] as const),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchPeerCredentials({ requestScope, signal }),
    // Readiness rides on this read from the server's store, which refreshes
    // in the background whenever it is read. A short stale time keeps a
    // recovering peer's state current; pickers also re-read while open.
    staleTime: 10_000,
    retry: false,
  }),
};

export function usePeerCredentialsQuery(
  config?: QueryConfig<PeerCredentialSummary[]> & {
    requestScope?: ApiRequestScope;
  },
) {
  const { requestScope, ...options } = config ?? {};
  return useQuery({ ...peerCredentialQueries.list(requestScope), ...options });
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
      const result = (await response.json()) as ApiEnvelope<unknown>;
      if (result.success !== true) throw new Error(fallback);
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
