import type { AutomationChatHold } from '@kontourai/station-contracts/automation';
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
 * #5869: whether the chat's own Station holds one of its Sessions: no fork,
 * side chat, edit and resend, new chat, New Task, Add to Task, share,
 * another Agent, another engine or a reset. Asked for every Session, whatever
 * its id: a continuation or a delegate of a rule's chat has an ordinary id.
 * The server refuses the same actions whatever any preview says; this read
 * only keeps the menus to what it allows. Until it answers, or if it fails,
 * nothing is withheld and the server's refusal explains itself.
 */
export function useAutomationChatHold(
  sessionId: string | undefined,
  connection: {
    apiBase?: string;
    requestScope?: ApiRequestScope;
  },
): AutomationChatHold {
  const { apiBase, requestScope } = connection;
  const hold = useQuery({
    queryKey: [
      'automation-chat-hold',
      apiBase ?? 'default',
      requestScope?.authorityKey ?? null,
      sessionId,
    ],
    enabled: sessionId !== undefined,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      readSessionAutomationHold(await resolveApiBase(apiBase), sessionId!, {
        ...(requestScope ? { requestScope } : {}),
        signal,
      }),
  });
  return (sessionId !== undefined ? hold.data : undefined) ?? NOT_HELD;
}

/**
 * #5869: whether the chat on screen holds its content. A message's own
 * actions (Add to Task, Share) read it, so the chat decides once.
 */
export const AutomationChatHeldContext = createContext(false);

export function useAutomationChatHeld(): boolean {
  return useContext(AutomationChatHeldContext);
}
