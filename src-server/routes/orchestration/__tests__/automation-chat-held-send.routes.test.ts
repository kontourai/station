/**
 * #5869: `send_message` continuing a held automation chat, through `/chat`
 * naming the chat or through `/chat/:conversationId/continue`. Both routes are
 * also how a person's own turn reaches a chat, so the refusal keys only on a
 * Station Control caller bound to another conversation. The rule's own steps
 * never come through this route: the automation runtime places them through
 * the conversation's inbox in process (`runPlacement`).
 */
import { AUTOMATION_CHAT_HELD_CODE } from '@kontourai/station-contracts/automation';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import {
  bindStationControlRequestAuthority,
  type StationControlRequestAuthority,
} from '../../../security/station-control-request-authority.js';
import { createAutomationChatHold } from '../../../services/automation/automation-chat-hold.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { STATION_CONTROL_OPERATOR_PRINCIPAL_ID } from '../../../tools/station-control-policy.js';
import type { StationControlCaller } from '../../../tools/station-control-shared.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const principal = {
  id: STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
  kind: 'human' as const,
  display: 'Operator',
};
/** `held` runs a rule's Task and was marked at start; `ordinary` was not. */
const SESSIONS: Record<string, string> = {
  'task-rule-task-1': 'held',
  'task-person-task-1': 'ordinary',
  'other-session': 'other-conv',
};
/**
 * The operator's own Agent, bound: the scope rule admits it everywhere, so
 * any refusal here is the hold's.
 */
const agent = (
  sessionId: string,
  conversationId?: string,
): StationControlCaller => ({
  sessionId,
  ...(conversationId ? { conversationId } : {}),
  assurance: 'bound',
  principal: {
    id: principal.id,
    source: 'session-owner',
    elevationEligible: false,
  },
});

function app(authority: StationControlRequestAuthority | undefined) {
  const executeForegroundMessage = vi.fn(async (request: unknown) => ({
    conversationId: (request as { conversationId?: string }).conversationId,
    providerTurnId: 'turn-1',
    target: { id: 'claude' },
  }));
  const continueForegroundMessage = vi.fn(async (_request: unknown) => ({
    conversationId: 'continued',
    providerTurnId: 'turn-1',
  }));
  const routes = createOrchestrationRoutes({} as never, {
    eventBus: new EventBus(),
    logger: { debug: vi.fn(), warn: vi.fn() },
    resolvePrincipal: () => principal,
    executeForegroundMessage: executeForegroundMessage as never,
    continueForegroundMessage: continueForegroundMessage as never,
    automationChatHold: createAutomationChatHold({
      conversationForSession: (id) =>
        SESSIONS[id] ? { conversationId: SESSIONS[id] } : undefined,
      conversationSessions: (id) =>
        Object.entries(SESSIONS)
          .filter(([, conversation]) => conversation === id)
          .map(([sessionId]) => ({ sessionId })),
      readProjectTaskRoomExecutionBinding: (id) =>
        id === 'task-rule-task-1'
          ? { taskId: 'rule-task' }
          : id === 'task-person-task-1'
            ? { taskId: 'person-task' }
            : undefined,
      readTask: (taskId) => ({
        createdBy: taskId === 'rule-task' ? 'automation-rule' : 'user',
      }),
      isMarked: (...ids) => ids.includes('task-rule-task-1'),
    }),
  });
  const host = new Hono();
  host.use('*', async (c, next) => {
    if (authority) bindStationControlRequestAuthority(c.req.raw, authority);
    await next();
  });
  host.route('/', routes);
  const send = (conversationId: string) =>
    host.request('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Continue',
        conversationId,
        clientTurnId: `turn-${conversationId}`,
        target: { environment: { kind: 'current' }, agent: 'claude' },
      }),
    });
  const continueChat = (conversationId: string) =>
    host.request(`/chat/${conversationId}/continue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Continue',
        clientTurnId: `continue-${conversationId}`,
      }),
    });
  return {
    send,
    executeForegroundMessage,
    continueChat,
    continueForegroundMessage,
  };
}

const caller = (c: StationControlCaller): StationControlRequestAuthority => ({
  kind: 'caller',
  caller: c,
  boundOperator: true,
});

describe('send_message continuing a held automation chat (#5869)', () => {
  test('another conversation’s Agent is refused and nothing is sent', async () => {
    const { send, executeForegroundMessage } = app(
      caller(agent('other-session', 'other-conv')),
    );
    for (const id of ['held', 'task-rule-task-1']) {
      const response = await send(id);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        success: false,
        code: AUTOMATION_CHAT_HELD_CODE,
      });
    }
    expect(executeForegroundMessage).not.toHaveBeenCalled();
    // The same Agent continues an ordinary chat as before.
    expect((await send('ordinary')).status).toBe(200);
    expect(executeForegroundMessage).toHaveBeenCalledOnce();
  });

  test.each([
    ['a person typing in the held chat in the app', undefined],
    [
      'the held chat’s own Agent, bound to its conversation',
      caller(agent('task-rule-task-1', 'held')),
    ],
    [
      'the held chat’s own Agent, known only by its Session',
      caller(agent('task-rule-task-1')),
    ],
    ['Station’s own server code', { kind: 'server' } as const],
  ])('%s is admitted and the turn is sent', async (_name, authority) => {
    const { send, executeForegroundMessage } = app(authority);
    const response = await send('held');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { conversationId: 'held' },
    });
    expect(executeForegroundMessage).toHaveBeenCalledOnce();
  });

  test('an Agent request with no caller identity cannot show the chat is its own, so it is refused', async () => {
    const { send, executeForegroundMessage } = app({ kind: 'caller-less' });
    expect((await send('held')).status).toBe(403);
    expect(executeForegroundMessage).not.toHaveBeenCalled();
    expect((await send('ordinary')).status).toBe(200);
  });

  test('the continue route refuses another conversation’s Agent and admits the other callers', async () => {
    const other = app(caller(agent('other-session', 'other-conv')));
    const refused = await other.continueChat('held');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      code: AUTOMATION_CHAT_HELD_CODE,
    });
    expect(other.continueForegroundMessage).not.toHaveBeenCalled();
    expect((await other.continueChat('ordinary')).status).toBe(200);
    for (const authority of [
      undefined,
      caller(agent('task-rule-task-1', 'held')),
      caller(agent('task-rule-task-1')),
      { kind: 'server' } as const,
    ]) {
      const { continueChat, continueForegroundMessage } = app(authority);
      expect((await continueChat('held')).status).toBe(200);
      expect(continueForegroundMessage).toHaveBeenCalledOnce();
    }
  });
});
