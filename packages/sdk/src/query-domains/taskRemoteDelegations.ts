import type { TaskRemoteDelegations } from '@kontourai/station-contracts/task-graph';
import { envelopeError } from '../client/api-error-message';
import { getJson } from '../client/http';
import { type ApiRequestScope, useApiQuery } from '../query-core';

export function useTaskRemoteDelegationsQuery(
  taskId: string,
  taskCreatedAt: string,
  scope: ApiRequestScope & { apiBase: string },
) {
  return useApiQuery<TaskRemoteDelegations | null>(
    [
      'task-remote-delegations',
      scope.apiBase,
      scope.authorityKey,
      taskId,
      taskCreatedAt,
    ],
    async (signal) => {
      const response = await getJson(
        `${scope.apiBase}/api/tasks/${encodeURIComponent(taskId)}/remote-delegations`,
        { signal, requestScope: scope, maxResponseBytes: 1_100_000 },
      );
      if (response.status === 404) return null;
      const payload = await response.json();
      if (!response.ok || payload?.success !== true)
        throw envelopeError(
          response,
          payload,
          'Remote delegations could not be read.',
        );
      if (
        !Array.isArray(payload.data?.attempts) ||
        typeof payload.data.more !== 'boolean'
      )
        throw new Error('Invalid remote delegation history.');
      return payload.data;
    },
    {
      staleTime: 0,
      gcTime: 0,
      refetchOnMount: 'always',
      refetchInterval: 15_000,
      cancelWhenInactive: true,
      retry: false,
    },
  );
}
