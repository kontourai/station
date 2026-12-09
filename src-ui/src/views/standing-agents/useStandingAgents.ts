import type {
  StandingAgentInventory,
  StandingAgentRoutineLink,
} from '@kontourai/station-contracts/standing-agents';
import { getJson, mutateJson, useApiQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';

const root = '/api/orchestration/standing-agents';

class StandingAgentRequestError extends Error {
  constructor(message: string) {
    super(message);
  }
}

async function data<T>(response: Response): Promise<T> {
  const body: { success?: boolean; data?: T; error?: string } | null =
    await response.json().catch(() => null);
  if (!response.ok || body?.success !== true || body.data === undefined)
    throw new StandingAgentRequestError(
      response.status === 404
        ? 'Standing Agents are unavailable. Check Feature previews or update this Station.'
        : (body?.error ?? 'The Station could not complete the request.'),
    );
  return body.data;
}

const queryKey = (scope: ApiRequestScope) => [
  'standing-agents',
  scope.apiBase,
  scope.authorityKey,
];

export function useStandingAgents(scope: ApiRequestScope) {
  return useApiQuery(queryKey(scope), async (signal) =>
    data<StandingAgentInventory>(
      await getJson(`${scope.apiBase}${root}`, { requestScope: scope, signal }),
    ),
  );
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
