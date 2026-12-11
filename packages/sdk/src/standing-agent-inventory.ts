import {
  STANDING_AGENT_PREVIEW,
  type StandingAgentHost,
  type StandingAgentInventory,
} from '@kontourai/station-contracts/standing-agents';
import { useQuery } from '@tanstack/react-query';
import { useContext } from 'react';
import {
  type ApiRequestScope,
  getJson,
  readEnvelopeOrThrow,
  readJsonBody,
  StationRequestAuthorityError,
} from './client/http';
import { OrchestrationSessionsContext } from './orchestrationSessionsContext';
import { useFeaturePreviewsQuery } from './query-domains/featurePreviews';

export interface StandingAgentInventoryEntry {
  id: string;
  name: string;
  host: StandingAgentHost;
  homeStarted: boolean;
}

type StandingAgentInventoryResponse =
  | { state: 'ready'; agents: readonly StandingAgentInventoryEntry[] }
  | { state: 'preview-off' | 'unauthorized' | 'unavailable' };

export type StandingAgentInventoryRead =
  | StandingAgentInventoryResponse
  | {
      state: 'last-known';
      agents: readonly StandingAgentInventoryEntry[];
      observedAt: number;
    };

/** The current host authority. A missing authority must not fall back to ambient credentials. */
export function useStationReadScope(): ApiRequestScope | undefined {
  const scope = useContext(OrchestrationSessionsContext)?.scope;
  return scope?.isCurrent?.() === false ? undefined : scope;
}

/** Read the display inventory without projecting instructions, memory or routine controls. */
export async function fetchStandingAgentInventory(
  requestScope: ApiRequestScope,
  signal?: AbortSignal,
): Promise<StandingAgentInventoryResponse> {
  const response = await getJson(
    `${requestScope.apiBase}/api/orchestration/standing-agents`,
    { requestScope, signal },
  );
  if (response.status === 401 || response.status === 403) {
    return { state: 'unauthorized' };
  }
  if (response.status === 404) {
    const refusal = await readJsonBody(response);
    return {
      state:
        typeof refusal === 'object' &&
        refusal !== null &&
        'code' in refusal &&
        refusal.code === 'feature_preview_disabled' &&
        'previewId' in refusal &&
        refusal.previewId === STANDING_AGENT_PREVIEW
          ? 'preview-off'
          : 'unavailable',
    };
  }
  if (!response.ok) return { state: 'unavailable' };
  const inventory = await readEnvelopeOrThrow<StandingAgentInventory>(response);
  if (!inventory || !Array.isArray(inventory.agents))
    return { state: 'unavailable' };
  return {
    state: 'ready',
    agents: inventory.agents.map(({ id, name, host, home }) => ({
      id,
      name,
      host,
      homeStarted: home.started,
    })),
  };
}

/** Read Standing Agents under the mounted Station authority. */
export function useStandingAgentInventory():
  | StandingAgentInventoryRead
  | { state: 'loading' } {
  const scope = useStationReadScope();
  const previews = useFeaturePreviewsQuery(
    scope?.apiBase,
    { enabled: !!scope, retry: false },
    scope,
  );
  const previewOff =
    previews.data?.find(({ id }) => id === STANDING_AGENT_PREVIEW)?.enabled ===
    false;
  const query = useQuery({
    queryKey: [
      'standing-agent-inventory',
      scope?.apiBase ?? null,
      scope?.authorityKey ?? null,
    ],
    queryFn: async ({ signal }) => {
      if (!scope) throw new StationRequestAuthorityError();
      const read = await fetchStandingAgentInventory(scope, signal);
      if (read.state === 'unavailable') {
        throw new Error('Standing Agent inventory is unavailable');
      }
      return read;
    },
    enabled: !!scope && !previews.isPending && !previewOff,
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchInterval: ({ state }) => {
      const result = state.data?.state;
      return result === 'preview-off' || result === 'unauthorized'
        ? false
        : 30_000;
    },
  });
  if (!scope || query.error instanceof StationRequestAuthorityError)
    return { state: 'unavailable' };
  if (previewOff) return { state: 'preview-off' };
  if (query.isError) {
    return query.data?.state === 'ready'
      ? {
          state: 'last-known',
          agents: query.data.agents,
          observedAt: query.dataUpdatedAt,
        }
      : (query.data ?? { state: 'unavailable' });
  }
  return query.data ?? { state: 'loading' };
}
