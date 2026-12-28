/**
 * #5869: the dispatch-family routes a Station Control caller reaches for a
 * held automation chat: the delegated task read and its events, interrupt,
 * continue and respond, a delegation to another Station, `/chat` to another
 * Station, memory continuation and the thread command route. The chats, the
 * conversation lineage, the verified delegation edges and the rule's own
 * start record are written to a real event store, and the real hold reader
 * reads them; only each route's effect is a stub.
 */
import { join } from 'node:path';
import {
  AUTOMATION_CHAT_HELD_CODE,
  AUTOMATION_CHAT_HELD_READ_MESSAGE,
  AUTOMATION_CHAT_HELD_SEND_MESSAGE,
} from '@kontourai/station-contracts/automation';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { createAutomationChatHold } from '../../../services/automation/automation-chat-hold.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { STATION_CONTROL_OPERATOR_PRINCIPAL_ID } from '../../../tools/station-control-policy.js';
import type { StationControlCaller } from '../../../tools/station-control-shared.js';
import { createOrchestrationRoutes } from '../orchestration.js';

// RULE: a rule started it (its start record). HELPER: RULE's Agent delegated
// to it. GRAND: HELPER's Agent delegated to it. OTHER: an ordinary chat whose
// Agent asks about the others. QUIET: an ordinary chat.
const RULE = 'task-rule-task-1';
const HELPER = 'helper-session';
const GRAND = 'grand-session';
const OTHER = 'other-session';
const QUIET = 'quiet-session';
const CREATED = '2026-12-01T00:00:00.000Z';

const operator = {
  id: STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
  kind: 'human' as const,
  display: 'Operator',
};
/** The operator's own Agent, bound: the scope rule admits it everywhere. */
const agent = (sessionId: string): StationControlCaller => ({
  sessionId,
  conversationId: sessionId,
  assurance: 'bound',
  principal: {
    id: operator.id,
    source: 'session-owner',
    elevationEligible: true,
  },
});

const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function seedStore(): EventStore {
  const store = new EventStore(
    join(makeTempDir('station-held-dispatch-'), 'orchestration.sqlite'),
  );
  stores.push(store);
  for (const threadId of [RULE, HELPER, GRAND, OTHER, QUIET])
    store.upsertSession({
      provider: 'claude',
      threadId,
      status: 'ready',
      createdAt: CREATED,
      updatedAt: CREATED,
    });
  const started = (threadId: string, parent?: string) =>
    store.appendEvent({
      eventId: `${threadId}-started`,
      provider: 'claude',
      threadId,
      sessionId: threadId,
      method: 'session.started',
      createdAt: CREATED,
      metadata: parent
        ? {
            delegation: {
              parentSessionId: parent,
              parentConversationId: parent,
            },
            stationDelegationProvenance: 'caller-derived',
          }
        : {},
    });
  started(RULE);
  started(HELPER, RULE);
  started(GRAND, HELPER);
  store.recordAutomationRuleSessionStart({
    sessionId: RULE,
    taskId: 'rule-task',
    ruleId: 'rule-1',
    intentId: 'intent-1',
  });
  return store;
}

type Caller = 'other' | 'own' | 'helper' | 'grand' | 'person' | 'peer';

function app(options: { lineageUnreadable?: boolean } = {}) {
  const store = seedStore();
  const hold = createAutomationChatHold({
    conversationForSession: (id) => {
      if (options.lineageUnreadable)
        throw new Error('the orchestration store is unreadable');
      return store.conversationForSession(id);
    },
    conversationSessions: (id) => store.conversationSessions(id),
    ruleStartFor: (id) => store.readAutomationRuleSessionStart(id),
    verifiedOwner: (id) => store.verifiedSessionOwner(id),
    // A paired Station's forwarded request is marked by the test.
    peerStationRequest: (request) => request.headers.get('x-test-peer') === '1',
  });
  // The paired Station's Device acts as itself and reads none of these.
  const readable = (authority: unknown) =>
    (authority as { userId?: string })?.userId === operator.id;
  const effects = {
    observe: vi.fn(async (input: { taskId: string }) => ({
      taskId: input.taskId,
      status: 'waiting',
      pendingRequest: { requestId: 'r1', title: 'Write the report' },
    })),
    events: vi.fn(async () => ({ events: [], nextCursor: null })),
    continue: vi.fn(async (input: { taskId: string }) => ({
      taskId: input.taskId,
      status: 'running',
    })),
    respond: vi.fn(async () => ({ responded: true })),
    interrupt: vi.fn(async () => ({ status: 'interrupted' })),
    delegate: vi.fn(async () => ({ taskId: 'new-task', status: 'dispatched' })),
    chat: vi.fn(async (request: unknown) => ({
      conversationId: (request as { conversationId?: string }).conversationId,
      providerTurnId: 'turn-1',
      target: { id: 'claude' },
    })),
    continueOnRequest: vi.fn(() => ({ kind: 'queued', clientTurnId: 'c1' })),
    command: vi.fn(async () => ({ result: { threadId: RULE } })),
    read: vi.fn((_id: string, authority: unknown) => readable(authority)),
  };
  const routes = createOrchestrationRoutes(
    {
      canUserReadSession: effects.read,
      hasReadableSession: async (_id: string, authority: unknown) =>
        readable(authority),
      ownerWritesInSomebodyElses: () => false,
      canUserEndSession: () => true,
      canUserMutateSession: () => true,
      currentConversationSessionId: (id: string) => id,
      dispatchWithReceipt: effects.command,
    } as never,
    {
      eventBus: new EventBus(),
      logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      resolvePrincipal: (c) =>
        c.req.header('x-test-peer') === '1'
          ? { id: 'device:peer', kind: 'device' as never, display: 'Peer' }
          : operator,
      executeForegroundMessage: effects.chat as never,
      observeDelegatedTask: effects.observe as never,
      observeDelegatedTaskEvents: effects.events as never,
      continueDelegatedTask: effects.continue as never,
      respondToDelegatedTaskRequest: effects.respond as never,
      interruptDelegatedTask: effects.interrupt as never,
      delegateTask: effects.delegate as never,
      memoryContinuation: {
        continueOnRequest: effects.continueOnRequest,
      } as never,
      isRequestPrincipalCurrent: () => true,
      automationChatHold: hold,
    },
  );
  const host = new Hono();
  host.use('*', async (c, next) => {
    const caller = c.req.header('x-test-caller') as Caller | undefined;
    const sessionOf: Record<string, string> = {
      other: OTHER,
      own: RULE,
      helper: HELPER,
      grand: GRAND,
    };
    if (caller && sessionOf[caller])
      bindStationControlRequestAuthority(c.req.raw, {
        kind: 'caller',
        caller: agent(sessionOf[caller]!),
        boundOperator: true,
      });
    await next();
  });
  host.route('/', routes);
  const request = (path: string, caller?: Caller, body?: unknown) =>
    host.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(caller && caller !== 'peer' && caller !== 'person'
          ? { 'x-test-caller': caller }
          : {}),
        ...(caller === 'peer' ? { 'x-test-peer': '1' } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { request, effects };
}

async function expectRefused(response: Response, error: string, label: string) {
  expect(response.status, label).toBe(403);
  expect(await response.json(), label).toMatchObject({
    code: AUTOMATION_CHAT_HELD_CODE,
    error,
  });
}
/** Admitted past the hold, and answered: neither the refusal nor a 5xx. */
async function expectAnswered(
  response: Response,
  status: number,
  label: string,
) {
  expect(response.status, label).toBe(status);
  expect(await response.text(), label).not.toContain(AUTOMATION_CHAT_HELD_CODE);
}

describe('dispatch routes for a held automation chat (#5869)', () => {
  test("the delegated task read and its events refuse another chat's Agent; the held chat, its delegate and the delegate's own delegate read them", async () => {
    const { request, effects } = app();
    for (const path of [
      `/delegations/${HELPER}`,
      `/delegations/${HELPER}/events`,
    ]) {
      await expectRefused(
        await request(path, 'other'),
        AUTOMATION_CHAT_HELD_READ_MESSAGE,
        `${path} other`,
      );
      for (const caller of ['own', 'helper', 'grand', 'person'] as const) {
        const response = await request(path, caller);
        expect(response.status, `${path} ${caller}`).toBe(200);
        expect(await response.json()).toMatchObject({ success: true });
      }
    }
    // An ordinary chat's delegated task is read by another chat's Agent.
    await expectAnswered(
      await request(`/delegations/${QUIET}`, 'other'),
      200,
      'ordinary task',
    );
    expect(effects.observe).toHaveBeenCalled();
  });

  test("interrupt, continue and respond refuse another chat's Agent on a held chat, and a held chat's Agent outside its own", async () => {
    const { request, effects } = app();
    const routes = [
      ['interrupt', {}],
      ['continue', { clientTurnId: 'turn-1', message: 'Keep going.' }],
      ['respond', { requestId: 'r1', decision: 'accept' }],
    ] as const;
    for (const [route, body] of routes) {
      await expectRefused(
        await request(`/delegations/${HELPER}/${route}`, 'other', body),
        AUTOMATION_CHAT_HELD_READ_MESSAGE,
        `${route} other`,
      );
      await expectRefused(
        await request(`/delegations/${QUIET}/${route}`, 'own', body),
        AUTOMATION_CHAT_HELD_SEND_MESSAGE,
        `${route} held outside`,
      );
      // The held chat acting on its own delegate is admitted.
      const own = await request(`/delegations/${HELPER}/${route}`, 'own', body);
      expect(own.status, `${route} own`).toBeLessThan(500);
      expect(await own.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);
    }
    expect(effects.continue).toHaveBeenCalled();
  });

  test("a paired Station that cannot read the chat gets the route's own answer, never the hold", async () => {
    const { request } = app();
    for (const [route, body] of [
      ['continue', { clientTurnId: 'turn-2', message: 'Keep going.' }],
      ['respond', { requestId: 'r1', decision: 'accept' }],
      ['interrupt', {}],
    ] as const) {
      const response = await request(
        `/delegations/${HELPER}/${route}`,
        'peer',
        body,
      );
      expect(await response.text(), route).not.toContain(
        AUTOMATION_CHAT_HELD_CODE,
      );
    }
  });

  test("a held chat's Agent delegates to and chats with no other Station", async () => {
    const { request, effects } = app();
    const remote = { kind: 'saved', id: 'peer-station' } as const;
    await expectRefused(
      await request('/delegations', 'own', {
        clientTurnId: 'delegate-remote',
        prompt: 'Check this.',
        target: { environment: remote, agent: 'claude' },
      }),
      AUTOMATION_CHAT_HELD_SEND_MESSAGE,
      'delegation to another Station',
    );
    await expectRefused(
      await request('/chat', 'own', {
        message: 'Check this.',
        clientTurnId: 'chat-remote',
        target: { environment: remote, agent: 'claude' },
      }),
      AUTOMATION_CHAT_HELD_SEND_MESSAGE,
      'chat on another Station',
    );
    expect(effects.delegate).not.toHaveBeenCalled();
    expect(effects.chat).not.toHaveBeenCalled();
    // A local delegation is the held chat's own delegate.
    const local = await request('/delegations', 'own', {
      clientTurnId: 'delegate-local',
      prompt: 'Check this.',
      target: { environment: { kind: 'current' }, agent: 'claude' },
    });
    expect(await local.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);
  });

  test("memory continuation refuses another chat's Agent on a held chat; the held chat's own Agent continues it", async () => {
    const { request, effects } = app();
    await expectRefused(
      await request(`/conversations/${RULE}/memory-continuation`, 'other', {}),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'memory continuation other',
    );
    expect(effects.continueOnRequest).not.toHaveBeenCalled();
    await expectAnswered(
      await request(`/conversations/${RULE}/memory-continuation`, 'own', {}),
      202,
      'memory continuation own',
    );
  });

  test("the thread command route refuses another chat's Agent on a held chat, and a held chat's Agent outside its own", async () => {
    const { request, effects } = app();
    const interrupt = (threadId: string) => ({
      type: 'interruptTurn',
      threadId,
    });
    await expectRefused(
      await request('/commands', 'other', interrupt(RULE)),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'command other',
    );
    await expectRefused(
      await request('/commands', 'own', interrupt(QUIET)),
      AUTOMATION_CHAT_HELD_SEND_MESSAGE,
      'command held outside',
    );
    expect(effects.command).not.toHaveBeenCalled();
    for (const [caller, threadId] of [
      ['own', RULE],
      ['own', HELPER],
      ['helper', RULE],
      ['other', QUIET],
    ] as const) {
      const response = await request('/commands', caller, interrupt(threadId));
      expect(response.status, `${caller} ${threadId}`).toBeLessThan(500);
      expect(await response.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);
    }
    expect(effects.command).toHaveBeenCalled();
  });

  test("a person's command reads no target for the hold; an Agent's does", async () => {
    const { request, effects } = app();
    const interrupt = { type: 'interruptTurn', threadId: RULE };
    const person = await request('/commands', 'person', interrupt);
    expect(person.status).toBeLessThan(500);
    expect(await person.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);
    expect(effects.read).not.toHaveBeenCalled();
    expect(effects.command).toHaveBeenCalledOnce();
    await expectRefused(
      await request('/commands', 'other', interrupt),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'agent command',
    );
    expect(effects.read).toHaveBeenCalled();
  });

  test("a hold read that fails answers held, as the route's refusal, never a 500", async () => {
    const { request } = app({ lineageUnreadable: true });
    await expectRefused(
      await request(`/delegations/${HELPER}`, 'other'),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'unreadable lineage',
    );
    // A person in the app is never asked about the hold.
    await expectAnswered(
      await request(`/delegations/${HELPER}`, 'person'),
      200,
      'person',
    );
  });
});
