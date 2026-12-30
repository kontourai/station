import {
  isTaskStatus,
  type TaskRecord,
  type TaskStatus,
  taskStatusLabel,
} from '@kontourai/station-contracts/task-graph';
import {
  fetchTask,
  taskQueries,
  useQueryClient,
  useUpdateTaskStatusMutation,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import { isRecord } from '../../utils/isRecord';

function transitionRefusal(from: TaskStatus, to: TaskStatus) {
  return `${taskStatusLabel(from)} can't change to ${taskStatusLabel(to)}.`;
}

export function useTaskStatusWrite(task: TaskRecord) {
  const scope = useHostRequestAuthorityScope();
  const status = useUpdateTaskStatusMutation();
  const cache = useQueryClient();
  const fetchAgain = () => {
    void cache.invalidateQueries({
      queryKey: taskQueries.graph(task.id).queryKey,
    });
    void cache.invalidateQueries({ queryKey: ['tasks'] });
  };
  return useConfirmedWrite({
    async write({ to }: { from: TaskStatus; to: TaskStatus }) {
      if (!scope?.isCurrent())
        throw new Error('The Station connection changed.');
      try {
        return await status.mutateAsync({
          taskId: task.id,
          status: to,
          requestScope: scope,
        });
      } catch (error) {
        // The page offered what the Task can't do: it holds an older state.
        if (error instanceof StationHttpError && error.persisted === false)
          fetchAgain();
        throw error;
      }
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
      const details = isRecord(error.details) ? error.details : {};
      const retryable = error.code === 'task_status_locked';
      if (retryable)
        return {
          said: 'This Task is still starting.',
          brief: 'still starting.',
          retryable,
        };
      const refused = { brief: 'Station refused it.', retryable };
      if (error.code !== 'task_status_transition_refused')
        return { ...refused, said: 'Station refused the change.' };
      const read = (status: unknown, known: TaskStatus) =>
        typeof status === 'string' && isTaskStatus(status) ? status : known;
      const from = read(details.from, input.from);
      return {
        ...refused,
        said: transitionRefusal(from, read(details.to, input.to)),
        // It was moved elsewhere, and this page doesn't show that yet.
        ...(taskStatusLabel(from) !== taskStatusLabel(input.from) && {
          brief: `now ${taskStatusLabel(from)}.`,
        }),
      };
    },
    onSaved: fetchAgain,
  });
}
