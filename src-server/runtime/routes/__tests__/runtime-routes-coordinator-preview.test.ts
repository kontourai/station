/**
 * #3628: `configureRuntimeRoutes` hands the runtime's `coordinatorChat`
 * setting to the coordinator routes, the wake and the HTTP MCP caller
 * records. A real setting switch, a real coordinator store; the rest of
 * the runtime is inert stubs. One case composes the REAL support services
 * (`support.real`), so the coordinator wake `configureRuntimeRoutes` passes
 * them is the one a restart's finished-alert replay reaches.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { COORDINATOR_PICTURE_FINISHED_WINDOW_MS } from '@kontourai/station-contracts/coordinator';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { booleanSettingSwitch } from '../../../services/feature-previews/retired-preview-choices.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { orchestrationStreamPresenceSubjectForSession } from '../../../services/orchestration/orchestration-stream-presence.js';
import {
  __resetStationControlMcpTokensForTests,
  coordinatorGeneration,
  mintStationControlMcpToken,
} from '../../mcp/station-control-mcp-token.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';
import { routeTaskGraphStub } from './helpers/route-task-graph.js';

const support = vi.hoisted(() => ({
  notificationService: undefined as unknown,
  /** Compose the real support services instead of the inert stub. */
  real: false,
  /** The real notification services composed, newest last. */
  composed: [] as Array<{ shutdown(): Promise<unknown> }>,
}));

vi.mock('../runtime-route-support.js', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../runtime-route-support.js')>();
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: (
      ...args: Parameters<typeof real.configureRuntimeSupportServices>
    ) => {
      if (!support.real)
        return {
          schedulerService: stub,
          notificationService: support.notificationService,
          attentionProjection: stub,
          webPushService: stub,
          webPushEnabled: false,
        };
      const services = real.configureRuntimeSupportServices(...args);
      support.composed.push(services.notificationService);
      return services;
    },
    createRuntimeSystemRouteDeps: () => stub,
  };
});

function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      const proxy: unknown = new Proxy(() => undefined, {
        get: (_target, property) => (property === 'then' ? undefined : proxy),
      });
      return proxy;
    },
  }) as T;
}

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-coordinator';
const COORDINATOR = 'coordinator-chat';
const makeTempDir = trackTempDirs();

describe('configureRuntimeRoutes: the coordinatorChat setting', () => {
  /** Each home's saved Station settings, kept across a restart. */
  const savedSettings = new Map<string, { coordinatorChat?: boolean }>();
  const closers: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    __resetStationControlMcpTokensForTests();
    for (const close of closers.splice(0)) await close();
    for (const service of support.composed.splice(0)) await service.shutdown();
    support.real = false;
  });

  async function setup(
    options: {
      /** Reuse this home and store (a restart of the same Station). */
      reuse?: { homeDir: string; store: EventStore };
      /** Turn the coordinatorChat setting on before composing. */
      previewEnabled?: boolean;
      /** Session facts the real support services read. */
      orchestration?: Record<string, unknown>;
      /** The dispatch brief's late binding to the held chat (#5869). */
      briefHold?: { current?: (target: string, viewer: string) => boolean };
    } = {},
  ) {
    const homeDir =
      options.reuse?.homeDir ?? makeTempDir('station-coordinator-preview-');
    const store =
      options.reuse?.store ??
      new EventStore(join(homeDir, 'orchestration.sqlite'));
    if (!options.reuse) {
      closers.push(() => {
        store.close();
      });
      store.coordinatorStore().designate({
        conversationId: COORDINATOR,
        actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
        replace: false,
        now: 1,
      });
    }
    const notifications = new NotificationService(
      new EventBus(),
      homeDir,
      999_999,
    );
    closers.push(() => notifications.shutdown());
    support.notificationService = notifications;
    __resetStationServerSelfAttestationForTests();
    const registry = new FeaturePreviewRegistry(homeDir, {
      debug() {},
      info() {},
      warn() {},
      error() {},
    } as never);
    const saved = savedSettings.get(homeDir) ?? {};
    savedSettings.set(homeDir, saved);
    const configLoader = {
      getProjectHomeDir: () => homeDir,
      loadAppConfig: () => ({}),
      readAppConfigSync: () => saved,
    };
    const setCoordinatorChat = (on: boolean) => {
      saved.coordinatorChat = on;
    };
    const bus = new EventBus();
    // Every frame on this process's bus, from before it is composed: a
    // replay dispatched while composing or settling is not missed.
    const frames: string[] = [];
    bus.subscribe((frame) => void frames.push(frame.event));
    const app = new Hono();
    const context = deepStub({
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port: 4321,
      appConfig: {},
      eventBus: bus,
      featurePreviews: registry,
      ...(options.briefHold
        ? { automationChatHoldForBrief: options.briefHold }
        : {}),
      coordinatorChatSetting: booleanSettingSwitch(
        configLoader,
        'coordinatorChat',
      ),
      configLoader,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      activeAgents: new Map(),
      agentService: { listAgents: () => [] },
      agentMetadataMap: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      agentStats: new Map(),
      agentStatus: new Map(),
      memoryAdapters: new Map(),
      metricsLog: [],
      monitoringEvents: [],
      // The coordinator's reads go to the real store; the rest is inert.
      orchestrationEventStore: deepStub({
        sessionTurnBoundaryAuthority: () => ({
          reconcile: () => ({ kind: 'available', interrupted: [] }),
          hasPossibleEffect: () => ({ kind: 'available', active: false }),
        }),
        coordinatorStore: () => store.coordinatorStore(),
        delegationResultStore: () => store.delegationResultStore(),
        threadInboxStore: () => store.threadInboxStore(),
        conversationForSession: (threadId: string) =>
          store.conversationForSession(threadId),
        listEventsByMethods: (threadId: string, methods: readonly string[]) =>
          store.listEventsByMethods(threadId, methods),
        conversationSessions: () => [],
        readSessionByThread: () => undefined,
        sessionControlRequestKeys: () => store.sessionControlRequestKeys(),
        // The held automation chat (#5869) is read from the real store.
        readAutomationRuleSessionStart: (sessionId: string) =>
          store.readAutomationRuleSessionStart(sessionId),
        verifiedSessionOwner: (sessionId: string) =>
          store.verifiedSessionOwner(sessionId),
        automationRuleSessionStartsSince: () =>
          store.automationRuleSessionStartsSince(),
      }),
      orchestrationService: deepStub({
        resolveSessionActingPrincipal: () => ({
          id: LOCAL_OPERATOR_PRINCIPAL_ID,
          source: 'session-owner' as const,
        }),
        sessionRecordedOwnerId: () => LOCAL_OPERATOR_PRINCIPAL_ID,
        currentConversationSessionId: (conversationId: string) =>
          conversationId,
        canUserReadSession: () => true,
        canUserReadConversation: () => true,
        firstStartedMetadataOfThread: () => undefined,
        // The scheduler looks after cut-off runs once this has settled.
        whenInterruptedTurnsRecovered: async () => {},
        ...options.orchestration,
      }),
      storageAdapter: deepStub({
        getProject: () => {
          throw new Error('no project');
        },
      }),
      projectMembership: deepStub({ admissionsForResolvedPrincipal: () => [] }),
      taskGraphService: routeTaskGraphStub(),
      projectService: { listProjects: () => [] },
      environmentSecurityService: deepStub({
        verifyCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        authorizeCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        verifyOperatorCredential: (credential: string) =>
          credential === OPERATOR_CREDENTIAL,
        resolveGrantedScope: (credential: string) =>
          credential === OPERATOR_CREDENTIAL
            ? 'orchestration:read orchestration:operate'
            : undefined,
        identifyDevice: () => undefined,
        devicePairing: deepStub({}),
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    // Before composing: the replay that composition queues reads it on.
    if (options.previewEnabled) setCoordinatorChat(true);
    const result = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    await result.kitLifecycleReady;
    let resolvePort!: (port: number) => void;
    const listening = new Promise<number>((resolve) => {
      resolvePort = resolve;
    });
    const server = serve(
      { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
      (info) => resolvePort((info as AddressInfo).port),
    );
    closers.unshift(
      () =>
        new Promise<void>((resolve) => {
          (
            server as unknown as { closeAllConnections?: () => void }
          ).closeAllConnections?.();
          server.close(() => resolve());
        }),
    );
    return {
      base: `http://127.0.0.1:${await listening}`,
      bus,
      store,
      registry,
      setCoordinatorChat,
      homeDir,
      frames,
      /** Stops this process's HTTP server (its other listeners stay idle). */
      closeServer: closers[0],
    };
  }

  async function until<T>(
    read: () => T | Promise<T>,
    done: (value: T) => boolean,
    what: string,
  ): Promise<T> {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const value = await read();
      if (done(value)) return value;
      if (Date.now() > deadline)
        throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  test('a restart that finds a finish written just before Station stopped wakes the coordinator through the real composition, without delivering it again', {
    timeout: 60_000,
  }, async () => {
    const owner = orchestrationStreamPresenceSubjectForSession(
      LOCAL_OPERATOR_PRINCIPAL_ID,
    );
    const orchestration = {
      isReadOnlyAttachedSession: () => false,
      isEphemeralSession: () => false,
      resolveSessionPresenceSubject: () => owner,
      readFinishedAlertHold: (): string[] => [],
      isDelegatedChildSession: () => false,
      consumeInternalStopSuppression: () => false,
    };
    const tag = 'turn-completion:worker-1:t1';
    const episodesFile = (homeDir: string) =>
      join(homeDir, 'finished-alert-episodes.json');
    support.real = true;

    // Process 1: the coordinator preview is off, so nothing it delivers
    // reaches the coordinator. The real producer writes the record.
    const first = await setup({ orchestration });
    let atCommit: string | undefined;
    first.bus.subscribe((frame) => {
      if (frame.event === SERVER_EVENTS.NOTIFICATION_DELIVERED)
        // Station stops here: the record is committed, and the producer
        // has saved its `writing` row but not yet acknowledged the write.
        atCommit ??= readFileSync(episodesFile(first.homeDir), 'utf8');
    });
    const turn = {
      createdAt: new Date().toISOString(),
      provider: 'claude',
      threadId: 'worker-1',
      turnId: 't1',
    };
    first.bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
      event: { ...turn, method: 'turn.started', prompt: 'go' },
    });
    first.bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
      event: {
        ...turn,
        eventId: 'terminal-1',
        method: 'turn.completed',
        finishReason: 'stop',
      },
    });
    const firstNotifications = support.composed.at(-1) as unknown as {
      list(): Promise<Array<{ id: string; source: string }>>;
      get(id: string): Promise<unknown>;
    };
    const [record] = await until(
      async () =>
        (await firstNotifications.list()).filter(
          (n) => n.source === 'turn-completion',
        ),
      (records) => records.length === 1,
      'the finished record',
    );
    const before = await firstNotifications.get(record!.id);
    expect(JSON.parse(atCommit ?? '[]')).toEqual([
      expect.objectContaining({
        state: 'writing',
        threadId: 'worker-1',
        turnId: 't1',
      }),
    ]);
    expect(
      first.store.coordinatorStore().waitingItems(LOCAL_OPERATOR_PRINCIPAL_ID),
    ).toEqual([]);
    // Dispose process 1, and leave the home as it was at the stop.
    await support.composed.shift()?.shutdown();
    await first.closeServer?.();
    writeFileSync(episodesFile(first.homeDir), atCommit!);

    // Process 2: the preview is on; only its recovery can wake the
    // coordinator.
    const second = await setup({
      reuse: { homeDir: first.homeDir, store: first.store },
      previewEnabled: true,
      orchestration,
    });
    const items = await until(
      () =>
        second.store
          .coordinatorStore()
          .waitingItems(LOCAL_OPERATOR_PRINCIPAL_ID)
          .map((item) => item.itemKey),
      (keys) => keys.length > 0,
      'the coordinator item',
    );
    expect(items).toEqual([`finished:${tag}`]);
    const secondNotifications = support.composed.at(-1) as unknown as {
      get(id: string): Promise<unknown>;
    };
    expect(await secondNotifications.get(record!.id)).toEqual(before);
    expect(
      second.frames.filter(
        (event) =>
          event === SERVER_EVENTS.NOTIFICATION_DELIVERED ||
          event === SERVER_EVENTS.NOTIFICATION_UPDATED,
      ),
    ).toEqual([]);
  });

  test('the routes, the wake and coordinator credentials follow the live choice', async () => {
    const { base, bus, store, setCoordinatorChat } = await setup();
    const readDesignation = () =>
      fetch(`${base}/api/orchestration/coordinator`, {
        headers: { authorization: `Bearer ${OPERATOR_CREDENTIAL}` },
      });
    const notify = (n: number) =>
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, {
        id: `n${n}`,
        category: 'turn-failed',
        title: 'Worker failed',
        metadata: {
          sessionId: `worker-${n}`,
          dedupeTag: `turn-completion:worker-${n}:t1`,
        },
      });
    const generation = coordinatorGeneration(COORDINATOR);
    const { token } = mintStationControlMcpToken(
      COORDINATOR,
      'url-token',
      undefined,
      undefined,
      undefined,
      'coordinator-control',
      undefined,
      () => coordinatorGeneration(COORDINATOR) === generation,
    );
    const initialize = () =>
      fetch(`${base}/mcp/station-control?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'test', version: '0' },
          },
        }),
      });

    const off = await readDesignation();
    expect(off.status).toBe(404);
    expect(await off.json()).toMatchObject({
      code: 'setting_disabled',
      setting: 'coordinatorChat',
    });
    notify(1);
    expect(
      store.coordinatorStore().waitingItems(LOCAL_OPERATOR_PRINCIPAL_ID),
    ).toEqual([]);
    expect((await initialize()).status).toBe(401);

    setCoordinatorChat(true);
    const on = await readDesignation();
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({
      data: { designation: { conversationId: COORDINATOR } },
    });
    notify(2);
    expect(
      store
        .coordinatorStore()
        .waitingItems(LOCAL_OPERATOR_PRINCIPAL_ID)
        .map((item) => item.sessionId),
    ).toEqual(['worker-2']);
    const accepted = await initialize();
    expect(accepted.status).toBe(200);
    await accepted.text();
  });

  test('the notes follow Coordinator chat alone, ignore a saved notes switch from before graduation, and keep their notes while off and across a restart', async () => {
    const hidden = new Set<string>();
    const orchestration = {
      canUserReadSession: (id: string) => !hidden.has(id),
      canUserReadConversation: (id: string) => !hidden.has(id),
    };
    // An operator who turned the former notes switch off before it
    // graduated: that saved choice no longer hides anything.
    const homeDir = makeTempDir('station-coordinator-preview-');
    mkdirSync(join(homeDir, 'config'), { recursive: true });
    writeFileSync(
      join(homeDir, 'config', 'feature-previews.json'),
      JSON.stringify({ 'coordinator-picture': { enabled: false } }),
    );
    const store = new EventStore(join(homeDir, 'orchestration.sqlite'));
    closers.push(() => {
      store.close();
    });
    store.coordinatorStore().designate({
      conversationId: COORDINATOR,
      actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      replace: false,
      now: 1,
    });
    const first = await setup({ reuse: { homeDir, store }, orchestration });
    const notes = first.store.coordinatorStore();
    for (const conversationId of ['work-a', 'work-b'])
      expect(
        notes.setPictureItem({
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          conversationId,
          status: 'waiting',
          summary: `Note for ${conversationId}`,
          now: Date.now(),
        }).outcome,
      ).toBe('saved');
    const authorized = {
      headers: { authorization: `Bearer ${OPERATOR_CREDENTIAL}` },
    };
    const readPicture = async (base: string) => {
      const response = await fetch(
        `${base}/api/orchestration/coordinator/picture`,
        authorized,
      );
      return { status: response.status, body: await response.json() };
    };
    const refusedByCoordinatorChat = {
      status: 404,
      body: expect.objectContaining({
        code: 'setting_disabled',
        setting: 'coordinatorChat',
      }),
    };
    const shown = (...ids: string[]) => ({
      status: 200,
      body: {
        success: true,
        data: {
          items: expect.arrayContaining(
            ids.map((conversationId) =>
              expect.objectContaining({ conversationId }),
            ),
          ),
        },
      },
    });
    for (const session of [false, true, false, true]) {
      first.setCoordinatorChat(session);
      expect(await readPicture(first.base), String(session)).toEqual(
        session ? shown('work-a', 'work-b') : refusedByCoordinatorChat,
      );
      // Off keeps the notes; nothing is cleared by a refused read.
      expect(notes.pictureItems(LOCAL_OPERATOR_PRINCIPAL_ID)).toHaveLength(2);
    }

    // Older clients still find the notes entry on, and cannot switch it.
    const catalog = (await (
      await fetch(`${first.base}/api/feature-previews`, authorized)
    ).json()) as {
      data: Array<{ id: string; enabled: boolean; graduated?: boolean }>;
    };
    expect(
      catalog.data.filter((entry) => entry.id === 'coordinator-picture'),
    ).toEqual([expect.objectContaining({ enabled: true, graduated: true })]);
    const toggled = await fetch(
      `${first.base}/api/feature-previews/coordinator-picture`,
      {
        method: 'PUT',
        headers: {
          ...authorized.headers,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ enabled: false }),
      },
    );
    expect(toggled.status).toBe(404);
    expect(await toggled.json()).toMatchObject({ persisted: false });
    expect(await readPicture(first.base)).toEqual(shown('work-a', 'work-b'));

    // Losing access to a source hides its note without deleting it.
    hidden.add('work-b');
    expect(await readPicture(first.base)).toEqual({
      status: 200,
      body: {
        success: true,
        data: {
          items: [expect.objectContaining({ conversationId: 'work-a' })],
        },
      },
    });
    expect(notes.pictureItems(LOCAL_OPERATOR_PRINCIPAL_ID)).toHaveLength(2);
    hidden.delete('work-b');

    // Coordinator chat off survives a restart; on again shows the same notes.
    first.setCoordinatorChat(false);
    await first.closeServer?.();
    const second = await setup({
      reuse: { homeDir, store },
      orchestration,
    });
    expect(await readPicture(second.base)).toEqual(refusedByCoordinatorChat);
    second.setCoordinatorChat(true);
    expect(await readPicture(second.base)).toEqual(shown('work-a', 'work-b'));
  });

  test('a finished note past seven days stays hidden after a restart until a write purges it', async () => {
    const orchestration = {
      canUserReadSession: () => true,
      canUserReadConversation: () => true,
    };
    const first = await setup({ orchestration, previewEnabled: true });
    const notes = first.store.coordinatorStore();
    const now = Date.now();
    const save = (conversationId: string, at: number) =>
      expect(
        notes.setPictureItem({
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          conversationId,
          status: 'finished',
          summary: `Note for ${conversationId}`,
          now: at,
        }).outcome,
      ).toBe('saved');
    save('expired', now - COORDINATOR_PICTURE_FINISHED_WINDOW_MS - 60_000);
    save('recent', now - COORDINATOR_PICTURE_FINISHED_WINDOW_MS + 600_000);
    const read = async (base: string, path: string) => {
      const response = await fetch(`${base}/api/orchestration/${path}`, {
        headers: { authorization: `Bearer ${OPERATOR_CREDENTIAL}` },
      });
      return { status: response.status, body: await response.json() };
    };
    const shownIds = async (base: string) =>
      (
        (await read(base, 'coordinator/picture')).body as {
          data: { items: Array<{ conversationId: string }> };
        }
      ).data.items.map((item) => item.conversationId);
    expect(await shownIds(first.base)).toEqual(['recent']);

    await first.closeServer?.();
    const second = await setup({
      reuse: { homeDir: first.homeDir, store: first.store },
      orchestration,
    });
    // The expired note is still stored but never shown again.
    expect(await shownIds(second.base)).toEqual(['recent']);
    expect(
      notes
        .pictureItems(LOCAL_OPERATOR_PRINCIPAL_ID)
        .map((item) => item.conversationId)
        .sort(),
    ).toEqual(['expired', 'recent']);
    notes.setPictureItem({
      userId: LOCAL_OPERATOR_PRINCIPAL_ID,
      conversationId: 'fresh',
      status: 'in-flight',
      summary: 'Started',
      now: Date.now(),
    });
    expect(
      notes
        .pictureItems(LOCAL_OPERATOR_PRINCIPAL_ID)
        .map((item) => item.conversationId)
        .sort(),
    ).toEqual(['fresh', 'recent']);
  });

  // #5869: a held automation chat's notification still wakes the
  // coordinator, but the wake quotes none of its Agent's text.
  test('a wake keeps an item for a held automation chat but quotes none of its title', async () => {
    const { bus, store } = await setup({ previewEnabled: true });
    store.recordAutomationRuleSessionStart({
      sessionId: 'worker-held',
      taskId: 'rule-task',
      ruleId: 'rule-1',
      intentId: 'intent-1',
    });
    const notify = (sessionId: string, title: string) =>
      bus.emit(SERVER_EVENTS.NOTIFICATION_DELIVERED, {
        id: `n-${sessionId}`,
        category: 'turn-failed',
        title,
        metadata: {
          sessionId,
          dedupeTag: `turn-completion:${sessionId}:t1`,
        },
      });
    notify('worker-held', 'Held agent title marker');
    notify('worker-plain', 'Plain worker failed');
    expect(
      store
        .coordinatorStore()
        .waitingItems(LOCAL_OPERATOR_PRINCIPAL_ID)
        .map((item) => [item.sessionId, item.title]),
    ).toEqual([
      ['worker-held', ''],
      ['worker-plain', 'Plain worker failed'],
    ]);
  });

  // #5869: the routes fill the dispatch brief's binding with the hold.
  test('the routes bind the dispatch brief to the held chat', async () => {
    const briefHold: {
      current?: (target: string, viewer: string) => boolean;
    } = {};
    const { store } = await setup({ briefHold });
    store.recordAutomationRuleSessionStart({
      sessionId: 'worker-held',
      taskId: 'rule-task',
      ruleId: 'rule-1',
      intentId: 'intent-1',
    });
    expect(briefHold.current).toBeTypeOf('function');
    expect(briefHold.current!('worker-held', 'worker-plain')).toBe(true);
    expect(briefHold.current!('worker-plain', 'worker-held')).toBe(false);
    expect(briefHold.current!('worker-held', 'worker-held')).toBe(false);
  });
});
