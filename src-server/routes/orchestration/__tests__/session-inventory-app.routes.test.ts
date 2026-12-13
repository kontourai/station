import { AUTOMATION_CHAT_HELD_CODE } from '@kontourai/station-contracts/automation';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import {
  bindStationControlRequestAuthority,
  type StationControlRequestAuthority,
} from '../../../security/station-control-request-authority.js';
import { createAutomationChatHold } from '../../../services/automation/automation-chat-hold.js';
import { createOrchestrationRoutes } from '../orchestration.js';
import { createTaskRoutes } from '../tasks.js';

const occurrenceId = 'occurrence_'.padEnd(32, 'a');
const continuationToken = 'continuation_'.padEnd(32, 'b');
const appResult = {
  status: 'available' as const,
  occurrenceId,
  data: {
    version: 'station.session-inventory-mcp/v1',
    kind: 'projection',
    projection: {},
  },
  continuations: [{ groupId: 'inputs' as const, continuationToken }],
};
const body = (value: unknown) => JSON.stringify(value);

describe('Session inventory App read routes', () => {
  test.each([undefined, '1', '2', '3'])(
    'HTTP protocol %s reaches the inventory owner on reads and pages',
    async (protocol) => {
      const inventory = {
        read: vi.fn(async () => ({
          status: 'found' as const,
          projection: { marker: 'read' },
        })),
        page: vi.fn(async () => ({
          status: 'found' as const,
          page: { marker: 'page' },
        })),
      };
      const app = createOrchestrationRoutes(
        { canUserReadSession: () => true } as never,
        {
          eventBus: { subscribe: () => () => {} },
          logger: { debug: vi.fn() },
          getUserId: () => 'fixture-user',
          isRequestPrincipalCurrent: () => true,
          sessionInventory: inventory as never,
        },
      );
      const options = {
        headers: protocol ? { 'X-Station-Client-Protocol': protocol } : {},
      };
      expect(
        (
          await app.request(
            '/sessions/station:1/inventory?scope=current-answer&turnId=turn-a',
            options,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            '/sessions/station:1/inventory/groups/execution?scope=current-answer&turnId=turn-a',
            options,
          )
        ).status,
      ).toBe(200);
      for (const read of [inventory.read, inventory.page])
        expect(read).toHaveBeenCalledWith(
          expect.objectContaining({
            clientProtocol: Number(protocol ?? 1),
            scope: {
              kind: 'current-answer',
              sessionId: 'station:1',
              turnId: 'turn-a',
            },
          }),
        );
    },
  );

  test('direct Session open/page/revoke are opaque no-store and preserve only capability metadata', async () => {
    let principalCurrent = true;
    let aclCurrent = true;
    const module = {
      open: vi.fn(async () => appResult),
      page: vi.fn(async () => appResult),
      revoke: vi.fn(),
    };
    const app = createOrchestrationRoutes(
      { canUserReadSession: () => aclCurrent } as any,
      {
        eventBus: { subscribe: () => () => {} },
        logger: { debug: vi.fn() },
        getUserId: () => 'fixture-user',
        isRequestPrincipalCurrent: () => principalCurrent,
        callerBindingForRequest: () => 'caller_'.padEnd(32, 'c'),
        sessionInventoryAppRead: module as any,
      },
    );
    const request = (value: unknown, method = 'POST') =>
      app.request('/sessions/session-a/inventory/app-read', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body(value),
      });
    const opened = await request({
      operation: 'open',
      scope: { kind: 'whole-session', sessionId: 'session-a' },
    });
    expect(opened.headers.get('cache-control')).toContain('private, no-store');
    expect(await opened.json()).toEqual({
      success: true,
      data: appResult.data,
      meta: {
        'station.session-inventory-app/v1': {
          occurrenceId,
          continuations: appResult.continuations,
        },
      },
    });
    expect(module.open).toHaveBeenCalledWith(
      expect.objectContaining({
        routeFamily: 'orchestration',
        callerBinding: 'caller_'.padEnd(32, 'c'),
      }),
    );
    await request({
      operation: 'page',
      scope: { kind: 'whole-session', sessionId: 'session-a' },
      occurrenceId,
      groupId: 'inputs',
      continuationToken,
    });
    expect(module.page).toHaveBeenCalledWith(
      expect.objectContaining({
        occurrenceId,
        groupId: 'inputs',
        continuationToken,
      }),
    );
    const revoked = await request({ occurrenceId }, 'DELETE');
    expect(revoked.status).toBe(200);
    expect(module.revoke).toHaveBeenCalledWith(
      expect.objectContaining({ routeFamily: 'orchestration', occurrenceId }),
    );

    principalCurrent = false;
    aclCurrent = false;
    const denied = await request({
      operation: 'open',
      scope: { kind: 'whole-session', sessionId: 'session-a' },
    });
    expect(denied.status).toBe(503);
    expect(await denied.json()).toEqual({
      success: false,
      error: 'Session inventory unavailable',
    });
    expect(module.open).toHaveBeenCalledTimes(2);
  });

  test('Task app read rejects mismatched Task/Session scope and rechecks the Task relation before publication', async () => {
    let relation = true;
    let principalCurrent = true;
    const module = {
      open: vi.fn(async () => appResult),
      page: vi.fn(),
      revoke: vi.fn(),
    };
    const graph = {
      readTask: () => ({ id: 'task-a' }),
      readSessionRelations: () => ({
        links: relation
          ? [
              {
                sourceType: 'task',
                sourceId: 'task-a',
                targetType: 'session',
                targetId: 'session-a',
              },
            ]
          : [],
      }),
    };
    const app = createTaskRoutes(graph as any, {
      taskDispatcher: { dispatch: async () => ({}) } as any,
      readAuthorityForRequest: () =>
        sessionReadAuthorityFromRequest('fixture-user', undefined, undefined),
      canReadSession: (sessionId) => sessionId === 'session-a',
      isRequestPrincipalCurrent: () => principalCurrent,
      callerBindingForRequest: () => 'caller_'.padEnd(32, 'c'),
      sessionInventoryAppRead: module as any,
    });
    const post = (scope: unknown) =>
      app.request('/task-a/sessions/session-a/inventory/app-read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body({ operation: 'open', scope }),
      });
    const mismatch = await post({
      kind: 'kept-in-task',
      taskId: 'task-b',
      sessionId: 'session-a',
    });
    expect(mismatch.status).toBe(503);
    expect(module.open).not.toHaveBeenCalled();
    relation = false;
    const drift = await post({
      kind: 'kept-in-task',
      taskId: 'task-a',
      sessionId: 'session-a',
    });
    expect(drift.status).toBe(503);
    relation = true;
    principalCurrent = false;
    const denied = await post({
      kind: 'kept-in-task',
      taskId: 'task-a',
      sessionId: 'session-a',
    });
    expect(denied.status).toBe(503);
  });

  test('Task app read revokes an available deferred occurrence when its relation drifts before publication', async () => {
    let relation = true;
    let release!: () => void;
    const module = {
      open: vi.fn(
        () =>
          new Promise<typeof appResult>((resolve) => {
            release = () => resolve(appResult);
          }),
      ),
      page: vi.fn(),
      revoke: vi.fn(),
    };
    const graph = {
      readTask: () => ({ id: 'task-a' }),
      readSessionRelations: () => ({
        links: relation
          ? [
              {
                sourceType: 'task',
                sourceId: 'task-a',
                targetType: 'session',
                targetId: 'session-a',
              },
            ]
          : [],
      }),
    };
    const app = createTaskRoutes(graph as any, {
      taskDispatcher: { dispatch: async () => ({}) } as any,
      readAuthorityForRequest: () =>
        sessionReadAuthorityFromRequest('fixture-user', undefined, undefined),
      canReadSession: () => true,
      isRequestPrincipalCurrent: () => true,
      callerBindingForRequest: () => 'caller_'.padEnd(32, 'c'),
      sessionInventoryAppRead: module as any,
    });
    const response = app.request(
      '/task-a/sessions/session-a/inventory/app-read',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body({
          operation: 'open',
          scope: {
            kind: 'kept-in-task',
            taskId: 'task-a',
            sessionId: 'session-a',
          },
        }),
      },
    );
    await vi.waitFor(() => expect(module.open).toHaveBeenCalledOnce());
    relation = false;
    release();
    const resolved = await response;
    expect(resolved.status).toBe(503);
    expect(await resolved.json()).toEqual({
      success: false,
      error: 'Session inventory unavailable',
    });
    expect(module.revoke).toHaveBeenCalledWith(
      expect.objectContaining({
        routeFamily: 'task',
        callerBinding: 'caller_'.padEnd(32, 'c'),
        occurrenceId,
        scope: {
          kind: 'kept-in-task',
          taskId: 'task-a',
          sessionId: 'session-a',
        },
      }),
    );
  });
});

// #5869: what a held chat's answer used and made is its content. Another
// chat's Agent gets the refusal once its own read succeeded, and the
// occurrence the read opened is revoked; the held chat's own Agent and a
// person read it.
describe('Session inventory of a held automation chat (#5869)', () => {
  const hold = createAutomationChatHold({
    conversationForSession: () => undefined,
    conversationSessions: () => [],
    ruleStartFor: (id) =>
      id === 'session-a' ? { taskId: 'rule-task' } : undefined,
  });
  const caller = (sessionId: string): StationControlRequestAuthority => ({
    kind: 'caller',
    boundOperator: true,
    caller: {
      sessionId,
      assurance: 'bound',
      principal: {
        id: 'local-operator',
        source: 'session-owner',
        elevationEligible: true,
      },
    },
  });
  const host = (
    routes: Hono,
    authority: StationControlRequestAuthority | undefined,
  ) => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      if (authority) bindStationControlRequestAuthority(c.req.raw, authority);
      await next();
    });
    app.route('/', routes);
    return app;
  };
  const module = () => ({
    open: vi.fn(async () => appResult),
    page: vi.fn(async () => appResult),
    revoke: vi.fn(),
  });

  test.each([
    ['another chat’s Agent', caller('other-session'), 403],
    ['the held chat’s own Agent', caller('session-a'), 200],
    ['a person', undefined, 200],
  ] as const)('the Session route: %s', async (_name, authority, status) => {
    const inventory = module();
    const app = host(
      createOrchestrationRoutes({ canUserReadSession: () => true } as never, {
        eventBus: { subscribe: () => () => {} },
        logger: { debug: vi.fn() },
        getUserId: () => 'fixture-user',
        isRequestPrincipalCurrent: () => true,
        callerBindingForRequest: () => 'caller_'.padEnd(32, 'c'),
        sessionInventoryAppRead: inventory as never,
        automationChatHold: hold,
      }) as never,
      authority,
    );
    const response = await app.request(
      '/sessions/session-a/inventory/app-read',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body({
          operation: 'open',
          scope: { kind: 'whole-session', sessionId: 'session-a' },
        }),
      },
    );
    expect(response.status).toBe(status);
    if (status === 403) {
      expect(await response.json()).toMatchObject({
        code: AUTOMATION_CHAT_HELD_CODE,
      });
      expect(inventory.revoke).toHaveBeenCalledWith(
        expect.objectContaining({ occurrenceId }),
      );
    } else expect(inventory.revoke).not.toHaveBeenCalled();
  });

  test.each([
    ['another chat’s Agent', caller('other-session'), 403],
    ['the held chat’s own Agent', caller('session-a'), 200],
    ['a person', undefined, 200],
  ] as const)('the Task route: %s', async (_name, authority, status) => {
    const inventory = module();
    const graph = {
      readTask: () => ({ id: 'task-a' }),
      readSessionRelations: () => ({
        links: [
          {
            sourceType: 'task',
            sourceId: 'task-a',
            targetType: 'session',
            targetId: 'session-a',
          },
        ],
      }),
    };
    const app = host(
      createTaskRoutes(graph as never, {
        taskDispatcher: { dispatch: async () => ({}) } as never,
        readAuthorityForRequest: () =>
          sessionReadAuthorityFromRequest('fixture-user', undefined, undefined),
        canReadSession: () => true,
        isRequestPrincipalCurrent: () => true,
        callerBindingForRequest: () => 'caller_'.padEnd(32, 'c'),
        sessionInventoryAppRead: inventory as never,
        automationChatHold: hold,
      }) as never,
      authority,
    );
    const response = await app.request(
      '/task-a/sessions/session-a/inventory/app-read',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body({
          operation: 'open',
          scope: {
            kind: 'kept-in-task',
            taskId: 'task-a',
            sessionId: 'session-a',
          },
        }),
      },
    );
    expect(response.status).toBe(status);
    if (status === 403)
      expect(inventory.revoke).toHaveBeenCalledWith(
        expect.objectContaining({ occurrenceId }),
      );
    else expect(inventory.revoke).not.toHaveBeenCalled();
  });
});

describe('Exact inventory input inspection', () => {
  test('reads only the selected Session/event/turn and publishes bounded no-store content', async () => {
    const readUserInput = vi.fn(async () => ({
      status: 'found',
      sessionId: 'session-a',
      eventId: 'input-a',
      turnId: 'turn-a',
      input: {
        prompt: 'Compare the two invoices, including tax.',
        attachments: [],
      },
    }));
    const app = createOrchestrationRoutes(
      {
        canUserReadSession: () => true,
        sessionQueries: { readUserInput },
      } as never,
      {
        eventBus: { subscribe: () => () => {} },
        logger: { debug: vi.fn() },
        getUserId: () => 'owner',
        isRequestPrincipalCurrent: () => true,
      },
    );
    const response = await app.request(
      '/sessions/session-a/inputs/input-a?turnId=turn-a',
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({
      data: { input: { prompt: 'Compare the two invoices, including tax.' } },
    });
    expect(readUserInput).toHaveBeenCalledWith(
      { type: 'user-input', threadId: 'session-a', eventId: 'input-a' },
      expect.anything(),
    );
    expect(
      (
        await app.request(
          '/sessions/session-a/inputs/input-a?turnId=another-turn',
        )
      ).status,
    ).toBe(404);
  });

  test.each(['principal', 'session', 'wrong-event', 'oversized'] as const)(
    'withholds content after %s changes during the owner read',
    async (failure) => {
      let current = true;
      const readUserInput = vi.fn(async () => {
        current = false;
        return {
          status: 'found',
          sessionId: 'session-a',
          eventId: failure === 'wrong-event' ? 'other' : 'input-a',
          turnId: 'turn-a',
          input: {
            prompt:
              failure === 'oversized' ? 'x'.repeat(262145) : 'Protected input',
            attachments: [],
          },
        };
      });
      const app = createOrchestrationRoutes(
        {
          canUserReadSession: () => failure !== 'session' || current,
          sessionQueries: { readUserInput },
        } as never,
        {
          eventBus: { subscribe: () => () => {} },
          logger: { debug: vi.fn() },
          getUserId: () => 'owner',
          isRequestPrincipalCurrent: () => failure !== 'principal' || current,
        },
      );
      const response = await app.request(
        '/sessions/session-a/inputs/input-a?turnId=turn-a',
      );
      expect(response.status).toBe(failure === 'oversized' ? 503 : 404);
      expect(await response.text()).not.toContain('Protected input');
    },
  );
});
