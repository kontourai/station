import type { TaskRoomWorkInput } from '@kontourai/station-contracts/task-room-work';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { discoverDelegationOptions } from '../client/delegations';
import type { ApiRequestScope } from '../client/http';
import {
  fetchSharedTaskRoomCapabilities,
  fetchTaskRoomAgentRequests,
  submitSharedTaskRoomAgentRequest,
  submitTaskRoomAgentRequest,
  TaskRoomWorkNotSentError,
} from '../client/task-room-work';
import { taskQueries } from '../queryFactories';

export type TaskRoomWorkRequestScope = ApiRequestScope & {
  isCurrent: () => boolean;
};

type SharedTaskRoomWorkScope = TaskRoomWorkRequestScope & { shareId: string };

function current<T extends TaskRoomWorkRequestScope>(scope: T | undefined): T {
  if (!scope?.isCurrent())
    throw new Error('Task request connection changed. Reopen this Task.');
  return scope;
}

const requestKey = (
  taskId: string,
  incarnation: string,
  scope?: TaskRoomWorkRequestScope,
) =>
  [
    'task-room-agent-requests',
    scope?.apiBase,
    scope?.authorityKey,
    taskId,
    incarnation,
  ] as const;

export function useTaskRoomAgentRequestsQuery(
  taskId: string,
  incarnation: string,
  scope: TaskRoomWorkRequestScope | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: requestKey(taskId, incarnation, scope),
    enabled: enabled && !!scope && !!incarnation,
    retry: false,
    refetchInterval: false,
    queryFn: async ({ signal }) => {
      const captured = current(scope);
      const result = await fetchTaskRoomAgentRequests(
        captured.apiBase,
        taskId,
        { requestScope: captured, signal },
      );
      current(captured);
      return {
        ...result,
        records: result.records.filter(
          (record) => record.taskCreatedAt === incarnation,
        ),
      };
    },
  });
}

export function useTaskRoomAgentOptionsQuery(
  projectSlug: string,
  scope: TaskRoomWorkRequestScope | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: [
      'task-room-agent-options',
      scope?.apiBase,
      scope?.authorityKey,
      projectSlug,
    ],
    enabled: enabled && !!scope && !!projectSlug,
    retry: false,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const captured = current(scope);
      const result = await discoverDelegationOptions(
        captured.apiBase,
        { projectSlug },
        { requestScope: captured, signal, readOnly: true },
      );
      current(captured);
      return result;
    },
  });
}

export function useSubmitTaskRoomAgentRequestMutation(
  taskId: string,
  incarnation: string,
  projectSlug: string,
  scope: TaskRoomWorkRequestScope | undefined,
  /** Read at each call: ends that one sending, wherever it is. */
  signalOf?: (input: TaskRoomWorkInput) => AbortSignal | undefined,
) {
  const cache = useQueryClient();
  return useMutation({
    retry: false,
    // Offline it fails at once, instead of going out whenever that ends.
    networkMode: 'always',
    mutationFn: async (input: TaskRoomWorkInput) => {
      const captured = current(scope);
      const signal = signalOf?.(input);
      const readiness = await discoverDelegationOptions(
        captured.apiBase,
        { projectSlug },
        { requestScope: captured, signal, readOnly: true },
      ).catch((cause: unknown) => {
        throw new TaskRoomWorkNotSentError(
          'Agent readiness could not be checked. Nothing was sent.',
          cause,
        );
      });
      current(captured);
      if (
        !readiness.targets.some(
          (target) => target.id === input.agentId && target.ready === true,
        )
      )
        throw new TaskRoomWorkNotSentError(
          'This agent is unavailable. Draft retained.',
        );
      const result = await submitTaskRoomAgentRequest(
        captured.apiBase,
        taskId,
        projectSlug,
        incarnation,
        input,
        { requestScope: captured, signal },
      );
      current(captured);
      return result;
    },
    // Not awaited: the answer is known, and the list of all Tasks can take
    // seconds to read. Refused, nothing ran, so nothing else has changed. After
    // a conflict the first try may have.
    onSettled: (outcome) => {
      const refused =
        outcome?.kind === 'refused' && outcome.reason !== 'conflict';
      for (const queryKey of [
        requestKey(taskId, incarnation, scope),
        ...(refused ? [] : [['tasks'], taskQueries.graph(taskId).queryKey]),
      ])
        void cache.invalidateQueries({ queryKey });
    },
  });
}

export function useSharedTaskRoomCapabilitiesQuery(
  taskId: string,
  incarnation: string,
  scope: SharedTaskRoomWorkScope | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: [
      'task-room-shared-capabilities',
      scope?.apiBase,
      scope?.authorityKey,
      scope?.shareId,
      taskId,
      incarnation,
    ],
    enabled: enabled && !!scope?.shareId && !!incarnation,
    retry: false,
    queryFn: async ({ signal }) => {
      const captured = current(scope);
      const result = await fetchSharedTaskRoomCapabilities(
        captured.apiBase,
        taskId,
        {
          shareId: captured.shareId,
          requestScope: captured,
          isCurrent: captured.isCurrent,
          signal,
        },
      );
      current(captured);
      return result;
    },
  });
}

export function useSubmitSharedTaskRoomAgentRequestMutation(
  task: import('@kontourai/station-contracts/task-room-work').SharedTaskIdentity,
  scope: SharedTaskRoomWorkScope | undefined,
) {
  return useMutation({
    mutationKey: [
      'task-room-shared-request',
      scope?.apiBase,
      scope?.authorityKey,
      scope?.shareId,
      task.taskId,
      task.taskCreatedAt,
    ],
    retry: false,
    mutationFn: async (
      input: import('@kontourai/station-contracts/task-room-work').SharedAgentRequest,
    ) => {
      const captured = current(scope);
      const intent = structuredClone(input);
      const result = await submitSharedTaskRoomAgentRequest(
        captured.apiBase,
        task,
        intent,
        {
          shareId: captured.shareId,
          requestScope: captured,
          isCurrent: captured.isCurrent,
        },
      );
      return captured.isCurrent()
        ? result
        : {
            kind: 'unconfirmed' as const,
            operationId: intent.operationId,
            intent,
          };
    },
  });
}
