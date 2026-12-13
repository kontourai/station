import { useQueryClient } from '@kontourai/station-sdk';
import { useCallback } from 'react';
import { showChatPageOrDock } from '../app-shell/chat-placement';
import type { StationConnection } from '../connections/station-connection';
import { stationStateKey } from '../connections/station-state';
import { useActiveChatActions } from '../contexts/ActiveChatsContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import {
  conversationsStore,
  useConversationActions,
} from '../contexts/ConversationsContext';
import { useNavigationActions } from '../contexts/NavigationContext';
import { TASK_SHAPING_INSTRUCTION } from '../lib/task-shaping';
import type { ChatExecutionMetadata } from '../utils/execution';
import { deriveLatestPlanArtifactFromMessages } from '../utils/planArtifacts';
import { rehydrateChatSession } from './orchestration/rehydrateChatSession';
import { useSendMessage } from './useActiveChatSessionMessaging';
import {
  type ActiveChatConversationMessage,
  normalizeConversationMessages,
  resolveConversationUpdatedAt,
} from './useActiveChatSessions.helpers';

export function useCreateChatSession() {
  const { initChat } = useActiveChatActions();

  return useCallback(
    (
      agentSlug: string,
      agentName: string,
      title?: string,
      projectSlug?: string,
      projectName?: string,
      execution?: ChatExecutionMetadata,
    ) => {
      const baseId = `${agentSlug}:${Date.now()}`;
      const chats = activeChatsStore.getSnapshot();
      let sessionId = baseId;
      for (let suffix = 2; chats[sessionId]; suffix += 1) {
        sessionId = `${baseId}:${suffix}`;
      }
      initChat(sessionId, {
        agentSlug,
        agentName,
        title: title || 'New chat',
        projectSlug,
        projectName,
        ...execution,
      });
      return sessionId;
    },
    [initChat],
  );
}

/**
 * Resolves the new/reused session id, or `null` when the conversation's
 * messages could not be fetched — archive#1312: `fetchMessages`
 * swallows its own errors and leaves `messages` as `[]`, so without this
 * check a 404/network failure on an otherwise-valid agent+conversation
 * rehydrated into a live, permanently EMPTY chat tab with no visible error,
 * a regression against the pre-archive#1297 always-reveal-Activity fallback
 * for that population. On failure the just-created tab is torn back down
 * (`removeChat`) so the caller's own fallback (`useChatDockActions`'
 * `openConversation` reporting `false` to the row-open policy, which then
 * reveals Activity) is the only visible outcome, not an orphaned tab
 * sitting alongside it.
 */
export function useOpenConversation(apiBase: string) {
  const { initChat, updateChat, removeChat } = useActiveChatActions();
  const { fetchMessages } = useConversationActions();
  // archive#1311: resolves the reopened conversation's real
  // server-side `updatedAt` (an explicit inventory value from row-open paths,
  // then the per-agent cache; no network call of its own — see
  // `resolveConversationUpdatedAt`) so reopening an old, already-read
  // conversation doesn't stamp its messages with "now" and jump it to the
  // top of the inbox.
  const queryClient = useQueryClient();

  return useCallback(
    async (
      conversationId: string,
      agentSlug: string,
      agentName: string,
      projectSlug?: string,
      projectName?: string,
      execution?: ChatExecutionMetadata,
      inventoryUpdatedAt?: string,
      /** A newly replay-seeded fork has copied history before its first execution Session. */
      hydrateMessages = false,
      hydration?: {
        initialized: (id: string) => void;
        current: () => boolean;
        cleanup: (id: string) => void;
      },
      connection?: StationConnection,
    ): Promise<string | null> => {
      // Orchestration events are keyed by provider thread id. Reopening one of
      // those conversations must preserve that identity so recovered events,
      // live SSE frames, and subsequent turns all address the same session.
      if (connection && !connection.isCurrent()) return null;
      const remote = connection && connection.routeKind !== 'host';
      const sessionId = remote
        ? JSON.stringify([stationStateKey(connection.binding), conversationId])
        : execution?.provider
          ? conversationId
          : `${agentSlug}:${Date.now()}`;

      initChat(sessionId, {
        ...(connection ? { stationBinding: connection.binding } : {}),
        agentSlug,
        agentName,
        title: 'New chat',
        conversationId,
        projectSlug,
        projectName,
        ...execution,
        // A newly opened durable Conversation needs the same authority check
        // as a restored tab before the composer may submit its first message.
        conversationOpenPending: true,
        // A replay-seeded fork has a durable Conversation and copied history,
        // but no execution Session until its first divergent turn.
        orchestrationSessionStarted:
          remote || (Boolean(execution?.provider) && !hydrateMessages),
      });

      hydration?.initialized(sessionId);

      if (remote || (execution?.provider && !hydrateMessages)) {
        return sessionId;
      }

      const fetched = await fetchMessages(
        apiBase,
        agentSlug,
        conversationId,
        hydration?.current,
      );
      if (!fetched || hydration?.current() === false) {
        if (hydration) hydration.cleanup(sessionId);
        else removeChat(sessionId);
        return null;
      }

      const key = `messages:${agentSlug}:${conversationId}`;
      const messages = conversationsStore.getSnapshot().messages[key] || [];
      const resolvedConversationUpdatedAt = resolveConversationUpdatedAt(
        queryClient,
        agentSlug,
        conversationId,
        inventoryUpdatedAt,
      );
      const normalizedMessages = normalizeConversationMessages(
        messages as ActiveChatConversationMessage[],
        resolvedConversationUpdatedAt,
      );
      const latestPlanArtifact =
        deriveLatestPlanArtifactFromMessages(normalizedMessages as any) ??
        activeChatsStore.getSnapshot()[sessionId]?.planArtifact ??
        null;
      updateChat(sessionId, {
        messages: normalizedMessages,
        planArtifact: latestPlanArtifact,
      });

      return sessionId;
    },
    [apiBase, fetchMessages, initChat, updateChat, removeChat, queryClient],
  );
}

export function useLaunchChat(apiBase: string) {
  const createChatSession = useCreateChatSession();
  const sendMessage = useSendMessage(apiBase);
  const navigation = useNavigationActions();

  return useCallback(
    async (
      agentSlug: string,
      agentName: string,
      initialMessage?: string,
      projectSlug?: string,
      projectName?: string,
      execution?: ChatExecutionMetadata,
      ambientContext?: string,
      /** #5463: the app that sent this chat, named in its header. */
      sentFromApp?: string,
    ) => {
      const sessionId = createChatSession(
        agentSlug,
        agentName,
        undefined,
        projectSlug,
        projectName,
        execution,
      );

      if (ambientContext?.includes(TASK_SHAPING_INSTRUCTION))
        activeChatsStore.updateChat(sessionId, { taskShaping: true });
      if (sentFromApp) activeChatsStore.updateChat(sessionId, { sentFromApp });
      navigation.setActiveChat(sessionId);
      showChatPageOrDock(() => navigation.setDockState(true));

      if (initialMessage?.trim()) {
        if (ambientContext) {
          await sendMessage(
            sessionId,
            agentSlug,
            undefined,
            initialMessage,
            undefined,
            ambientContext,
          );
        } else {
          await sendMessage(sessionId, agentSlug, undefined, initialMessage);
        }
      }

      return sessionId;
    },
    [createChatSession, navigation, sendMessage],
  );
}

export function useRehydrateSessions(apiBase: string) {
  // archive#1225 resolved HERE (a real hook boundary)
  // and threaded through — `rehydrateChatSession` itself cannot call
  // `useQueryClient`, and dropping this silently regressed the
  // `toolMappings` cache-lookup fallback the pre-extraction inline code had
  // (see `rehydrateChatSession.ts`'s file-header note).
  const queryClient = useQueryClient();

  return useCallback(async () => {
    const allChats = activeChatsStore.getSnapshot();
    for (const [sessionId, chat] of Object.entries(allChats)) {
      // archive#1225: shared with the reconnect-fallback refetch
      // (`snapshotHandlers.ts`'s `applyOrchestrationSnapshot`) via
      // `rehydrateChatSession` — see that module's header for why this is
      // no longer inlined here.
      await rehydrateChatSession(apiBase, sessionId, chat, { queryClient });
    }
  }, [apiBase, queryClient]);
}
