import {
  applyChildWorkDelta,
  type ChildWorkDelta,
  type ChildWorkItem,
  type ChildWorkRegistryState,
  type ChildWorkSessionView,
  type ChildWorkTerminalDisplayStatus,
  childWorkDisplayStatus,
  childWorkKey,
  childWorkKindOf,
  childWorkSettleFromItem,
  createEmptyChildWorkRegistry,
  forgetChildWorkReporter,
  type SessionChildWork,
} from '@kontourai/station-contracts/child-work';
import {
  type StationStateSource,
  stationPartitionKey,
  stationStateKey,
} from '../../connections/station-state';
import type { ChatBackgroundTask } from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { childWorkGlobalStore } from '../../contexts/child-work-global-store';
import {
  childWorkNoticeKey,
  childWorkSummaryLabel,
} from '../../utils/child-work-display';
import type { OrchestrationEvent } from './types';

/**
 * #2456: the client's child-work registry — the same contract reducer the
 * server folds with, fed by `child-work.updated` events (every engine's live
 * path, Claude's since #2457), by the reconnect snapshot's
 * `childWork.children` view, and — on REPLAY of pre-#2457 history only — by
 * the Claude adapter's legacy `claude-code` `task/registry`/`task/settled`
 * tuples, translated in `extensionHandlers.ts` by the contract's
 * `childWorkDeltaFromLegacyClaudeTaskNotification` (the same function the
 * server projection uses).
 *
 * `ChatUIState.backgroundTasks` stays what every reader already consumes; it
 * is now DERIVED here from the registry's running engine subagents and
 * written only when the registry changed, so the fold is the one source of
 * truth for it and chat-key resolution is untouched.
 *
 * `notReported` is carried but deliberately not rendered (#2456 F8).
 */
type ChatChildWorkPartition = {
  registry: ChildWorkRegistryState;
  reporterChat: Map<string, string>;
  station?: StationStateSource;
};
const partitions = new Map<string, ChatChildWorkPartition>();
const EMPTY_REGISTRY = createEmptyChildWorkRegistry();
/**
 * reporterThreadId → the chat key it resolved to when it last reported. Kept
 * so a chat's removal can forget every reporter that fed it (R5): once the
 * chat is gone its reporters no longer resolve, and a later exit event for
 * them fails the chat guard before any forget can run.
 */
function pruneStationPartitions(source?: StationStateSource): void {
  const current = stationPartitionKey(source);
  for (const [base, partition] of partitions)
    if (
      base !== '' &&
      base !== current &&
      stationStateKey(
        typeof partition.station === 'object'
          ? partition.station.binding
          : undefined,
      ) ===
        stationStateKey(
          typeof source === 'object' ? source.binding : undefined,
        ) &&
      !childWorkGlobalStore.hasPartition(base) &&
      !Object.values(partitions.get(base)?.registry.items ?? {}).some(
        (item) => item.status === 'running',
      )
    )
      partitions.delete(base);
}

/** Read-only view for tests and diagnostics. */
export function childWorkRegistrySnapshot(
  station?: StationStateSource,
): ChildWorkRegistryState {
  return (
    partitions.get(stationPartitionKey(station))?.registry ?? EMPTY_REGISTRY
  );
}

let removalHooked = false;
/**
 * R5: subscribe to chat removal the first time a reporter is recorded, so a
 * chat that never fed the registry costs nothing (and importing this module
 * has no side effect on the store).
 */
function hookChatRemoval(): void {
  if (removalHooked) return;
  removalHooked = true;
  activeChatsStore.onChatRemoved(forgetChildWorkForChat);
}

function toChatBackgroundTask(item: ChildWorkItem): ChatBackgroundTask {
  return {
    taskId: item.childId,
    toolCallId: item.parent?.toolCallId,
    description: item.title,
    subagentType: item.kindLabel,
    workKind: childWorkKindOf(item),
    ...(item.model ? { model: item.model } : {}),
    backgrounded: item.backgrounded === true,
    // Absent depth stays absent: "not reported" is not "top level".
    spawnDepth: item.depth,
    // station#1877: the EXECUTION SESSION that reported the child, which a
    // task-scoped stop must address.
    sessionThreadId: item.reporterThreadId,
    // #2459: only a seam the child itself carries becomes a stop.
    ...(item.controls?.stop === 'provider-task-stop'
      ? { stop: 'provider-task-stop' as const }
      : {}),
    // #2457: the live status line, for the sheet's card detail.
    ...(item.progress ? { progress: item.progress } : {}),
    ...(item.latestTool ? { latestTool: item.latestTool } : {}),
  };
}

/**
 * R1: a chat's `backgroundTasks` is the union over EVERY reporter resolving
 * to that chat — a conversation's root session and its continuation child
 * both land on one chat key, and writing only the reporting thread's list
 * would erase the other's children.
 */
function chatBackgroundTasksForChatKey(
  state: ChildWorkRegistryState,
  chatKey: string,
  reporters: ReadonlyMap<string, string>,
): ChatBackgroundTask[] {
  return Object.values(state.items)
    .filter(
      (item) =>
        item.producer === 'engine-subagent' &&
        item.status === 'running' &&
        reporters.get(item.reporterThreadId) === chatKey,
    )
    .map(toChatBackgroundTask);
}

function hasResult(item: ChildWorkItem | undefined): boolean {
  return Boolean(item?.result?.summary || item?.result?.handle);
}

/**
 * #2459: only `completed` is "finished". `unresolved` (no outcome observed)
 * and `stopped-unconfirmed` (a stop nobody confirmed) used to fall through to
 * "finished" and so announced an outcome Station never saw.
 */
const SETTLE_HEADING: Record<ChildWorkTerminalDisplayStatus, string> = {
  completed: 'Background task finished',
  failed: 'Background task failed',
  cancelled: 'Background task stopped',
  'stopped-unconfirmed': 'Background task stop requested — not confirmed',
  unresolved: 'Background task ended — outcome unknown',
  interrupted: 'Background task interrupted',
};

function settleHeading(status: ChildWorkTerminalDisplayStatus): string {
  return SETTLE_HEADING[status];
}

/**
 * station#1892, carried onto the contract: announce a backgrounded child's
 * outcome exactly once, on the settle that brought its RESULT. The engine's
 * first terminal has identity but no result, its second the result; the
 * reducer records the first and enriches it with the second, so "this settle
 * added a result" is the one moment to speak. A later structured tool return
 * corrects that notice in place without another announcement.
 *
 * station#1877: registry membership alone does not mean the user saw the
 * child as "still working" — an inline tool part already reports a same-turn
 * completion — so only a backgrounded child is announced. Either side's
 * `backgrounded` counts, as the pre-contract handler read both the settle's
 * own stamp and the registry entry.
 */
function announceSettle(
  threadId: string,
  before: ChildWorkItem | undefined,
  after: ChildWorkItem | undefined,
  station?: StationStateSource,
): void {
  if (!after || !hasResult(after)) return;
  const chatStore = activeChatsStore.forStation(
    typeof station === 'object' ? station : undefined,
  );
  const key = childWorkNoticeKey(
    after,
    typeof station === 'object' ? station.targetApiBase : station,
  );
  const messages = chatStore.getSnapshot()[threadId]?.ephemeralMessages;
  const existing = messages?.find((message) => message.childWorkKey === key);
  const returned =
    after.result?.source === 'tool-return' &&
    (existing?.backgroundTaskNotice?.summarySource ??
      before?.result?.source) !== 'tool-return';
  if (existing ? !returned : hasResult(before)) return;
  if (!existing && after.backgrounded !== true && before?.backgrounded !== true)
    return;
  const status =
    existing?.backgroundTaskNotice?.status ?? childWorkDisplayStatus(after);
  if (status === 'running') return;
  const heading = settleHeading(status);
  const title = after.title ?? existing?.backgroundTaskNotice?.title;
  const label = title ? `${heading} — ${title}` : heading;
  const summary = after.result?.summary;
  const stationName =
    typeof station === 'object' ? station.binding.stationName : undefined;
  const notice = {
    role: 'system' as const,
    // A background task's result stays true; it is updated in place.
    endsWhen: 'dismissed' as const,
    childWorkKey: key,
    content: summary
      ? `${label}\n\n${after.result?.source ? `${childWorkSummaryLabel(after.result.source)}: ` : ''}${summary}`
      : label,
    backgroundTaskNotice: {
      child: after,
      status,
      ...(stationName ? { stationName } : {}),
      ...(title ? { title } : {}),
      ...(summary ? { summary } : {}),
      ...(summary && after.result?.source
        ? { summarySource: after.result.source }
        : {}),
    },
  };
  if (existing) {
    chatStore.updateChat(threadId, {
      ephemeralMessages: messages?.map((message) =>
        message.childWorkKey === key ? { ...message, ...notice } : message,
      ),
    });
  } else chatStore.addEphemeralMessage(threadId, notice);
}

function deltaReporter(delta: ChildWorkDelta): string {
  return delta.kind === 'upsert'
    ? delta.item.reporterThreadId
    : delta.reporterThreadId;
}

/**
 * The one path every child-work source goes through: fold, then derive the
 * chat's `backgroundTasks` and announce a newly-resulted settle.
 */
/**
 * The chat a reporter's children belong to: the one it resolves to now, else
 * the one it resolved to when it last reported (D2). A reconnect can rebind a
 * chat to a newer session, after which the former session no longer resolves
 * — but its children still sit in that chat's union until something about
 * that session (its empty view, its exit) is folded against the same key.
 */
function chatKeyForReporter(
  threadId: string,
  partition?: ChatChildWorkPartition,
  station?: StationStateSource,
): string | undefined {
  const chatStore = activeChatsStore.forStation(
    typeof station === 'object' ? station : undefined,
  );
  const resolved = chatStore.getChatKeyForExecutionSession(threadId);
  if (resolved) return resolved;
  const recorded = partition?.reporterChat.get(threadId);
  return recorded && chatStore.getSnapshot()[recorded] ? recorded : undefined;
}

export function applyChildWorkToChat(
  threadId: string,
  delta: ChildWorkDelta,
  station?: StationStateSource,
): void {
  if (typeof station === 'object' && !station.isCurrent()) return;
  const chatStore = activeChatsStore.forStation(
    typeof station === 'object' ? station : undefined,
  );
  // A delta names its own reporter; one arriving on another session's thread
  // is not that session's to record (the server applies the same rule).
  if (deltaReporter(delta) !== threadId) return;
  pruneStationPartitions(station);
  let partition = partitions.get(stationPartitionKey(station));
  const chatKey = chatKeyForReporter(threadId, partition, station);
  if (!chatKey) return;
  if (!partition) {
    partition = {
      registry: createEmptyChildWorkRegistry(),
      reporterChat: new Map(),
      station,
    };
    partitions.set(stationPartitionKey(station), partition);
  }
  hookChatRemoval();
  // #2457: a late settle the adapter drains after its session exited lands
  // here too (it resolves through the chat's retained currentSessionId), so
  // it may re-record a reporter the exit already forgot. That is accepted:
  // the entry is terminal, chat-scoped and bounded, and is cleared on chat
  // removal (R5) or by a full snapshot that no longer lists the session —
  // while dropping the settle would lose the user's result announcement.
  partition.reporterChat.set(threadId, chatKey);
  const before = partition.registry;
  const next = applyChildWorkDelta(before, delta);
  if (next === before) return;
  partition.registry = next;
  chatStore.updateChat(chatKey, {
    backgroundTasks: chatBackgroundTasksForChatKey(
      next,
      chatKey,
      partition.reporterChat,
    ),
  });
  if (delta.kind === 'settle') {
    const key = childWorkKey(delta);
    announceSettle(chatKey, before.items[key], next.items[key], station);
  }
}

export function handleChildWorkUpdatedEvent(
  event: Extract<OrchestrationEvent, { method: 'child-work.updated' }>,
  station?: StationStateSource,
): void {
  applyChildWorkToChat(event.threadId, event.delta, station);
}

/**
 * A reconnect snapshot's `childWork` view, as the deltas it stands for. The
 * `reported` view's running set is authoritative exactly like a live
 * snapshot delta, so a child that settled while this client was away stops
 * reading as running. Only chats this client tracks are fed.
 */
// Also called by childWorkHandlers.test.ts through a dynamic import that fallow cannot trace.
// fallow-ignore-next-line unused-export
export function applySnapshotChildWork(
  threadId: string,
  view: ChildWorkSessionView | undefined,
  station?: StationStateSource,
): void {
  if (!view) return;
  if (view.observability === 'not-reported') {
    applyChildWorkToChat(
      threadId,
      {
        kind: 'not-reported',
        reporterThreadId: threadId,
        reason: view.reason,
      },
      station,
    );
    return;
  }
  applyChildWorkToChat(
    threadId,
    {
      kind: 'snapshot',
      producer: 'engine-subagent',
      reporterThreadId: threadId,
      running: view.running,
    },
    station,
  );
  for (const item of view.settled ?? []) {
    const settle = childWorkSettleFromItem(item);
    if (settle) applyChildWorkToChat(threadId, settle, station);
  }
}

/**
 * The session ended: nothing it reported can still be running. Forgetting it
 * re-derives its chat's list from the reporters that remain, so a SIBLING
 * session's children stay (R1) and this session's go. Safe to call more than
 * once, and for a session that never reported.
 */
// Also called by childWorkHandlers.test.ts through a dynamic import that fallow cannot trace.
// fallow-ignore-next-line unused-export
export function forgetChildWorkForThread(
  threadId: string,
  station?: StationStateSource,
): void {
  if (typeof station === 'object' && !station.isCurrent()) return;
  const chatStore = activeChatsStore.forStation(
    typeof station === 'object' ? station : undefined,
  );
  const partition = partitions.get(stationPartitionKey(station));
  if (!partition) return;
  const chatKey = partition.reporterChat.get(threadId);
  partition.registry = forgetChildWorkReporter(partition.registry, threadId);
  partition.reporterChat.delete(threadId);
  if (chatKey && chatStore.getSnapshot()[chatKey])
    chatStore.updateChat(chatKey, {
      backgroundTasks: chatBackgroundTasksForChatKey(
        partition.registry,
        chatKey,
        partition.reporterChat,
      ),
    });
  if (partition.reporterChat.size === 0)
    partitions.delete(stationPartitionKey(station));
}

/**
 * D2: the lifecycle half that must NOT wait for the chat guard. A session's
 * exit (or terminal state) can arrive after its chat was rebound to a newer
 * session, when `getChatForExecutionSession` no longer finds it; the event
 * dispatcher calls this before that guard.
 */
export function observeChildWorkLifecycle(
  event: OrchestrationEvent,
  station?: StationStateSource,
): void {
  if (
    event.method === 'session.exited' ||
    (event.method === 'session.state-changed' &&
      TERMINAL_CHILD_WORK_STATES.has(event.to))
  ) {
    forgetChildWorkForThread(event.threadId, station);
  }
}

/** The session states `sessionHandlers` treats as terminal. */
const TERMINAL_CHILD_WORK_STATES = new Set([
  'completed',
  'aborted',
  'errored',
  'exited',
]);

/**
 * D2: a FULL snapshot lists every session this client can read. A reporter it
 * recorded that is absent from the list no longer exists, so its children are
 * gone with it. Each present row's view is folded first (keyed by the
 * reporter, through its recorded chat when it no longer resolves).
 */
export function reconcileChildWorkSnapshot(
  sessions: ReadonlyArray<{ threadId: string; childWork?: SessionChildWork }>,
  station?: StationStateSource,
  /** Set where only this session was asked for: no other can be missing. */
  askedFor?: string,
): void {
  for (const session of sessions) {
    applySnapshotChildWork(
      session.threadId,
      session.childWork?.children,
      station,
    );
  }
  const listed = new Set(sessions.map((session) => session.threadId));
  for (const reporter of [
    ...(partitions.get(stationPartitionKey(station))?.reporterChat.keys() ??
      []),
  ]) {
    if (
      !listed.has(reporter) &&
      (askedFor === undefined || reporter === askedFor)
    )
      forgetChildWorkForThread(reporter, station);
  }
}

/**
 * For the session handlers' own terminal write: forget `threadId` and return
 * what its chat should still show — a sibling session's running children —
 * or `undefined` when nothing remains, as that write always produced.
 */
export function backgroundTasksAfterSessionEnds(
  threadId: string,
  station?: StationStateSource,
): ChatBackgroundTask[] | undefined {
  if (typeof station === 'object' && !station.isCurrent()) return;
  const chatStore = activeChatsStore.forStation(
    typeof station === 'object' ? station : undefined,
  );
  const partition = partitions.get(stationPartitionKey(station));
  if (!partition) return undefined;
  const chatKey =
    partition.reporterChat.get(threadId) ??
    chatStore.getChatKeyForExecutionSession(threadId);
  partition.registry = forgetChildWorkReporter(partition.registry, threadId);
  partition.reporterChat.delete(threadId);
  if (!chatKey) return undefined;
  const remaining = chatBackgroundTasksForChatKey(
    partition.registry,
    chatKey,
    partition.reporterChat,
  );
  if (partition.reporterChat.size === 0)
    partitions.delete(stationPartitionKey(station));
  return remaining.length > 0 ? remaining : undefined;
}

/** R5: a closed chat forgets every reporter that fed it, on every Station. */
function forgetChildWorkForChat(chatKey: string): void {
  for (const [base, partition] of [...partitions])
    for (const [reporter, key] of [...partition.reporterChat])
      if (key === chatKey)
        forgetChildWorkForThread(reporter, partition.station ?? base);
}
