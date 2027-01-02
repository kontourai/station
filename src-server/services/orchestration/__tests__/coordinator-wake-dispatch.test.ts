/**
 * #3628: a worker's turn ending wakes the person's coordinator, once, through
 * the real path: the worker's terminal -> the real turn-completion notifier
 * (`wireTurnCompletionNotifications`) -> NotificationService ->
 * NOTIFICATION_DELIVERED -> `wireCoordinatorWakes` -> the conversation inbox
 * (`ThreadInboxDelivery`) -> the coordinator's engine.
 *
 * Two engine seams: the real `AcpAdapter` (only its child process is faked,
 * as its own suite does) and a Claude-provider adapter driven through
 * `OrchestrationService` (the native-engine seam the #4003 lead wake uses;
 * not the Claude Agent SDK itself). Both run over a SQLite `EventStore`.
 *
 * The coordinator's own wake turn ending writes a "finished" notification of
 * its own; each test also pins that it does not wake the coordinator again.
 *
 * The `coordinator-session` preview is a real registry binding, on unless a
 * test turns it off; the inbox's placement policy is the wake's, as in
 * production.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { GateTestAdapter } from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FakeAcpProcess } from '../../../providers/__tests__/fake-acp-process.js';
import { FakeMuseProcess } from '../../../providers/__tests__/fake-muse-process.js';
import { MUSE_META_RUN_TERMINAL } from '../../../providers/__tests__/muse-adapter-fixtures.js';
import type {
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderTurnStartResult,
} from '../../../providers/adapter-shape.js';
import { AcpAdapter } from '../../../providers/adapters/acp-adapter.js';
import { MuseAdapter } from '../../../providers/adapters/muse-adapter.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { createCoordinatorRoutes } from '../../../routes/orchestration/coordinator.js';
import { inboxPlacementStartPort } from '../../../runtime/routes/conversation-start-ports.js';
import type { ACPProcess } from '../../acp/acp-process.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { NotificationService } from '../../notifications/notification-service.js';
import {
  coordinatorDeliveryPorts,
  readCoordinatorDelivery,
  wireCoordinatorWakes,
} from '../coordinator-session.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import { ACTIVE_TURN_FOLD_METHODS } from '../session-lifecycle-service.js';
import { ThreadInboxDelivery } from '../thread-inbox.js';
import {
  FINISHED_ALERT_CONFIRM_MS,
  wireTurnCompletionNotifications,
} from '../turn-completion-notifications.js';

const makeTempDir = trackTempDirs();

const CONNECTION_ID = 'fake-acp-connection';
const OWNER = 'human:local:operator';
const COORDINATOR = 'coordinator-chat';
const WORKER = 'worker-chat';
const FRAME = 'This message is from Station, not the person.';

async function waitFor<T>(
  read: () => T,
  matches: (value: T) => boolean,
  what: string,
  timeoutMs = 5_000,
): Promise<T> {
  const startedAt = Date.now();
  for (;;) {
    const value = read();
    if (matches(value)) return value;
    if (Date.now() - startedAt > timeoutMs)
      throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const quiet = () => new Promise((resolve) => setTimeout(resolve, 300));

interface World {
  store: EventStore;
  bus: EventBus;
  service: OrchestrationService;
  inbox: ThreadInboxDelivery;
  notifications: NotificationService;
  /** The real coordinator routes, as the person (owner) calls them. */
  routes: Hono;
  setPreview(enabled: boolean): Promise<unknown>;
  /**
   * A finished turn's record (which the wake reads) is written only after
   * its confirmation window. Waits for a window to be armed, at the real
   * `FINISHED_ALERT_CONFIRM_MS`, and lets it run out.
   */
  passFinishWindow(what: string): Promise<void>;
  /** Finish windows armed and not yet run. */
  pendingFinishWindows(): number;
  dispose: () => Promise<void>;
}

const worlds: World[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

async function boot(adapters: ProviderAdapterShape[]): Promise<World> {
  const tmp = makeTempDir('coordinator-wake-');
  const previousHome = process.env.STATION_HOME;
  process.env.STATION_HOME = join(tmp, 'home');
  mkdirSync(process.env.STATION_HOME, { recursive: true });
  const previews = new FeaturePreviewRegistry(process.env.STATION_HOME, {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as never);
  const preview = previews.bind({
    id: 'fixture-coordinator-knob',
    label: 'Coordinator chat',
    description: 'test',
  });
  await previews.setEnabled('fixture-coordinator-knob', true);
  let placement: ReturnType<typeof wireCoordinatorWakes> | undefined;
  const store = new EventStore(join(tmp, 'orchestration.sqlite'));
  const bus = new EventBus();
  const service = new OrchestrationService({
    adapterRegistry: {
      register() {},
      get: (provider: string) =>
        adapters.find((adapter) => adapter.provider === provider),
      list: () => adapters,
    } as IProviderAdapterRegistry,
    eventBus: bus,
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  } as never);
  // The ports `createThreadInboxDelivery` gives production, minus the HTTP
  // continuation: `start` sends the entry as its recorded actor.
  const inbox = new ThreadInboxDelivery({
    store: store.threadInboxStore(),
    foldEvents: (threadId) =>
      store
        .listEventsByMethods(threadId, ACTIVE_TURN_FOLD_METHODS)
        .map((stored) => ({
          sequence: stored.sequence,
          event: stored.payload,
        })),
    headSequence: (threadId) => store.readSessionInventoryHighWater(threadId),
    readInputlessTurnDisposition: (threadId) =>
      store.readInputlessTurnDisposition(threadId),
    readInvocationTerminal: (threadId, invocationId, turnId) =>
      store.readInvocationTerminal(threadId, invocationId, turnId),
    coordinatorBusy: (threadId) => service.hasActiveTurn(threadId),
    hasPossibleEffect: (threadId) =>
      store.sessionTurnBoundaryAuthority().hasPossibleEffect(threadId),
    conversationOf: (threadId) =>
      store.conversationForSession(threadId)?.conversationId ?? threadId,
    currentSessionId: (conversationId) =>
      service.currentConversationSessionId(conversationId),
    mayContinue: (conversationId, userId) =>
      service.sessionRecordedOwnerId(
        service.currentConversationSessionId(conversationId),
      ) === userId,
    inspectDelivery: (conversationId, clientTurnId, inputDigest) =>
      service.inspectTurnDelivery(
        conversationId,
        clientTurnId,
        INTERNAL_SESSION_READ_SCOPE,
        inputDigest,
      ),
    // Production's start port (#4512 dispatch origin included); only the
    // foreground execution behind it is this direct dispatch.
    start: inboxPlacementStartPort({
      readProjectTaskRoomExecutionBinding: (sessionId) =>
        store.readProjectTaskRoomExecutionBinding(sessionId),
      continueAsRecordedActor: async (input, threadId) => {
        const dispatched = await service.dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: {
              threadId,
              input: input.message,
              clientTurnId: input.clientTurnId,
            },
          },
          { userId: input.userId, clientOrigin: input.clientOrigin },
          input.dispatchOrigin
            ? { dispatchOrigin: input.dispatchOrigin }
            : undefined,
        );
        const result = dispatched.result as { turnId?: string } | undefined;
        if (!result?.turnId) return { outcome: 'indeterminate' };
        return {
          outcome: 'started',
          conversationId: input.conversationId,
          sessionId: threadId,
          turnId: result.turnId,
        };
      },
    }),
    subscribe: (listener) =>
      bus.subscribe((frame) => {
        const event = (frame.data as { event?: CanonicalRuntimeEvent })?.event;
        if (frame.event === 'orchestration:event' && event)
          listener({ threadId: event.threadId, method: event.method });
      }),
    placementRefusal: (input) =>
      placement?.placementRefusal({
        conversationId: input.conversationId,
        clientTurnId: input.clientTurnId,
        userId: input.payload.actor.userId,
        queuedAt: input.queuedAt,
      }),
    logger: { warn: vi.fn() },
    retryDelaysMs: [20, 50, 100],
  });
  inbox.start();
  const notifications = new NotificationService(bus, tmp);
  const finishWindows: Array<{
    callback: () => void;
    delayMs: number;
    live: boolean;
  }> = [];
  const unwireCompletions = wireTurnCompletionNotifications(
    bus,
    service,
    notifications,
    { warn: vi.fn() },
    {
      setTimer: (callback, delayMs) => {
        const entry = { callback, delayMs, live: true };
        finishWindows.push(entry);
        return () => {
          entry.live = false;
        };
      },
    },
  );
  const liveWindows = () => finishWindows.filter((entry) => entry.live);
  store.coordinatorStore().designate({
    conversationId: COORDINATOR,
    actor: { userId: OWNER },
    replace: false,
    now: Date.now(),
  });
  const wakes = wireCoordinatorWakes({
    eventBus: bus,
    eventStore: store,
    store: store.coordinatorStore(),
    enabled: () =>
      preview.select({ enabled: () => true, disabled: () => false }),
    threadInbox: inbox,
    // The person may read a Session they own (the owner branch of the
    // production read rule).
    mayRead: (userId, sessionId) =>
      service.sessionRecordedOwnerId(sessionId) === userId,
    logger: { warn: vi.fn() },
    // Coalescing is the unit suite's; here a burst window of a few ms.
    setTimer: (callback) => {
      const timer = setTimeout(callback, 5);
      return () => clearTimeout(timer);
    },
  });
  placement = wakes;
  const routes = new Hono().route(
    '/api/orchestration',
    createCoordinatorRoutes({
      store: store.coordinatorStore(),
      setting: preview,
      person: () => ({
        userId: OWNER,
        mayRead: () => true,
        mayMutate: () => true,
      }),
      dispatchActor: () => ({ userId: OWNER }),
      wakes,
    }),
  );
  const world: World = {
    store,
    bus,
    service,
    inbox,
    notifications,
    routes,
    setPreview: (enabled) =>
      previews.setEnabled('fixture-coordinator-knob', enabled),
    passFinishWindow: async (what) => {
      const due = await waitFor(
        liveWindows,
        (windows) => windows.length > 0,
        `${what}: its finish window`,
      );
      for (const entry of due) {
        expect(entry.delayMs).toBe(FINISHED_ALERT_CONFIRM_MS);
        entry.live = false;
        entry.callback();
      }
      await notifications.drainAsyncDispatch();
    },
    pendingFinishWindows: () => liveWindows().length,
    dispose: async () => {
      wakes.unsubscribe();
      unwireCompletions();
      inbox.stop();
      await inbox.idle();
      await notifications.shutdown();
      await service.shutdown();
      store.close();
      if (previousHome === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previousHome;
    },
  };
  worlds.push(world);
  return world;
}

const methods = (world: World, threadId: string) =>
  world.store.listEvents(threadId).map((row) => row.payload.method);

/** Coordinator and worker chats on the real AcpAdapter (child faked). */
async function acpWorld() {
  const processes: FakeAcpProcess[] = [];
  const acp = new AcpAdapter({
    getConnections: async () => [
      {
        id: CONNECTION_ID,
        name: 'Scripted Fake',
        command: process.execPath,
        args: [],
        enabled: true,
      },
    ],
    logger: { debug: () => {}, warn: () => {}, error: () => {} },
    processFactory: (opts) => {
      const child = new FakeAcpProcess(opts);
      processes.push(child);
      return child as unknown as ACPProcess;
    },
  });
  const world = await boot([acp]);
  const start = async (threadId: string) => {
    await world.service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider: 'acp',
          cwd: process.env.STATION_HOME!,
          metadata: { connectionId: CONNECTION_ID, userId: OWNER },
        },
      },
      { userId: OWNER },
    );
    await waitFor(
      () => methods(world, threadId),
      (seen) => seen.includes('session.started'),
      `${threadId} session.started`,
    );
  };
  await start(COORDINATOR);
  await start(WORKER);
  const [coordinatorProcess, workerProcess] = processes;
  const prompts = (child: FakeAcpProcess | undefined) =>
    (child?.promptContents ?? []).map((blocks) =>
      blocks.map((block) => ('text' in block ? block.text : '')).join(''),
    );
  /** One worker turn, ended by its engine. */
  const finishWorkerTurn = async (input: string) => {
    const before = prompts(workerProcess).length;
    await world.service.dispatchWithReceipt(
      { type: 'sendTurn', input: { threadId: WORKER, input } },
      { userId: OWNER },
    );
    await waitFor(
      () => prompts(workerProcess),
      (p) => p.length === before + 1,
      'worker prompt',
    );
    workerProcess!.resolvePrompt('end_turn');
  };
  return {
    world,
    coordinatorProcess,
    workerProcess,
    prompts,
    finishWorkerTurn,
  };
}

describe('a worker finishing wakes the coordinator once', () => {
  test('ACP: the coordinator engine is prompted with one framed Station turn', async () => {
    const { world, coordinatorProcess, workerProcess, prompts } =
      await acpWorld();
    // #4512: even a coordinator Session bound to a Task is a person's
    // coordinator; its wake is not unattended Task work.
    expect(
      await world.store.bindProjectTaskRoomExecution({
        projectId: 'project-1',
        taskId: 'task-1',
        sessionId: COORDINATOR,
      }),
    ).toEqual({ kind: 'bound' });

    await world.service.dispatchWithReceipt(
      { type: 'sendTurn', input: { threadId: WORKER, input: 'build it' } },
      { userId: OWNER },
    );
    await waitFor(
      () => prompts(workerProcess),
      (p) => p.length === 1,
      'worker prompt',
    );
    workerProcess!.resolvePrompt('end_turn');
    // Until the finish is confirmed there is no record, so no wake.
    await waitFor(
      () => world.pendingFinishWindows(),
      (count) => count > 0,
      'the worker finish window',
    );
    await quiet();
    expect(prompts(coordinatorProcess)).toEqual([]);
    await world.passFinishWindow('the worker finish');

    const [wake] = await waitFor(
      () => prompts(coordinatorProcess),
      (p) => p.length === 1,
      'the coordinator wake',
    );
    expect(wake).toContain(FRAME);
    expect(wake).toContain(`Finished: Session ${WORKER}`);
    const started = world.store
      .listEvents(COORDINATOR)
      .map((row) => row.payload)
      .filter((event) => event.method === 'turn.started');
    expect(started[0]).toMatchObject({
      clientOrigin: {
        actor: { kind: 'internal' },
        sender: { kind: 'coordinator', sessionId: COORDINATOR },
      },
      dispatchOrigin: 'unknown',
    });

    // The wake turn ends: its own "finished", once confirmed, does not wake
    // it again.
    coordinatorProcess!.resolvePrompt('end_turn');
    await waitFor(
      () => methods(world, COORDINATOR),
      (seen) => seen.includes('turn.completed'),
      'the wake turn to end',
    );
    await world.passFinishWindow('the wake turn');
    await quiet();
    await world.inbox.idle();
    expect(prompts(coordinatorProcess)).toHaveLength(1);
  });

  test('ACP: undesignating withdraws a wake still queued for the old coordinator', async () => {
    const { world, coordinatorProcess, prompts, finishWorkerTurn } =
      await acpWorld();
    await finishWorkerTurn('build it');
    await world.passFinishWindow('the first worker finish');
    await waitFor(
      () => prompts(coordinatorProcess),
      (p) => p.length === 1,
      'the first wake',
    );
    // A second worker finishes while the first wake's turn still runs: its
    // wake waits in the coordinator's inbox.
    await finishWorkerTurn('build another');
    await world.passFinishWindow('the second worker finish');
    await waitFor(
      () => world.inbox.list(COORDINATOR),
      (rows) => rows.some((row) => row.state === 'queued'),
      'the second wake queued',
    );
    const removed = await world.routes.request(
      '/api/orchestration/coordinator',
      {
        method: 'DELETE',
      },
    );
    expect(await removed.json()).toEqual({
      success: true,
      data: { undesignated: true },
    });
    expect(
      world.inbox.list(COORDINATOR).filter((row) => row.state === 'queued'),
    ).toEqual([]);
    // The running turn ends: nothing more reaches the old coordinator.
    coordinatorProcess!.resolvePrompt('end_turn');
    await waitFor(
      () => methods(world, COORDINATOR),
      (seen) => seen.includes('turn.completed'),
      'the first wake turn to end',
    );
    await world.passFinishWindow('the wake turn');
    await quiet();
    await world.inbox.idle();
    expect(prompts(coordinatorProcess)).toHaveLength(1);
  });

  test('ACP: with the preview off nothing is recorded or delivered; turned on, the next finish wakes it', async () => {
    const { world, coordinatorProcess, prompts, finishWorkerTurn } =
      await acpWorld();
    await world.setPreview(false);
    await finishWorkerTurn('build it');
    await world.passFinishWindow('the worker finish');
    await quiet();
    await world.inbox.idle();
    expect(prompts(coordinatorProcess)).toEqual([]);
    expect(world.inbox.list(COORDINATOR)).toEqual([]);
    expect(world.store.coordinatorStore().waitingItems(OWNER)).toEqual([]);

    // The choice is read when the next notification arrives, not at boot.
    await world.setPreview(true);
    await finishWorkerTurn('build another');
    await world.passFinishWindow('the second worker finish');
    const [wake] = await waitFor(
      () => prompts(coordinatorProcess),
      (p) => p.length === 1,
      'the wake after turning the preview on',
    );
    expect(wake).toContain(FRAME);
  });

  test('ACP: a wake queued while on is refused after the preview is turned off, and is not re-sent when it is turned on', async () => {
    const { world, coordinatorProcess, prompts, finishWorkerTurn } =
      await acpWorld();
    await finishWorkerTurn('build it');
    await world.passFinishWindow('the first worker finish');
    await waitFor(
      () => prompts(coordinatorProcess),
      (p) => p.length === 1,
      'the first wake',
    );
    await finishWorkerTurn('build another');
    await world.passFinishWindow('the second worker finish');
    const queued = await waitFor(
      () => world.inbox.list(COORDINATOR).find((row) => row.state === 'queued'),
      (row) => row !== undefined,
      'the second wake queued',
    );
    await world.setPreview(false);
    coordinatorProcess!.resolvePrompt('end_turn');
    await waitFor(
      () => world.inbox.entry(COORDINATOR, queued!.clientTurnId!),
      (entry) => entry?.state === 'refused',
      'the queued wake refused at placement',
    );
    expect(world.inbox.entry(COORDINATOR, queued!.clientTurnId!)).toMatchObject(
      { reasonCode: 'coordinator_preview_disabled' },
    );
    await world.setPreview(true);
    await world.passFinishWindow('the wake turn');
    await quiet();
    await world.inbox.idle();
    expect(prompts(coordinatorProcess)).toHaveLength(1);
    expect(world.store.coordinatorStore().waitingItems(OWNER)).toEqual([]);
  });

  test('Claude provider: the coordinator engine receives one framed Station turn', async () => {
    const sends = new Map<string, string[]>();
    const invocations = new Map<string, (string | undefined)[]>();
    class CountingAdapter extends GateTestAdapter {
      override async sendTurn(
        input: ProviderSendTurnInput,
      ): Promise<ProviderTurnStartResult> {
        const list = sends.get(input.threadId) ?? [];
        list.push(input.input);
        sends.set(input.threadId, list);
        invocations.set(input.threadId, [
          ...(invocations.get(input.threadId) ?? []),
          input.invocationId,
        ]);
        return { threadId: input.threadId, turnId: `turn-${list.length}` };
      }
    }
    const adapter = new CountingAdapter();
    const world = await boot([adapter]);
    let sequence = 0;
    const emit = async (
      threadId: string,
      method: string,
      fields: Record<string, unknown>,
      invocationId?: string,
    ) => {
      sequence += 1;
      adapter.events.push({
        eventId: `coordinator-wake-${sequence}`,
        provider: 'claude',
        threadId,
        createdAt: new Date().toISOString(),
        method,
        ...fields,
        ...(invocationId === undefined ? {} : { invocationId }),
      } as unknown as CanonicalRuntimeEvent);
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    for (const threadId of [COORDINATOR, WORKER]) {
      await world.service.dispatch(
        {
          type: 'startSession',
          input: { threadId, provider: 'claude', metadata: { userId: OWNER } },
        },
        { userId: OWNER },
      );
      await emit(threadId, 'session.started', {
        sessionId: threadId,
        metadata: { userId: OWNER },
      });
    }

    await world.service.dispatchWithReceipt(
      { type: 'sendTurn', input: { threadId: WORKER, input: 'build it' } },
      { userId: OWNER },
    );
    const workerInvocation = invocations.get(WORKER)?.[0];
    await emit(WORKER, 'turn.started', { turnId: 'turn-1' }, workerInvocation);
    await emit(
      WORKER,
      'turn.completed',
      { turnId: 'turn-1' },
      workerInvocation,
    );
    await world.passFinishWindow('the worker finish');

    const [wake] = await waitFor(
      () => sends.get(COORDINATOR) ?? [],
      (seen) => seen.length === 1,
      'the coordinator wake',
    );
    expect(wake).toContain(FRAME);
    expect(wake).toContain(`Finished: Session ${WORKER}`);

    const wakeInvocation = invocations.get(COORDINATOR)?.[0];
    await emit(
      COORDINATOR,
      'turn.started',
      { turnId: 'turn-1' },
      wakeInvocation,
    );
    await emit(
      COORDINATOR,
      'turn.completed',
      { turnId: 'turn-1' },
      wakeInvocation,
    );
    await world.passFinishWindow('the wake turn');
    await quiet();
    await world.inbox.idle();
    expect(sends.get(COORDINATOR)).toHaveLength(1);
    // The worker's terminal was turned into exactly one waiting-then-sent item.
    expect(world.store.coordinatorStore().waitingItems(OWNER)).toEqual([]);
  });
});

describe('Muse inbox delivery after a completed turn', () => {
  test('a queued follow-up reaches the engine after the first boundary retires', async () => {
    const processes: FakeMuseProcess[] = [];
    const adapter = new MuseAdapter({
      newSessionId: () => 'muse-session-fixed',
      processFactory: () => {
        const process = new FakeMuseProcess();
        processes.push(process);
        return { process };
      },
      terminateProcess: async (process) => {
        process.kill('SIGTERM');
      },
      logger: { warn: vi.fn(), info: vi.fn() },
    });
    vi.spyOn(adapter, 'getPrerequisites').mockResolvedValue([]);
    const world = await boot([adapter]);
    await world.service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId: COORDINATOR,
          provider: 'muse',
          metadata: { userId: OWNER },
        },
      },
      { userId: OWNER },
    );
    await world.service.dispatchWithReceipt(
      { type: 'sendTurn', input: { threadId: COORDINATOR, input: 'first' } },
      { userId: OWNER },
    );
    expect(
      world.inbox.submit({
        conversationId: COORDINATOR,
        clientTurnId: 'muse-follow-up',
        payload: { message: 'follow-up', actor: { userId: OWNER } },
      }),
    ).toMatchObject({ outcome: 'queued' });
    processes[0]!.stdout.write(MUSE_META_RUN_TERMINAL + '\n');
    processes[0]!.exit(0);
    await waitFor(
      () => world.inbox.entry(COORDINATOR, 'muse-follow-up')?.state,
      (state) => state === 'sent',
      'Muse follow-up placement',
    );
    expect(processes).toHaveLength(2);
    const events = world.store
      .listEvents(COORDINATOR)
      .map((row) => row.payload);
    const start = events.find((event) => event.method === 'turn.started');
    const terminal = events.find((event) => event.method === 'turn.completed');
    expect(start?.invocationId).toBeTruthy();
    expect(terminal?.invocationId).toBe(start?.invocationId);
    processes[1]!.exit(0);
  });
});

describe('delivery state through the production ports', () => {
  class RecordingAdapter extends GateTestAdapter {
    readonly invocations: (string | undefined)[] = [];
    override async sendTurn(
      input: ProviderSendTurnInput,
    ): Promise<ProviderTurnStartResult> {
      this.invocations.push(input.invocationId);
      return { threadId: input.threadId, turnId: 'turn-1' };
    }
  }

  /**
   * The coordinator chat on a Claude-provider adapter, one turn sent through
   * the real service (which records its durable boundary), and the engine's
   * events as given. `stamp` decides whether they name the send's invocation.
   */
  async function coordinatorAfter(
    methods: readonly (string | Record<string, unknown>)[],
    stamp: boolean,
  ) {
    const adapter = new RecordingAdapter();
    const world = await boot([adapter]);
    let sequence = 0;
    const emit = async (method: string, fields: Record<string, unknown>) => {
      sequence += 1;
      adapter.events.push({
        eventId: `delivery-${sequence}`,
        provider: 'claude',
        threadId: COORDINATOR,
        createdAt: new Date().toISOString(),
        method,
        ...fields,
      } as unknown as CanonicalRuntimeEvent);
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    await world.service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId: COORDINATOR,
          provider: 'claude',
          metadata: { userId: OWNER },
        },
      },
      { userId: OWNER },
    );
    await emit('session.started', {
      sessionId: COORDINATOR,
      metadata: { userId: OWNER },
    });
    await world.service.dispatchWithReceipt(
      { type: 'sendTurn', input: { threadId: COORDINATOR, input: 'go' } },
      { userId: OWNER },
    );
    const invocationId = adapter.invocations[0];
    if (!invocationId) throw new Error('send invocation prerequisite');
    for (const step of methods) {
      const fields = typeof step === 'string' ? { method: step } : step;
      const { method, ...extra } = fields;
      await emit(String(method), {
        turnId: 'turn-1',
        ...extra,
        ...(stamp ? { invocationId } : {}),
      });
    }
    return {
      world,
      delivery: () =>
        readCoordinatorDelivery(
          COORDINATOR,
          coordinatorDeliveryPorts({
            eventStore: world.store,
            service: world.service,
          }),
        ),
    };
  }

  test('a turn that ended without naming its invocation (#4051) reads blocked', async () => {
    const { world, delivery } = await coordinatorAfter(
      ['turn.started', 'turn.completed'],
      false,
    );
    // Why `hasActiveTurn` could not tell: it reads the held boundary too.
    expect(world.service.hasActiveTurn(COORDINATOR)).toBe(true);
    expect(delivery().wakes).toBe('blocked');
  });

  test('a Codex retry-in-progress error is not a completed turn', async () => {
    const { world, delivery } = await coordinatorAfter(
      [
        'turn.started',
        {
          method: 'runtime.error',
          provider: 'codex',
          retriable: true,
          severity: 'error',
          message: 'Retrying transient error',
        },
      ],
      true,
    );
    expect(
      world.store.sessionTurnBoundaryAuthority().hasPossibleEffect(COORDINATOR),
    ).toEqual({ kind: 'available', active: true });
    const errors = world.store.listEventsByMethods(COORDINATOR, [
      'runtime.error',
    ]);
    expect(errors.at(-1)?.payload).toMatchObject({
      provider: 'codex',
      retriable: true,
    });
    expect(delivery().wakes).toBe('ready');
  });

  test('a turn that ended normally reads ready', async () => {
    const { delivery } = await coordinatorAfter(
      ['turn.started', 'turn.completed'],
      true,
    );
    expect(delivery().wakes).toBe('ready');
  });

  test('a long turn still running reads ready', async () => {
    const { world, delivery } = await coordinatorAfter(['turn.started'], true);
    expect(world.service.hasActiveTurn(COORDINATOR)).toBe(true);
    expect(delivery().wakes).toBe('ready');
  });
});
