import { describe, expect, test } from 'vitest';
import {
  type AutomationChatHoldPorts,
  createAutomationChatHold,
} from '../automation-chat-hold.js';

const RECORDING_SINCE = '2026-12-01T00:00:00.000Z';

/**
 * Conversation `c-1` (Sessions `s-1`, then its continuation `s-2`) in Task
 * `rule-task`. The rule's runtime recorded starting `s-1`. Conversation
 * `d-1` (Session `d-s`) is a chat `s-2` delegated to, verified by Station.
 * Conversation `c-9` is an unrelated chat.
 */
function ports(
  overrides: Partial<AutomationChatHoldPorts> = {},
): AutomationChatHoldPorts {
  const conversations: Record<string, string> = {
    's-1': 'c-1',
    's-2': 'c-1',
    'd-s': 'd-1',
    'o-s': 'c-9',
  };
  return {
    conversationForSession: (sessionId) =>
      conversations[sessionId]
        ? { conversationId: conversations[sessionId] }
        : undefined,
    conversationSessions: (conversationId) =>
      Object.entries(conversations)
        .filter(([, conversation]) => conversation === conversationId)
        .map(([sessionId]) => ({
          sessionId,
          createdAt: '2026-12-05T00:00:00.000Z',
        })),
    ruleStartFor: (sessionId) =>
      sessionId === 's-1' ? { taskId: 'rule-task' } : undefined,
    verifiedOwner: (sessionId) =>
      sessionId === 'd-1' || sessionId === 'd-s' ? 's-2' : undefined,
    recordingSince: () => RECORDING_SINCE,
    readProjectTaskRoomExecutionBinding: () => {
      throw new Error('the ledger fallback is not asked for new chats');
    },
    startedByRule: () => {
      throw new Error('the ledger fallback is not asked for new chats');
    },
    ...overrides,
  };
}

describe('automation chat hold (#5869)', () => {
  test("every Session of a chat a rule started reads as held, from the rule's record of the start", () => {
    const hold = createAutomationChatHold(ports());
    for (const sessionId of ['s-1', 's-2'])
      expect(hold.forSession(sessionId)).toEqual({
        held: true,
        taskId: 'rule-task',
      });
    expect(hold.forConversation('c-1')?.held).toBe(true);
    expect(hold.forConversation('s-2')).toEqual(hold.forSession('s-2'));
    expect(hold.forConversation('c-9')).toBeUndefined();
    expect(hold.forSession('lonely')).toBeUndefined();
  });

  test('a Session a person started on a rule-created Task is not held, and neither the Task nor the ledger is read', () => {
    // `p-1` is in the same Task room as the rule's chat but carries no
    // record: a person pressed Start.
    const hold = createAutomationChatHold(
      ports({
        conversationForSession: (sessionId) =>
          sessionId === 'p-1' ? { conversationId: 'p-1' } : undefined,
        conversationSessions: (conversationId) =>
          conversationId === 'p-1'
            ? [{ sessionId: 'p-1', createdAt: '2026-12-06T00:00:00.000Z' }]
            : [],
        ruleStartFor: () => undefined,
      }),
    );
    expect(hold.forSession('p-1')).toBeUndefined();
    expect(hold.heldFrom('p-1', { sessionId: 'o-s' })).toBe(false);
  });

  test('a chat begun before rule starts were recorded asks the ledger, and a ledger that cannot be read leaves it not held', () => {
    const older = {
      conversationForSession: () => undefined,
      conversationSessions: (conversationId: string) =>
        conversationId === 'old'
          ? [{ sessionId: 'old', createdAt: '2026-11-01T00:00:00.000Z' }]
          : [],
      ruleStartFor: () => undefined,
      readProjectTaskRoomExecutionBinding: (sessionId: string) =>
        sessionId === 'old' ? { taskId: 'old-task' } : undefined,
    };
    const asked: string[] = [];
    const rule = createAutomationChatHold(
      ports({
        ...older,
        startedByRule: (taskId, sessionId) => {
          asked.push(`${taskId}/${sessionId}`);
          return true;
        },
      }),
    );
    expect(rule.forSession('old')).toEqual({ held: true, taskId: 'old-task' });
    expect(asked).toContain('old-task/old');
    const person = createAutomationChatHold(
      ports({ ...older, startedByRule: () => false }),
    );
    expect(person.forSession('old')).toBeUndefined();
    const ledgerDown = createAutomationChatHold(
      ports({
        ...older,
        startedByRule: () => {
          throw new Error('ledger unreadable');
        },
      }),
    );
    expect(ledgerDown.forSession('old')).toBeUndefined();
    const bindingDown = createAutomationChatHold(
      ports({
        ...older,
        readProjectTaskRoomExecutionBinding: () => {
          throw new Error('binding unreadable');
        },
        startedByRule: () => true,
      }),
    );
    expect(bindingDown.forSession('old')).toBeUndefined();
  });

  test("Station's own records unreadable answers held; a paired-Station check that throws counts as a paired Station", () => {
    const hold = createAutomationChatHold(
      ports({
        ruleStartFor: () => {
          throw new Error('event store unreadable');
        },
        peerStationRequest: () => {
          throw new Error('device registry unreadable');
        },
      }),
    );
    expect(hold.forSession('s-1')?.held).toBe(true);
    expect(hold.peerStationRequest(new Request('http://station.test/'))).toBe(
      true,
    );
  });

  test("another conversation's Agent is kept from a held chat; the chat's own Agent and its delegate's are not", () => {
    const hold = createAutomationChatHold(ports());
    expect(hold.heldFrom('c-1', { sessionId: 'o-s' })).toBe(true);
    expect(
      hold.heldFrom('s-2', { sessionId: 'other', conversationId: 'c-9' }),
    ).toBe(true);
    expect(hold.heldFrom('c-1', { sessionId: 's-2' })).toBe(false);
    expect(
      hold.heldFrom('s-1', { sessionId: 'x', conversationId: 'c-1' }),
    ).toBe(false);
    // The delegate and the chat that delegated to it read each other.
    expect(hold.heldFrom('c-1', { sessionId: 'd-s' })).toBe(false);
    expect(hold.heldFrom('d-1', { sessionId: 's-2' })).toBe(false);
  });

  test('a chat a held chat delegated to is held with it, and is kept from other Agents', () => {
    const hold = createAutomationChatHold(ports());
    expect(hold.forSession('d-s')).toEqual({ held: true, taskId: 'rule-task' });
    expect(hold.forConversation('d-1')?.held).toBe(true);
    expect(hold.heldFrom('d-1', { sessionId: 'o-s' })).toBe(true);
    // A delegation Station did not verify carries nothing.
    const unverified = createAutomationChatHold(
      ports({ verifiedOwner: () => undefined }),
    );
    expect(unverified.forSession('d-s')).toBeUndefined();
  });

  test("a held chat's Agent sends work only within its chat and delegates", () => {
    const hold = createAutomationChatHold(ports());
    expect(hold.sendsOutside({ sessionId: 's-2' }, 'c-9')).toBe(true);
    expect(hold.sendsOutside({ sessionId: 's-2' }, 'unknown')).toBe(true);
    expect(hold.sendsOutside({ sessionId: 's-2' }, 'c-1')).toBe(false);
    expect(hold.sendsOutside({ sessionId: 's-2' }, 'd-1')).toBe(false);
    expect(hold.sendsOutside({ sessionId: 'd-s' }, 's-1')).toBe(false);
    expect(hold.sendsOutside({ sessionId: 'd-s' }, 'c-9')).toBe(true);
    // An ordinary chat's Agent is not limited.
    expect(hold.sendsOutside({ sessionId: 'o-s' }, 'c-9')).toBe(false);
    expect(hold.callerHeld({ sessionId: 's-2' })).toBe(true);
    expect(hold.callerHeld({ sessionId: 'o-s' })).toBe(false);
  });
});
