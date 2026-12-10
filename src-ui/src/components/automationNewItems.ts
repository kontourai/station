import type { AutomationChatHold } from '@kontourai/station-contracts/automation';
import { isTaskSessionIdShape } from '@kontourai/station-contracts/task-graph';
import { resolveApiBase } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  readSessionAutomationHold,
} from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { createContext, useContext } from 'react';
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
 * engine or a reset): the rule's approval and budget apply to the chat it
 * started.
 */
export const AUTOMATION_TASK_SUCCESSOR_REASON =
  'An automation started this Task, so its work stays in this chat.';

const NEITHER: AutomationChatHold = { ruleStarted: false, held: false };

/**
 * #5869: what the chat's own Station says about one of its Sessions: whether
 * an automation rule started its Task (`ruleStarted`: no other Agent,
 * engine, reset or successor chat), and whether its content stays in it
 * (`held`: no fork, side chat, resend, new chat, new Task, Add to Task, Save
 * to Project or share link). The server refuses the same actions whatever
 * any preview says; this read only keeps the menus to what it allows. Until
 * it answers, or if it fails, nothing is withheld and the server's refusal
 * explains itself.
 */
export function useAutomationChatHold(
  sessionId: string | undefined,
  connection: {
    apiBase?: string;
    requestScope?: ApiRequestScope;
    /** The caller knows this Session is its Task's own chat. */
    taskBound?: boolean;
  },
): AutomationChatHold {
  const { apiBase, requestScope, taskBound = false } = connection;
  // Only a Task's dispatched Session can be one a rule started: an ordinary
  // chat, which the client can tell from its id, is never read.
  const taskSession =
    sessionId !== undefined && (taskBound || isTaskSessionIdShape(sessionId));
  const hold = useQuery({
    queryKey: [
      'automation-chat-hold',
      apiBase ?? 'default',
      requestScope?.authorityKey ?? null,
      sessionId,
    ],
    enabled: taskSession,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      readSessionAutomationHold(await resolveApiBase(apiBase), sessionId!, {
        ...(requestScope ? { requestScope } : {}),
        signal,
      }),
  });
  return (taskSession ? hold.data : undefined) ?? NEITHER;
}

/**
 * #5869: whether the chat on screen holds its content. A message's own
 * actions (Add to Task, Share) read it, so the chat decides once.
 */
export const AutomationChatHeldContext = createContext(false);

export function useAutomationChatHeld(): boolean {
  return useContext(AutomationChatHeldContext);
}
