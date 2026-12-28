import {
  deriveTaskLane,
  type TaskLaneDerivation,
  taskStateLine,
} from '@kontourai/station-contracts/task-lane';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import type { AgentSummary } from '../../types';
import {
  currentExecution,
  sessionsByChat,
  sharedChats,
  taskChatWork,
  taskWorkNowAgent,
} from '../project-page/task-run-session';
import type { HomeWorkItem } from './home-view-model';

/** A durable Task's word and lifecycle on Home and in the inboxes. */
export interface HomeTaskStatusResult {
  word: string;
  lifecycleLabel: HomeWorkItem['lifecycleLabel'];
}

export type HomeTaskStatus = (
  task: TaskListRecord,
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
  agents: readonly AgentSummary[],
  tasks: readonly TaskListRecord[],
) => HomeTaskStatusResult;

/** One session list words many Tasks, so its chats are looked up once. */
const chatsOf = new WeakMap<object, ReturnType<typeof sessionsByChat>>();

/**
 * A durable Task, filed and worded by the Tasks board's own derivation
 * (#5057), so one Task reads the same on Home and on the board. Home reads no
 * pull request facts, so only the run and the Task decide the rung; a run the
 * session list does not hold is unread, exactly as on the board.
 *
 * Loaded by `home-task-status-loader.ts` only once there is a Task to word,
 * so the board's derivation stays out of the Cold Home first paint.
 */
export const homeTaskStatus: HomeTaskStatus = (
  task,
  sessionsById,
  agents,
  tasks,
) => {
  const sessionId = task.sessionId?.trim();
  let chats = chatsOf.get(sessionsById);
  if (!chats)
    chatsOf.set(sessionsById, (chats = sessionsByChat(sessionsById.values())));
  const derivation = deriveTaskLane({
    task,
    session: sessionId ? currentExecution(sessionsById, sessionId) : undefined,
    pullRequests: undefined,
    chatWork: taskChatWork(task, sessionsById, chats, sharedChats(tasks)),
  });
  return {
    word: taskStateLine(
      task.status,
      derivation,
      taskWorkNowAgent(derivation.now, agents),
    ),
    lifecycleLabel: taskLifecycleLabel(derivation),
  };
};

/** Home's lifecycle for the board's placement of a Task. */
function taskLifecycleLabel(
  derivation: TaskLaneDerivation,
): HomeWorkItem['lifecycleLabel'] {
  const { placement } = derivation;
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
