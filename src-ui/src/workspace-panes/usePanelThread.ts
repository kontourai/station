import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import {
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { useConversationPointRead } from '../components/chat-dock/useSideChatRelation';
import { chatBelongsToStation } from '../connections/station-state';
import { activeChatHasWork } from '../contexts/active-chats-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import { useNavigation } from '../contexts/NavigationContext';
import { uniqueChatKey } from './agents/childWorkSelectors';
import { conversationWorkplace } from './conversationWorkplace';
import { PanesBesideChatContext } from './panesBesideChatContext';

export interface OpenChat {
  conversationId: string;
  /** Null until Station has listed the chat, or when it has no Project. */
  projectSlug: string | null;
  /** Where the chat works; null until it has worked anywhere. */
  folder: string | null;
  /** Not known yet what this chat is: nothing may act for it. */
  pending: boolean;
  /**
   * An old conversation kept as a file, or a fork nobody has continued:
   * Station knows it, and it never worked in a folder of its own.
   */
  kept: boolean;
  /** It runs on another computer, and so are its files. */
  elsewhere: boolean;
  /** Before its first message, or a replay: it has no folder of its own yet. */
  onlyHere: boolean;
  /**
   * Still not known, and worth saying: the chats could not be read, or this
   * one isn't among them. `error` is null for the second.
   */
  unknown: { error: unknown; retry: () => void } | null;
}

/**
 * What this page knows about a chat that Station will never list. `elsewhere`:
 * it runs on another computer. `only-here`: before its first message, or as a
 * replay, it has not worked in any folder. A word, not the chat, so an answer
 * that streams in doesn't draw the tools again.
 */
function chatOffTheList(
  conversationId: string | null,
): 'elsewhere' | 'only-here' | undefined {
  if (!conversationId) return undefined;
  const chats = activeChatsStore.getSnapshot();
  const chat = chats[uniqueChatKey(chats, conversationId) ?? ''];
  if (!chat) return undefined;
  if (!chatBelongsToStation(chat)) return 'elsewhere';
  return chat.replay !== undefined ||
    !(chat.orchestrationSessionStarted || activeChatHasWork(chat))
    ? 'only-here'
    : undefined;
}

/** A chat that has just started is missing from the list for a moment. */
const LATE_MS = 5_000;

function usePassed(conversationId: string | null, waiting: boolean): boolean {
  const [passed, setPassed] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) {
      setPassed(null);
      return;
    }
    const timer = setTimeout(() => setPassed(conversationId), LATE_MS);
    return () => clearTimeout(timer);
  }, [conversationId, waiting]);
  return waiting && passed === conversationId;
}

/** Asking again clears the error meanwhile; what is said stays until an answer. */
function useKept(error: unknown, answered: boolean): unknown {
  const [kept, setKept] = useState<unknown>(null);
  useEffect(() => {
    if (answered) setKept(null);
    else if (error) setKept(error);
  }, [answered, error]);
  return answered ? null : (error ?? kept);
}

/**
 * The chat a person has open, also while the dock is folded: folding must not
 * change where a tool that stays on the screen acts. Null once no chat is open
 * (closed, or only the list is shown).
 */
export function useOpenChat(): OpenChat | null {
  const conversationId = useNavigation((state) => state.activeChat);
  const offTheList = useSyncExternalStore(activeChatsStore.subscribe, () =>
    chatOffTheList(conversationId),
  );
  const elsewhere = offTheList === 'elsewhere';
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
  const { data, error, refetch } = useOrchestrationSessionsQuery({
    select,
    enabled: conversationId !== null,
  });
  // "Not in the list" is not "has no copy". Station can say that a chat never
  // had a Session; any other is one it hasn't listed yet, and until then
  // nobody can say where it works.
  const listed = data?.listed === true;
  const missingFromList = data?.listed === false && !offTheList;
  const lookup = useConversationPointRead({
    enabled: missingFromList,
    apiBase: undefined,
    conversationId: conversationId ?? undefined,
  });
  const kept = missingFromList && lookup.data?.source === 'store';
  const missing = usePassed(conversationId, missingFromList);
  const failure = useKept(error, data !== undefined);
  const known = listed || kept || offTheList !== undefined;
  const unknown = !known && (failure !== null || missing);
  return conversationId
    ? {
        conversationId,
        // A chat here can have the same id as one on another computer.
        projectSlug: elsewhere
          ? null
          : (data?.projectSlug ?? lookup.data?.projectSlug ?? null),
        folder: elsewhere ? null : (data?.folder ?? null),
        pending: !known && !unknown,
        kept,
        elsewhere,
        onlyHere: offTheList === 'only-here',
        unknown: unknown
          ? {
              error: failure,
              retry: () => {
                void refetch();
                if (missing) void lookup.refetch();
              },
            }
          : null,
      }
    : null;
}

/** THE chat a tool works for, or null when it works for the Project. */
export function usePanelThread(): OpenChat | null {
  const chat = useOpenChat();
  return useContext(PanesBesideChatContext) ? chat : null;
}
