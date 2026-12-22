import type { RunSummary } from '@kontourai/station-contracts/runs';
import type {
  OrbitAgendaItem,
  OrbitRunReceipt,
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
  refetchInterval?: number,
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
    { enabled, refetchOnMount: 'always', refetchInterval },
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

export function useOrbitReceipt(
  scope: ApiRequestScope,
  agentId: string,
  routineId: string,
  logId: string,
  running: boolean,
) {
  return useApiQuery(
    [...queryKey(scope), 'receipt', agentId, routineId, logId, Number(running)],
    async (signal) => {
      const path = `${root}/${encodeURIComponent(agentId)}/routines/${encodeURIComponent(routineId)}/receipts/${encodeURIComponent(logId)}`;
      const response = await getJson(`${scope.apiBase}${path}`, {
        requestScope: scope,
        signal,
      });
      return response.status === 404
        ? null
        : data<OrbitRunReceipt | null>(response);
    },
    {
      gcTime: 0,
      refetchOnMount: 'always',
      refetchInterval: running ? 10_000 : undefined,
      cancelWhenInactive: true,
    },
  );
}

export function useOrbitAgenda(scope: ApiRequestScope) {
  return useApiQuery(
    [...queryKey(scope), 'agenda'],
    async (signal) => {
      const response = await getJson(`${scope.apiBase}${root}/agenda`, {
        requestScope: scope,
        signal,
      });
      return response.status === 404 ? null : data<OrbitAgendaItem[]>(response);
    },
    { refetchOnMount: 'always', refetchInterval: 60_000 },
  );
}

export function useOrbitHistory(
  scope: ApiRequestScope,
  routines: StandingAgentRoutineLink[] | undefined,
  history: boolean,
) {
  const ids = routines?.map((job) => job.id).sort() ?? [];
  return useApiQuery(
    [...queryKey(scope), 'run-history', ids],
    async (signal) => {
      const runs: RunSummary[] = [];
      for (const id of ids) {
        const response = await getJson(
          `${scope.apiBase}/api/runs?source=schedule&providerId=built-in&sourceId=${encodeURIComponent(id)}`,
          { requestScope: scope, signal },
        );
        runs.push(...(await data<RunSummary[]>(response)));
      }
      return runs;
    },
    {
      enabled: ids.length > 0,
      refetchOnMount: 'always',
      refetchInterval: history ? 30_000 : undefined,
    },
  );
}

/** One read outside a query: a retried setup checks what an earlier try saved. */
export async function readStandingAgentRoutines(
  scope: ApiRequestScope,
  agentId: string,
) {
  return data<StandingAgentRoutineLink[]>(
    await getJson(
      `${scope.apiBase}${root}/${encodeURIComponent(agentId)}/routines`,
      { requestScope: scope },
    ),
  );
}
