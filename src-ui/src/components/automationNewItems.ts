import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';

/** The Station-wide preview for new issue and pull request triggers. */
export const GITHUB_AUTOMATION_NEW_ITEMS_PREVIEW =
  'github-automation-new-items';

/**
 * #5869: whether the new issue and pull request triggers preview is on.
 * Everything those triggers add on screen reads this; with it off, every
 * surface is as it was before them.
 */
export function useAutomationNewItemsEnabled(): boolean {
  return useSurfaceVisibilityFlags().has(GITHUB_AUTOMATION_NEW_ITEMS_PREVIEW);
}

/**
 * #5869: why a chat of a Task an automation rule started offers nothing
 * that continues its work in another conversation (another Agent, another
 * engine, a reset, a fork, a resend or a side chat). Station runs no turn
 * in such a successor, so the action would only fail.
 */
export const AUTOMATION_TASK_SUCCESSOR_REASON =
  'An automation started this Task, so its work stays in this chat.';

/** Whether a chat belongs to a Task that an automation rule started. */
export function isAutomationRuleTaskChat(
  tasks:
    | readonly Readonly<{
        id: string;
        createdBy?: string;
        sessionId?: string;
      }>[]
    | undefined,
  chat: Readonly<{
    sessionIds: readonly (string | undefined)[];
    taskId?: string;
  }>,
): boolean {
  return (tasks ?? []).some(
    (task) =>
      task.createdBy === 'automation-rule' &&
      ((chat.taskId !== undefined && task.id === chat.taskId) ||
        (task.sessionId !== undefined &&
          chat.sessionIds.includes(task.sessionId))),
  );
}
