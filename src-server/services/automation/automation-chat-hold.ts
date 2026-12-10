import type { AutomationChatHold } from '@kontourai/station-contracts/automation';

/**
 * #5869: whether a chat belongs to a Task an automation rule started, and
 * whether its content stays in it. A rule's approval and budget apply to the
 * one conversation it started; a rule that admits outside authors marks that
 * conversation at start, and while the mark stands nothing copies it into
 * another chat, Task or share link, and no other conversation's Agent reads
 * it. Read from server facts only (the Session's Task binding, the Task's
 * creator or the rule's own record of the start, and the conversation's
 * mark), never from a preview, so turning a preview off brings nothing back.
 */
export interface AutomationChatHoldPorts {
  conversationForSession(
    sessionId: string,
  ): Readonly<{ conversationId: string }> | undefined;
  conversationSessions(
    conversationId: string,
  ): readonly Readonly<{ sessionId: string }>[];
  readProjectTaskRoomExecutionBinding(
    sessionId: string,
  ): Readonly<{ taskId: string }> | undefined;
  readTask(
    taskId: string,
  ): Readonly<{ createdBy?: string | null }> | null | undefined;
  /**
   * Whether an automation rule's own record names this Task and one of these
   * Sessions as a start it made. Read only once the Task record is gone, so
   * deleting the Task does not lift the hold.
   */
  startedByRule?: (taskId: string, sessionIds: readonly string[]) => boolean;
  /** Absent when the mark store is not wired: a rule-started chat is held. */
  isMarked?: (...conversationIds: string[]) => boolean;
}

/** The Station Control caller a held chat's content is kept from. */
interface AutomationChatHoldCaller {
  sessionId: string;
  conversationId?: string;
}

export interface AutomationChatHoldReader {
  forConversation(
    conversationId: string,
  ): (AutomationChatHold & { taskId: string }) | undefined;
  forSession(
    sessionId: string,
  ): (AutomationChatHold & { taskId: string }) | undefined;
  /**
   * Whether `targetId` (a conversation or any of its Sessions) is held and
   * `caller` is another conversation's Agent: then its content is not given
   * to that caller. The held chat's own Agent reads its own.
   */
  heldFrom(targetId: string, caller: AutomationChatHoldCaller): boolean;
}

export function createAutomationChatHold(
  ports: AutomationChatHoldPorts,
): AutomationChatHoldReader {
  const conversationOf = (id: string) =>
    ports.conversationForSession(id)?.conversationId ?? id;
  const ruleStarted = (taskId: string, sessionIds: readonly string[]) => {
    const task = ports.readTask(taskId);
    if (task) return task.createdBy === 'automation-rule';
    // The Task record is gone; the rule's own record of the start still
    // says how this conversation began. One that cannot be read keeps the
    // conversation held rather than lifting it.
    try {
      return ports.startedByRule
        ? ports.startedByRule(taskId, sessionIds)
        : false;
    } catch {
      return true;
    }
  };
  const read = (id: string, extra?: string) => {
    const conversationId = conversationOf(id);
    const sessionIds = [
      ...new Set([
        conversationId,
        id,
        ...(extra ? [extra] : []),
        ...ports
          .conversationSessions(conversationId)
          .map((session) => session.sessionId),
      ]),
    ];
    for (const sessionId of sessionIds) {
      const binding = ports.readProjectTaskRoomExecutionBinding(sessionId);
      if (!binding) continue;
      if (!ruleStarted(binding.taskId, sessionIds)) continue;
      let held: boolean;
      try {
        held = ports.isMarked ? ports.isMarked(...sessionIds) : true;
      } catch {
        held = true;
      }
      return { ruleStarted: true, held, taskId: binding.taskId };
    }
    return undefined;
  };
  return {
    forConversation: (conversationId) => read(conversationId),
    forSession: (sessionId) => read(sessionId, sessionId),
    heldFrom: (targetId, caller) => {
      if (!read(targetId)?.held) return false;
      const target = conversationOf(targetId);
      const own = [
        caller.sessionId,
        ...(caller.conversationId ? [caller.conversationId] : []),
      ].map(conversationOf);
      return !own.includes(target);
    },
  };
}
