/**
 * #5869: a chat an automation rule started is not copied into another chat,
 * Task or share link, through the REAL `configureRuntimeRoutes` composition:
 * the routes see the hold reader built from the orchestration event store,
 * the Task graph and the untrusted-content marks, whatever the
 * `github-automation-new-items` preview says. The runtime HTTP credential
 * pipeline and support services are stubbed for the same reason as
 * `runtime-routes-project-task-room-principal.test.ts`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AUTOMATION_CHAT_HELD_CODE,
  AUTOMATION_CHAT_HELD_MESSAGE,
} from '@kontourai/station-contracts/automation';
import { CONVERSATION_FORK_REFUSAL_CODES } from '@kontourai/station-contracts/orchestration';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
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
// rule-started Task `rule-task`; `person-session` is bound to `person-task`,
// which a person started. No mark store is wired, so a rule-started chat
// reads as held.
const TASKS: Record<string, { id: string; createdBy: string }> = {
  'rule-task': { id: 'rule-task', createdBy: 'automation-rule' },
  'person-task': { id: 'person-task', createdBy: 'user' },
};
const BINDINGS: Record<string, string> = {
  'rule-session': 'rule-task',
  'person-session': 'person-task',
};
const CONVERSATIONS: Record<string, string> = {
  'rule-session': 'rule-conv',
  'person-session': 'person-conv',
};

describe('a chat an automation rule started, through the runtime routes (#5869)', () => {
  const directories: string[] = [];
  const stores: EventStore[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true });
  });

  async function compose(previewOn: boolean) {
    const directory = mkdtempSync(join(tmpdir(), 'station-automation-hold-'));
    directories.push(directory);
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
      memoryAdapters: new Map(),
      metricsLog: [],
      monitoringEvents: [],
      orchestrationEventStore: store,
      orchestrationService: deepStub({
        canUserReadSession: () => true,
        sessionQueries: deepStub({ readAssistantTurn }),
      }),
      taskGraphService: deepStub({
        readTask: (id: string) => TASKS[id] ?? null,
        readTaskView: (id: string) => TASKS[id] ?? null,
        listTasks: () => [],
        createTask,
      }),
      projectService: { listProjects: () => [] },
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
    const request = (path: string, body?: unknown) =>
      app.request(
        path,
        body === undefined
          ? {}
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            },
        { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never,
      );
    return { request, readAssistantTurn, createTask };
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
});
