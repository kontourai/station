import { useCallback } from 'react';
import type { StationConnection } from '../connections/station-connection';
import { chatBelongsToStation } from '../connections/station-state';
import { useActiveChatActions } from '../contexts/ActiveChatsContext';
import type { AgentData } from '../contexts/AgentsContext';
import { useApiBase } from '../contexts/ApiBaseContext';
import { activeChatDurableId } from '../contexts/active-chats-state';
import { useNavigation } from '../contexts/NavigationContext';
import { stationHistoryActive } from '../contexts/station-history-bridge';
import { useDismissPhoneLayer } from '../contexts/useDismissPhoneLayer';
import type { FileAttachment } from '../types';
import {
  type ChatExecutionMetadata,
  type EffectiveModelSource,
  resolveAgentExecution,
} from '../utils/execution';
import { reopenedSessionExecution } from './reopenedSessionExecution';
import {
  useCreateChatSession,
  useOpenConversation,
} from './useActiveChatSessions';
import { useIsMobile } from './useIsMobile';

// Focus adopts cleanup ownership without invalidating healthy hydration.
const hydratingTabs = new Map<string, symbol>();

interface DerivedSession {
  stationBinding?: StationConnection['binding'];
  stationBindingInvalid?: boolean;
  peerChat?: unknown;
  peerChatInvalid?: boolean;
  id: string;
  conversationId?: string;
  agentSlug: string;
}

interface UseChatDockActionsOptions {
  sessions: DerivedSession[];
  agents: AgentData[];
  activeSessionId: string | null;
  setActiveSessionId: (id: string | null) => void;
  onSelectChat?: (
    id: string | null,
    history?: 'replace' | 'replace-empty',
  ) => void;
}

export interface OpenConversationOptions
  extends Pick<
    ChatExecutionMetadata,
    'requestedModel' | 'requestedProviderOptions'
  > {
  projectSlug?: string;
  projectName?: string;
  model?: string;
  acceptedModel?: string;
  revealDock?: boolean;
  replaceChatHistory?: boolean;
  conversationUpdatedAt?: string;
  modelSource?: EffectiveModelSource;
  defaultModel?: string;
  defaultModelSource?: EffectiveModelSource;
  providerOptions?: Record<string, unknown>;
  providerId?: string;
  providerType?: string;
  /** Fetch the deterministic copied transcript of a newly replay-seeded fork. */
  hydrateMessages?: boolean;
  connection?: StationConnection;
  /** Cancels only client hydration/focus; server idempotency owns request retry. */
  signal?: AbortSignal;
  /** Synchronous route commit immediately before focus; false cancels reentry. */
  beforeFocus?: () => boolean;
  isCurrent?: () => boolean;
}

export function useChatDockActions({
  sessions,
  agents,
  activeSessionId,
  setActiveSessionId,
  onSelectChat,
}: UseChatDockActionsOptions) {
  const { apiBase } = useApiBase();
  const {
    lastDockMaximized,
    setDockState,
    setActiveChat: setDockChat,
  } = useNavigation();
  const setActiveChat = useCallback(
    (id: string | null, history?: 'replace' | 'replace-empty') => {
      if (onSelectChat) onSelectChat(id, history);
      else if (id && history === undefined && stationHistoryActive())
        setDockChat(id, 'visit');
      else setDockChat(id);
    },
    [onSelectChat, setDockChat],
  );
  const isMobile = useIsMobile();
  const dismissPhoneLayer = useDismissPhoneLayer();
  const { updateChat, removeChat } = useActiveChatActions();
  const createChatSession = useCreateChatSession();
  const openConversationAction = useOpenConversation(apiBase);

  const focusSession = useCallback(
    (sessionId: string, revealDock = true, replaceChatHistory = false) => {
      hydratingTabs.delete(sessionId);
      setActiveSessionId(sessionId);
      // archive#3782: the chat's durable identity, never `null` — focusing a
      // chat that has not been promoted to a conversation yet must still leave
      // `?chat=` pointing at something the dock can resolve (its session id,
      // which `useChatDockActiveChatSync` matches on).
      setActiveChat(
        activeChatDurableId(
          sessionId,
          sessions.find((session) => session.id === sessionId),
        ),
        replaceChatHistory ? 'replace' : undefined,
      );
      // Restore the dock's last stated maximize preference, not the
      // momentarily-live `isDockMaximized` — a round trip through a closed
      // dock (e.g. revealing Activity for a delegated task) always
      // clears the URL's `maximize` flag by design, so reading the live
      // value here would silently drop a maximized dock back to normal size
      // on return instead of restoring it.
      // Phone: continue/resume is a destination, not a half-sheet over Home.
      if (revealDock) {
        dismissPhoneLayer();
        setDockState(true, isMobile ? true : lastDockMaximized);
      }
    },
    [
      sessions,
      setActiveSessionId,
      setActiveChat,
      setDockState,
      lastDockMaximized,
      isMobile,
      dismissPhoneLayer,
    ],
  );

  const removeSession = useCallback(
    (sessionId: string) => {
      hydratingTabs.delete(sessionId);
      removeChat(sessionId);
      if (activeSessionId === sessionId) {
        const remaining = sessions.filter((s) => s.id !== sessionId);
        const next = remaining[remaining.length - 1] ?? null;
        setActiveSessionId(next?.id ?? null);
        setActiveChat(
          next
            ? (next.conversationId ?? (onSelectChat ? next.id : null))
            : null,
          'replace',
        );
      }
    },
    [
      removeChat,
      activeSessionId,
      sessions,
      setActiveSessionId,
      setActiveChat,
      onSelectChat,
    ],
  );

  const openChatForAgent = useCallback(
    (
      agent: AgentData,
      projectSlug?: string,
      projectName?: string,
      initialMessage?: string,
      modelOverride?: string,
      modelSource?: EffectiveModelSource,
      defaultModel?: string,
      defaultModelSource?: EffectiveModelSource,
      providerOptions?: Record<string, unknown>,
      revealDock = true,
      initialAttachments?: FileAttachment[],
      providerId?: string,
      providerType?: string,
      executionAgent?: AgentData,
      expectedDefinitionFingerprint?: string,
      executionOnCurrentStation?: boolean,
      { activate }: { activate?: false } = {},
    ) => {
      const execution = {
        ...resolveAgentExecution(executionAgent ?? agent),
        ...(executionOnCurrentStation
          ? { executionOnCurrentStation: true }
          : {}),
        ...(executionAgent
          ? {
              executionAgentId: executionAgent.slug,
              expectedDefinitionFingerprint,
            }
          : {}),
      };
      const sessionExecution =
        modelOverride || providerOptions || providerId
          ? {
              ...execution,
              model: modelOverride,
              modelSource,
              ...(modelOverride !== undefined
                ? {
                    requestedModel: modelOverride,
                    requestedModelSource:
                      modelSource ?? ('session override' as const),
                  }
                : {}),
              ...(providerOptions !== undefined
                ? { requestedProviderOptions: providerOptions }
                : {}),
              defaultModel,
              defaultModelSource,
              providerOptions: providerOptions ?? execution.providerOptions,
              ...(providerId
                ? {
                    providerId,
                    defaultProviderId:
                      execution.defaultProviderId ?? execution.providerId,
                    provider: providerType as ChatExecutionMetadata['provider'],
                  }
                : {}),
            }
          : execution;
      const sessionId = createChatSession(
        agent.slug,
        agent.name,
        undefined,
        projectSlug,
        projectName,
        sessionExecution,
      );
      if (activate !== false) {
        setActiveSessionId(sessionId);
        setActiveChat(sessionId, 'replace-empty');
      }
      if (activate !== false && revealDock) {
        dismissPhoneLayer();
        setDockState(true, lastDockMaximized);
      }
      if (initialMessage?.trim() || initialAttachments?.length) {
        updateChat(sessionId, {
          ...(initialMessage?.trim() ? { input: initialMessage } : {}),
          ...(initialAttachments?.length
            ? { attachments: initialAttachments }
            : {}),
        });
      }
      return sessionId;
    },
    [
      createChatSession,
      setActiveSessionId,
      setActiveChat,
      setDockState,
      lastDockMaximized,
      updateChat,
      dismissPhoneLayer,
    ],
  );

  const openConversation = useCallback(
    async (
      conversationId: string,
      agentSlug: string,
      options: OpenConversationOptions = {},
    ) => {
      if (options.signal?.aborted) return false;
      // archive#801: report whether the conversation could actually be
      // opened. Its owning agent can legitimately no longer exist — deleting
      // an agent leaves its conversations on disk — and a silent no-op here
      // strands the caller's `activeChat` pointing at a chat that will never
      // render.
      const agent = agents.find((a) => a.slug === agentSlug);
      if (!agent) return false;

      const existing = sessions.find(
        (s) =>
          s.conversationId === conversationId &&
          chatBelongsToStation(s, options.connection),
      );
      if (existing) {
        if (options.signal?.aborted) return false;
        if (options.beforeFocus && !options.beforeFocus()) return false;
        focusSession(
          existing.id,
          options.revealDock ?? true,
          options.replaceChatHistory,
        );
        return true;
      }

      const agentExecution = resolveAgentExecution(agent);
      // Reopening with no known model must seed NO model, not the agent
      // default. `resolveAgentExecution` fills `model` from the agent's own
      // default, so the composer showed that until an orchestration snapshot
      // corrected it — and a send inside that window dispatched
      // `override: <agent default>`, a model the user never chose for this
      // conversation. On an engine that cannot take a per-turn override that
      // is an error for someone else's choice; on one that can, it silently
      // switches the model mid-conversation and the per-turn provenance
      // faithfully records a switch the user never made (archive#3165).
      //
      // Unset is honest: resolveTurnModel treats a missing model as
      // engine-selected and sends no override at all.
      const reopenedExecution = reopenedSessionExecution(
        agentExecution,
        options.acceptedModel ?? options.model,
        options.modelSource ??
          (options.acceptedModel ? 'session override' : 'runtime'),
      );
      const sessionExecution =
        options.providerId || options.providerType || options.providerOptions
          ? {
              ...reopenedExecution,
              defaultModel: options.defaultModel,
              defaultModelSource: options.defaultModelSource,
              providerOptions:
                options.providerOptions ?? agentExecution.providerOptions,
              ...(options.providerId || options.providerType
                ? {
                    ...(options.providerId
                      ? { providerId: options.providerId }
                      : {}),
                    defaultProviderId:
                      agentExecution.defaultProviderId ??
                      agentExecution.providerId,
                    ...(options.providerType
                      ? {
                          provider:
                            options.providerType as ChatExecutionMetadata['provider'],
                        }
                      : {}),
                  }
                : {}),
            }
          : reopenedExecution;
      const owner = Symbol();
      let createdId: string | undefined;
      const ownsTab = () =>
        createdId !== undefined && hydratingTabs.get(createdId) === owner;
      const cleanup = (id: string) => {
        if (ownsTab()) removeChat(id);
      };
      const sessionId = await openConversationAction(
        conversationId,
        agentSlug,
        agent.name,
        options.projectSlug,
        options.projectName,
        {
          ...sessionExecution,
          ...(options.requestedModel !== undefined
            ? {
                requestedModel: options.requestedModel,
                requestedModelSource: 'session override' as const,
              }
            : {}),
          ...(options.requestedProviderOptions !== undefined
            ? {
                requestedProviderOptions: options.requestedProviderOptions,
              }
            : {}),
        },
        options.conversationUpdatedAt,
        options.hydrateMessages,
        {
          initialized: (id) => {
            createdId = id;
            hydratingTabs.set(id, owner);
          },
          current: () =>
            !options.signal?.aborted && options.isCurrent?.() !== false,
          cleanup,
        },
        ...(options.connection ? [options.connection] : []),
      );
      const stillOwned = ownsTab();
      if (stillOwned && createdId) hydratingTabs.delete(createdId);
      // archive#1312: `null` means the conversation's messages
      // failed to fetch (agent exists, but the fetch 404'd/errored) —
      // `useOpenConversation` already tore the just-created tab back down.
      // Report failure the same way a missing agent does, rather than
      // silently landing on a permanently empty tab.
      if (sessionId === null) return false;
      if (options.signal?.aborted) {
        if (stillOwned) removeChat(sessionId);
        return false;
      }
      if (options.beforeFocus && !options.beforeFocus()) {
        if (stillOwned && options.isCurrent?.() === false)
          removeChat(sessionId);
        return false;
      }
      setActiveSessionId(sessionId);
      setActiveChat(
        conversationId,
        options.replaceChatHistory ? 'replace' : undefined,
      );
      if (options.revealDock ?? true) {
        dismissPhoneLayer();
        setDockState(true, isMobile);
      }
      return true;
    },
    [
      agents,
      sessions,
      focusSession,
      openConversationAction,
      removeChat,
      setActiveSessionId,
      setActiveChat,
      setDockState,
      isMobile,
      dismissPhoneLayer,
    ],
  );

  return {
    focusSession,
    removeSession,
    openChatForAgent,
    openConversation,
  };
}
