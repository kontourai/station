import type {
  AttentionItem,
  TaskWaitingAttentionItem,
} from '@kontourai/station-contracts/attention';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  deriveTaskLane,
  taskWaitsFor,
} from '@kontourai/station-contracts/task-lane';
import type { TaskMemoryAttention } from '@kontourai/station-contracts/task-memory';

/** A live Task this reader may see, with its open questions counted. */
export type ReadableTask = TaskRecord &
  Partial<TaskMemoryAttention> & { projectSlug?: string };

const threadOf = (item: AttentionItem) =>
  item.sessionId ??
  ('threadId' in item.source ? item.source.threadId : undefined);

/** The run a Task stands for now: a continued chat runs in a later Session. */
function currentRun(
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
  sessionId: string | undefined,
): OrchestrationSessionSummary | 'unreadable' | undefined {
  if (!sessionId) return undefined;
  const named = sessionsById.get(sessionId);
  const current = named?.currentSessionId?.trim();
  return (
    (current && current !== sessionId ? sessionsById.get(current) : named) ??
    'unreadable'
  );
}

/**
 * The Tasks that need the person, beyond what `items` already says about their
 * own chats. A chat that still waits, or is put off, speaks for its Task. Once
 * the person has opened a chat that broke, only what is recorded on the Task
 * itself (blocked, for review, a question) still asks for them.
 */
export function waitingTaskItems({
  tasks,
  items,
  sessionsById,
}: {
  tasks: readonly ReadableTask[];
  items: readonly AttentionItem[];
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>;
}): TaskWaitingAttentionItem[] {
  const conversationOf = (threadId: string) =>
    sessionsById.get(threadId)?.conversationId ?? threadId;
  const waitingChats = new Set<string>();
  const openedChats = new Set<string>();
  for (const item of items) {
    const thread = threadOf(item);
    if (!thread) continue;
    (item.acknowledgedAt || item.earlier ? openedChats : waitingChats).add(
      conversationOf(thread),
    );
  }
  return tasks.flatMap((task): TaskWaitingAttentionItem[] => {
    const sessionId = task.sessionId?.trim() || undefined;
    const chat = sessionId && conversationOf(sessionId);
    if (chat && waitingChats.has(chat)) return [];
    const derive = (session: ReturnType<typeof currentRun>) =>
      deriveTaskLane({ task, session, pullRequests: undefined });
    let lane = derive(currentRun(sessionsById, sessionId));
    if (chat && openedChats.has(chat) && taskWaitsFor(lane) === 'failed')
      lane = derive('unreadable');
    const waitsFor = taskWaitsFor(lane);
    if (!waitsFor) return [];
    return [
      {
        id: `task-waiting:${task.id}`,
        kind: 'task-waiting',
        title: task.title,
        ...(lane.reason ? { body: lane.reason } : {}),
        createdAt: task.createdAt,
        updatedAt: lane.factTime ?? task.updatedAt,
        ...(task.projectSlug ? { projectSlug: task.projectSlug } : {}),
        source: { taskId: task.id },
        waitsFor,
        state: lane.word,
        openHref: `/tasks/${encodeURIComponent(task.id)}`,
      },
    ];
  });
}
