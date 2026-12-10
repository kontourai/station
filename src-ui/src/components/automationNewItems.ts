import {
  type ApiRequestScope,
  useFeaturePreviewsQuery,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';

/** The Station-wide preview for new issue and pull request triggers. */
const GITHUB_AUTOMATION_NEW_ITEMS_PREVIEW = 'github-automation-new-items';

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
 * engine, a reset, a fork, a resend or a side chat): the rule's mandate
 * belongs to the chat it started.
 */
export const AUTOMATION_TASK_SUCCESSOR_REASON =
  'An automation started this Task, so its work stays in this chat.';

/** Whether a chat belongs to a Task that an automation rule started. */
function isAutomationRuleTaskChat(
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

/**
 * #5869: whether a chat belongs to a Task an automation rule started, with
 * the new item preview on. Every surface that offers to continue a chat in
 * another conversation asks this before offering it. A chat on another
 * Station passes its connection, so both reads go to that Station.
 */
export function useAutomationRuleTaskChat(
  chat: {
    sessionIds: readonly (string | undefined)[];
    taskId?: string;
  },
  connection?: { apiBase: string; requestScope?: ApiRequestScope },
): boolean {
  // Same cache entry as the Settings switch for this Station: the local one
  // without a scope, the chat's own Station with one.
  const scope = connection?.requestScope;
  const previews = useFeaturePreviewsQuery(
    scope ? connection?.apiBase : undefined,
    undefined,
    scope,
  );
  const enabled =
    previews.data?.some(
      (preview) =>
        preview.id === GITHUB_AUTOMATION_NEW_ITEMS_PREVIEW && preview.enabled,
    ) === true;
  const tasks = useTasksQuery(undefined, {
    enabled,
    ...(scope ? { requestScope: scope } : {}),
  });
  return enabled && isAutomationRuleTaskChat(tasks.data, chat);
}
