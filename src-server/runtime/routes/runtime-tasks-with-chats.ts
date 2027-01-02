import type { TaskRecord } from '@kontourai/station-contracts/task-graph';

type TaskWithChat = TaskRecord & { conversationId?: string };

/**
 * The Tasks one request may read, each with the chat it runs in. The one
 * answer to which chat a Task shares its snooze with.
 */
export function tasksWithChats(deps: {
  tasks: () => readonly TaskRecord[];
  task: (taskId: string) => TaskRecord | null;
  mayRead: (request: Request, taskId: string) => boolean;
  conversationOf: (sessionId: string) => string | undefined;
}) {
  const withChat = (task: TaskRecord): TaskWithChat => {
    const sessionId = task.sessionId?.trim();
    const conversationId = sessionId && deps.conversationOf(sessionId);
    return conversationId ? { ...task, conversationId } : task;
  };
  return {
    /** Finished Tasks need nobody, so they are not read any further. */
    live: (request: Request): TaskWithChat[] =>
      deps
        .tasks()
        .filter(
          (task) =>
            task.status !== 'done' &&
            task.status !== 'canceled' &&
            deps.mayRead(request, task.id),
        )
        .map(withChat),
    read: (request: Request, taskId: string): TaskWithChat | undefined => {
      const task = deps.task(taskId);
      return task && deps.mayRead(request, taskId) ? withChat(task) : undefined;
    },
  };
}
