import {
  STANDING_AGENT_PREVIEW,
  type StandingAgentHost,
  type StandingAgentInventory,
} from '@kontourai/station-contracts/standing-agents';
import { useContext } from 'react';
import {
  type ApiRequestScope,
  getJson,
  readEnvelopeOrThrow,
  readJsonBody,
  StationRequestAuthorityError,
} from './client/http';
import { OrchestrationSessionsContext } from './orchestrationSessionsContext';
import { useApiQuery } from './query-core';

export interface StandingAgentInventoryEntry {
  id: string;
  name: string;
  host: StandingAgentHost;
  homeStarted: boolean;
}

export type StandingAgentInventoryRead =
  | { state: 'ready'; agents: readonly StandingAgentInventoryEntry[] }
  | { state: 'preview-off' | 'unauthorized' | 'unavailable' };

/** The current host authority. A missing authority must not fall back to ambient credentials. */
export function useStationReadScope(): ApiRequestScope | undefined {
  const scope = useContext(OrchestrationSessionsContext)?.scope;
  return scope?.isCurrent?.() === false ? undefined : scope;
}

/** Read the display inventory without projecting instructions, memory or routine controls. */
export async function fetchStandingAgentInventory(
  requestScope: ApiRequestScope,
  signal?: AbortSignal,
): Promise<StandingAgentInventoryRead> {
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
  const query = useApiQuery(
    [
      'standing-agent-inventory',
      scope?.apiBase ?? null,
      scope?.authorityKey ?? null,
    ],
    (signal) => {
      if (!scope) throw new StationRequestAuthorityError();
      return fetchStandingAgentInventory(scope, signal);
    },
    {
      enabled: !!scope,
      retry: false,
      refetchOnMount: 'always',
      refetchInterval: 30_000,
    },
  );
  if (!scope || query.isError) return { state: 'unavailable' };
  if (!query.isFetchedAfterMount) return { state: 'loading' };
  return query.data ?? { state: 'loading' };
}
