import {
  deriveTaskLane,
  type TaskLaneDerivation,
} from '@kontourai/station-contracts/task-lane';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { currentExecution } from '../project-page/task-run-session';
import type { HomeWorkItem } from './home-view-model';

/** A durable Task's word and lifecycle on Home and in the inboxes. */
export interface HomeTaskStatusResult {
  word: string;
  lifecycleLabel: HomeWorkItem['lifecycleLabel'];
}

export type HomeTaskStatus = (
  task: TaskListRecord,
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
) => HomeTaskStatusResult;

/**
 * A durable Task, filed and worded by the Tasks board's own derivation
 * (#5057), so one Task reads the same on Home and on the board. Home reads no
 * pull request facts, so only the run and the Task decide the rung; a run the
 * session list does not hold is unread, exactly as on the board.
 *
 * Loaded by `home-task-status-loader.ts` only once there is a Task to word,
 * so the board's derivation stays out of the Cold Home first paint.
 */
export const homeTaskStatus: HomeTaskStatus = (task, sessionsById) => {
  const sessionId = task.sessionId?.trim();
  const derivation = deriveTaskLane({
    task,
    session: sessionId ? currentExecution(sessionsById, sessionId) : undefined,
    pullRequests: undefined,
  });
  return {
    word: derivation.word,
    lifecycleLabel: taskLifecycleLabel(derivation),
  };
};

/** Home's lifecycle for the board's placement of a Task. */
function taskLifecycleLabel(
  derivation: TaskLaneDerivation,
): HomeWorkItem['lifecycleLabel'] {
  const { activity: placement } = derivation;
  if (placement.kind === 'shelf') {
    if (placement.shelf === 'done') return 'Completed';
    if (placement.shelf === 'canceled') return 'Stopped';
    return 'Ready';
  }
  if (derivation.rung === 'failed') return 'Failed';
  if (placement.lane === 'needs_you') return 'Needs attention';
  if (placement.lane === 'running') return 'Running';
  return 'Ready';
}
