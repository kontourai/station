import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import { createContext, useCallback, useContext } from 'react';
import { useNavigation } from '../contexts/NavigationContext';
import { conversationWorkplace } from './usePanelFolder';

/**
 * Whether a host's panes stand beside a chat: docked in a region, or in Coding
 * around its chat. Panes on a page of their own are the Project's.
 */
export const PanesBesideChatContext = createContext(false);

export interface OpenChat {
  conversationId: string;
  /** Null until Station has listed the chat, or when it has no Project. */
  projectSlug: string | null;
  /** Where the chat works; null until it has worked anywhere. */
  folder: string | null;
  /** Not known yet what this chat is: nothing may act for it. */
  pending: boolean;
}

/**
 * The chat a person has open, also while the dock is folded: folding must not
 * change where a tool that stays on the screen acts. Null once no chat is open
 * (closed, or only the list is shown).
 */
export function useOpenChat(): OpenChat | null {
  const conversationId = useNavigation((state) => state.activeChat);
  const select = useCallback(
    (sessions: OrchestrationSessionSummary[]) => {
      if (!conversationId) return null;
      const own = sessions.filter(
        (session) =>
          session.conversationId === conversationId ||
          session.threadId === conversationId,
      );
      return {
        projectSlug: own.find((session) => session.projectSlug)?.projectSlug,
        folder: conversationWorkplace(own, conversationId)?.folder,
      };
    },
    [conversationId],
  );
  const { data, isPending } = useOrchestrationSessionsQuery({
    select,
    enabled: conversationId !== null,
  });
  return conversationId
    ? {
        conversationId,
        projectSlug: data?.projectSlug ?? null,
        folder: data?.folder ?? null,
        pending: isPending,
      }
    : null;
}

/** THE chat a tool works for, or null when it works for the Project. */
export function usePanelThread(): OpenChat | null {
  const chat = useOpenChat();
  return useContext(PanesBesideChatContext) ? chat : null;
}
