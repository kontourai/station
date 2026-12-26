import {
  type AutomationChatHold,
  isSanitizedTelemetryEventType,
} from '@kontourai/station-contracts/automation';

/**
 * #5869: whether a chat is held because an automation rule started it.
 *
 * The fact is the rule's own record of the start, written on the Session by
 * the rule's runtime before the Agent starts (`ruleStartFor`). A person who
 * starts a rule's Task starts an ordinary chat: nothing is recorded for it.
 * The record is read through the conversation's lineage, so a continuation
 * Session of the same conversation is held too, and through verified
 * delegation, so a chat the held chat's Agent delegated to is held with it.
 *
 * A held chat is not copied by fork, side chat, edit and resend, New Task,
 * Add to Task, share or Continue on another Station; another chat's Agent
 * does not read its transcript, events, digest, turn or Task basis or search
 * hits, or send it work; and its own Agent sends work only within its own
 * chat and delegates. Its title in lists, the session inventory, and what its
 * own Agent writes to its Task, Project memory, the library and
 * notifications are not held. Read from server facts only, never from a
 * preview, so turning a preview off brings nothing back.
 */
export interface AutomationChatHoldPorts {
  conversationForSession(
    sessionId: string,
  ): Readonly<{ conversationId: string }> | undefined;
  conversationSessions(
    conversationId: string,
  ): readonly Readonly<{ sessionId: string; createdAt?: string }>[];
  /** The rule start recorded for this Session, if any. */
  ruleStartFor(sessionId: string):
    | Readonly<{
        taskId: string;
        eventType?: string;
        humanOwnedThread?: boolean;
        humanPromoted?: boolean;
      }>
    | undefined;
  /**
   * Whether an authenticated human has promoted or replied interactively in
   * this conversation. Only lifts the hold when the rule trigger was a
   * sanitized closed-schema telemetry event (`github.workflow_run.completed`
   * or `github.check_suite.completed`). Untrusted external-author triggers
   * (`github.issue.opened`, `github.pull_request.*`, or unknown/absent
   * eventType) ALWAYS stay held.
   */
  humanPromoted?: (conversationId: string) => boolean;
  /** The Session that delegated this one, when Station verified it. */
  verifiedOwner?: (sessionId: string) => string | undefined;
  /**
   * When this Station began recording rule starts. A conversation that began
   * earlier may be a rule's chat with no record; only for those is the
   * rule's ledger asked (`readProjectTaskRoomExecutionBinding` and
   * `startedByRule`). Absent, no conversation is asked about.
   */
  recordingSince?: () => string | undefined;
  readProjectTaskRoomExecutionBinding?: (
    sessionId: string,
  ) => Readonly<{ taskId: string }> | undefined;
  /** Whether the rule's ledger names this Task and Session as its start. */
  startedByRule?: (taskId: string, sessionId: string) => boolean;
  /** Whether this request came from a paired Station rather than a person. */
  peerStationRequest?: (request: Request) => boolean;
}

/** The Station Control caller a held chat's content is kept from. */
interface AutomationChatHoldCaller {
  sessionId: string;
  conversationId?: string;
}

type HeldAnswer = AutomationChatHold & { taskId: string };

export interface AutomationChatHoldReader {
  forConversation(conversationId: string): HeldAnswer | undefined;
  forSession(sessionId: string): HeldAnswer | undefined;
  /**
   * Whether `targetId` (a conversation or any of its Sessions) is held and
   * `caller` is another conversation's Agent: then its content is not given
   * to that caller. The held chat's own Agent, and the Agent of a chat it
   * delegated to, read it.
   */
  heldFrom(targetId: string, caller: AutomationChatHoldCaller): boolean;
  /**
   * Whether `caller` is a held chat's Agent and `targetId` (an existing
   * conversation or Session) is outside its chat and delegates: then the
   * caller sends it no work.
   */
  sendsOutside(caller: AutomationChatHoldCaller, targetId: string): boolean;
  /** Whether `caller` is the Agent of a held chat. */
  callerHeld(caller: AutomationChatHoldCaller): boolean;
  /** Whether this request came from a paired Station rather than a person. */
  peerStationRequest(request: Request): boolean;
}

/** Delegation is shallow; a longer chain is not followed. */
const MAX_DELEGATION_DEPTH = 16;

export function createAutomationChatHold(
  ports: AutomationChatHoldPorts,
): AutomationChatHoldReader {
  const conversationOf = (id: string) =>
    ports.conversationForSession(id)?.conversationId ?? id;
  const sessionsOf = (conversationId: string, extra?: string) => {
    const sessions = ports.conversationSessions(conversationId);
    return {
      ids: [
        ...new Set([
          conversationId,
          ...(extra ? [extra] : []),
          ...sessions.map((session) => session.sessionId),
        ]),
      ],
      began: sessions
        .map((session) => session.createdAt)
        .filter((at): at is string => typeof at === 'string')
        .sort()[0],
    };
  };
  /**
   * A conversation begun before recording may be a rule's chat with no
   * record; the rule's ledger is asked for those only. A ledger that cannot
   * be read answers "not a rule's chat": a person's ordinary Task chat keeps
   * working, and only an older rule chat loses its hold while it is down.
   */
  const startedBeforeRecording = (began: string | undefined) => {
    if (!ports.recordingSince || !ports.startedByRule) return false;
    const since = ports.recordingSince();
    return since === undefined || began === undefined || began < since;
  };
  const ledgerSaysRuleStarted = (sessionIds: readonly string[]) => {
    for (const sessionId of sessionIds) {
      try {
        const binding = ports.readProjectTaskRoomExecutionBinding?.(sessionId);
        if (binding && ports.startedByRule?.(binding.taskId, sessionId))
          return binding.taskId;
      } catch {
        // Not a rule's chat as far as Station can tell; see above.
      }
    }
    return undefined;
  };
  const isConversationHumanPromoted = (conversationId: string): boolean => {
    if (!ports.humanPromoted) return false;
    try {
      return ports.humanPromoted(conversationId) === true;
    } catch {
      // Fail closed: an unreadable promotion check never lifts a hold.
      return false;
    }
  };
  /** The rule start of this conversation, and the Session that delegated it. */
  const conversationFacts = (conversationId: string, extra?: string) => {
    const { ids, began } = sessionsOf(conversationId, extra);
    let taskId: string | undefined;
    for (const sessionId of ids) {
      const start = ports.ruleStartFor(sessionId);
      if (!start) continue;
      // Sanitized closed-schema internal telemetry events (actor free text
      // stripped by Telltale) do not hold a human-owned thread and lift their
      // hold once an authenticated human replies in the thread. External-author
      // triggers (issues, pull requests) and legacy starts without eventType
      // ALWAYS remain strictly held.
      if (
        isSanitizedTelemetryEventType(start.eventType) &&
        (start.humanOwnedThread === true ||
          start.humanPromoted === true ||
          isConversationHumanPromoted(conversationId))
      ) {
        continue;
      }
      taskId = start.taskId;
      break;
    }
    if (!taskId && startedBeforeRecording(began))
      taskId = ledgerSaysRuleStarted(ids);
    let parent: string | undefined;
    for (const sessionId of ids) {
      parent = ports.verifiedOwner?.(sessionId);
      if (parent) break;
    }
    return { taskId, parent };
  };
  /**
   * The held conversation this id belongs to: its own if a rule started it,
   * else the highest held chat it was delegated from. A read Station cannot
   * make (its own records unreadable) answers held: refusing copies and other
   * chats' Agents is the side that keeps a rule's chat its own, and a person
   * still works in every chat.
   */
  const anchor = (
    id: string,
    extra?: string,
  ): { conversationId: string; taskId: string } | undefined => {
    try {
      let current = conversationOf(id);
      let found: { conversationId: string; taskId: string } | undefined;
      const seen = new Set<string>();
      for (let depth = 0; depth < MAX_DELEGATION_DEPTH; depth += 1) {
        if (seen.has(current)) break;
        seen.add(current);
        const { taskId, parent } = conversationFacts(
          current,
          depth === 0 ? extra : undefined,
        );
        if (taskId !== undefined) found = { conversationId: current, taskId };
        if (!parent) break;
        current = conversationOf(parent);
      }
      return found;
    } catch {
      // The store just failed; asking it again for the conversation could
      // throw out of the route. The id itself stands for its conversation.
      return { conversationId: id, taskId: '' };
    }
  };
  const answer = (id: string, extra?: string): HeldAnswer | undefined => {
    const held = anchor(id, extra);
    return held ? { held: true, taskId: held.taskId } : undefined;
  };
  /**
   * The caller's own anchor, once per request: a route that asks about many
   * targets (a search) reuses it. Keyed by the caller object the request's
   * authority carries, so it lives no longer than the request.
   */
  const callerAnchors = new WeakMap<
    AutomationChatHoldCaller,
    { conversationId: string; taskId: string } | undefined
  >();
  const callerAnchor = (caller: AutomationChatHoldCaller) => {
    if (callerAnchors.has(caller)) return callerAnchors.get(caller);
    const found =
      anchor(caller.sessionId) ??
      (caller.conversationId ? anchor(caller.conversationId) : undefined);
    callerAnchors.set(caller, found);
    return found;
  };
  return {
    forConversation: (conversationId) => answer(conversationId),
    forSession: (sessionId) => answer(sessionId, sessionId),
    heldFrom: (targetId, caller) => {
      const target = anchor(targetId);
      if (!target) return false;
      return callerAnchor(caller)?.conversationId !== target.conversationId;
    },
    sendsOutside: (caller, targetId) => {
      const own = callerAnchor(caller);
      if (!own) return false;
      return anchor(targetId)?.conversationId !== own.conversationId;
    },
    callerHeld: (caller) => callerAnchor(caller) !== undefined,
    peerStationRequest: (request) => {
      try {
        return ports.peerStationRequest?.(request) === true;
      } catch {
        return true;
      }
    },
  };
}
