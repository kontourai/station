import {
  type TaskRecord,
  type TaskStatus,
  taskStatusLabel,
} from '@kontourai/station-contracts/task-graph';
import {
  fetchTask,
  StationHttpError,
  taskQueries,
  useUpdateTaskStatusMutation,
} from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';

export function useTaskStatusWrite(task: TaskRecord) {
  const scope = useHostRequestAuthorityScope();
  const status = useUpdateTaskStatusMutation();
  const cache = useQueryClient();
  return useConfirmedWrite({
    write: ({ to }: { from: TaskStatus; to: TaskStatus }) => {
      if (!scope?.isCurrent())
        throw new Error('The Station connection changed.');
      return status.mutateAsync({
        taskId: task.id,
        status: to,
        requestScope: scope,
      });
    },
    async readBack({ to }) {
      if (!scope?.isCurrent()) return 'unknown';
      const read = await fetchTask(task.id, scope.apiBase, scope);
      if (!scope.isCurrent() || read.createdAt !== task.createdAt)
        return 'unknown';
      return read.status === to ? 'applied' : 'absent';
    },
    refusal(error, input) {
      if (!(error instanceof StationHttpError) || error.persisted !== false)
        return undefined;
      return {
        said:
          error.code === 'task_status_locked'
            ? "Status can't change while this Task starts."
            : error.code === 'task_status_transition_refused'
              ? `This Task can't move from ${taskStatusLabel(input.from)} to ${taskStatusLabel(input.to)}.`
              : 'Station refused the status change.',
        retryable: error.code === 'task_status_locked',
      };
    },
    onSaved() {
      void cache.invalidateQueries({
        queryKey: taskQueries.graph(task.id).queryKey,
      });
      void cache.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}
