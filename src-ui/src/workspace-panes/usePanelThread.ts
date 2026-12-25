import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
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
  /** The chats could not be read, so nobody can say where this one works. */
  failed: { error: unknown; retry: () => void } | null;
}

/**
 * A chat that has just started is not in the list for a moment. Some are never
 * in it, such as an old conversation nobody continued; those work in the
 * Project's folder, once it is clear that they aren't only late.
 */
const LATE_MS = 5_000;

function useLate(conversationId: string | null, unlisted: boolean): boolean {
  const [given, setGiven] = useState<string | null>(null);
  useEffect(() => {
    if (!unlisted) return;
    const timer = setTimeout(() => setGiven(conversationId), LATE_MS);
    return () => clearTimeout(timer);
  }, [conversationId, unlisted]);
  return unlisted && given !== conversationId;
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
        listed: own.length > 0,
        projectSlug: own.find((session) => session.projectSlug)?.projectSlug,
        folder: conversationWorkplace(own, conversationId)?.folder,
      };
    },
    [conversationId],
  );
  const { data, error, isPending, refetch } = useOrchestrationSessionsQuery({
    select,
    enabled: conversationId !== null,
  });
  const late = useLate(conversationId, data?.listed === false);
  return conversationId
    ? {
        conversationId,
        projectSlug: data?.projectSlug ?? null,
        folder: data?.folder ?? null,
        pending: isPending || late,
        failed: error && !data ? { error, retry: () => void refetch() } : null,
      }
    : null;
}

/** THE chat a tool works for, or null when it works for the Project. */
export function usePanelThread(): OpenChat | null {
  const chat = useOpenChat();
  return useContext(PanesBesideChatContext) ? chat : null;
}
