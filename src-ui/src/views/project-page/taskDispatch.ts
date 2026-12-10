import type { TaskRecord } from '@kontourai/station-sdk';

/**
 * Why Dispatch is unavailable for the selected Task, or `null` when it is
 * available. The button, its accessible description and the line beside it all
 * read this one answer, so they cannot disagree about whether Dispatch works.
 *
 * Order matters: a Task with no agent cannot be dispatched whatever else is
 * true of it, so that reason is named first; a finished Task is next, then one
 * another actor holds. `pending` is not a reason to explain, only to wait.
 */
type TaskDispatchBlock =
  | 'no-agent'
  | 'finished'
  | 'claimed-by-other'
  | 'pending';

export interface TaskDispatchClaim {
  state: string;
}

export function selectTaskDispatch({
  task,
  claim,
  pending,
}: {
  task: Pick<TaskRecord, 'agentId' | 'status'>;
  claim: TaskDispatchClaim | undefined;
  pending: boolean;
}): TaskDispatchBlock | null {
  if (!task.agentId?.trim()) return 'no-agent';
  if (task.status === 'done' || task.status === 'canceled') return 'finished';
  if (claim?.state === 'claimed-by-other') return 'claimed-by-other';
  if (pending) return 'pending';
  return null;
}

/**
 * The Task, narrowed to one that has an agent, when Dispatch is available for
 * it; otherwise null. The board action, the selected Task's button and the
 * resume dialog's "resume and dispatch" all ask here, so none of them decides
 * eligibility on its own.
 */
export function dispatchTarget<
  T extends Pick<TaskRecord, 'agentId' | 'status'>,
>(
  task: T,
  claim: TaskDispatchClaim | undefined,
  pending: boolean,
): (T & { agentId: string }) | null {
  if (selectTaskDispatch({ task, claim, pending }) !== null) return null;
  return task as T & { agentId: string };
}
