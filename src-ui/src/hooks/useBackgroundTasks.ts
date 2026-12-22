// The Agents view and its badges read the same Station partitions.
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { useCallback, useRef, useSyncExternalStore } from 'react';
import { useOptionalConversationConnection } from '../components/conversation/ConversationConnectionContext';
import {
  type StationStateSource,
  stationPartitionKey,
} from '../connections/station-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import {
  type BackgroundTaskEntry,
  backgroundTasksStore,
  type ChatBackgroundTasksView,
  selectChatBackgroundTasks,
  selectStationProviderItems,
  stationProviderTasks,
} from '../contexts/background-tasks-store';
import { childWorkGlobalStore } from '../contexts/child-work-global-store';
import { withReportedChildWork } from '../workspace-panes/agents/reportedChildWork';

const EMPTY_VIEW: ChatBackgroundTasksView = { running: [], finished: [] };

/**
 * Subscribes to the stores a background-tasks read depends on, holding
 * `apiBase`'s partitions while subscribed.
 */
export function subscribeBackgroundTasks(
  listener: () => void,
  apiBase?: string,
) {
  const unsubscribeTasks = backgroundTasksStore.subscribe(listener);
  const unsubscribeChats = activeChatsStore.subscribe(listener);
  const unsubscribeChildren = childWorkGlobalStore.subscribe(listener);
  const releaseTasks =
    apiBase === undefined
      ? () => {}
      : backgroundTasksStore.retainPartition(apiBase);
  const releaseChildren =
    apiBase === undefined
      ? () => {}
      : childWorkGlobalStore.retainPartition(apiBase);
  return () => {
    unsubscribeTasks();
    unsubscribeChats();
    unsubscribeChildren();
    releaseTasks();
    releaseChildren();
  };
}

/**
 * The `backgroundTasksStore` partition a reader of `source` sees: the
 * conversation's Station when `source` is absent or names that Station's
 * API base, else `source` itself. Events are ingested under the same key
 * (`station ?? apiBase`), so every reader resolves through here.
 */
export function useBackgroundTasksPartition(
  source?: StationStateSource,
): string | undefined {
  const apiBase =
    typeof source === 'object' ? stationPartitionKey(source) : source;
  const target = useOptionalConversationConnection();
  if (target?.station && (apiBase === undefined || apiBase === target.apiBase))
    return stationPartitionKey(target.station);
  return apiBase;
}

function useBackgroundSnapshot<T>(
  apiBase: string | undefined,
  getSnapshot: () => T,
): T {
  const subscribe = useCallback(
    (listener: () => void) => subscribeBackgroundTasks(listener, apiBase),
    [apiBase],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function sameItems<T>(a: readonly T[], b: readonly T[]) {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * This chat's background-tasks view (Running + Finished), or the empty view
 * for a null `chatThreadId` (no chat open) so callers never need a null
 * guard around the trigger badge / sheet content.
 */
export function useChatBackgroundTasks(
  chatThreadId: string | null,
  source?: StationStateSource,
): ChatBackgroundTasksView {
  const apiBase = useBackgroundTasksPartition(source);

  const cacheRef = useRef<{
    chatThreadId: string;
    apiBase: string | undefined;
    tasksState: ReturnType<typeof backgroundTasksStore.getSnapshot>;
    providerItems: ReturnType<typeof selectStationProviderItems> | undefined;
    entries: BackgroundTaskEntry[];
    providerTasks: ReturnType<
      typeof activeChatsStore.getSnapshot
    >[string]['backgroundTasks'];
    view: ChatBackgroundTasksView;
  } | null>(null);

  const getSnapshot = useCallback((): ChatBackgroundTasksView => {
    if (!chatThreadId) return EMPTY_VIEW;
    const tasksState = backgroundTasksStore.getSnapshot(apiBase);
    const providerRegistry =
      apiBase === undefined
        ? undefined
        : childWorkGlobalStore.getPartition(apiBase).registry;
    const last = cacheRef.current;
    const cached =
      last?.chatThreadId === chatThreadId && last.apiBase === apiBase
        ? last
        : undefined;
    const providerItems = providerRegistry
      ? selectStationProviderItems(tasksState, providerRegistry, chatThreadId)
      : undefined;
    const sameProviderItems =
      cached?.providerItems &&
      providerItems &&
      sameItems(cached.providerItems, providerItems);
    const providerTasks =
      apiBase === undefined
        ? activeChatsStore.getSnapshot()[chatThreadId]?.backgroundTasks
        : sameProviderItems
          ? cached?.providerTasks
          : stationProviderTasks(providerItems ?? []);
    if (
      cached &&
      cached.tasksState === tasksState &&
      cached.providerTasks === providerTasks
    ) {
      return cached.view;
    }
    // Provider cards also read their spawning tool's start time.
    const providerToolCallIds = new Set(
      providerTasks?.map((task) => task.toolCallId),
    );
    const entries = Object.values(tasksState.entries).filter(
      (entry) =>
        entry.chatThreadId === chatThreadId ||
        providerToolCallIds.has(entry.id),
    );
    if (
      cached &&
      cached.providerTasks === providerTasks &&
      cached.view.toolHistoryLimited ===
        tasksState.limitedToolChats?.[chatThreadId] &&
      sameItems(cached.entries, entries)
    ) {
      cacheRef.current = {
        ...cached,
        tasksState,
      };
      return cached.view;
    }
    const view = selectChatBackgroundTasks(
      tasksState,
      chatThreadId,
      providerTasks,
    );
    cacheRef.current = {
      chatThreadId,
      apiBase,
      tasksState,
      providerItems,
      entries,
      providerTasks,
      view,
    };
    return view;
  }, [chatThreadId, apiBase]);

  return useBackgroundSnapshot(apiBase, getSnapshot);
}

/**
 * The active-chats STORE KEY a chat id names, or null for no chat.
 *
 * Navigation carries a chat's DURABLE id (`activeChatDurableId` =
 * `conversationId ?? sessionId`), and the store is keyed by the SESSION key
 * a reopen mints (`useActiveChatSessionLifecycle`: `conversationId` when the
 * reopen carries a provider execution, `${agentSlug}:${Date.now()}` when it
 * does not). The two are the same string on one path only, so a reader that
 * hands `navigation.activeChat` straight to `useChatBackgroundTasks` finds
 * nothing for every conversation reopened without an execution — an empty
 * pane beside a badge counting three running tasks.
 *
 * The rule is the store's own (`getChatKeyForExecutionSession`, which
 * `updateChat` already resolves through and which the dock's
 * `useChatDockActiveChatSync` mirrors against the session inventory), not a
 * third copy. An id the store does not know falls through unchanged: a
 * thread that carries entries but no chat still reads its own.
 */
export function useChatStoreKey(chatId: string | null): string | null {
  const station = useOptionalConversationConnection()?.station;
  const getSnapshot = useCallback(
    () =>
      chatId
        ? (activeChatsStore.getChatKeyForExecutionSession(chatId, station) ??
          chatId)
        : null,
    [chatId, station],
  );
  return useSyncExternalStore(
    activeChatsStore.subscribe,
    getSnapshot,
    getSnapshot,
  );
}

export function useChatBackgroundTasksRunningCount(
  chatThreadId: string | null,
  source?: StationStateSource,
  /**
   * The chat's own session record: subagents it reports count even when
   * this window never saw them start (the same merge the status pill and
   * the Agents pane read), so the counts never disagree.
   */
  reported?: Pick<OrchestrationSessionSummary, 'childWork' | 'threadId'> | null,
): number {
  const apiBase = useBackgroundTasksPartition(source);

  const getSnapshot = useCallback(() => {
    if (!chatThreadId) return 0;
    const state = backgroundTasksStore.getSnapshot(apiBase);
    const registry =
      apiBase === undefined
        ? undefined
        : childWorkGlobalStore.getPartition(apiBase).registry;
    const tasks = registry
      ? stationProviderTasks(
          selectStationProviderItems(
            state,
            reported ? withReportedChildWork(registry, [reported]) : registry,
            chatThreadId,
            reported?.threadId,
          ),
        )
      : activeChatsStore.getSnapshot()[chatThreadId]?.backgroundTasks;
    return selectChatBackgroundTasks(state, chatThreadId, tasks).running.length;
  }, [chatThreadId, apiBase, reported]);
  return useBackgroundSnapshot(apiBase, getSnapshot);
}

export function useChatBackgroundTasksLimited(
  chatThreadId: string | null,
  source?: StationStateSource,
): boolean {
  const apiBase = useBackgroundTasksPartition(source);

  const getSnapshot = useCallback(
    () =>
      !!chatThreadId &&
      backgroundTasksStore.getSnapshot(apiBase).limitedToolChats?.[
        chatThreadId
      ] === true,
    [chatThreadId, apiBase],
  );
  return useBackgroundSnapshot(apiBase, getSnapshot);
}
