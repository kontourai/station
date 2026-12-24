import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type {
  TaskChatWork,
  TaskLaneInput,
  TaskWorkNow,
} from '@kontourai/station-contracts/task-lane';

/**
 * The run a Task's session stands for now. `TaskRecord.sessionId` names the
 * first execution of the Task's conversation; a continued conversation
 * (after a failure, a restart, a follow-up) runs in a later execution child,
 * which every summary of that conversation names as `currentSessionId`. The
 * Task's state is that child's, never the first one's stale outcome. A named
 * current child the list does not hold is unread. Without `currentSessionId`
 * (an older host), the named session is the run.
 */
export function currentExecution(
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
  sessionId: string,
): OrchestrationSessionSummary | 'unreadable' {
  const named = sessionsById.get(sessionId);
  if (!named) return 'unreadable';
  const current = named.currentSessionId?.trim();
  if (!current || current === sessionId) return named;
  return sessionsById.get(current) ?? 'unreadable';
}

/** Each chat's sessions, for `taskChatWork` to look up many Tasks at once. */
export function sessionsByChat(
  sessions: Iterable<OrchestrationSessionSummary>,
): ReadonlyMap<string, readonly OrchestrationSessionSummary[]> {
  const chats = new Map<string, OrchestrationSessionSummary[]>();
  for (const session of sessions) {
    const chat = session.conversationId ?? session.threadId;
    const known = chats.get(chat);
    if (known) known.push(session);
    else chats.set(chat, [session]);
  }
  return chats;
}

/** The name a reader knows the agent by that `now` is about. */
export function taskWorkNowAgent(
  now: TaskWorkNow | undefined,
  agents: readonly { slug: string; name: string }[],
): string | undefined {
  if (!now || now.kind === 'nobody') return undefined;
  return now.kind === 'waiting'
    ? agents.find((agent) => agent.slug === now.agentId)?.name
    : runAgentName(now.run, agents);
}

/** A run's agent; one without an agent of its own is known by its engine. */
export function runAgentName(
  run: Pick<OrchestrationSessionSummary, 'assignedAgentSlug' | 'provider'>,
  agents: readonly { slug: string; name: string }[],
): string | undefined {
  const name = agents.find(
    (agent) => agent.slug === run.assignedAgentSlug,
  )?.name;
  if (name) return name;
  const engine = parseEngineId(run.provider);
  return (engine && engineDisplayLabel(engine)) || undefined;
}

/** How the latest turn of a chat ended; `undefined` while it goes on. */
export function chatOutcome(
  session: OrchestrationSessionSummary,
): 'finished' | 'stopped' | 'failed' | undefined {
  if (session.hasActiveTurn) return undefined;
  if (session.lifecycleState === 'failed') return 'failed';
  if (session.lastTurnAbortReason) return 'stopped';
  return session.lifecycleState === 'completed' ||
    session.lastTurnTerminalTurnId !== undefined
    ? 'finished'
    : undefined;
}

type ChatNames = Pick<TaskLaneInput['task'], 'workChatConversationIds'>;
const sharedChatsOf = new WeakMap<readonly ChatNames[], ReadonlySet<string>>();

/**
 * Chats that belong to more than one of `tasks`. Which of them an agent there
 * works for is not known, so it is shown as a chat and counted for none.
 */
export function sharedChats(tasks: readonly ChatNames[]): ReadonlySet<string> {
  let shared = sharedChatsOf.get(tasks);
  if (!shared) {
    const seen = new Set<string>();
    const twice = new Set<string>();
    for (const task of tasks)
      for (const chat of new Set(task.workChatConversationIds))
        (seen.has(chat) ? twice : seen).add(chat);
    sharedChatsOf.set(tasks, (shared = twice));
  }
  return shared;
}

/**
 * The agents at work in a Task's chats, besides its own run. The server names
 * only the chats this reader may see, so one they may not see is simply not
 * counted. `undefined` when it named none at all: an older host, or a read
 * that carries no chats.
 */
export function taskChatWork(
  task: TaskLaneInput['task'],
  sessionsById: ReadonlyMap<string, OrchestrationSessionSummary>,
  chats: ReadonlyMap<string, readonly OrchestrationSessionSummary[]>,
  shared: ReadonlySet<string>,
): TaskChatWork | undefined {
  if (!task.workChatConversationIds) return undefined;
  const runs = task.workChatConversationIds.flatMap((chat) => {
    const [session] = shared.has(chat) ? [] : (chats.get(chat) ?? []);
    if (!session) return [];
    const run = currentExecution(sessionsById, session.threadId);
    return run === 'unreadable' ? [] : [run];
  });
  return {
    runs,
    complete:
      task.allWorkChatsReadable === true &&
      runs.length === task.workChatConversationIds.length,
  };
}
