import type { AutomationChatHold } from '@kontourai/station-contracts/automation';

/**
 * #5869: whether a chat belongs to a Task an automation rule started, and
 * whether its content stays in it. A rule's approval and budget apply to the
 * one conversation it started; a rule that admits outside authors marks that
 * conversation, and while the mark stands nothing copies it into another chat,
 * Task or share link. Read from server facts only (the Session's Task binding,
 * the Task's creator and the conversation's mark), never from a preview, so
 * turning a preview off brings nothing back.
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
  /** Absent when the mark store is not wired: a rule-started chat is held. */
  isMarked?: (...conversationIds: string[]) => boolean;
}

export interface AutomationChatHoldReader {
  forConversation(
    conversationId: string,
  ): (AutomationChatHold & { taskId: string }) | undefined;
  forSession(
    sessionId: string,
  ): (AutomationChatHold & { taskId: string }) | undefined;
}

export function createAutomationChatHold(
  ports: AutomationChatHoldPorts,
): AutomationChatHoldReader {
  const forConversation = (conversationId: string, extra?: string) => {
    const sessionIds = [
      ...new Set([
        conversationId,
        ...(extra ? [extra] : []),
        ...ports
          .conversationSessions(conversationId)
          .map((session) => session.sessionId),
      ]),
    ];
    for (const sessionId of sessionIds) {
      const binding = ports.readProjectTaskRoomExecutionBinding(sessionId);
      if (!binding) continue;
      if (ports.readTask(binding.taskId)?.createdBy !== 'automation-rule')
        continue;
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
    forConversation: (conversationId) => forConversation(conversationId),
    forSession: (sessionId) =>
      forConversation(
        ports.conversationForSession(sessionId)?.conversationId ?? sessionId,
        sessionId,
      ),
  };
}
