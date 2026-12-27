import { deriveTaskLane } from '@kontourai/station-contracts/task-lane';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import {
  currentExecution,
  sessionsByChat,
  sharedChats,
  taskChatWork,
} from './task-run-session';

/** Derive activity before filtering by Project so a shared chat counts for neither Task. */
export function deriveTaskListActivity(
  tasks: readonly TaskListRecord[],
  sessions?: readonly OrchestrationSessionSummary[],
) {
  const byId = new Map(sessions?.map((session) => [session.threadId, session]));
  const chats = sessionsByChat(byId.values());
  const shared = sharedChats(tasks);
  return tasks.map((task) => {
    const sessionId = task.sessionId?.trim();
    const session = sessionId ? currentExecution(byId, sessionId) : undefined;
    const derivation = deriveTaskLane({
      task,
      session,
      chatWork: sessions ? taskChatWork(task, byId, chats, shared) : undefined,
      pullRequests: undefined,
    });
    return { task, session, derivation } as const;
  });
}
