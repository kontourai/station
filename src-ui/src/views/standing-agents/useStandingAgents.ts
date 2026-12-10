import type {
  StandingAgentChannelOption,
  StandingAgentInventory,
  StandingAgentPlacement,
  StandingAgentRoutineLink,
} from '@kontourai/station-contracts/standing-agents';
import { getJson, mutateJson, useApiQuery } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';

const root = '/api/orchestration/standing-agents';

async function data<T>(response: Response): Promise<T> {
  const body: { success?: boolean; data?: T; error?: string } | null =
    await response.json().catch(() => null);
  if (!response.ok || body?.success !== true || body.data === undefined)
    throw new Error(
      body?.error ?? 'The Station could not complete the request.',
    );
  return body.data;
}

const queryKey = (scope: ApiRequestScope) => [
  'standing-agents',
  scope.apiBase,
  scope.authorityKey,
];

export function useStandingAgents(scope: ApiRequestScope) {
  return useApiQuery(queryKey(scope), async (signal) => {
    const response = await getJson(`${scope.apiBase}${root}`, {
      requestScope: scope,
      signal,
    });
    return response.status === 404
      ? null
      : data<StandingAgentInventory>(response);
  });
}

export function useStandingAgentRoutines(
  scope: ApiRequestScope,
  agentId: string,
  enabled: boolean,
) {
  return useApiQuery(
    [...queryKey(scope), 'routines', agentId],
    async (signal) =>
      data<StandingAgentRoutineLink[]>(
        await getJson(
          `${scope.apiBase}${root}/${encodeURIComponent(agentId)}/routines`,
          { requestScope: scope, signal },
        ),
      ),
    { enabled },
  );
}

type AgentDetails = {
  placement: StandingAgentPlacement;
  channels: StandingAgentChannelOption[];
  'event-sources': { id: string; name: string }[];
};

export function useStandingAgentDetails<K extends keyof AgentDetails>(
  scope: ApiRequestScope,
  agentId: string,
  key: K,
  enabled: boolean,
) {
  return useApiQuery(
    [...queryKey(scope), key, agentId],
    async (signal) => {
      const response = await getJson(
        `${scope.apiBase}${root}/${encodeURIComponent(agentId)}/${key}`,
        { requestScope: scope, signal },
      );
      if (response.status === 404)
        throw new Error('Check Feature previews or update this Station.');
      if (key === 'channels' && response.status === 403)
        throw new StationHttpError(403);
      return data<AgentDetails[K]>(response);
    },
    { enabled },
  );
}

export function useStandingAgentMutation<T = unknown>(scope: ApiRequestScope) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({
      path = '',
      method,
      body,
    }: {
      path?: string;
      method: 'POST' | 'PATCH' | 'DELETE';
      body?: unknown;
    }) =>
      data<T>(
        await mutateJson(
          `${scope.apiBase}${root}${path}`,
          method,
          { requestScope: scope },
          body,
        ),
      ),
    onSettled: () => client.invalidateQueries({ queryKey: queryKey(scope) }),
  });
}
