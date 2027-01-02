import {
  isTaskWaiting,
  type NeedsYou,
} from '@kontourai/station-contracts/attention';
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
  needs?: NeedsYou,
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
    const requests = needs?.known
      ? needs.requestsOf(requestIds(task, sessionId))
      : 0;
    const waiting =
      needs?.known === true &&
      sessions !== undefined &&
      isTaskWaiting(task.status, {
        requests,
        running:
          derivation.now?.kind === 'working' ||
          (derivation.now?.kind === 'answer' && !!derivation.now.alsoWorking),
      });
    return { task, session, derivation, requests, waiting } as const;
  });

  function requestIds(task: TaskListRecord, sessionId?: string) {
    const ids = new Set([task.id, sessionId]);
    const own = sessionId ? byId.get(sessionId) : undefined;
    const conversations = new Set(task.workChatConversationIds);
    if (own) conversations.add(own.conversationId ?? own.threadId);
    for (const chat of conversations) {
      if (shared.has(chat)) continue;
      ids.add(chat);
      for (const run of chats.get(chat) ?? []) {
        ids.add(run.threadId);
        ids.add(run.currentSessionId);
      }
    }
    return ids;
  }
}
