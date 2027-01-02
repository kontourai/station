/**
 * #5869: a chat an automation rule started is held, through the REAL
 * `configureRuntimeRoutes` composition: the routes see the hold reader built
 * from the orchestration event store, whatever the
 * `githubAutomationObservations` setting (which carries new item triggers)
 * says. The conversations, their
 * lineage (a continuation Session), the Task room bindings, the verified
 * delegation and the rule's own start record are all written to a real
 * event store; nothing replaces its methods. The runtime HTTP credential
 * pipeline and support services are stubbed for the same reason as
 * `runtime-routes-project-task-room-principal.test.ts`, and the Task basis
 * composition answers one fixed basis so the Task basis route is reached.
 * Station's real untrusted-content mark store is attached, to show the hold
 * does not depend on it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import {
  AUTOMATION_CHAT_HELD_CHANGE_MESSAGE,
  AUTOMATION_CHAT_HELD_CODE,
  AUTOMATION_CHAT_HELD_MESSAGE,
  AUTOMATION_CHAT_HELD_READ_MESSAGE,
  AUTOMATION_CHAT_HELD_SEND_MESSAGE,
} from '@kontourai/station-contracts/automation';
import {
  PAIRING_SCOPES,
  PUBLIC_STATION_HANDSHAKE_PATH,
} from '@kontourai/station-contracts/environment-security';
import { CONVERSATION_FORK_REFUSAL_CODES } from '@kontourai/station-contracts/orchestration';
import { STATION_TASK_BASIS_COLLECTION_VERSION } from '@kontourai/station-contracts/task-basis';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  bindRuntimeLocalOperator,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { PeerCredentialStore } from '../../../services/peers/peer-credential-store.js';
import { sharedUntrustedContentLedger } from '../../../services/plugins/untrusted-content-policy.js';
import { UntrustedConversationMarks } from '../../../services/plugins/untrusted-conversation-marks.js';
import { STATION_CONTROL_OPERATOR_PRINCIPAL_ID } from '../../../tools/station-control-policy.js';
import type { StationControlCaller } from '../../../tools/station-control-shared.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

/**
 * Another Station is stopped at the gate, before these routes. Opened here to
 * show that they refuse it by themselves too.
 */
const stationGate = vi.hoisted(() => ({ open: false }));
vi.mock('../../../security/station-connection-calls.js', async (original) => {
  const actual =
    await original<
      typeof import('../../../security/station-connection-calls.js')
    >();
  return {
    ...actual,
    stationMayCall: (call: Parameters<typeof actual.stationMayCall>[0]) =>
      stationGate.open || actual.stationMayCall(call),
  };
});
/**
 * A send that goes past the hold first asks its own Station who it is. That
 * one question is answered here, and counted: the addresses it could go to
 * (`STATION_API_BASE`, a bound port, `STATION_PORT`, `PORT`, the default) can
 * all belong to a Station that really runs on this computer.
 */
const OWN_STATION = 'http://own-station.invalid';
const handshake = { asked: 0, answers: false };
beforeEach(() => {
  handshake.asked = 0;
  handshake.answers = false;
  vi.stubEnv('STATION_API_BASE', OWN_STATION);
  const fetchElsewhere = globalThis.fetch;
  vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
    const [input, init] = call;
    if (
      input !== OWN_STATION + PUBLIC_STATION_HANDSHAKE_PATH ||
      (init?.method ?? 'GET') !== 'GET'
    )
      return fetchElsewhere(...call);
    handshake.asked += 1;
    if (!handshake.answers) throw new TypeError('fetch failed');
    return Response.json({ environmentId: 'own-environment' });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  stationGate.open = false;
});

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

/** The Task basis the composition answers: one answer from `basisSession`. */
const basisSession = vi.hoisted(() => ({ current: 'rule-session' }));
vi.mock(
  '../../../services/projects/task-basis-runtime-composition.js',
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import('../../../services/projects/task-basis-runtime-composition.js')
      >();
    return {
      ...original,
      createTaskBasisRuntimeComposition: (
        input: Parameters<typeof original.createTaskBasisRuntimeComposition>[0],
      ) => {
        const composed = original.createTaskBasisRuntimeComposition(input);
        return {
          ...composed,
          taskBasis: {
            ...composed.taskBasis,
            read: async ({ taskId }: { taskId: string }) => ({
              status: 'found' as const,
              data: {
                version: STATION_TASK_BASIS_COLLECTION_VERSION,
                taskId,
                answers: [
                  {
                    answerReferenceId: 'answer-ref-1',
                    projection: {
                      version: 'surface.basis-projection/v1',
                      answer: {
                        owner: { authority: '@kontourai/thread' },
                        state: 'available',
                        observedAt: '2026-12-01T00:00:00.000Z',
                        value: {
                          ref: {
                            authority: '@kontourai/thread',
                            schemaVersion: '1.2.0',
                            kind: 'assistant-message',
                            standing: 'observed',
                            threadId: basisSession.current,
                            messageId: `${basisSession.current}-m1`,
                          },
                          fact: 'answer-observed',
                          observedAt: '2026-12-01T00:00:00.000Z',
                        },
                      },
                      standing: 'execution-only',
                      unresolvedReason: null,
                      assessment: {
                        owner: { authority: '@kontourai/surface' },
                        state: 'not-captured',
                        observedAt: '2026-12-01T00:00:00.000Z',
                      },
                      regions: {
                        inputs: [],
                        execution: [],
                        process: [],
                        outcomes: [],
                        support: [],
                        sources: [],
                        live: [],
                      },
                      relationships: [],
                      gaps: [],
                    },
                  },
                ],
                unassociated: [],
                keptToolResults: [],
                keptGateEvaluations: [],
                gaps: [],
              },
            }),
          },
        };
      },
    };
  },
);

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

// Each root Session is its own conversation (Station's lineage names a
// root conversation after its first Session).
//   rule-session    the rule started it: its start record is written, and it
//                   is bound to the rule's Task `rule-task`. Not marked.
//   RULE_NEXT       a continuation Session of the rule's conversation.
//   helper-session  a chat the rule chat's Agent delegated to (a verified
//                   ownership edge, derived from the caller).
//   task-rule-task-2  a person pressed Start on the rule's Task: bound to
//                   `rule-task`, no start record.
//   person-session  an ordinary chat; the "other" Agent lives here.
//   quiet-session   an ordinary chat, marked as having read untrusted content.
const RULE = 'rule-session';
const RULE_NEXT = 'rule-session:session:0b8f2a7e-5c1d-4e7a-9f3b-2d6c8e1a4b5f';
const HELPER = 'helper-session';
const PERSON_ON_RULE_TASK = 'task-rule-task-2';
const PERSON = 'person-session';
const QUIET = 'quiet-session';
const ROOTS = [RULE, HELPER, PERSON_ON_RULE_TASK, PERSON, QUIET];
/** A conversation in the Station Agent's own file store (no runtime Session). */
const NOTE = 'note-chat';
const OPERATOR_USER = 'human:local:operator';
const CREATED = '2026-12-01T00:00:00.000Z';

const chatMessage = (sessionId: string) => ({
  id: `${sessionId}-m1`,
  role: 'assistant' as const,
  parts: [{ type: 'text' as const, text: `Widget review in ${sessionId}` }],
  metadata: { sessionId, turnId: 'turn-1', answerEligible: true },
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
  currentness: { state: 'current', observedAt: CREATED },
  relevance: 1,
  openIntent: {
    kind: 'session-message',
    sessionId,
    messageId: `${sessionId}-m1`,
  },
});

const operator = {
  id: STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
  source: 'session-owner',
  elevationEligible: true,
} as const;
/** Station Control callers, by the conversation their Agent works in. */
const CALLERS = {
  /** A bound operator Agent in another conversation: its scope admits any chat. */
  other: {
    sessionId: PERSON,
    conversationId: PERSON,
    assurance: 'bound',
    principal: operator,
  },
  /** The held chat's own Agent. */
  own: {
    sessionId: RULE,
    conversationId: RULE,
    assurance: 'bound',
    principal: operator,
  },
  /** The held chat's own Agent, from its continuation Session. */
  next: {
    sessionId: RULE_NEXT,
    conversationId: RULE,
    assurance: 'bound',
    principal: operator,
  },
  /** The Agent of the chat the held chat delegated to. */
  delegate: {
    sessionId: HELPER,
    conversationId: HELPER,
    assurance: 'bound',
    principal: operator,
  },
  /**
   * Another chat's Agent, run by a member who owns none of these chats: the
   * Station Control scope rule and Station's owner checks refuse it.
   */
  stranger: {
    sessionId: PERSON,
    conversationId: PERSON,
    assurance: 'bound',
    principal: {
      id: 'member-stranger',
      source: 'session-owner',
      elevationEligible: false,
    },
  },
} satisfies Record<string, StationControlCaller>;
type CallerName = keyof typeof CALLERS | 'peer' | 'peer-stranger';
/** Which test caller made the request being served. */
const servingCaller = new AsyncLocalStorage<CallerName | undefined>();

describe('a chat an automation rule started, through the runtime routes (#5869)', () => {
  // Created first, so its directories go after the stores below close.
  const makeTempDir = trackTempDirs();
  const stores: EventStore[] = [];
  const rooms: { close(): Promise<void> }[] = [];
  afterEach(async () => {
    // Windows removes no directory that holds an open database.
    await Promise.all(rooms.splice(0).map((room) => room.close()));
    for (const store of stores.splice(0)) store.close();
    sharedUntrustedContentLedger.attachDurableMarks(undefined);
    basisSession.current = RULE;
  });

  async function compose(
    previewOn: boolean,
    options: { taskStoreUnreadable?: boolean; peer?: boolean } = {},
  ) {
    const directory = makeTempDir('station-automation-hold-');
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    stores.push(store);
    for (const threadId of ROOTS)
      store.upsertSession({
        provider: 'claude',
        threadId,
        status: 'ready',
        createdAt: CREATED,
        updatedAt: CREATED,
      });
    store.reserveNextConversationSession({
      conversationId: RULE,
      predecessorSessionId: RULE,
      proposedSessionId: RULE_NEXT,
      createdAt: '2026-12-01T00:00:01.000Z',
    });
    store.upsertSession({
      provider: 'claude',
      threadId: RULE_NEXT,
      status: 'ready',
      createdAt: '2026-12-01T00:00:01.000Z',
      updatedAt: '2026-12-01T00:00:01.000Z',
    });
    // The rule chat's Agent delegates to `helper-session`: Station derived
    // the parent from the verified caller, so the edge is `verified`.
    for (const threadId of [RULE, HELPER])
      store.appendEvent({
        eventId: `${threadId}-started`,
        provider: 'claude',
        threadId,
        sessionId: threadId,
        method: 'session.started',
        createdAt: CREATED,
        metadata:
          threadId === HELPER
            ? {
                delegation: {
                  parentSessionId: RULE,
                  parentConversationId: RULE,
                },
                stationDelegationProvenance: 'caller-derived',
              }
            : {},
      });
    expect(store.verifiedSessionOwner(HELPER)).toBe(RULE);
    for (const sessionId of [RULE, PERSON_ON_RULE_TASK])
      expect(
        await store.bindProjectTaskRoomExecution({
          projectId: 'project-1',
          taskId: 'rule-task',
          sessionId,
        }),
      ).toEqual({ kind: 'bound' });
    // What the rule's runtime writes when it reserves the Session.
    store.recordAutomationRuleSessionStart({
      sessionId: RULE,
      taskId: 'rule-task',
      ruleId: 'rule-1',
      intentId: 'intent-1',
    });
    const sessionsOf = (id: string) =>
      store.conversationSessions(id).map((row) => row.sessionId);
    const conversationOf = (id: string) =>
      store.conversationForSession(id)?.conversationId;
    const marks = new UntrustedConversationMarks(directory);
    sharedUntrustedContentLedger.attachDurableMarks(marks);
    // A chat no rule started, marked as having read untrusted content: this
    // feature does not hold it. The rule's chat carries no mark.
    marks.mark(QUIET);
    if (options.peer)
      await new PeerCredentialStore(directory).upsert({
        environmentId: 'peer-1',
        apiBase: 'http://127.0.0.1:9',
        scope: 'orchestration:read orchestration:operate',
        credential: 'peer-outbound-credential',
      });
    const featurePreviews = new FeaturePreviewRegistry(directory, {
      info: () => undefined,
      error: () => undefined,
      warn: () => undefined,
      debug: () => undefined,
    } as never);
    const app = new Hono();
    app.use('*', async (c, next) => {
      const caller = c.req.header('x-test-caller') as CallerName | undefined;
      // A paired Station's forwarded request: its device credential, and no
      // Station Control authority on this Station.
      setRuntimeAuthenticatedRequestPrincipal(
        c.req.raw,
        caller === 'peer' || caller === 'peer-stranger'
          ? {
              credential: 'peer-device-secret',
              authority: 'device-credential',
              source: 'bearer',
              locality: 'home-possession',
            }
          : {
              credential: 'operator-secret',
              authority: 'operator-credential',
              source: 'bearer',
              locality: 'home-possession',
            },
      );
      // The local-operator and owner standing the auth boundary binds.
      bindRuntimeLocalOperator(c.req.raw);
      // A Station Control call, bound the way the authority guard binds it.
      if (caller && caller !== 'peer' && caller !== 'peer-stranger')
        bindStationControlRequestAuthority(c.req.raw, {
          kind: 'caller',
          caller: CALLERS[caller],
          boundOperator: caller !== 'stranger',
        });
      await servingCaller.run(caller, next);
    });
    const readAssistantTurn = vi.fn(async () => ({ status: 'missing' }));
    const createTask = vi.fn();
    // Only the stranger may not read these chats: Station's owner check
    // refuses it, so a route answers it as it answers any unreadable chat.
    const mayRead = (_authority?: unknown) =>
      servingCaller.getStore() !== 'stranger' &&
      servingCaller.getStore() !== 'peer-stranger';
    const readTask = (id: string) => {
      if (options.taskStoreUnreadable) throw new Error('Task store unreadable');
      return id === 'rule-task' ? { id, createdBy: 'automation-rule' } : null;
    };
    const context = deepStub({
      deploymentAuthentication: undefined,
      app,
      eventBus: new EventBus(),
      port: 4321,
      appConfig: {},
      featurePreviews,
      configLoader: {
        getProjectHomeDir: () => directory,
        loadAppConfig: () => ({}),
        // New item triggers follow the GitHub automation observations setting.
        readAppConfigSync: () => ({ githubAutomationObservations: previewOn }),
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
            getConversation: async (id: string) =>
              id === NOTE
                ? {
                    id: NOTE,
                    userId: OPERATOR_USER,
                    title: 'Notes',
                    metadata: {},
                  }
                : null,
            updateConversation: async (
              id: string,
              update: (current: Record<string, unknown>) => unknown,
            ) => {
              const current = {
                id,
                userId: OPERATOR_USER,
                title: 'Notes',
                metadata: {},
              };
              return update(current) ?? current;
            },
            getMessages: async () => [],
            getConversationsByUserId: async () => [],
          }),
        ],
      ]),
      metricsLog: [],
      monitoringEvents: [],
      orchestrationEventStore: store,
      orchestrationService: deepStub({
        hasSessionStartRecord: (id: string) => conversationOf(id) !== undefined,
        hasReadableSession: async (id: string) =>
          mayRead() && sessionsOf(id).length > 0,
        sessionRecordedOwnerId: () => STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
        sessionRunsHost: () => false,
        canUserReadSession: (_id: string, authority: unknown) =>
          mayRead(authority),
        ownerWritesInSomebodyElses: () => false,
        canUserMutateSession: (_id: string, authority: unknown) =>
          mayRead(authority),
        canUserReadConversation: (_id: string, authority: unknown) =>
          mayRead(authority),
        currentConversationSessionId: (id: string) =>
          sessionsOf(id).at(-1) ?? id,
        sessionQueries: deepStub({
          readAssistantTurn,
          // `turn-1` has an answer (an assessment target reads it); any
          // other turn has no recorded basis, so a basis read is a miss.
          readAnswerBasis: async (read: { turnId: string }) =>
            read.turnId === 'turn-1'
              ? { status: 'found' }
              : { status: 'not-found' },
        }),
        // Every chat reads as one message, so a read that is refused is
        // refused for the hold, after the caller's read succeeded.
        isRuntimeConversation: (id: string) => sessionsOf(id).length > 0,
        resolveConversationOpen: async (id: string) =>
          sessionsOf(id).length > 0
            ? { conversation: { agentSlug: 'station' } }
            : null,
        readSessionConversation: async (id: string) =>
          conversationOf(id) ? { agentSlug: 'station' } : null,
        conversationSessionIds: (id: string) =>
          sessionsOf(id).length > 0 ? sessionsOf(id) : [id],
        readSession: async (id: string) =>
          mayRead() && conversationOf(id) ? { threadId: id, events: [] } : null,
        readSessionEventPage: async (id: string) =>
          mayRead() && conversationOf(id) ? { events: [] } : null,
        readSessionEventWindow: async (id: string) =>
          mayRead() && conversationOf(id) ? { events: [] } : null,
        readSessionMessages: (threadId: string) =>
          mayRead() && conversationOf(threadId) ? [chatMessage(threadId)] : [],
        readConversationForkSource: async (id: string) =>
          sessionsOf(id).length > 0
            ? { messages: sessionsOf(id).map(chatMessage) }
            : null,
        readConversationCarriedHistory: async (id: string) =>
          sessionsOf(id).length > 0
            ? {
                agentSlug: 'station',
                messages: sessionsOf(id).map(chatMessage),
              }
            : null,
        // Every chat carries the searched word in its title.
        listSessionReadModel: async () =>
          [RULE, PERSON, QUIET].map((threadId) => ({
            threadId,
            conversationId: conversationOf(threadId),
            displayTitle: `Widget review ${threadId}`,
            updatedAt: CREATED,
          })),
      }),
      // Station's message search finds the word in every chat, and opens a
      // page of any of them.
      runtimeSearch: {
        search: async () => ({
          version: UNIFIED_SEARCH_V1,
          state: 'available',
          results: [RULE, PERSON, QUIET].map(searchHit),
          sources: [],
        }),
        readMessagePage: async (
          input: { sessionId?: string },
          read: { authority?: unknown },
        ) =>
          mayRead(read.authority)
            ? {
                state: 'available',
                sessionId: input.sessionId,
                messages: [chatMessage(input.sessionId ?? RULE)],
              }
            : { state: 'not-found' },
        open: async () => ({ state: 'not-found' }),
      },
      taskGraphService: deepStub({
        readTask,
        readTaskView: readTask,
        listTasks: () => [],
        createTask,
        readTaskTurnReferenceScope: () => ({ projectId: 'project-1' }),
        readTaskTurnReferenceLinks: () => [],
        readTaskToolResultReferenceLinks: () => [],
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
        // The operator credential holds every scope.
        resolveGrantedScope: () => PAIRING_SCOPES.join(' '),
        // The paired Station's Device on this Station is a delegation Device.
        identifyDevice: (credential: string) =>
          credential === 'peer-device-secret'
            ? { id: 'peer-device', kind: 'delegation' }
            : undefined,
        devicePairing: {
          listDevices: () => [],
          listKnownPrincipals: () => [],
          environmentId: () => 'environment-local',
          // A home that has not cut over (#6019): legacy access stands and
          // the cutover never fires during these tests.
          legacyAccessRetired: () => false,
          onLegacyAccessRetired: () => () => {},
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
    rooms.push(result.projectRoomRuntime);
    await result.kitLifecycleReady;
    expect(
      featurePreviews
        .graduated()
        .find((p) => p.id === 'github-automation-new-items')?.enabled,
    ).toBe(previewOn);
    const request = (path: string, body?: unknown, caller?: CallerName) =>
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
    const heldRead = async (path: string, caller?: CallerName) =>
      (
        (await readJson(await request(path, undefined, caller))) as {
          data?: { held?: boolean };
        }
      ).data?.held;
    const remove = (path: string, caller: CallerName) =>
      app.request(
        path,
        { method: 'DELETE', headers: { 'x-test-caller': caller } },
        { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
      );
    return {
      request,
      remove,
      heldRead,
      readAssistantTurn,
      createTask,
      marks,
      store,
    };
  }

  /** The route refused for the hold, with the given message. */
  const expectHeld = async (
    response: Response,
    error: string,
    label: string,
  ) => {
    expect(response.status, label).toBe(403);
    expect(await readJson(response), label).toMatchObject({
      code: AUTOMATION_CHAT_HELD_CODE,
      error,
    });
    expect(handshake.asked, `${label}: nothing was asked for it`).toBe(0);
  };
  /**
   * The fork went past the hold. This composition carries no native fork
   * read, so the route then answers that refusal: a definite answer that a
   * hold refusal, a 404 or a 500 would not match.
   */
  const expectForkPastHold = async (response: Response) => {
    expect(response.status).toBe(409);
    expect(await readJson(response)).toMatchObject({
      code: 'conversation-context-unavailable',
    });
  };
  /**
   * The send went past the hold to delivery: it asked its own Station who it
   * is, once. Nobody answers, so it ends there. Where a Station answers, the
   * next check refuses it, since these Sessions recorded no Agent.
   */
  const expectDelivery = async (response: Response, label: string) => {
    expect(response.status, label).toBe(400);
    expect(await readJson(response), label).toMatchObject({
      error: handshake.answers
        ? 'The requested conversation has no verified local Environment and Agent binding'
        : 'Current Station environment is unavailable',
    });
    expect(handshake.asked, `${label}: asked its own Station`).toBe(1);
    handshake.asked = 0;
  };
  const PREVIEW_STATES = [
    ['on', true],
    ['off', false],
  ] as const;

  test.each(PREVIEW_STATES)(
    'with the preview %s, nothing copies that chat elsewhere, from any of its Sessions',
    async (_label, previewOn) => {
      const { request, heldRead, readAssistantTurn, createTask } =
        await compose(previewOn);
      for (const sessionId of [RULE, RULE_NEXT, HELPER])
        expect(
          await heldRead(
            `/api/orchestration/sessions/${encodeURIComponent(sessionId)}/automation-hold`,
          ),
          sessionId,
        ).toBe(true);

      const shaped = await request('/api/tasks', {
        projectId: 'project-1',
        title: 'From the chat',
        shapingSource: { sessionId: RULE_NEXT, turnId: 'turn-1' },
      });
      await expectHeld(shaped, AUTOMATION_CHAT_HELD_MESSAGE, 'new Task');
      expect(readAssistantTurn).not.toHaveBeenCalled();
      expect(createTask).not.toHaveBeenCalled();

      const referenced = await request('/api/tasks/person-task/references', {
        kind: 'turn',
        sessionId: RULE,
        turnId: 'turn-1',
      });
      expect(referenced.status).toBe(403);
      expect(await readJson(referenced)).toMatchObject({
        code: AUTOMATION_CHAT_HELD_CODE,
      });

      const shared = await request('/api/shares', {
        sessionId: RULE,
        turnId: 'turn-1',
      });
      expect(shared.status).toBe(403);
      expect(await readJson(shared)).toMatchObject({
        code: AUTOMATION_CHAT_HELD_CODE,
      });

      const forked = await request(
        `/agents/station/conversations/${RULE}/fork`,
        { targetAgent: 'station' },
      );
      expect(forked.status).toBe(403);
      expect(await readJson(forked)).toMatchObject({
        code: CONVERSATION_FORK_REFUSAL_CODES.automationHeld,
      });
    },
  );

  test("a person's Start of a rule's Task starts an ordinary chat, and a rule's chat stays held once its Task is gone", async () => {
    // The Task store answers `rule-task` as rule-created, and still both
    // Sessions are bound to it; only the start record differs.
    const { request, heldRead } = await compose(true);
    expect(
      await heldRead(
        `/api/orchestration/sessions/${PERSON_ON_RULE_TASK}/automation-hold`,
      ),
    ).toBe(false);
    const forked = await request(
      `/agents/station/conversations/${PERSON_ON_RULE_TASK}/fork`,
      { targetAgent: 'station' },
    );
    await expectForkPastHold(forked);
    const read = await request(
      `/api/conversations/${PERSON_ON_RULE_TASK}/read`,
      undefined,
      'other',
    );
    expect(read.status).toBe(200);

    // The Task record is gone (`readTask` answers null for every other id):
    // the hold reads no Task, so the rule's chat is still held.
    expect(
      await heldRead(`/api/orchestration/sessions/${RULE}/automation-hold`),
    ).toBe(true);
  });

  test("an unreadable Task store leaves a person's own Task chat working, and the rule's chat held", async () => {
    const { request, heldRead } = await compose(true, {
      taskStoreUnreadable: true,
    });
    const hold = await request(
      `/api/orchestration/sessions/${PERSON_ON_RULE_TASK}/automation-hold`,
    );
    expect(hold.status).toBe(200);
    expect(await readJson(hold)).toEqual({
      success: true,
      data: { held: false },
    });
    const forked = await request(
      `/agents/station/conversations/${PERSON_ON_RULE_TASK}/fork`,
      { targetAgent: 'station' },
    );
    await expectForkPastHold(forked);
    const read = await request(
      `/api/conversations/${PERSON_ON_RULE_TASK}/read`,
      undefined,
      'other',
    );
    expect(read.status).toBe(200);
    expect(
      await heldRead(`/api/orchestration/sessions/${RULE}/automation-hold`),
    ).toBe(true);
  });

  test('a chat a rule started is held with no mark, and a marked chat no rule started is not', async () => {
    const { request, heldRead, marks } = await compose(true);
    expect(marks.isMarked(RULE, RULE)).toBe(false);
    expect(
      await heldRead(`/api/orchestration/sessions/${RULE}/automation-hold`),
    ).toBe(true);
    expect(marks.isMarked(QUIET)).toBe(true);
    expect(
      await heldRead(`/api/orchestration/sessions/${QUIET}/automation-hold`),
    ).toBe(false);
    const quietFork = await request(
      `/agents/station/conversations/${QUIET}/fork`,
      { targetAgent: 'station' },
    );
    await expectForkPastHold(quietFork);
  });

  test.each(PREVIEW_STATES)(
    "with the preview %s, another chat's Agent cannot read a held chat or find it in search; its own Agent, its delegate and a person can",
    async (_label, previewOn) => {
      const { request } = await compose(previewOn);
      for (const id of [RULE, RULE_NEXT, HELPER])
        for (const path of [
          `/api/conversations/${encodeURIComponent(id)}/read`,
          `/agents/station/conversations/${encodeURIComponent(id)}/messages`,
        ])
          await expectHeld(
            await request(path, undefined, 'other'),
            AUTOMATION_CHAT_HELD_READ_MESSAGE,
            path,
          );
      // Admitted, and answered: an ordinary chat; the held chat's own Agent
      // from either Session; the delegate reading its parent and the parent
      // reading its delegate; and a person in the app.
      for (const [id, caller] of [
        [QUIET, 'other'],
        [RULE, 'own'],
        [RULE, 'next'],
        [HELPER, 'own'],
        [RULE, 'delegate'],
        [RULE, undefined],
        [HELPER, undefined],
      ] as const) {
        const read = await request(
          `/api/conversations/${id}/read`,
          undefined,
          caller,
        );
        expect(read.status, `${id} ${caller}`).toBe(200);
      }
      // A caller who cannot read the chat gets the route's own answer.
      const stranger = await request(
        `/api/conversations/${RULE}/read`,
        undefined,
        'stranger',
      );
      expect(stranger.status).toBe(404);
      expect(await stranger.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);

      const titles = async (caller: CallerName) => {
        const response = await request(
          '/api/conversations/work/search?query=widget',
          undefined,
          caller,
        );
        expect(response.status).toBe(200);
        return (
          (await readJson(response)) as {
            data: { results: { conversationId: string }[] };
          }
        ).data.results.map((row) => row.conversationId);
      };
      const found = await titles('other');
      expect(found).toContain(QUIET);
      expect(found).toContain(PERSON);
      expect(found).not.toContain(RULE);
      expect(await titles('own')).toContain(RULE);
      expect(await titles('delegate')).toContain(RULE);
    },
  );

  test('a request a paired Station forwarded is not admitted as a person to a held chat', async () => {
    stationGate.open = true;
    const { request } = await compose(true);
    await expectHeld(
      await request(`/api/conversations/${RULE}/read`, undefined, 'peer'),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'forwarded read',
    );
    const ordinary = await request(
      `/api/conversations/${QUIET}/read`,
      undefined,
      'peer',
    );
    expect(ordinary.status).toBe(200);
  });

  test("another chat's Agent gets no hit from a held chat in message search and opens no page of it", async () => {
    const { request } = await compose(false);
    const sessionsFound = async (caller?: CallerName) => {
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
    expect(other).toContain(QUIET);
    expect(other).not.toContain(RULE);
    expect(await sessionsFound('own')).toContain(RULE);
    expect(await sessionsFound()).toContain(RULE);

    const page = (sessionId: string, caller?: CallerName) =>
      request(
        '/api/search/read-message',
        { sessionId, matchedEventId: `${sessionId}-m1` },
        caller,
      );
    await expectHeld(
      await page(RULE, 'other'),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'read-message',
    );
    for (const [sessionId, caller] of [
      [QUIET, 'other'],
      [RULE, 'own'],
      [RULE, undefined],
    ] as const) {
      const opened = await page(sessionId, caller);
      expect(opened.status, `${sessionId} ${caller}`).toBe(200);
      expect(await readJson(opened)).toMatchObject({
        success: true,
        data: { state: 'available', sessionId },
      });
    }
    // A caller who cannot read the chat gets the ordinary miss.
    const stranger = await page(RULE, 'stranger');
    expect(stranger.status).toBe(200);
    expect(await readJson(stranger)).toMatchObject({
      data: { state: 'not-found' },
    });
  });

  test.each(PREVIEW_STATES)(
    "with the preview %s, another chat's Agent reads no held chat's Task basis",
    async (_label, previewOn) => {
      const { request } = await compose(previewOn);
      const basis = (caller?: CallerName) =>
        request('/api/tasks/person-task/basis', undefined, caller);
      await expectHeld(
        await basis('other'),
        AUTOMATION_CHAT_HELD_READ_MESSAGE,
        'Task basis',
      );
      for (const caller of ['own', 'delegate', undefined] as const) {
        const read = await basis(caller);
        expect(read.status, String(caller)).toBe(200);
        expect(await readJson(read)).toMatchObject({
          success: true,
          data: { taskId: 'person-task' },
        });
      }
      // A caller who cannot read the contributing Session gets the route's
      // own answer.
      const stranger = await basis('stranger');
      expect(stranger.status).toBe(503);
      expect(await stranger.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);
      // A basis built from an ordinary chat is read.
      basisSession.current = QUIET;
      expect((await basis('other')).status).toBe(200);
    },
  );

  test("another chat's Agent reads no held chat's events, digest or answer basis", async () => {
    const { request } = await compose(false);
    const reads = (sessionId: string) => [
      `/api/orchestration/sessions/${encodeURIComponent(sessionId)}`,
      `/api/orchestration/sessions/${encodeURIComponent(sessionId)}/event-page`,
      `/api/orchestration/sessions/${encodeURIComponent(sessionId)}/event-window`,
      `/api/orchestration/sessions/${encodeURIComponent(sessionId)}/turns/turn-2/basis`,
      `/api/orchestration/session-activity/${encodeURIComponent(sessionId)}/digest`,
    ];
    for (const path of [...reads(RULE), ...reads(RULE_NEXT), ...reads(HELPER)])
      await expectHeld(
        await request(path, undefined, 'other'),
        AUTOMATION_CHAT_HELD_READ_MESSAGE,
        path,
      );
    // Admitted callers are answered: each read succeeds, except the turn
    // basis, which this fixture has none of, so the route answers its own
    // miss, reached only past the hold. A person is answered the same (the
    // digest is an Agent's read, refused to a person, so it is left out).
    const expected = (path: string) => (path.endsWith('/basis') ? 404 : 200);
    for (const path of reads(RULE)) {
      for (const caller of ['own', 'next', 'delegate'] as const)
        expect(
          (await request(path, undefined, caller)).status,
          `${path} ${caller}`,
        ).toBe(expected(path));
      if (!path.endsWith('/digest'))
        expect((await request(path)).status, `${path} person`).toBe(
          expected(path),
        );
    }
    const miss = await request(reads(RULE)[3]!, undefined, 'own');
    expect(await readJson(miss)).toMatchObject({ error: 'Basis not found' });
    for (const path of reads(QUIET))
      expect((await request(path, undefined, 'other')).status, path).toBe(
        expected(path),
      );
    // A caller who cannot read the chat gets each route's own answer.
    for (const path of reads(RULE))
      expect(
        await (await request(path, undefined, 'stranger')).text(),
        path,
      ).not.toContain(AUTOMATION_CHAT_HELD_CODE);
  });

  test('where a Station answers, the hold refuses the same sends, and the binding check stops the others', async () => {
    const { request } = await compose(false);
    handshake.answers = true;
    const send = (sessionId: string, caller: CallerName) =>
      request(
        '/api/orchestration/session-control/send',
        {
          sessionId,
          text: 'Summarise what you found.',
          mode: 'auto',
          requestKey: `answered-${sessionId}-${caller}`,
        },
        caller,
      );
    const resume = (conversationId: string, caller: CallerName) =>
      request(
        `/api/orchestration/chat/${conversationId}/continue`,
        {
          message: 'Summarise what you found.',
          clientTurnId: `answered-${conversationId}-${caller}`,
        },
        caller,
      );
    for (const [how, call] of [
      ['send', send],
      ['resume', resume],
    ] as const) {
      await expectHeld(
        await call(RULE, 'other'),
        AUTOMATION_CHAT_HELD_READ_MESSAGE,
        `${how} into the held chat`,
      );
      await expectHeld(
        await call(QUIET, 'own'),
        AUTOMATION_CHAT_HELD_SEND_MESSAGE,
        `${how} out of the held chat`,
      );
      await expectDelivery(await call(QUIET, 'other'), `${how} elsewhere`);
      await expectDelivery(await call(RULE, 'delegate'), `${how} within`);
    }
  });

  test("another chat's Agent sends a held chat no work; the held chat's Agent sends work only within its chat and delegates", async () => {
    const { request } = await compose(false);
    const send = (sessionId: string, caller?: CallerName) =>
      request(
        '/api/orchestration/session-control/send',
        {
          sessionId,
          text: 'Summarise what you found.',
          mode: 'auto',
          requestKey: `send-${sessionId}-${caller}`,
        },
        caller,
      );
    await expectHeld(
      await send(RULE, 'other'),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'send into the held chat',
    );
    await expectHeld(
      await send(QUIET, 'own'),
      AUTOMATION_CHAT_HELD_SEND_MESSAGE,
      'the held chat sends out',
    );
    // Within the held chat and its delegate, and between ordinary chats, the
    // send goes past the hold to delivery, which this composition does not
    // run: the route's own next answer.
    for (const [sessionId, caller] of [
      [QUIET, 'other'],
      [HELPER, 'own'],
      [RULE, 'delegate'],
    ] as const)
      await expectDelivery(
        await send(sessionId, caller),
        `${sessionId} ${caller}`,
      );

    // send_message continuing a conversation: the same, both ways.
    const continueChat = (conversationId: string, caller?: CallerName) =>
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
    await expectHeld(
      await continueChat(RULE, 'other'),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'continue the held chat',
    );
    await expectHeld(
      await continueChat(QUIET, 'own'),
      AUTOMATION_CHAT_HELD_SEND_MESSAGE,
      'the held chat continues another',
    );
    for (const [conversationId, caller] of [
      [QUIET, 'other'],
      [RULE, 'own'],
      [HELPER, 'own'],
      [RULE, 'delegate'],
      [RULE, undefined],
    ] as const)
      await expectDelivery(
        await continueChat(conversationId, caller),
        `${conversationId} ${caller}`,
      );

    const resume = (conversationId: string, caller?: CallerName) =>
      request(
        `/api/orchestration/chat/${conversationId}/continue`,
        {
          message: 'Summarise what you found.',
          clientTurnId: `resume-${conversationId}-${caller ?? 'person'}`,
        },
        caller,
      );
    await expectHeld(
      await resume(RULE, 'other'),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'resume the held chat',
    );
    await expectHeld(
      await resume(QUIET, 'own'),
      AUTOMATION_CHAT_HELD_SEND_MESSAGE,
      'the held chat resumes another',
    );
    for (const [conversationId, caller] of [
      [QUIET, 'other'],
      [RULE, 'own'],
      [RULE, 'delegate'],
      [RULE, undefined],
    ] as const)
      await expectDelivery(
        await resume(conversationId, caller),
        `${conversationId} ${caller}`,
      );

    const assess = (sessionId: string, caller?: CallerName) =>
      request(
        `/api/orchestration/sessions/${sessionId}/turns/turn-1/assessment/target`,
        undefined,
        caller,
      );
    await expectHeld(
      await assess(RULE, 'other'),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'assess the held chat',
    );
    // Admitted, the route answers its own miss: this composition does not
    // count the request's principal current for an assessment.
    for (const [sessionId, caller] of [
      [QUIET, 'other'],
      [RULE, 'own'],
      [RULE, undefined],
    ] as const) {
      const response = await assess(sessionId, caller);
      expect(response.status, `${sessionId} ${caller}`).toBe(404);
      expect(await readJson(response)).toMatchObject({
        error: 'Assessment not found',
      });
    }
  });

  test('a held chat is not continued on another Station, through the composed handoff route', async () => {
    const { request } = await compose(true, { peer: true });
    const handoff = (conversationId: string) =>
      request('/api/environments/peers/peer-1/conversation-handoffs', {
        idempotencyKey: `handoff-${conversationId}`,
        conversationId,
        targetAgent: 'station',
      });
    const held = await handoff(RULE);
    expect(held.status).toBe(403);
    expect(await readJson(held)).toMatchObject({
      code: AUTOMATION_CHAT_HELD_CODE,
      error: AUTOMATION_CHAT_HELD_MESSAGE,
    });
    // An ordinary chat goes on to contact the paired Station, which this
    // test does not run: an answer that is neither the hold nor a refusal.
    const ordinary = await handoff(QUIET);
    expect(ordinary.status).not.toBe(403);
    expect(await ordinary.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);
  });

  test("another chat's Agent does not wait on a held chat; its own Agent and its delegate do", async () => {
    const { request } = await compose(true);
    const wait = (caller: CallerName) =>
      request(
        `/api/orchestration/session-control/${RULE}/wait?until=turn-settled&timeoutMs=1`,
        undefined,
        caller,
      );
    await expectHeld(
      await wait('other'),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'wait other',
    );
    for (const caller of ['own', 'delegate'] as const) {
      const response = await wait(caller);
      expect(response.status, caller).toBe(200);
      expect(await readJson(response)).toMatchObject({
        success: true,
        data: { sessionId: RULE },
      });
    }
    // A caller who cannot read the chat gets the route's own answer.
    const stranger = await wait('stranger');
    expect(stranger.status).toBe(404);
    expect(await stranger.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);
  });

  test("a held chat's Agent renames no other conversation; another chat's Agent still may", async () => {
    const { request } = await compose(true);
    const rename = (caller: CallerName) =>
      request(
        `/api/conversations/${NOTE}/agent-title`,
        { title: 'Release notes' },
        caller,
      );
    await expectHeld(
      await rename('own'),
      AUTOMATION_CHAT_HELD_SEND_MESSAGE,
      'held rename',
    );
    const other = await rename('other');
    expect(other.status).toBe(200);
    expect(await readJson(other)).toMatchObject({ success: true });
  });

  test("a held chat's Agent deletes no other conversation; another chat's Agent is not refused for the hold", async () => {
    const { remove } = await compose(true);
    const path = `/agents/station/conversations/${NOTE}`;
    await expectHeld(
      await remove(path, 'own'),
      AUTOMATION_CHAT_HELD_CHANGE_MESSAGE,
      'held delete',
    );
    const other = await remove(path, 'other');
    expect(await other.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);
    expect(other.status).not.toBe(403);
  });

  test("a paired Station that cannot read a held chat gets the route's own answer, not the hold", async () => {
    stationGate.open = true;
    const { request } = await compose(true);
    // It can read it: refused for the hold.
    await expectHeld(
      await request(`/api/conversations/${RULE}/read`, undefined, 'peer'),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'readable peer',
    );
    // It cannot: the read's own answer, the same as for any unreadable chat.
    const unreadable = await request(
      `/api/conversations/${RULE}/read`,
      undefined,
      'peer-stranger',
    );
    expect(unreadable.status).toBe(404);
    expect(await unreadable.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);
  });

  test("interrupt_session refuses another chat's Agent on a held chat, and a held chat's Agent outside its own", async () => {
    const { request } = await compose(true);
    const interrupt = (sessionId: string, caller: CallerName) =>
      request(
        '/api/orchestration/session-control/interrupt',
        { sessionId, requestKey: `interrupt-${sessionId}-${caller}` },
        caller,
      );
    await expectHeld(
      await interrupt(RULE, 'other'),
      AUTOMATION_CHAT_HELD_READ_MESSAGE,
      'interrupt the held chat',
    );
    await expectHeld(
      await interrupt(QUIET, 'own'),
      AUTOMATION_CHAT_HELD_SEND_MESSAGE,
      'the held chat interrupts another',
    );
    // Within the held chat and its delegate, and between ordinary chats, the
    // interrupt goes past the hold and is answered.
    for (const [sessionId, caller] of [
      [HELPER, 'own'],
      [RULE, 'delegate'],
      [QUIET, 'other'],
    ] as const) {
      const response = await interrupt(sessionId, caller);
      expect(response.status, `${sessionId} ${caller}`).toBeLessThan(500);
      expect(await response.text()).not.toContain(AUTOMATION_CHAT_HELD_CODE);
    }
  });
});
