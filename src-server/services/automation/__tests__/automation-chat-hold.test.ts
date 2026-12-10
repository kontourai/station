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
});
