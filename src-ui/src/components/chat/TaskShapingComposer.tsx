import { useEffect, useEffectEvent, useRef } from 'react';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { chatBelongsToStation } from '../../connections/station-state';
import { useActiveChatActions } from '../../contexts/ActiveChatsContext';
import { useAgents } from '../../contexts/AgentsContext';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { useNavigation } from '../../contexts/NavigationContext';
import { navigationStore } from '../../contexts/navigation-store';
import { toastStore } from '../../contexts/ToastContext';
import {
  useOpenConversation,
  useSendMessage,
} from '../../hooks/useActiveChatSessions';
import { TASK_SHAPING_INSTRUCTION } from '../../lib/task-shaping';
import { resolveAgentExecution } from '../../utils/execution';
import { StationUiError } from '../../utils/StationUiError';
import {
  describeFailedAction,
  describeStationFailure,
} from '../../utils/stationFailure';
import type { TaskShapingOperation } from './DeferredTaskShapingHost';

export function TaskShapingController({
  operation,
}: {
  operation: TaskShapingOperation;
}) {
  const { apiBase } = useApiBase();
  const authority = useHostRequestAuthorityScope();
  const agents = useAgents();
  const send = useSendMessage(apiBase);
  const openConversation = useOpenConversation(apiBase);
  const { updateChat, removeChat } = useActiveChatActions();
  const navigation = useNavigation();

  const started = useRef<TaskShapingOperation | null>(null);
  const start = useEffectEvent(async (current: TaskShapingOperation) => {
    const request = current.request;
    const isCurrent = () =>
      current.isCurrent() &&
      authority?.authorityKey === current.authority.authorityKey &&
      apiBase === current.authority.apiBase;
    let provisional: string | undefined;
    let provisionalDraft: ReturnType<
      typeof activeChatsStore.captureComposerDraft
    > = null;
    let adopted = false;
    let unsubscribeAdoption: (() => void) | undefined;
    const cleanup = (key: string) => {
      if (provisional !== key) return;
      const state = navigationStore.getSnapshot();
      const chat = activeChatsStore.getSnapshot()[key];
      if (
        current.authority.isCurrent() &&
        !adopted &&
        provisionalDraft?.isCurrent() &&
        state.activeChat !== key &&
        state.activeChat !== chat?.conversationId &&
        state.activeChat !== chat?.currentSessionId &&
        (!chat?.conversationId ||
          state.activeConversation !== chat.conversationId)
      )
        removeChat(key);
      provisional = undefined;
    };
    try {
      if (!isCurrent()) return;
      const source = request.source;
      if (source) {
        let entry = Object.entries(activeChatsStore.getSnapshot()).find(
          ([key, chat]) =>
            chatBelongsToStation(chat) &&
            (key === source.sessionId ||
              chat.currentSessionId === source.sessionId ||
              (source.conversationId &&
                chat.conversationId === source.conversationId)),
        );
        if (!entry && source.conversationId && source.agentSlug) {
          const existingChats = activeChatsStore.getSnapshot();
          const sourceAgent = agents.find(
            (agent) => agent.slug === source.agentSlug,
          );
          const key = await openConversation(
            source.conversationId,
            source.agentSlug,
            source.agentName ?? source.agentSlug,
            request.projectSlug,
            undefined,
            sourceAgent ? resolveAgentExecution(sourceAgent) : undefined,
            undefined,
            false,
            {
              initialized: (key) => {
                if (existingChats[key]) return;
                provisional = key;
                provisionalDraft = activeChatsStore.captureComposerDraft(key);
                const rememberAdoption = () => {
                  const state = navigationStore.getSnapshot();
                  const chat = activeChatsStore.getSnapshot()[key];
                  if (
                    state.activeChat === key ||
                    state.activeChat === chat?.conversationId ||
                    state.activeChat === chat?.currentSessionId ||
                    (chat?.conversationId &&
                      state.activeConversation === chat.conversationId)
                  )
                    adopted = true;
                };
                const unsubscribe = navigationStore.subscribe(rememberAdoption);
                const dispose = () => {
                  rememberAdoption();
                  cleanup(key);
                  unsubscribe();
                };
                current.signal.addEventListener('abort', dispose, {
                  once: true,
                });
                unsubscribeAdoption = () => {
                  dispose();
                  current.signal.removeEventListener('abort', dispose);
                };
                rememberAdoption();
              },
              current: isCurrent,
              cleanup,
            },
          );
          if (key) {
            const chat = activeChatsStore.getSnapshot()[key];
            if (chat) entry = [key, chat];
          }
        }
        if (!isCurrent() || !current.beforeFocus()) {
          if (provisional) cleanup(provisional);
          return;
        }
        if (!entry)
          throw new StationUiError(
            'Open this conversation in chat, then choose Make this a Task.',
          );
        const [key, chat] = entry;
        const agent = chat.agentSlug;
        if (!agent)
          throw new StationUiError('The conversation has no selected Agent.');
        provisional = undefined;
        navigation.setActiveChat(key);
        showChatPageOrDock(() => navigation.setDockState(true, true));
        updateChat(key, { taskShaping: true });
        const focusedMessage = chat.messages?.find((message) =>
          source.turnId
            ? message.role === 'assistant' && message.turnId === source.turnId
            : source.eventId
              ? message.sourceEventId === source.eventId
              : false,
        );
        const excerpt =
          source.excerpt ??
          (typeof focusedMessage?.content === 'string'
            ? focusedMessage.content
            : undefined);
        const sent = await send(
          key,
          agent,
          chat.conversationId,
          'Shape this conversation into a Task.',
          [],
          `${TASK_SHAPING_INSTRUCTION}${excerpt ? `\nFocus on this excerpt from the conversation:\n> ${excerpt.slice(0, 2000).replaceAll('\n', '\n> ')}` : ''}`,
          undefined,
          { preserveComposer: true, queueOnBusy: true },
        );
        if (!isCurrent()) return;
        if (sent === false)
          throw new StationUiError(
            'The shaping message could not be sent. Inspect the chat for its delivery status.',
          );
      }
    } catch (error) {
      if (isCurrent())
        toastStore.show(
          describeFailedAction(
            "Couldn't start shaping this Task.",
            describeStationFailure(error),
          ),
          { tone: 'error' },
        );
    } finally {
      unsubscribeAdoption?.();
      current.finish();
    }
  });
  useEffect(() => {
    if (started.current === operation) return;
    started.current = operation;
    void start(operation);
  }, [operation]);
  return null;
}
