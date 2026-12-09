import { withNormalizedAnswerability } from '@kontourai/station-contracts/orchestration';
import { useContext } from 'react';
import { apiErrorMessage } from '../api-core';
import {
  type ApiRequestScope,
  type ClientRequestOptions,
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
  getJson,
  StationRequestAuthorityError,
} from '../client/http';
import { captureConnectionReadTarget } from '../connection-read-target';
import { OrchestrationSessionsContext } from '../orchestrationSessionsContext';
import {
  type QueryConfig,
  resolveApiBase,
  useApiQueryWithSharing,
} from '../query-core';
import { orchestrationQueries } from '../queryFactories';
import type { OrchestrationSessionSummary } from './chatRuntimeTypes';
import { shareSessionReadModel } from './sessionStructuralSharing';

export async function fetchOrchestrationSessions(
  apiBase?: string,
  options?: ClientRequestOptions,
): Promise<OrchestrationSessionSummary[]> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await getJson(
    `${resolvedApiBase}/api/orchestration/sessions/read-model`,
    { ...options, progressTimeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: OrchestrationSessionSummary[];
    error?: string;
  };
  if (!response.ok || !result.success) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  // station#1778: the cast above is an ASSERTION over HTTP, not a
  // validation. A Station older than ADR 0012 sends no `answerability`,
  // and this is the PUBLISHED package — the real version-skew surface.
  return (result.data ?? []).map(withNormalizedAnswerability);
}

export function useOrchestrationSessionsQuery(
  config?: QueryConfig<OrchestrationSessionSummary[]>,
  requestScope?: ApiRequestScope | null,
) {
  const host = useContext(OrchestrationSessionsContext);
  const target = captureConnectionReadTarget(config?.readTarget);
  const scope =
    requestScope === null
      ? undefined
      : (target?.requestScope ?? requestScope ?? host?.scope);
  const streamLive =
    !target &&
    host?.streamLive === true &&
    host.scope?.apiBase === scope?.apiBase &&
    host.scope?.authorityKey === scope?.authorityKey;
  return useApiQueryWithSharing(
    requestScope === null
      ? ['orchestration-sessions-unavailable']
      : orchestrationQueries.sessions(scope, target).queryKey,
    (signal) => {
      if (requestScope === null) throw new StationRequestAuthorityError();
      return fetchOrchestrationSessions(
        target?.targetApiBase ?? scope?.apiBase,
        {
          signal,
          ...(scope ? { requestScope: scope } : {}),
        },
      );
    },
    shareSessionReadModel,
    {
      staleTime: streamLive ? Infinity : (config?.staleTime ?? 60_000),
      gcTime: config?.gcTime,
      refetchIntervalForError: (error) => (error ? 60_000 : undefined),
      retry: config?.retry,
      refetchOnWindowFocus: config?.refetchOnWindowFocus,
      enabled: config?.enabled,
      refetchOnMount: config?.refetchOnMount ?? true,
      // Peer reconciliation is still read-driven; SSE cannot replace this safety poll.
      refetchInterval: config?.refetchInterval ?? 60_000,
    },
  );
}
