// Home and the dock need the list before first paint. Keep Task detail,
// answer and mutation clients out of this module's runtime dependencies.
import type { TaskRecord } from '@kontourai/station-contracts';
import type { TaskWorkChatPresentation } from '@kontourai/station-contracts/task-graph';
import type {
  TaskLatestReportPresentation,
  TaskMemoryAttention,
} from '@kontourai/station-contracts/task-memory';
import { authenticatedFetch, getJson } from '../client/http';
import {
  type ApiRequestScope,
  isApiRequestScope,
  type QueryConfig,
  resolveApiBase,
  useApiQueryRefetchingInvalidatedOnMount,
} from '../query-core';
import { taskQueries } from '../queryFactories';
import { readApiResult } from './taskResponse';

export type TaskDestinationQueryConfig = QueryConfig<TaskRecord[]> & {
  /** Return at most this many recently updated Tasks (1–100). */
  limit?: number;
  /** Captured host authority for the native execution-result destination picker. */
  requestScope?: ApiRequestScope;
};

export class TaskDestinationRequestError extends Error {
  constructor() {
    super('Task destinations unavailable');
    this.name = 'TaskDestinationRequestError';
  }
}

export async function fetchTasks(
  input: {
    projectId?: string;
    limit?: number;
    apiBase?: string;
    requestScope?: ApiRequestScope;
    signal?: AbortSignal;
  } = {},
): Promise<TaskListRecord[]> {
  const params = new URLSearchParams();
  if (input.projectId) params.set('projectId', input.projectId);
  if (input.limit !== undefined) params.set('limit', String(input.limit));
  const query = params.toString();
  if (input.requestScope) {
    if (!isApiRequestScope(input.requestScope))
      throw new TaskDestinationRequestError();
    try {
      const response = await getJson(
        `${input.requestScope.apiBase}/api/tasks${query ? `?${query}` : ''}`,
        { signal: input.signal, requestScope: input.requestScope },
      );
      return await readApiResult<TaskListRecord[]>(response);
    } catch (error) {
      if (input.signal?.aborted) throw error;
      throw new TaskDestinationRequestError();
    }
  }
  const resolvedApiBase = await resolveApiBase(input.apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/tasks${query ? `?${query}` : ''}`,
  );
  return readApiResult<TaskListRecord[]>(response);
}

/**
 * A Tasks-list row: the Task, (#4003) its open Task-memory question count
 * when it has any, which Home and the inbox read for "Needs you", and
 * (#5064) its summary's first line, which the Project Overview prints.
 */
export type TaskListRecord = TaskRecord &
  Partial<TaskMemoryAttention> &
  TaskLatestReportPresentation &
  TaskWorkChatPresentation;

export function useTasksQuery(
  projectId?: string,
  config?: TaskDestinationQueryConfig,
) {
  const scoped = isApiRequestScope(config?.requestScope);
  const query = useApiQueryRefetchingInvalidatedOnMount(
    taskQueries.list(projectId, config?.requestScope, config?.limit).queryKey,
    (signal) =>
      fetchTasks({
        projectId,
        limit: config?.limit,
        signal,
        ...(scoped ? { requestScope: config?.requestScope } : {}),
      }),
    {
      staleTime:
        config?.staleTime ??
        taskQueries.list(projectId, config?.requestScope, config?.limit)
          .staleTime,
      gcTime: config?.gcTime,
      refetchInterval: config?.refetchInterval,
      enabled: config?.requestScope
        ? scoped && (config.enabled ?? true)
        : config?.enabled,
      refetchOnMount: scoped
        ? (config?.refetchOnMount ?? 'always')
        : config?.refetchOnMount,
      retry: scoped ? false : config?.retry,
      cancelWhenInactive: scoped
        ? (config?.cancelWhenInactive ?? true)
        : config?.cancelWhenInactive,
    },
  );
  if (!scoped) return query;
  const protectedError =
    query.error instanceof TaskDestinationRequestError
      ? query.error
      : undefined;
  return {
    ...query,
    error: protectedError ?? query.error,
    data:
      !protectedError &&
      query.isFetchedAfterMount &&
      query.status === 'success' &&
      !query.isFetching
        ? query.data
        : undefined,
    isLoading:
      !protectedError &&
      (!query.isFetchedAfterMount || query.isLoading || query.isFetching),
  };
}
