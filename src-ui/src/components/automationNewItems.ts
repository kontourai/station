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

const NOT_HELD: AutomationChatHold = { held: false };

/**
 * A Task's dispatched Session, or a later Session of that conversation
 * (`<root>:session:<id>`): the Sessions a rule starts and continues in.
 */
function taskChatSession(sessionId: string): boolean {
  return isTaskSessionIdShape(sessionId.split(':session:')[0] ?? sessionId);
}

/**
 * #5869: whether the chat's own Station holds one of its Sessions: no fork,
 * side chat, edit and resend, new chat, New Task, Add to Task, share,
 * another Agent, another engine or a reset. Asked for every Session, whatever
 * its id: a continuation or a delegate of a rule's chat has an ordinary id.
 * The server refuses the same actions whatever any preview says; this read
 * only keeps the menus to what it allows. Until it answers, or if it fails,
 * nothing is withheld and the server's refusal explains itself.
 *
 * `taskChatsOnly` is for a list of requests answered away from their chats,
 * where asking about every row's chat would cost a read per row: only a
 * Task's Session and its later Sessions are asked about, so a held chat's
 * delegate shows no note there. Station still refuses what the hold
 * refuses.
 */
export function useAutomationChatHold(
  sessionId: string | undefined,
  connection: {
    apiBase?: string;
    requestScope?: ApiRequestScope;
    taskChatsOnly?: boolean;
  },
): AutomationChatHold {
  const { apiBase, requestScope, taskChatsOnly = false } = connection;
  const asked =
    sessionId !== undefined && (!taskChatsOnly || taskChatSession(sessionId));
  const hold = useQuery({
    queryKey: [
      'automation-chat-hold',
      apiBase ?? 'default',
      requestScope?.authorityKey ?? null,
      sessionId,
    ],
    enabled: asked,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      readSessionAutomationHold(await resolveApiBase(apiBase), sessionId!, {
        ...(requestScope ? { requestScope } : {}),
        signal,
      }),
  });
  return (asked ? hold.data : undefined) ?? NOT_HELD;
}

/**
 * #5869: whether the chat on screen holds its content. A message's own
 * actions (Add to Task, Share) read it, so the chat decides once.
 */
export const AutomationChatHeldContext = createContext(false);

export function useAutomationChatHeld(): boolean {
  return useContext(AutomationChatHeldContext);
}
