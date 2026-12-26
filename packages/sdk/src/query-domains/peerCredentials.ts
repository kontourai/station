import type { PeerStationReadiness } from '@kontourai/station-contracts/environment-security';
import type { StationMachineFacts } from '@kontourai/station-contracts/system-status';
import { useQuery } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import {
  type ApiRequestScope,
  authenticatedFetch,
  readEnvelopeData,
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
  /** What the peer reported about its computer. Absent means unknown. */
  machine?: StationMachineFacts;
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
  return readEnvelopeData<PeerCredentialSummary[]>(
    response,
    'Peer credentials request failed',
  );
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
