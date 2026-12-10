import { describe, expect, test } from 'vitest';
import {
  type AutomationChatHoldPorts,
  createAutomationChatHold,
} from '../automation-chat-hold.js';

/** One rule-started Task (`rule-task`) bound to Session `s-1` of conversation `c-1`. */
function ports(
  overrides: Partial<AutomationChatHoldPorts> = {},
): AutomationChatHoldPorts {
  return {
    conversationForSession: (sessionId) =>
      sessionId === 's-1' || sessionId === 's-2'
        ? { conversationId: 'c-1' }
        : undefined,
    conversationSessions: (conversationId) =>
      conversationId === 'c-1'
        ? [{ sessionId: 's-1' }, { sessionId: 's-2' }]
        : [],
    readProjectTaskRoomExecutionBinding: (sessionId) =>
      sessionId === 's-1' ? { taskId: 'rule-task' } : undefined,
    readTask: (taskId) =>
      taskId === 'rule-task' ? { createdBy: 'automation-rule' } : null,
    isMarked: (...ids) => ids.includes('c-1'),
    ...overrides,
  };
}

describe('automation chat hold (#5869)', () => {
  test('every Session of a rule-started, marked chat reads as held', () => {
    const hold = createAutomationChatHold(ports());
    for (const sessionId of ['s-1', 's-2'])
      expect(hold.forSession(sessionId)).toEqual({
        ruleStarted: true,
        held: true,
        taskId: 'rule-task',
      });
    expect(hold.forConversation('c-1')?.held).toBe(true);
  });

  test('a rule-started chat with no mark is not held', () => {
    const hold = createAutomationChatHold(ports({ isMarked: () => false }));
    expect(hold.forSession('s-2')).toEqual({
      ruleStarted: true,
      held: false,
      taskId: 'rule-task',
    });
  });

  test('a chat whose mark cannot be read, or with no mark store, is held', () => {
    const unreadable = createAutomationChatHold(
      ports({
        isMarked: () => {
          throw new Error('store unreadable');
        },
      }),
    );
    expect(unreadable.forSession('s-1')?.held).toBe(true);
    const absent = createAutomationChatHold(ports({ isMarked: undefined }));
    expect(absent.forSession('s-1')?.held).toBe(true);
  });

  test('a chat in a Task a person started, or in no Task, is neither', () => {
    const personTask = createAutomationChatHold(
      ports({ readTask: () => ({ createdBy: 'user' }) }),
    );
    expect(personTask.forSession('s-1')).toBeUndefined();
    expect(
      createAutomationChatHold(ports()).forSession('lonely'),
    ).toBeUndefined();
  });

  test('a child Session id reads the same as its conversation, through either reader', () => {
    const hold = createAutomationChatHold(ports());
    expect(hold.forConversation('s-2')).toEqual(hold.forSession('s-2'));
    expect(hold.forConversation('s-2')?.held).toBe(true);
  });

  test("a rule-started chat whose Task was deleted stays held, from the rule's own record of the start", () => {
    const recorded: (readonly string[])[] = [];
    const hold = createAutomationChatHold(
      ports({
        readTask: () => null,
        startedByRule: (taskId, sessionIds) => {
          recorded.push(sessionIds);
          return taskId === 'rule-task' && sessionIds.includes('s-1');
        },
      }),
    );
    expect(hold.forSession('s-2')).toEqual({
      ruleStarted: true,
      held: true,
      taskId: 'rule-task',
    });
    expect(recorded.length).toBeGreaterThan(0);
    // A deleted Task no rule started holds nothing.
    const person = createAutomationChatHold(
      ports({ readTask: () => null, startedByRule: () => false }),
    );
    expect(person.forSession('s-1')).toBeUndefined();
    // A record that cannot be read keeps the chat held.
    const unreadable = createAutomationChatHold(
      ports({
        readTask: () => null,
        startedByRule: () => {
          throw new Error('ledger unreadable');
        },
      }),
    );
    expect(unreadable.forSession('s-1')?.held).toBe(true);
  });

  test("another conversation's Agent is kept from a held chat; the chat's own is not", () => {
    const hold = createAutomationChatHold(ports());
    expect(hold.heldFrom('c-1', { sessionId: 'other' })).toBe(true);
    expect(
      hold.heldFrom('s-2', { sessionId: 'other', conversationId: 'c-9' }),
    ).toBe(true);
    expect(hold.heldFrom('c-1', { sessionId: 's-2' })).toBe(false);
    expect(
      hold.heldFrom('s-1', { sessionId: 'x', conversationId: 'c-1' }),
    ).toBe(false);
    const unmarked = createAutomationChatHold(ports({ isMarked: () => false }));
    expect(unmarked.heldFrom('c-1', { sessionId: 'other' })).toBe(false);
  });
});
