/**
 * station#4075 stage 3 slice 1: the Task-room `requestAuthority.resolve`
 * closure at `runtime-routes.ts` (the ProjectTaskRoomRuntime deps literal)
 * used to stamp every caller with `getCachedUser().alias` regardless of who
 * — or which paired device — actually made the request. This exercises the
 * REAL production wiring (`configureRuntimeRoutes`, the real `/api/tasks/*`
 * middleware, and the real `resolve` closure it feeds) end to end through a
 * real Hono app and a real (temp-file) `EventStore`, never a hand-built
 * `requestAuthority` stub that only encodes the intended behavior.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { TaskRoomContextSnapshot } from '@kontourai/station-contracts/task-room-work';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import * as auth from '../../../routes/system/auth.js';
import { getCachedUser } from '../../../routes/system/auth.js';
import {
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { ProjectTaskRoomRuntime } from '../../../services/orchestration/project-task-room-runtime.js';
import { TaskRoomWorkModule } from '../../../services/projects/task-room-work-module.js';
import { configureRuntimeRoutes as configureRuntimeRoutesProduction } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

// This composition test exercises the room's own `/api/tasks/*` middleware
// and `requestAuthority.resolve` closure directly; the shared runtime-http
// credential pipeline (device pairing, cookies, proxy attestation) is a
// separately-covered boundary and only adds unrelated setup here — same
// rationale as `runtime-routes-hosted-mcp-composition.test.ts`.
vi.mock('../../bootstrap/runtime-http.js', async (importOriginal) => ({
  configureRuntimeHttp: () => undefined,
  configureRuntimeRouteClassificationGate: () => undefined,
  // Real: it holds no credential policy, and composition installs it itself.
  installStationEnvelopeMarker: (
    await importOriginal<typeof import('../../bootstrap/runtime-http.js')>()
  ).installStationEnvelopeMarker,
  LOOPBACK_DEVICE_SESSION_COOKIE: 'station-device',
  SECURE_DEVICE_SESSION_COOKIE: '__Host-station-device',
}));

const runtimeSupportStub = new Proxy({}, { get: () => () => undefined });
// `configureRuntimeRoutes` reads `context.buildRuntimeContext().orchestrationEventStore`
// (a nativeInvocation/voiceTurn run-reader) eagerly at registration, and
// `configureRuntimeSupportServices` composes real scheduler/notification/
// approval-inbox/web-push services this test never exercises. Both are
// unrelated to the room's own requestAuthority wiring under test — same
// stubbing rationale as `runtime-routes-hosted-mcp-composition.test.ts`.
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

async function configureRuntimeRoutes(
  context: Parameters<typeof configureRuntimeRoutesProduction>[0],
) {
  const result = configureRuntimeRoutesProduction(context);
  await result.kitLifecycleReady;
  // Station answers now; the runtime says so as the last step of a start.
  result.beginWaitingWork();
  return result;
}

function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      // Self-similar: a one-level proxy answers `.a.b()` but throws on
      // `.a.b.c()`, so a deeper production chain must not red a fixture
      // that never exercises it.
      const proxy: unknown = new Proxy(() => undefined, {
        // `then` must stay absent. A proxy that answers EVERY property is
        // THENABLE, so `await`ing an unstubbed member calls then(resolve,
        // reject), receives another proxy instead of a settled value, and hangs
        // forever — which is exactly how this shape failed CI at 4m57s against
        // the 5-minute lane budget while passing locally.
        get: (_target, property) => (property === 'then' ? undefined : proxy),
      });
      return proxy;
    },
  }) as T;
}

function loopbackEnv() {
  return { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as never;
}

const task: TaskRecord = {
  id: 'task-1',
  projectId: 'project-1',
  title: 'Room task',
  description: '',
  priority: 'normal',
  status: 'ready',
  createdBy: 'operator',
  createdAt: '2026-08-24T00:00:00.000Z',
  updatedAt: '2026-08-24T00:00:00.000Z',
} as unknown as TaskRecord;

const shapingProposal = {
  title: 'Accepted idea',
  goal: 'Show progress.',
  doneWhen: ['Steps have counts.'],
  firstStep: 'Find the installer.',
};
const shapingBrief =
  '## Goal\n\nShow progress.\n\n## Done when\n\n- [ ] Steps have counts.\n\n## Suggested first step\n\nFind the installer.';
const shapingAnswer = {
  status: 'found',
  projectSlug: 'project-1',
  sessionId: 'shaping-session',
  turnId: 'shaping-turn',
  message: {
    id: 'answer',
    role: 'assistant',
    parts: [
      {
        type: 'text',
        text:
          '```station-task-proposal\n' +
          JSON.stringify(shapingProposal) +
          '\n```',
      },
    ],
  },
};

describe('Task-room requestAuthority principal (station#4075 stage 3 slice 1)', () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true });
  });

  /**
   * Builds the real `configureRuntimeRoutes` composition plus a caller-
   * controlled priming middleware standing in for the real runtime-http
   * credential pipeline (mocked out above). `setCaller` lets each test
   * choose the exact `RuntimeAuthenticatedRequestPrincipal` fields the room
   * route sees for every subsequent request, including omitting
   * `locality` entirely to model a caller with no verified home-possession
   * authority fact — the case that must fail closed.
   */
  async function setup(
    deviceCredential: string,
    deviceScope = 'pairing-v7',
    beforeCompose?: (store: EventStore) => void,
    withEventStore = true,
    prepareContext?: (
      context: object,
      directory: string,
    ) => void | Promise<void>,
    home?: string,
  ) {
    const directory =
      home ?? mkdtempSync(join(tmpdir(), 'station-room-principal-'));
    if (!home) directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    beforeCompose?.(store);
    const app = new Hono();
    let caller: RuntimeAuthenticatedRequestPrincipal = {
      credential: 'unset',
      authority: 'device-credential',
      source: 'bearer',
    };
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, caller);
      await next();
    });
    const taskRecord: TaskRecord = { ...task };
    const projects = [{ id: task.projectId, slug: 'project' }];
    let deviceActive = true;
    const environmentSecurityService = deepStub({
      getPublicHandshake: async () => ({ environmentId: 'environment-local' }),
      identifyDevice: (credential: string) =>
        deviceActive && credential === deviceCredential
          ? { id: 'device-x', name: 'Device X', scope: deviceScope }
          : undefined,
      authorizeCredential: (credential: string) =>
        (deviceActive && credential === deviceCredential) ||
        credential === 'operator-secret',
      resolveGrantedScope: (credential: string) =>
        (deviceActive && credential === deviceCredential) ||
        credential === 'operator-secret'
          ? 'orchestration:read orchestration:operate'
          : undefined,
      verifyOperatorCredential: (credential: string) =>
        credential === 'operator-secret',
      // A LISTED member is opted out of the fallback below, so every member
      // production reads off it must be named here. Recursing the fallback
      // into listed objects would close this automatically but would also
      // make `appConfig: {}` answer every flag with a truthy function, so
      // the member is named instead (station#4283 added `environmentId`).
      devicePairing: {
        listDevices: () => [],
        listKnownPrincipals: () => [],
        environmentId: () => 'environment-local',
      },
    });
    const context = deepStub({
      deploymentAuthentication: undefined,
      app,
      port: 4321,
      appConfig: {},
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
      orchestrationEventStore: withEventStore ? store : undefined,
      taskGraphService: {
        ...routeTaskGraphStub(),
        readTaskView: (id: string) =>
          id === taskRecord.id ? taskRecord : null,
        readSessionRelations: (sessionId: string) => ({ sessionId, links: [] }),
        updateTaskStatus: async (_id: string, status: TaskRecord['status']) =>
          Object.assign(taskRecord, {
            status,
            updatedAt: new Date().toISOString(),
          }),
      },
      projectService: {
        listProjects: () => projects,
      },
      environmentSecurityService,
    });
    // `configureRuntimeRoutes` reads `context.buildRuntimeContext()
    // .orchestrationEventStore` eagerly at registration
    // (`runtime-routes-hosted-mcp-composition.test.ts` documents the same
    // seam) — self-reference the same stub context so that resolves back to
    // the real `store` above.
    Reflect.set(
      context as object,
      'buildRuntimeContext',
      () =>
        new Proxy(context, {
          get: (target, key) =>
            key === 'orchestrationEventStore'
              ? store
              : Reflect.get(target, key),
        }),
    );
    // The stub is deliberately partial (deepStub proxies every unlisted
    // member); cast at the boundary like
    // `runtime-system-route-deps-live-config.test.ts` does — upstream growth
    // of ConfigureRuntimeRoutesContext must not force this test to stub
    // members the room wiring never reads.
    await prepareContext?.(context, directory);
    const result = await configureRuntimeRoutes(
      context as unknown as Parameters<
        typeof configureRuntimeRoutesProduction
      >[0],
    );
    return {
      app,
      store,
      context,
      directory,
      taskRecord,
      projects,
      setDeviceActive: (active: boolean) => {
        deviceActive = active;
      },
      databasePath: join(directory, 'orchestration.sqlite'),
      roomRuntime: result.projectTaskRoomRuntime!,
      setCaller: (next: RuntimeAuthenticatedRequestPrincipal) => {
        caller = next;
      },
    };
  }

  test('startup defers an unavailable completed answer, recovers other rooms, and retries the original answer once readable', async () => {
    let unavailable = true;
    let blockedSession = '';
    const tasks = [task, { ...task, id: 'task-2' }];
    const starts = vi.fn(async (sessionId: string) => ({ sessionId }));
    const readAssistantTurn = vi.fn(
      async ({ threadId }: { threadId: string }) =>
        unavailable && threadId === blockedSession
          ? { status: 'unavailable' }
          : {
              ...shapingAnswer,
              sessionId: threadId,
              turnId: 'turn-1',
              message: {
                id: `answer-${threadId}`,
                role: 'assistant',
                parts: [{ type: 'text', text: `Recovered answer ${threadId}` }],
              },
            },
    );
    const { app, store, roomRuntime, setCaller } = await setup(
      'startup-device',
      undefined,
      undefined,
      true,
      async (context, directory) => {
        const graph = Reflect.get(context, 'taskGraphService');
        Reflect.set(graph, 'listTasks', () => tasks);
        Reflect.set(
          graph,
          'readTaskView',
          (id: string) => tasks.find((entry) => entry.id === id) ?? null,
        );
        const store: EventStore = Reflect.get(
          context,
          'orchestrationEventStore',
        );
        const work = new TaskRoomWorkModule(
          join(directory, 'task-room-work.json'),
        );
        for (const entry of tasks) {
          const result = await work.submit(
            entry.id,
            entry.createdBy,
            {
              operationId: entry.id,
              agentId: 'researcher',
              prompt: 'Investigate',
            },
            async () => ({
              projectId: entry.projectId,
              projectSlug: 'project',
              roomProjectId: entry.projectId,
              taskCreatedAt: entry.createdAt,
              requesterId: entry.createdBy,
            }),
            async (sessionId) => {
              expect(
                await store.bindProjectTaskRoomExecution({
                  projectId: entry.projectId,
                  taskId: entry.id,
                  sessionId,
                }),
              ).toEqual({ kind: 'bound' });
              return starts(sessionId);
            },
          );
          expect(result.kind).toBe('recorded');
          if (result.kind === 'recorded' && entry.id === task.id)
            blockedSession = result.record.sessionId;
        }
        Reflect.set(
          context,
          'orchestrationService',
          deepStub({
            conversationOfSession: (id: string) => id,
            currentConversationSessionId: (id: string) => id,
            readSession: async (sessionId: string) => ({
              session: {
                id: sessionId,
                provider: 'claude',
                status: 'idle',
                createdAt: task.createdAt,
                updatedAt: task.updatedAt,
              },
              events: [
                {
                  method: 'turn.started',
                  threadId: sessionId,
                  turnId: 'turn-1',
                  createdAt: task.createdAt,
                },
                {
                  method: 'turn.completed',
                  threadId: sessionId,
                  turnId: 'turn-1',
                  createdAt: task.updatedAt,
                },
              ],
            }),
            sessionQueries: { readAssistantTurn },
          }),
        );
      },
    );
    setCaller({
      credential: 'startup-device',
      authority: 'device-credential',
      source: 'bearer',
    });
    const history = async (taskId: string) => {
      const opened = await app.fetch(
        new Request(`http://station/api/tasks/${taskId}/room`),
        loopbackEnv(),
      );
      expect(opened.status).toBe(200);
      const response = await app.fetch(
        new Request(`http://station/api/tasks/${taskId}/room/history`),
        loopbackEnv(),
      );
      expect(response.status).toBe(200);
      return response.text();
    };
    try {
      await vi.waitFor(
        async () =>
          expect(await history('task-2')).toContain('Recovered answer'),
        20_000,
      );
      expect(readAssistantTurn).toHaveBeenCalled();
      expect(await history(task.id)).not.toContain(
        `Recovered answer ${blockedSession}`,
      );
      const activity = await app.fetch(
        new Request('http://station/api/live-activity'),
        loopbackEnv(),
      );
      expect(activity.status).toBe(200);
      expect(await activity.json()).toMatchObject({
        data: {
          participants: expect.arrayContaining([
            expect.objectContaining({
              work: expect.objectContaining({
                workState: 'blocked',
                workName: "Answer couldn't be posted",
              }),
            }),
          ]),
        },
      });
      unavailable = false;
      await roomRuntime.reconcileAgentLifecycles([task.id]);
      await roomRuntime.reconcileAgentLifecycles([task.id]);
      const recovered = await history(task.id);
      expect(
        recovered.split(`Recovered answer ${blockedSession}`),
      ).toHaveLength(2);
      expect(starts).toHaveBeenCalledTimes(2);
    } finally {
      await roomRuntime.close();
      store.close();
    }
  });

  test('a Station with many Tasks is ready before their chats catch up, and a broken one holds up nothing', async () => {
    const tasks = Array.from({ length: 300 }, (_, n) => ({
      ...task,
      id: `task-${n}`,
      // The last ones are being worked on.
      status: n < 297 ? ('done' as const) : ('in_progress' as const),
    }));
    const caughtUp: string[] = [];
    let mayGoOn!: () => void;
    const held = new Promise<void>((resolve) => {
      mayGoOn = resolve;
    });
    const reconcile = vi
      .spyOn(ProjectTaskRoomRuntime.prototype, 'reconcileAgentLifecycles')
      .mockImplementation(async (taskIds) => {
        caughtUp.push(...taskIds);
        await held;
        if (taskIds.includes('task-7')) throw new Error('This chat is broken');
      });
    const warn = vi.fn();
    // While the first chat does not even finish. Waiting for all of them is
    // what kept a Station with many Tasks from starting.
    const starting = setup(
      'many-tasks-device',
      undefined,
      undefined,
      true,
      (context) => {
        const graph = Reflect.get(context, 'taskGraphService');
        Reflect.set(graph, 'listTasks', () => tasks);
        Reflect.set(
          graph,
          'readTaskView',
          (id: string) => tasks.find((entry) => entry.id === id) ?? null,
        );
        Reflect.set(context, 'logger', {
          ...Reflect.get(context, 'logger'),
          warn,
        });
      },
    );
    const chatsBeforeReady = await Promise.race([
      starting.then(() => caughtUp.length),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('never ready'), 15_000),
      ),
    ]);
    mayGoOn();
    expect(chatsBeforeReady).not.toBe('never ready');
    const { store, roomRuntime } = await starting;
    try {
      expect(chatsBeforeReady).toBeLessThanOrEqual(1);
      await vi.waitFor(() => expect(caughtUp).toHaveLength(300), 30_000);
      expect(new Set(caughtUp).size).toBe(300);
      expect(caughtUp.slice(0, 3)).toEqual([
        'task-297',
        'task-298',
        'task-299',
      ]);
      expect(warn).toHaveBeenCalledWith(
        'A Task chat could not catch up after the start',
        { taskId: 'task-7', error: 'This chat is broken' },
      );
    } finally {
      reconcile.mockRestore();
      await roomRuntime.close();
      store.close();
    }
  }, 60_000);

  test('a start that is ended halfway is finished by the next one, with everything there once', async () => {
    const tasks = Array.from({ length: 4 }, (_, n) => ({
      ...task,
      id: `task-${n}`,
    }));
    let home: string | undefined;
    const sessions = new Map<string, string>();
    const start = () =>
      setup(
        'halfway-device',
        undefined,
        undefined,
        true,
        async (context, directory) => {
          const graph = Reflect.get(context, 'taskGraphService');
          Reflect.set(graph, 'listTasks', () => tasks);
          Reflect.set(
            graph,
            'readTaskView',
            (id: string) => tasks.find((entry) => entry.id === id) ?? null,
          );
          const store: EventStore = Reflect.get(
            context,
            'orchestrationEventStore',
          );
          const work = new TaskRoomWorkModule(
            join(directory, 'task-room-work.json'),
          );
          if (!home)
            for (const entry of tasks)
              await work.submit(
                entry.id,
                entry.createdBy,
                {
                  operationId: entry.id,
                  agentId: 'researcher',
                  prompt: 'Investigate',
                },
                async () => ({
                  projectId: entry.projectId,
                  projectSlug: 'project',
                  roomProjectId: entry.projectId,
                  taskCreatedAt: entry.createdAt,
                  requesterId: entry.createdBy,
                }),
                async (sessionId) => {
                  sessions.set(entry.id, sessionId);
                  await store.bindProjectTaskRoomExecution({
                    projectId: entry.projectId,
                    taskId: entry.id,
                    sessionId,
                  });
                  return { sessionId };
                },
              );
          home = directory;
          Reflect.set(
            context,
            'orchestrationService',
            deepStub({
              conversationOfSession: (id: string) => id,
              currentConversationSessionId: (id: string) => id,
              readSession: async (sessionId: string) => ({
                session: {
                  id: sessionId,
                  provider: 'claude',
                  status: 'idle',
                  createdAt: task.createdAt,
                  updatedAt: task.updatedAt,
                },
                events: [
                  {
                    method: 'turn.started',
                    threadId: sessionId,
                    turnId: 'turn-1',
                    createdAt: task.createdAt,
                  },
                  {
                    method: 'turn.completed',
                    threadId: sessionId,
                    turnId: 'turn-1',
                    createdAt: task.updatedAt,
                  },
                ],
              }),
              sessionQueries: {
                readAssistantTurn: async ({
                  threadId,
                }: {
                  threadId: string;
                }) => ({
                  ...shapingAnswer,
                  sessionId: threadId,
                  turnId: 'turn-1',
                  message: {
                    id: `answer-${threadId}`,
                    role: 'assistant',
                    parts: [{ type: 'text', text: `Answer ${threadId}` }],
                  },
                }),
              },
            }),
          );
        },
        home,
      );
    const answers = vi.spyOn(
      ProjectTaskRoomRuntime.prototype,
      'publishAgentAnswers',
    );
    try {
      const first = await start();
      await vi.waitFor(
        () => expect(answers.mock.calls.length).toBeGreaterThanOrEqual(2),
        20_000,
      );
      await first.roomRuntime.close();
      first.store.close();
      const reached = answers.mock.calls.length;
      expect(reached).toBeLessThan(tasks.length);

      const { app, store, roomRuntime, setCaller } = await start();
      setCaller({
        credential: 'halfway-device',
        authority: 'device-credential',
        source: 'bearer',
      });
      try {
        await vi.waitFor(
          () => expect(answers).toHaveBeenCalledTimes(reached + tasks.length),
          20_000,
        );
        for (const entry of tasks) {
          const opened = await app.fetch(
            new Request(`http://station/api/tasks/${entry.id}/room`),
            loopbackEnv(),
          );
          expect(opened.status).toBe(200);
          await vi.waitFor(async () => {
            const response = await app.fetch(
              new Request(`http://station/api/tasks/${entry.id}/room/history`),
              loopbackEnv(),
            );
            expect(
              (await response.text()).split(`Answer ${sessions.get(entry.id)}`),
            ).toHaveLength(2);
          }, 20_000);
        }
      } finally {
        await roomRuntime.close();
        store.close();
      }
    } finally {
      answers.mockRestore();
    }
  }, 60_000);

  test('without an event store proposal acceptance refuses before Task creation', async () => {
    const { app, store, context, setCaller } = await setup(
      'unavailable-device',
      undefined,
      undefined,
      false,
    );
    setCaller({
      credential: 'unavailable-device',
      authority: 'device-credential',
      source: 'bearer',
      locality: 'home-possession',
    });
    Reflect.set(
      context,
      'orchestrationService',
      deepStub({
        canUserReadSession: () => true,
        sessionQueries: { readAssistantTurn: async () => shapingAnswer },
      }),
    );
    const create = vi.fn(async () => task);
    Reflect.set(context.taskGraphService, 'createTask', create);
    try {
      const response = await app.request('/api/tasks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId: 'project-1',
          title: 'Accepted idea',
          description: 'Show progress.',
          proposalBrief: shapingBrief,
          shapingSource: {
            sessionId: 'shaping-session',
            turnId: 'shaping-turn',
          },
        }),
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        error: 'Task brief saving is unavailable',
      });
      expect(create).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });
  test('proposal creation primes the accepting principal before seeding its shared document', async () => {
    const { app, store, roomRuntime, context, taskRecord, setCaller } =
      await setup('proposal-device');
    setCaller({
      credential: 'proposal-device',
      authority: 'device-credential',
      source: 'bearer',
      locality: 'home-possession',
    });
    Reflect.set(
      context,
      'orchestrationService',
      deepStub({
        canUserReadSession: () => true,
        sessionQueries: {
          readAssistantTurn: async () => ({
            status: 'found',
            projectSlug: taskRecord.projectId,
            sessionId: 'shaping-session',
            turnId: 'shaping-turn',
            message: {
              id: 'answer',
              role: 'assistant',
              parts: [
                {
                  type: 'text',
                  text:
                    '```station-task-proposal\n' +
                    JSON.stringify({
                      title: 'Accepted idea',
                      goal: 'Show progress.',
                      doneWhen: ['Steps have counts.'],
                      firstStep: 'Find the installer.',
                    }) +
                    '\n```',
                },
              ],
            },
          }),
        },
      }),
    );
    Reflect.set(context.taskGraphService, 'createTask', async () => taskRecord);
    Reflect.set(
      context.taskGraphService,
      'completeProposalAcceptance',
      async () => undefined,
    );
    const request = new Request('http://station/api/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: taskRecord.projectId,
        title: 'Accepted idea',
        description: 'Show progress.',
        proposalBrief:
          '## Goal\n\nShow progress.\n\n## Done when\n\n- [ ] Steps have counts.\n\n## Suggested first step\n\nFind the installer.',
        shapingSource: { sessionId: 'shaping-session', turnId: 'shaping-turn' },
      }),
    });
    try {
      const response = await app.fetch(request, loopbackEnv());
      expect(response.status, await response.text()).toBe(201);
      expect(
        await roomRuntime.document({ taskId: taskRecord.id, request }),
      ).toMatchObject({
        kind: 'snapshot',
        text: '## Goal\n\nShow progress.\n\n## Done when\n\n- [ ] Steps have counts.\n\n## Suggested first step\n\nFind the installer.',
      });
      expect(
        await roomRuntime.discover({ taskId: taskRecord.id, request }),
      ).toMatchObject({ kind: 'existing' });
      await roomRuntime.message({
        taskId: taskRecord.id,
        request,
        proposalId: 'accepting-principal-proof',
        text: 'Accepted brief',
      });
      expect(
        await roomRuntime.history({ taskId: taskRecord.id, request }),
      ).toMatchObject({
        kind: 'available',
        records: expect.arrayContaining([
          expect.objectContaining({
            principal: {
              kind: 'operator',
              operatorId: LOCAL_OPERATOR_PRINCIPAL_ID,
              deviceId: 'device-x',
            },
          }),
        ]),
      });
    } finally {
      await roomRuntime.close();
      store.close();
    }
  });

  test('Start Task from a work item primes the starting principal before seeding the Task document (#4003)', async () => {
    const ref = 'github:acme/widgets#42';
    const { app, store, roomRuntime, taskRecord, setCaller } = await setup(
      'work-item-device',
      undefined,
      undefined,
      true,
      (context, directory) => {
        Reflect.set(
          Reflect.get(context, 'projectService'),
          'getProject',
          () => ({ workingDirectory: directory }),
        );
        Reflect.set(context, 'workItemProviderService', {
          listWorkItems: async () => ({
            providers: [
              {
                identity: {
                  kind: 'flow-agents-github',
                  id: 'flow-agents-github:acme/widgets',
                  label: 'GitHub (acme/widgets)',
                },
                capabilities: {
                  readOnly: true,
                  supportsDispatch: false,
                  supportsStatusWrite: false,
                },
                available: true,
                items: [
                  {
                    id: ref,
                    title: 'Widgets jam',
                    status: 'ready',
                    provider: {
                      kind: 'flow-agents-github',
                      id: 'flow-agents-github:acme/widgets',
                      label: 'GitHub (acme/widgets)',
                    },
                    workItemRef: ref,
                  },
                ],
              },
            ],
          }),
        });
        Reflect.set(context, 'workItemObserver', {
          observeWorkItem: async () => ({
            status: 'observed',
            observation: {
              workItemRef: ref,
              url: 'https://github.com/acme/widgets/issues/42',
              title: 'Widgets jam',
              state: 'open',
              labels: [],
              updatedAt: '2026-10-20T00:00:00Z',
              observedAt: '2026-10-21T00:00:00.000Z',
              body: 'The widgets jam.',
            },
          }),
        });
        const graph = Reflect.get(context, 'taskGraphService');
        Reflect.set(graph, 'findOpenTaskForWorkItem', () => null);
        Reflect.set(graph, 'createTaskForWorkItem', async () => ({
          task: { ...task },
          existing: false,
        }));
      },
    );
    setCaller({
      credential: 'work-item-device',
      authority: 'device-credential',
      source: 'bearer',
      locality: 'home-possession',
    });
    const request = new Request('http://station/api/tasks/from-work-item', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: taskRecord.projectId,
        workItemRef: ref,
      }),
    });
    try {
      const response = await app.fetch(request, loopbackEnv());
      expect(response.status, await response.clone().text()).toBe(201);
      expect(((await response.json()) as { data: unknown }).data).toMatchObject(
        { existing: false, briefSaved: true },
      );
      expect(
        await roomRuntime.document({ taskId: taskRecord.id, request }),
      ).toMatchObject({
        kind: 'snapshot',
        text: expect.stringContaining('> The widgets jam.'),
      });
    } finally {
      await roomRuntime.close();
      store.close();
    }
  });

  test('brief capture refuses Task metadata edited during the document read', async () => {
    const { app, store, roomRuntime, taskRecord, setCaller } =
      await setup('brief-device');
    setCaller({
      credential: 'brief-device',
      authority: 'device-credential',
      source: 'bearer',
    });
    const fetchContext = () =>
      Promise.resolve(
        app.fetch(
          new Request(
            `http://station/api/tasks/${taskRecord.id}/room/agent-requests`,
          ),
          loopbackEnv(),
        ),
      );
    let release = () => {};
    let pending: Promise<Response> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const control = await fetchContext();
      const initial = await readJson<{
        data: { context: TaskRoomContextSnapshot | null };
      }>(control);
      expect(initial.data.context?.title).toBe(taskRecord.title);
      let enter!: () => void;
      const entered = new Promise<void>((resolve, reject) => {
        enter = () => {
          clearTimeout(timeout);
          resolve();
        };
        timeout = setTimeout(
          () => reject(new Error('Document capture was not reached')),
          5000,
        );
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const document = roomRuntime.document.bind(roomRuntime);
      vi.spyOn(roomRuntime, 'document').mockImplementationOnce(
        async (input) => {
          const captured = await document(input);
          enter();
          await held;
          return captured;
        },
      );
      pending = fetchContext();
      await entered;
      taskRecord.title = 'Edited objective during capture';
      release();
      const response = await pending;
      expect(response.status).toBe(200);
      expect(
        (
          await readJson<{ data: { context: TaskRoomContextSnapshot | null } }>(
            response,
          )
        ).data.context,
      ).toBeNull();
    } finally {
      clearTimeout(timeout);
      release();
      await pending?.catch(() => undefined);
      vi.restoreAllMocks();
      await roomRuntime.close();
      store.close();
    }
  });

  test.each(['revoke', 'replace-task', 'replace-project'] as const)(
    'request delivery refuses %s after the authorized journal read and before delivery',
    async (change) => {
      const fixture = await setup('request-view-device');
      const {
        app,
        store,
        directory,
        roomRuntime,
        taskRecord,
        setCaller,
        setDeviceActive,
      } = fixture;
      setCaller({
        credential: 'request-view-device',
        authority: 'device-credential',
        source: 'bearer',
      });
      const work = new TaskRoomWorkModule(
        join(directory, 'task-room-work.json'),
      );
      const scope = {
        projectId: fixture.projects[0].id,
        roomProjectId: taskRecord.projectId,
        projectSlug: 'project',
        taskCreatedAt: taskRecord.createdAt,
        requesterId: 'human:device:device-x',
      };
      await work.submit(
        taskRecord.id,
        scope.requesterId,
        {
          operationId: 'view-race',
          agentId: 'researcher',
          prompt: 'Private investigation prompt.',
        },
        async () => scope,
        async (sessionId) => ({ sessionId }),
      );
      const request = () =>
        app.fetch(
          new Request(
            `http://station/api/tasks/${taskRecord.id}/room/agent-requests`,
          ),
          loopbackEnv(),
        );
      let release!: () => void;
      let enter!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      let pending: Promise<Response> | undefined;
      try {
        const control = await request();
        expect(control.status).toBe(200);
        expect(await control.text()).toContain('Private investigation prompt.');
        const list = TaskRoomWorkModule.prototype.list;
        vi.spyOn(TaskRoomWorkModule.prototype, 'list').mockImplementationOnce(
          async function (this: TaskRoomWorkModule, ...args) {
            const result = await list.apply(this, args);
            enter();
            await held;
            return result;
          },
        );
        pending = Promise.resolve(request());
        await entered;
        if (change === 'revoke') setDeviceActive(false);
        else if (change === 'replace-task')
          taskRecord.createdAt = '2026-10-01T01:00:00.000Z';
        else
          fixture.projects[0] = { id: 'replacement-project', slug: 'project' };
        release();
        const response = await pending;
        expect(response.status).toBe(403);
        expect(await response.text()).not.toContain(
          'Private investigation prompt.',
        );
      } finally {
        release();
        await pending?.catch(() => undefined);
        vi.restoreAllMocks();
        await roomRuntime.close();
        store.close();
      }
    },
  );

  test('an agent-request list response completes while deferred reconciliation is still held', async () => {
    const { app, roomRuntime, store, setCaller } = await setup(
      'list-publication-device',
    );
    setCaller({
      credential: 'list-publication-device',
      authority: 'device-credential',
      source: 'bearer',
    });
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(roomRuntime, 'reconcileAgentLifecycles').mockImplementationOnce(
      async () => {
        enter();
        await held;
      },
    );
    let received: Response | undefined;
    const pending = Promise.resolve(
      app.fetch(
        new Request(`http://station/api/tasks/${task.id}/room/agent-requests`),
        loopbackEnv(),
      ),
    ).then((response) => {
      received = response;
      return response;
    });
    try {
      await entered;
      expect(received?.status).toBe(200);
    } finally {
      release();
      await pending;
      vi.restoreAllMocks();
      await roomRuntime.close();
      store.close();
    }
  });

  test('history resolves the local operator display independently of the current reading device', async () => {
    const { app, roomRuntime, store, setCaller } = await setup(
      'history-reader-device',
    );
    setCaller({
      credential: 'operator-secret',
      authority: 'operator-credential',
      source: 'bearer',
    });
    try {
      const author = new Request(`http://station/api/tasks/${task.id}/room`);
      expect((await app.fetch(author, loopbackEnv())).status).toBe(200);
      expect(
        await roomRuntime.message({
          taskId: task.id,
          request: author,
          proposalId: 'operator-message',
          text: 'Operator authored this',
        }),
      ).toMatchObject({ kind: 'committed' });
      vi.spyOn(auth, 'getCachedUser').mockReturnValue({
        ...getCachedUser(),
        alias: 'Operator display after restart',
      });
      setCaller({
        credential: 'history-reader-device',
        authority: 'device-credential',
        source: 'bearer',
      });
      const reader = new Request(`http://station/api/tasks/${task.id}/room`);
      expect((await app.fetch(reader, loopbackEnv())).status).toBe(200);
      expect(
        await roomRuntime.history({
          taskId: task.id,
          request: reader,
          project: true,
        }),
      ).toMatchObject({
        kind: 'available',
        records: [
          expect.objectContaining({
            actor: expect.objectContaining({
              label: 'Operator display after restart',
            }),
          }),
        ],
      });
    } finally {
      vi.restoreAllMocks();
      await roomRuntime.close();
      store.close();
    }
  });

  test('the mounted manual status route writes the same human-readable status system line as room start', async () => {
    const { app, store, roomRuntime, setCaller } = await setup('status-device');
    setCaller({
      credential: 'status-device',
      authority: 'device-credential',
      source: 'bearer',
    });
    try {
      const request = new Request(`http://station/api/tasks/${task.id}/room`);
      expect((await app.fetch(request, loopbackEnv())).status).toBe(200);
      const response = await app.fetch(
        new Request(`http://station/api/tasks/${task.id}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'review' }),
        }),
        loopbackEnv(),
      );
      expect(response.status, await response.clone().text()).toBe(200);
      expect(
        await roomRuntime.history({ taskId: task.id, request }),
      ).toMatchObject({
        kind: 'available',
        records: [
          expect.objectContaining({
            correlationId: 'room-status',
            body: { kind: 'human-message', text: 'Status → In review' },
          }),
        ],
      });
    } finally {
      await roomRuntime.close();
      store.close();
    }
  });

  test('device-identified branch resolves operatorId from the stage-2 principal, never getCachedUser().alias', async () => {
    const { app, store, roomRuntime, setCaller } = await setup('device-cred-a');
    setCaller({
      credential: 'device-cred-a',
      authority: 'device-credential',
      source: 'bearer',
      locality: 'home-possession',
    });
    const request = new Request('http://station/api/tasks/task-1/room', {
      headers: {},
    });
    const discovered = await app.fetch(request, loopbackEnv());
    expect(discovered.status).toBe(200);

    await roomRuntime.message({
      taskId: task.id,
      request,
      proposalId: 'proposal-device',
      text: 'hello from a paired device',
    });
    const history = await roomRuntime.history({ taskId: task.id, request });
    expect(history).toMatchObject({
      kind: 'available',
      records: [
        {
          principal: {
            kind: 'operator',
            operatorId: LOCAL_OPERATOR_PRINCIPAL_ID,
            deviceId: 'device-x',
          },
          body: { kind: 'human-message', text: 'hello from a paired device' },
        },
      ],
    });
    // Belt-and-suspenders: the removed fallback would have stamped this
    // process's own OS-account alias, never the contract-defined principal.
    expect(LOCAL_OPERATOR_PRINCIPAL_ID).not.toBe(getCachedUser().alias);
    await roomRuntime.close();
    store.close();
  });

  test('operator-credential branch resolves operatorId from the stage-2 principal, never getCachedUser().alias', async () => {
    const { app, store, roomRuntime, setCaller } = await setup(
      'no-such-device-credential',
    );
    setCaller({
      credential: 'operator-secret',
      authority: 'operator-credential',
      source: 'bearer',
      locality: 'home-possession',
    });
    const request = new Request('http://station/api/tasks/task-1/room', {
      headers: {},
    });
    const discovered = await app.fetch(request, loopbackEnv());
    expect(discovered.status).toBe(200);

    await roomRuntime.message({
      taskId: task.id,
      request,
      proposalId: 'proposal-operator',
      text: 'hello from the operator credential',
    });
    const history = await roomRuntime.history({ taskId: task.id, request });
    expect(history).toMatchObject({
      kind: 'available',
      records: [
        {
          principal: {
            kind: 'operator',
            operatorId: LOCAL_OPERATOR_PRINCIPAL_ID,
            deviceId: `operator:${LOCAL_OPERATOR_PRINCIPAL_ID}`,
          },
          body: {
            kind: 'human-message',
            text: 'hello from the operator credential',
          },
        },
      ],
    });
    await roomRuntime.close();
    store.close();
  });

  // station#4518: a recognized device with no home-possession fact is now
  // resolvable ON ITS OWN — the whole point of the fix. This is the positive
  // counterpart to the "unresolvable" test below: the SAME `setup('device-
  // cred-a')` fixture, the SAME recognized credential, but with `locality`
  // omitted (never stamped for a device credential — see `CredentialLocality`'s
  // docs) — reaching full task-room participation (message/history here;
  // `/api/live-activity` is covered separately below) through the REAL
  // `resolveOrchestrationRequestPrincipal` → `requestAuthority.resolve` seam,
  // never a hand-built stub. Before this fix, this EXACT scenario 404'd (see
  // the "unresolvable" test immediately below, which used to cover this
  // shape and now covers a genuinely different one).
  test('a recognized device with no home-possession fact resolves its own human:device:<id> principal and reaches full room participation', async () => {
    const { app, store, roomRuntime, setCaller } = await setup('device-cred-a');
    setCaller({
      credential: 'device-cred-a',
      authority: 'device-credential',
      source: 'bearer',
      // No locality: a device credential never carries home-possession —
      // this is the ordinary shape for a remote paired phone.
    });
    const request = new Request('http://station/api/tasks/task-1/room', {
      headers: {},
    });
    const discovered = await app.fetch(request, loopbackEnv());
    expect(discovered.status).toBe(200);

    await roomRuntime.message({
      taskId: task.id,
      request,
      proposalId: 'proposal-remote-device',
      text: 'hello from a remote paired device',
    });
    const history = await roomRuntime.history({ taskId: task.id, request });
    expect(history).toMatchObject({
      kind: 'available',
      records: [
        {
          principal: {
            kind: 'operator',
            operatorId: 'human:device:device-x',
            deviceId: 'device-x',
          },
          body: {
            kind: 'human-message',
            text: 'hello from a remote paired device',
          },
        },
      ],
    });
    // Never the shared local-operator principal — that stays gated on the
    // home-possession fact this caller never carries.
    expect(history).not.toMatchObject({
      records: [{ principal: { operatorId: LOCAL_OPERATOR_PRINCIPAL_ID } }],
    });
    // `policyRevision` on the grant is the device's own scope
    // (`ProjectTaskRoomRequestAuthority.resolve`, runtime-routes.ts) — assert
    // it through a fresh capability check rather than only the history
    // projection, since `policyRevision` is not itself in the history shape.
    await expect(
      roomRuntime.live({ taskId: task.id, request, command: 'join' }),
    ).resolves.toMatchObject({ result: { outcome: 'joined' } });
    await roomRuntime.close();
    store.close();
  });

  // station#4518 fix round (HIGH-3), EVOLVED by station#4529: this test used
  // to pin "the operator's own secret, presented over a remote peer with no
  // home-possession proof" as the one remaining production-reachable
  // unresolvable shape in personal mode (an UNRECOGNIZED credential, the
  // ORIGINAL fixture here, can never actually reach this seam at all —
  // `resolveCredentialAuthority` stamps `'device-credential'` only when
  // `devicePairing.identifyDevice` recognizes it, so an unrecognized
  // credential is `authority: undefined`, rejected at the auth middleware
  // before `setCaller` is ever consulted). Station#4529 closed that
  // disclosed gap (see `OperatorAuthorityFact` in `principal-resolver.ts`):
  // a verified operator credential now resolves in personal mode
  // regardless of locality, exactly like the operator-credential + explicit
  // home-possession test above. Verified, not assumed: `verifyCredential`
  // only ever accepts an operator credential or a recognized device
  // (`environment-security-service.ts`), and both now resolve — there is no
  // longer a reachable "authenticated, personal mode, unresolvable" shape
  // to pin in THIS file's fixture space. Repointed to pin the new
  // resolution table: this is now a POSITIVE test, structurally identical
  // to the operator-credential + home-possession test above except
  // `locality` stays omitted, proving the two facts are independently
  // sufficient.
  test('an operator credential with no home-possession fact now reaches full room participation — station#4529', async () => {
    const { app, store, roomRuntime, setCaller } = await setup('device-cred-a');
    setCaller({
      credential: 'operator-secret',
      authority: 'operator-credential',
      source: 'bearer',
      // locality intentionally omitted — the operator secret was never
      // minted through a local-grant/UI-bootstrap flow for this request.
      // Station#4529: no longer disqualifying on its own.
    });
    const request = new Request('http://station/api/tasks/task-1/room', {
      headers: {},
    });
    const discovered = await app.fetch(request, loopbackEnv());
    expect(discovered.status).toBe(200);

    await roomRuntime.message({
      taskId: task.id,
      request,
      proposalId: 'proposal-operator-remote',
      text: 'hello from the remote operator credential',
    });
    const history = await roomRuntime.history({ taskId: task.id, request });
    expect(history).toMatchObject({
      kind: 'available',
      records: [
        {
          principal: {
            kind: 'operator',
            operatorId: LOCAL_OPERATOR_PRINCIPAL_ID,
            deviceId: `operator:${LOCAL_OPERATOR_PRINCIPAL_ID}`,
          },
          body: {
            kind: 'human-message',
            text: 'hello from the remote operator credential',
          },
        },
      ],
    });
    await roomRuntime.close();
    store.close();
  });

  // Fix round (review HIGH-2): the repointing above correctly turned the
  // OLD "unresolvable" fixtures into positive tests — station#4529 really
  // did make both of them resolvable — but doing so left the room's own
  // fail-closed `requestAuthority.resolve` closure (`runtime-routes.ts`,
  // `if (!authenticated) return { kind: 'revoked' }` /
  // `if (!principal) return { kind: 'revoked' }`) pinned nowhere: a
  // reviewer fault injection (throw at either branch; a default-identity
  // fallback in their place) reached them ZERO times across the full suite
  // and both injections passed every test green.
  //
  // A HOSTED-mode negative was tried first and abandoned: it does not apply
  // to THIS closure. `runtime-routes.ts`'s
  // `if (!isHostedTenantExecutionRequired() && context.orchestrationEventStore)`
  // gate wraps the room runtime's entire construction AND its `/api/tasks/*`
  // + `/api/live-activity` mounts — Task rooms are a PERSONAL-mode-only
  // feature, never mounted at all when a hosted tenant registry is
  // configured. Setting `HOSTED_TENANT_REGISTRY_FILE_ENV` for this
  // composition does not exercise a hosted variant of this closure; it
  // un-mounts the routes under test and every request 404s at Hono's own
  // router before reaching any of this file's code (confirmed by running
  // exactly that against this fixture — a generic Hono 404, not the room's
  // own JSON `{success:false}` 404 the tests above assert).
  //
  // The reviewer's own framing otherwise stands: `authority: undefined` is
  // genuinely unreachable for an ADMITTED caller now (`resolveCredentialAuthority`
  // only ever stamps `'device-credential'` or `'operator-credential'` for a
  // verified credential, and both resolve in personal mode after #4529). The
  // remaining, still-reachable negative is the OTHER guard on this same
  // closure: `!authenticated` — no `RuntimeAuthenticatedRequestPrincipal`
  // cached for the request AT ALL, never a device/operator credential shape.
  // `roomRequestPrincipals`'s own docs (above `resolveOrchestrationRequestPrincipal`)
  // name this exact case as indistinguishable, by design, from a thrown
  // `PrincipalUnresolvedError`: "a missing entry and a failed resolution are
  // indistinguishable to the reader below, and both fail closed." Driven via
  // the injectable seam this file already uses for Request identity — a
  // freshly constructed `Request` that is handed straight to the room
  // runtime's public methods WITHOUT first passing it through `app.fetch`
  // (so neither this test's own priming middleware nor the real credential
  // pipeline it stands in for ever touches it) is the direct, honest way to
  // model a caller `requestAuthority.resolve` never saw a credential for —
  // no `setCaller` call needed, because that is exactly the point: nothing
  // authenticated this request.
  //
  // Fault-injection verification (both attempted, one discriminates): a
  // default-identity fallback in place of `if (!authenticated) return
  // { kind: 'revoked' }` reds this test — `.live()`'s "join" outcome flips
  // from `{ kind: 'not-found' }` to a real `{ kind: 'available', result:
  // { outcome: 'joined' } }` with a fabricated participant actually seated in
  // the room. A THROW in the same spot does NOT red this test, and cannot:
  // `project-task-room-runtime.ts`'s `#principal()` — the sole consumer of
  // this closure — already does `catch { return undefined; }` immediately
  // beside `result.kind === 'granted' ? result : undefined`, so a thrown
  // resolution and a returned `{ kind: 'revoked' }` are NORMALIZED to the
  // identical `undefined` outcome before any caller (this test included) can
  // observe which one happened — exactly the "indistinguishable... both fail
  // closed" contract `roomRequestPrincipals`' own docs claim. No test
  // reachable through the room runtime's public surface can discriminate a
  // throw from a revoke here; the default-identity-fallback injection above
  // is the one that actually matters, and it reds.
  test('a request with no authenticated caller at all revokes the room grant rather than any default identity — fix round HIGH-2', async () => {
    const { store, roomRuntime } = await setup('device-cred-a');
    // Deliberately never `app.fetch`ed — `getRuntimeAuthenticatedRequestPrincipal`
    // and `roomRequestPrincipals` are both keyed on Request OBJECT IDENTITY,
    // so a fresh Request neither this test's priming middleware nor
    // `primeRoomRequestPrincipal` has ever seen has no entry in either.
    const request = new Request('http://station/api/tasks/task-1/room');

    const history = await roomRuntime.history({ taskId: task.id, request });
    expect(history).toEqual({ kind: 'not-found' });

    const messageResult = await roomRuntime.message({
      taskId: task.id,
      request,
      proposalId: 'proposal-unauthenticated',
      text: 'should never be attributed to any default identity',
    });
    expect(messageResult).toEqual({ kind: 'not-found' });

    await expect(
      roomRuntime.live({ taskId: task.id, request, command: 'join' }),
    ).resolves.toEqual({ kind: 'not-found' });
    await roomRuntime.close();
    store.close();
  });

  // Fix round (review finding): `liveActivity()` (project-task-room-
  // runtime.ts:1536-1622) reaches the exact same `#principal` →
  // `requestAuthority.resolve` seam, but through a SECOND, separate mount —
  // `createLiveActivityRoutes` at `/api/live-activity`
  // (`routes/orchestration/live-activity.ts:23-25`) — not
  // `/api/tasks/*`. The first cut of this slice only primed `/api/tasks/*`,
  // so every `/api/live-activity` request had no cached principal,
  // `#authorizedDocument` always returned undefined, and `liveActivity()`
  // silently returned an empty `participants` projection for every caller,
  // forever — a real regression versus main (the removed alias mint had no
  // WeakMap dependency at all). These two tests exercise `/api/live-activity`
  // through the real composition, never a hand-built `roomRuntime` stub.
  test('a resolvable caller sees a populated /api/live-activity projection, not a silently empty one', async () => {
    const { app, store, roomRuntime, setCaller } = await setup('device-cred-a');
    setCaller({
      credential: 'device-cred-a',
      authority: 'device-credential',
      source: 'bearer',
      locality: 'home-possession',
    });
    const request = new Request('http://station/api/tasks/task-1/room', {
      headers: {},
    });
    const discovered = await app.fetch(request, loopbackEnv());
    expect(discovered.status).toBe(200);
    // Reuses the same primed `request` directly against the runtime, exactly
    // like the device-identified/operator-credential tests above, to put a
    // live participant in the room before checking the aggregate.
    await expect(
      roomRuntime.live({ taskId: task.id, request, command: 'join' }),
    ).resolves.toMatchObject({ result: { outcome: 'joined' } });
    await expect(
      roomRuntime.live({ taskId: task.id, request, command: 'announce' }),
    ).resolves.toMatchObject({ result: { outcome: 'updated' } });

    const liveActivityResponse = await app.fetch(
      new Request('http://station/api/live-activity'),
      loopbackEnv(),
    );
    expect(liveActivityResponse.status).toBe(200);
    const body = (await liveActivityResponse.json()) as {
      success: boolean;
      data: { participants: unknown[] };
    };
    expect(body.success).toBe(true);
    expect(body.data.participants.length).toBeGreaterThan(0);
    await roomRuntime.close();
    store.close();
  });

  // station#4518 fix round, EVOLVED by station#4529: this test used to prove
  // that an unresolvable caller (the operator secret presented remotely with
  // no home-possession proof — the same shape the revoked-grant test above
  // used to pin) still gets an empty, never-errored `/api/live-activity`
  // projection rather than a thrown `PrincipalUnresolvedError` surfacing as
  // a 500. Station#4529 closed that unresolvable shape (see
  // `OperatorAuthorityFact` in `principal-resolver.ts`): this exact caller
  // now resolves to the shared `human:local:operator` principal, same as an
  // explicitly home-possessed one, and reads the room like any other
  // resolvable caller — the REAL participant a DIFFERENT device-credential
  // caller already joined and announced. Repointed to pin that: the
  // projection is now POPULATED, not empty, mirroring the "a resolvable
  // caller sees a populated projection" test immediately above (which used
  // `device-credential` + explicit home-possession; this is the same claim
  // for an operator credential with no locality fact).
  test('an operator credential with no home-possession fact also sees a populated /api/live-activity projection — station#4529', async () => {
    const { app, store, roomRuntime, setCaller } = await setup('device-cred-a');
    // First, a DIFFERENT resolvable caller joins and announces so a live
    // participant genuinely exists in the room.
    setCaller({
      credential: 'device-cred-a',
      authority: 'device-credential',
      source: 'bearer',
      locality: 'home-possession',
    });
    const joinRequest = new Request('http://station/api/tasks/task-1/room', {
      headers: {},
    });
    expect((await app.fetch(joinRequest, loopbackEnv())).status).toBe(200);
    await roomRuntime.live({
      taskId: task.id,
      request: joinRequest,
      command: 'join',
    });
    await roomRuntime.live({
      taskId: task.id,
      request: joinRequest,
      command: 'announce',
    });

    // Now switch to the operator's own secret, presented remotely with no
    // home-possession proof and no device-credential fallback available to
    // it — station#4529's newly-resolvable shape.
    setCaller({
      credential: 'operator-secret',
      authority: 'operator-credential',
      source: 'bearer',
    });
    const liveActivityResponse = await app.fetch(
      new Request('http://station/api/live-activity'),
      loopbackEnv(),
    );
    expect(liveActivityResponse.status).toBe(200);
    const body = (await liveActivityResponse.json()) as {
      success: boolean;
      data: { participants: unknown[] };
    };
    expect(body.success).toBe(true);
    expect(body.data.participants.length).toBeGreaterThan(0);
    await roomRuntime.close();
    store.close();
  });

  test('home transfer room probes prime the same production request principal without opening a room', async () => {
    const { app, store, roomRuntime, setCaller, databasePath } = await setup(
      'transfer-credential',
      'home:transfer',
    );
    setCaller({
      credential: 'transfer-credential',
      authority: 'device-credential',
      deviceId: 'device-x',
      source: 'bearer',
    });
    const request = new Request(
      'http://station/api/home-authority/rooms/task-1/identity',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: 'wrong-channel', nonce: 'probe-1' }),
      },
    );
    const mismatch = await app.fetch(request, loopbackEnv());
    // An unprimed grant would be denied; a real resolved room rejects only
    // the caller's incorrect channel binding.
    expect(mismatch.status).toBe(409);
    const inspected = await roomRuntime.inspectTransferRoom({
      taskId: task.id,
      request,
    });
    expect(inspected.kind).toBe('available');
    if (inspected.kind !== 'available')
      throw new Error('Expected actual scope identity');
    const response = await app.fetch(
      new Request('http://station/api/home-authority/rooms/task-1/identity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: inspected.channelId,
          nonce: 'probe-2',
        }),
      }),
      loopbackEnv(),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      environmentId: 'environment-local',
      pairedDeviceId: 'device-x',
      taskId: task.id,
      channelId: inspected.channelId,
      nonce: 'probe-2',
      executionAuthorityTransferred: false,
    });
    await roomRuntime.close();
    expect(store.close()).toEqual({ kind: 'closed' });
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const table = database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='project_task_room_heads'",
        )
        .get();
      if (table)
        expect(
          database
            .prepare('SELECT COUNT(*) AS count FROM project_task_room_heads')
            .get(),
        ).toMatchObject({ count: 0 });
    } finally {
      database.close();
    }
  });
});
