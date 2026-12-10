/**
 * #5869: a chat an automation rule started is not copied into another chat,
 * Task or share link, through the REAL `configureRuntimeRoutes` composition:
 * the routes see the hold reader built from the orchestration event store,
 * the Task graph and the untrusted-content marks, whatever the
 * `github-automation-new-items` preview says. The runtime HTTP credential
 * pipeline and support services are stubbed for the same reason as
 * `runtime-routes-project-task-room-principal.test.ts`. The untrusted-content
 * marks are Station's real store, marked the way the runtime marks a start.
 */
import { join } from 'node:path';
import {
  AUTOMATION_CHAT_HELD_CODE,
  AUTOMATION_CHAT_HELD_MESSAGE,
  AUTOMATION_CHAT_HELD_READ_MESSAGE,
} from '@kontourai/station-contracts/automation';
import { CONVERSATION_FORK_REFUSAL_CODES } from '@kontourai/station-contracts/orchestration';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { sharedUntrustedContentLedger } from '../../../services/plugins/untrusted-content-policy.js';
import { UntrustedConversationMarks } from '../../../services/plugins/untrusted-conversation-marks.js';
import { STATION_CONTROL_OPERATOR_PRINCIPAL_ID } from '../../../tools/station-control-policy.js';
import type { StationControlCaller } from '../../../tools/station-control-shared.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

vi.mock('../../bootstrap/runtime-http.js', async (importOriginal) => ({
  configureRuntimeHttp: () => undefined,
  configureRuntimeRouteClassificationGate: () => undefined,
  installStationEnvelopeMarker: (
    await importOriginal<typeof import('../../bootstrap/runtime-http.js')>()
  ).installStationEnvelopeMarker,
  LOOPBACK_DEVICE_SESSION_COOKIE: 'station-device',
  SECURE_DEVICE_SESSION_COOKIE: '__Host-station-device',
}));

// The fork resolves its Agents; the registry file is not this test's subject.
vi.mock('../../../domain/agent-registry.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../domain/agent-registry.js')
  >()),
  loadOrCreateAgentRegistry: async () => ({ defaultAgents: [] }),
}));

const runtimeSupportStub = new Proxy({}, { get: () => () => undefined });
vi.mock('../runtime-route-support.js', () => ({
  configureRuntimeSupportServices: () => ({
    schedulerService: runtimeSupportStub,
    notificationService: runtimeSupportStub,
    attentionProjection: runtimeSupportStub,
    webPushService: runtimeSupportStub,
    webPushEnabled: false,
  }),
  createRuntimeSystemRouteDeps: () => runtimeSupportStub,
}));

/** Answers every unlisted member with an inert, non-thenable function. */
function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      const proxy: unknown = new Proxy(() => undefined, {
        get: (_target, key) => (key === 'then' ? undefined : proxy),
      });
      return proxy;
    },
  }) as T;
}

// `rule-session` is the one Session of conversation `rule-conv`, bound to the
// rule-started Task `rule-task`, and marked at start as the automation runtime
// marks its reserved Session. `quiet-session` (conversation `quiet-conv`) is
// bound to `quiet-task`, which another rule started without marking it (a
// rule that admits only members). `person-session` is bound to
// `person-task`, which a person started. The marks are Station's real store.
const TASKS: Record<string, { id: string; createdBy: string }> = {
  'rule-task': { id: 'rule-task', createdBy: 'automation-rule' },
  'quiet-task': { id: 'quiet-task', createdBy: 'automation-rule' },
  'person-task': { id: 'person-task', createdBy: 'user' },
};
const BINDINGS: Record<string, string> = {
  'rule-session': 'rule-task',
  'quiet-session': 'quiet-task',
  'person-session': 'person-task',
};
const CONVERSATIONS: Record<string, string> = {
  'rule-session': 'rule-conv',
  'quiet-session': 'quiet-conv',
  'person-session': 'person-conv',
};

const SESSIONS_OF: Record<string, string[]> = Object.entries(
  CONVERSATIONS,
).reduce<Record<string, string[]>>((all, [sessionId, conversationId]) => {
  all[conversationId] = [...(all[conversationId] ?? []), sessionId];
  return all;
}, {});
const chatMessage = (sessionId: string) => ({
  id: `${sessionId}-m1`,
  role: 'assistant' as const,
  parts: [{ type: 'text' as const, text: `Widget review in ${sessionId}` }],
  metadata: { sessionId },
});

const searchHit = (sessionId: string) => ({
  version: UNIFIED_SEARCH_V1,
  id: `${sessionId}-m1`,
  key: `${sessionId}-m1`,
  providerId: 'station.messages',
  owner: { kind: 'local' },
  kind: 'message',
  scope: { sessionId },
  title: 'Widget review',
  snippet: `Widget review in ${sessionId}`,
  matchedFields: ['snippet'],
  currentness: { state: 'current', observedAt: '2026-12-01T00:00:00.000Z' },
  relevance: 1,
  openIntent: {
    kind: 'session-message',
    sessionId,
    messageId: `${sessionId}-m1`,
  },
});

/** A bound operator Agent in another conversation: its scope admits any chat. */
const OTHER_AGENT: StationControlCaller = {
  sessionId: 'person-session',
  conversationId: 'person-conv',
  assurance: 'bound',
  principal: {
    id: STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
    source: 'session-owner',
    elevationEligible: true,
  },
};
/** The held chat's own Agent. */
const OWN_AGENT: StationControlCaller = {
  ...OTHER_AGENT,
  sessionId: 'rule-session',
  conversationId: 'rule-conv',
};

describe('a chat an automation rule started, through the runtime routes (#5869)', () => {
  // Created first, so its directories go after the stores below close.
  const makeTempDir = trackTempDirs();
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
    sharedUntrustedContentLedger.attachDurableMarks(undefined);
  });

  async function compose(previewOn: boolean) {
    const directory = makeTempDir('station-automation-hold-');
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    stores.push(store);
    Reflect.set(store, 'readProjectTaskRoomExecutionBinding', (id: string) =>
      BINDINGS[id]
        ? { projectId: 'project-1', taskId: BINDINGS[id] }
        : undefined,
    );
    Reflect.set(store, 'conversationForSession', (id: string) =>
      CONVERSATIONS[id] ? { conversationId: CONVERSATIONS[id] } : undefined,
    );
    Reflect.set(store, 'conversationSessions', (id: string) =>
      Object.entries(CONVERSATIONS)
        .filter(([, conversation]) => conversation === id)
        .map(([sessionId]) => ({ sessionId })),
    );
    const marks = new UntrustedConversationMarks(directory);
    sharedUntrustedContentLedger.attachDurableMarks(marks);
    // What the automation runtime does at start for a rule that admits
    // outside authors: it marks the reserved Session.
    marks.mark('rule-session');
    const featurePreviews = new FeaturePreviewRegistry(directory, {
      info: () => undefined,
      error: () => undefined,
      warn: () => undefined,
      debug: () => undefined,
    } as never);
    const app = new Hono();
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        credential: 'operator-secret',
        authority: 'operator-credential',
        source: 'bearer',
        locality: 'home-possession',
      });
      // A Station Control call, bound the way the authority guard binds it.
      const caller = c.req.header('x-test-caller');
      if (caller)
        bindStationControlRequestAuthority(c.req.raw, {
          kind: 'caller',
          caller: caller === 'own' ? OWN_AGENT : OTHER_AGENT,
          boundOperator: true,
        });
      await next();
    });
    const readAssistantTurn = vi.fn(async () => ({ status: 'missing' }));
    const createTask = vi.fn();
    const context = deepStub({
      deploymentAuthentication: undefined,
      app,
      port: 4321,
      appConfig: {},
      featurePreviews,
      configLoader: {
        getProjectHomeDir: () => directory,
        loadAppConfig: () => ({}),
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      // The Station Agent's store holds none of these chats: each reads from
      // its runtime Sessions.
      memoryAdapters: new Map([
        [
          'default',
          deepStub({
            getConversation: async () => null,
            getConversationsByUserId: async () => [],
          }),
        ],
      ]),
      metricsLog: [],
      monitoringEvents: [],
      orchestrationEventStore: store,
      orchestrationService: deepStub({
        canUserReadSession: () => true,
        canUserReadConversation: () => true,
        currentConversationSessionId: (id: string) =>
          SESSIONS_OF[id]?.[0] ?? id,
        sessionQueries: deepStub({
          readAssistantTurn,
          readAnswerBasis: async () => ({ status: 'found' }),
        }),
        // Every chat reads as one message, so a read that is refused is
        // refused for the hold, after the caller's read succeeded.
        isRuntimeConversation: (id: string) => SESSIONS_OF[id] !== undefined,
        resolveConversationOpen: async (id: string) =>
          SESSIONS_OF[id] ? { conversation: { agentSlug: 'station' } } : null,
        readSessionConversation: async (id: string) =>
          CONVERSATIONS[id] ? { agentSlug: 'station' } : null,
        conversationSessionIds: (id: string) => SESSIONS_OF[id] ?? [id],
        readSessionMessages: (threadId: string) =>
          CONVERSATIONS[threadId] ? [chatMessage(threadId)] : [],
        readConversationForkSource: async (id: string) =>
          SESSIONS_OF[id]
            ? { messages: SESSIONS_OF[id].map(chatMessage) }
            : null,
        // Both chats carry the searched word in their titles.
        listSessionReadModel: async () =>
          ['rule-session', 'person-session', 'quiet-session'].map(
            (threadId) => ({
              threadId,
              conversationId: CONVERSATIONS[threadId],
              displayTitle: `Widget review ${threadId}`,
              updatedAt: '2026-12-01T00:00:00.000Z',
            }),
          ),
      }),
      // Station's message search finds the word in every chat.
      runtimeSearch: {
        search: async () => ({
          version: UNIFIED_SEARCH_V1,
          state: 'available',
          results: Object.keys(CONVERSATIONS).map(searchHit),
          sources: [],
        }),
        readMessagePage: async () => ({ state: 'not-found' }),
        open: async () => ({ state: 'not-found' }),
      },
      taskGraphService: deepStub({
        readTask: (id: string) => TASKS[id] ?? null,
        readTaskView: (id: string) => TASKS[id] ?? null,
        listTasks: () => [],
        createTask,
      }),
      projectService: { listProjects: () => [] },
      agentService: deepStub({
        listAgents: async () => [
          { slug: 'station', name: 'Station' },
          { slug: 'codex', name: 'Codex' },
        ],
      }),
      environmentSecurityService: deepStub({
        authorizeCredential: (credential: string) =>
          credential === 'operator-secret',
        verifyOperatorCredential: (credential: string) =>
          credential === 'operator-secret',
        resolveGrantedScope: () => 'orchestration:read orchestration:operate',
        identifyDevice: () => undefined,
        devicePairing: {
          listDevices: () => [],
          listKnownPrincipals: () => [],
          environmentId: () => 'environment-local',
        },
      }),
    });
    Reflect.set(
      context,
      'buildRuntimeContext',
      () =>
        new Proxy(context, {
          get: (target, key) =>
            key === 'orchestrationEventStore'
              ? store
              : Reflect.get(target, key),
        }),
    );
    const result = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    await result.kitLifecycleReady;
    await featurePreviews.setEnabled('github-automation-new-items', previewOn);
    expect(
      featurePreviews.list().find((p) => p.id === 'github-automation-new-items')
        ?.enabled,
    ).toBe(previewOn);
    const request = (path: string, body?: unknown, caller?: 'own' | 'other') =>
      app.request(
        path,
        {
          ...(body === undefined
            ? {}
            : { method: 'POST', body: JSON.stringify(body) }),
          headers: {
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
            ...(caller ? { 'x-test-caller': caller } : {}),
          },
        },
        { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
      );
    return { request, readAssistantTurn, createTask, marks };
  }

  test.each([
    ['on', true],
    ['off', false],
  ])(
    'with the preview %s, nothing copies that chat elsewhere',
    async (_label, previewOn) => {
      const { request, readAssistantTurn, createTask } =
        await compose(previewOn);
      const hold = await request(
        '/api/orchestration/sessions/rule-session/automation-hold',
      );
      expect(await readJson(hold)).toEqual({
        success: true,
        data: { ruleStarted: true, held: true },
      });

      const shaped = await request('/api/tasks', {
        projectId: 'project-1',
        title: 'From the chat',
        shapingSource: { sessionId: 'rule-session', turnId: 'turn-1' },
      });
      expect(shaped.status).toBe(403);
      expect(await readJson(shaped)).toMatchObject({
        code: AUTOMATION_CHAT_HELD_CODE,
        error: AUTOMATION_CHAT_HELD_MESSAGE,
      });
      expect(readAssistantTurn).not.toHaveBeenCalled();
      expect(createTask).not.toHaveBeenCalled();

      const referenced = await request('/api/tasks/person-task/references', {
        kind: 'turn',
        sessionId: 'rule-session',
        turnId: 'turn-1',
      });
      expect(referenced.status).toBe(403);
      expect(await readJson(referenced)).toMatchObject({
        code: AUTOMATION_CHAT_HELD_CODE,
      });

      const shared = await request('/api/shares', {
        sessionId: 'rule-session',
        turnId: 'turn-1',
      });
      expect(shared.status).toBe(403);
      expect(await readJson(shared)).toMatchObject({
        code: AUTOMATION_CHAT_HELD_CODE,
      });

      const forked = await request(
        '/agents/station/conversations/rule-conv/fork',
        { targetAgent: 'codex' },
      );
      expect(forked.status).toBe(403);
      expect(await readJson(forked)).toMatchObject({
        code: CONVERSATION_FORK_REFUSAL_CODES.automationHeld,
      });
    },
  );

  test('a chat in a Task a person started is not held', async () => {
    const { request } = await compose(true);
    const hold = await request(
      '/api/orchestration/sessions/person-session/automation-hold',
    );
    expect(await readJson(hold)).toEqual({
      success: true,
      data: { ruleStarted: false, held: false },
    });
    const forked = await request(
      '/agents/station/conversations/person-conv/fork',
      { targetAgent: 'codex' },
    );
    expect(await readJson(forked)).not.toMatchObject({
      code: CONVERSATION_FORK_REFUSAL_CODES.automationHeld,
    });
  });

  test("a chat a rule started without marking it still forks, and clearing a held chat's mark restores its fork", async () => {
    const { request, marks } = await compose(true);
    const quiet = await request(
      '/api/orchestration/sessions/quiet-session/automation-hold',
    );
    expect(await readJson(quiet)).toEqual({
      success: true,
      data: { ruleStarted: true, held: false },
    });
    const quietFork = await request(
      '/agents/station/conversations/quiet-conv/fork',
      { targetAgent: 'codex' },
    );
    expect(await readJson(quietFork)).not.toMatchObject({
      code: CONVERSATION_FORK_REFUSAL_CODES.automationHeld,
    });

    const held = await request('/agents/station/conversations/rule-conv/fork', {
      targetAgent: 'codex',
    });
    expect(await readJson(held)).toMatchObject({
      code: CONVERSATION_FORK_REFUSAL_CODES.automationHeld,
    });
    marks.clear('rule-session', 'human:test:person');
    const cleared = await request(
      '/api/orchestration/sessions/rule-session/automation-hold',
    );
    expect(await readJson(cleared)).toEqual({
      success: true,
      data: { ruleStarted: true, held: false },
    });
    const restored = await request(
      '/agents/station/conversations/rule-conv/fork',
      { targetAgent: 'codex' },
    );
    expect(await readJson(restored)).not.toMatchObject({
      code: CONVERSATION_FORK_REFUSAL_CODES.automationHeld,
    });
  });

  test.each([
    ['on', true],
    ['off', false],
  ])(
    "with the preview %s, another chat's Agent cannot read a held chat or find it in search; its own Agent and a person can",
    async (_label, previewOn) => {
      const { request } = await compose(previewOn);
      for (const path of [
        '/api/conversations/rule-conv/read',
        '/api/conversations/rule-session/read',
        '/agents/station/conversations/rule-conv/messages',
      ]) {
        const read = await request(path, undefined, 'other');
        expect(read.status, path).toBe(403);
        expect(await readJson(read), path).toMatchObject({
          code: AUTOMATION_CHAT_HELD_CODE,
          error: AUTOMATION_CHAT_HELD_READ_MESSAGE,
        });
      }
      // Controls: an ordinary chat reads, the held chat's own Agent reads its
      // own, and a person in the app is never refused for the hold.
      const plain = await request(
        '/api/conversations/quiet-conv/read',
        undefined,
        'other',
      );
      expect(await readJson(plain)).not.toMatchObject({
        code: AUTOMATION_CHAT_HELD_CODE,
      });
      const own = await request(
        '/api/conversations/rule-conv/read',
        undefined,
        'own',
      );
      expect(await readJson(own)).not.toMatchObject({
        code: AUTOMATION_CHAT_HELD_CODE,
      });
      for (const path of [
        '/api/conversations/rule-conv/read',
        '/agents/station/conversations/rule-conv/messages',
      ]) {
        const person = await request(path);
        expect(await readJson(person), path).not.toMatchObject({
          code: AUTOMATION_CHAT_HELD_CODE,
        });
      }

      const search = await request(
        '/api/conversations/work/search?query=widget',
        undefined,
        'other',
      );
      expect(search.status).toBe(200);
      const found = (
        (await readJson(search)) as {
          data: { results: { conversationId: string; snippet: string }[] };
        }
      ).data.results.map((row) => row.conversationId);
      expect(found).toContain('quiet-conv');
      expect(found).toContain('person-conv');
      expect(found).not.toContain('rule-conv');
      const ownSearch = await request(
        '/api/conversations/work/search?query=widget',
        undefined,
        'own',
      );
      expect(
        (
          (await readJson(ownSearch)) as {
            data: { results: { conversationId: string }[] };
          }
        ).data.results.map((row) => row.conversationId),
      ).toContain('rule-conv');
    },
  );

  test("another chat's Agent gets no hit from a held chat in message search, sends it no work, and reads no answer of it to assess", async () => {
    const { request } = await compose(false);
    const sessionsFound = async (caller?: 'own' | 'other') => {
      const response = await request(
        '/api/search',
        { version: UNIFIED_SEARCH_V1, query: 'widget' },
        caller,
      );
      expect(response.status).toBe(200);
      return (
        (await readJson(response)) as {
          data: { results: { scope: { sessionId: string } }[] };
        }
      ).data.results.map((hit) => hit.scope.sessionId);
    };
    const other = await sessionsFound('other');
    expect(other).toContain('quiet-session');
    expect(other).not.toContain('rule-session');
    expect(await sessionsFound('own')).toContain('rule-session');
    expect(await sessionsFound()).toContain('rule-session');

    const send = (sessionId: string) =>
      request(
        '/api/orchestration/session-control/send',
        {
          sessionId,
          text: 'Summarise what you found.',
          mode: 'auto',
          requestKey: `send-${sessionId}`,
        },
        'other',
      );
    const sent = await send('rule-session');
    expect(sent.status).toBe(403);
    expect(await readJson(sent)).toMatchObject({
      code: AUTOMATION_CHAT_HELD_CODE,
      error: AUTOMATION_CHAT_HELD_READ_MESSAGE,
    });
    // An unheld chat goes past the hold into delivery, which these stubs do
    // not carry; only that it is not the hold's refusal is asserted.
    expect(await (await send('quiet-session')).text()).not.toContain(
      AUTOMATION_CHAT_HELD_CODE,
    );
    // send_message continuing the conversation is refused the same way.
    const continueChat = (conversationId: string, caller?: 'own' | 'other') =>
      request(
        '/api/orchestration/chat',
        {
          target: { agent: 'station' },
          message: 'Summarise what you found.',
          conversationId,
          clientTurnId: `continue-${conversationId}-${caller ?? 'person'}`,
        },
        caller,
      );
    const continued = await continueChat('rule-conv', 'other');
    expect(continued.status).toBe(403);
    expect(await readJson(continued)).toMatchObject({
      code: AUTOMATION_CHAT_HELD_CODE,
      error: AUTOMATION_CHAT_HELD_READ_MESSAGE,
    });
    for (const [conversationId, caller] of [
      ['quiet-conv', 'other'],
      ['rule-conv', 'own'],
      ['rule-conv', undefined],
    ] as const)
      expect(
        await (await continueChat(conversationId, caller)).text(),
        `${conversationId} ${caller}`,
      ).not.toContain(AUTOMATION_CHAT_HELD_CODE);

    const target = (sessionId: string, caller?: 'own' | 'other') =>
      request(
        `/api/orchestration/sessions/${sessionId}/turns/turn-1/assessment/target`,
        undefined,
        caller,
      );
    const assessed = await target('rule-session', 'other');
    expect(assessed.status).toBe(403);
    expect(await readJson(assessed)).toMatchObject({
      code: AUTOMATION_CHAT_HELD_CODE,
    });
    for (const [sessionId, caller] of [
      ['quiet-session', 'other'],
      ['rule-session', 'own'],
      ['rule-session', undefined],
    ] as const)
      expect(
        await readJson(await target(sessionId, caller)),
        `${sessionId} ${caller}`,
      ).not.toMatchObject({ code: AUTOMATION_CHAT_HELD_CODE });
  });

  test("another chat's Agent reads no held chat's events or answer basis, and continues it through no route", async () => {
    const { request } = await compose(false);
    const reads = (sessionId: string) => [
      `/api/orchestration/sessions/${sessionId}`,
      `/api/orchestration/sessions/${sessionId}?view=window-v1`,
      `/api/orchestration/sessions/${sessionId}/event-page`,
      `/api/orchestration/sessions/${sessionId}/event-window`,
      `/api/orchestration/sessions/${sessionId}/turns/turn-1/basis`,
    ];
    for (const path of [...reads('rule-session'), ...reads('rule-conv')]) {
      const read = await request(path, undefined, 'other');
      expect(read.status, path).toBe(403);
      expect(await readJson(read), path).toMatchObject({
        code: AUTOMATION_CHAT_HELD_CODE,
        error: AUTOMATION_CHAT_HELD_READ_MESSAGE,
      });
    }
    const continueChat = (conversationId: string, caller?: 'own' | 'other') =>
      request(
        `/api/orchestration/chat/${conversationId}/continue`,
        {
          message: 'Summarise what you found.',
          clientTurnId: `resume-${conversationId}-${caller ?? 'person'}`,
        },
        caller,
      );
    const continued = await continueChat('rule-conv', 'other');
    expect(continued.status).toBe(403);
    expect(await readJson(continued)).toMatchObject({
      code: AUTOMATION_CHAT_HELD_CODE,
    });
    // Controls: an ordinary chat, the held chat's own Agent, and a person.
    for (const [sessionId, caller] of [
      ['quiet-session', 'other'],
      ['rule-session', 'own'],
      ['rule-session', undefined],
    ] as const)
      for (const path of reads(sessionId))
        expect(
          await (await request(path, undefined, caller)).text(),
          `${path} ${caller}`,
        ).not.toContain(AUTOMATION_CHAT_HELD_CODE);
    for (const [conversationId, caller] of [
      ['quiet-conv', 'other'],
      ['rule-conv', 'own'],
      ['rule-conv', undefined],
    ] as const)
      expect(
        await (await continueChat(conversationId, caller)).text(),
        `${conversationId} ${caller}`,
      ).not.toContain(AUTOMATION_CHAT_HELD_CODE);
  });
});
