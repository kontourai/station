import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import {
  type StationStateSource,
  stationPartitionKey,
} from '../connections/station-state';
import type { ChatUIState } from '../contexts/active-chats-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import { backgroundTasksStore } from '../contexts/background-tasks-store';
import {
  childWorkGlobalStore,
  type GlobalChildWorkState,
} from '../contexts/child-work-global-store';
import {
  agentCounts,
  delegateAttention,
} from '../workspace-panes/agents/chatRollup';
import {
  type ChildWorkSelectorInput,
  selectChatChildWork,
  uniqueChatKey,
} from '../workspace-panes/agents/childWorkSelectors';
import { withReportedChildWork } from '../workspace-panes/agents/reportedChildWork';
import { useChatBackgroundTasks, useChatStoreKey } from './useBackgroundTasks';

/**
 * The chat facts the selectors read, as a value that changes only when THEY
 * change — the chat store notifies on every streamed token, and the pane must
 * not re-derive on each one.
 */
function chatIndexSignature(chats: Record<string, ChatUIState>): string {
  return Object.entries(chats)
    .map(([key, chat]) =>
      [
        key,
        chat.currentSessionId ?? '',
        chat.conversationId ?? '',
        chat.orchestrationProvider ?? '',
        chat.title ?? '',
        chat.projectName ?? '',
      ].join('\u0000'),
    )
    .join('\u0001');
}

const readChatIndexSignature = () =>
  chatIndexSignature(activeChatsStore.getSnapshot());

/** This Station's partition of the window-wide child-work registry (D1). */
function useChildWorkPartition(apiBase: string): GlobalChildWorkState {
  const read = useCallback(
    () => childWorkGlobalStore.getPartition(apiBase),
    [apiBase],
  );
  return useSyncExternalStore(childWorkGlobalStore.subscribe, read, read);
}

export function useChatAgents(
  chatId: string | null,
  sessions: readonly OrchestrationSessionSummary[],
  source: StationStateSource,
  includeJobs = false,
) {
  const station = typeof source === 'object' ? source : undefined;
  const chatKey = useChatStoreKey(chatId, station);
  const tools = useChatBackgroundTasks(chatKey, source);
  const global = useChildWorkPartition(stationPartitionKey(source));
  const readTasks = useCallback(
    () => backgroundTasksStore.getSnapshot(source),
    [source],
  );
  const tasks = useSyncExternalStore(
    backgroundTasksStore.subscribe,
    readTasks,
    readTasks,
  );
  const chatSignature = useSyncExternalStore(
    activeChatsStore.subscribe,
    readChatIndexSignature,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: chatSignature is the change signal for the chat-store reads below.
  const input = useMemo<ChildWorkSelectorInput>(() => {
    const chats = activeChatsStore.forStation(station).getSnapshot();
    const sessionIndex = new Map(
      sessions.map((session) => [session.threadId, session]),
    );
    return {
      entries: [
        ...Object.values(tasks.entries),
        ...tools.running,
        ...tools.finished,
      ],
      attentionOf: (id, card) => delegateAttention(card, sessionIndex.get(id)),
      sessions,
      // The same merge the status pill reads, so the two never disagree.
      engine: withReportedChildWork(global.registry, sessions),
      settledObservedAt: global.settledObservedAt,
      delegateParentOf: (threadId: string) => tasks.delegateParents[threadId],
      // Declines an ambiguous match (R-B) rather than taking the first chat.
      chatKeyFor: (threadId: string) => uniqueChatKey(chats, threadId),
      chatFacts: (chatKey: string) => {
        const chat = chats[chatKey];
        return {
          provider: chat?.orchestrationProvider,
          title: chat?.title,
          project: chat?.projectName,
        };
      },
      reporterChatOf: (threadId: string) => tasks.providerReporters?.[threadId],
      toolCallStartedAt: (toolCallId: string) =>
        tasks.entries[toolCallId]?.startedAt,
    };
  }, [sessions, global, tasks, chatSignature, station, tools]);
  const view = useMemo(
    () =>
      chatKey
        ? selectChatChildWork(input, chatKey, includeJobs)
        : { running: [], finished: [] },
    [input, chatKey, includeJobs],
  );
  const counts = useMemo(
    () => agentCounts([...view.running, ...view.finished]),
    [view],
  );
  return { view, counts, input, global, chatKey, tools };
}

export function useChatAgentCounts(
  chatId: string | null,
  source: StationStateSource,
  sessions: readonly OrchestrationSessionSummary[],
) {
  return useChatAgents(chatId, sessions, source).counts;
}
