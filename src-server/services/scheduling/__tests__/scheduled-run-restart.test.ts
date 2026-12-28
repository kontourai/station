import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { AUTOMATION_RUN_POLICY } from '@kontourai/station-contracts/scheduler';
import { RESTART_INTERRUPTION_SENTENCES } from '@kontourai/station-contracts/session-attention';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { turnInterruptedContinueClientTurnId } from '@kontourai/station-shared/conversation-message';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type {
  ProviderSendTurnInput,
  ProviderSessionStartInput,
  ProviderTurnStartResult,
} from '../../../providers/adapter-shape.js';
import { inboxPlacementStartPort } from '../../../runtime/routes/conversation-start-ports.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { OrchestrationService } from '../../orchestration/orchestration-service.js';
import { projectSchedulerLogToRun } from '../../orchestration/run-projection.js';
import { ACTIVE_TURN_FOLD_METHODS } from '../../orchestration/session-lifecycle-service.js';
import { ThreadInboxDelivery } from '../../orchestration/thread-inbox.js';
import { BuiltinScheduler } from '../builtin-scheduler.js';
import { readInterruptedScheduledRun } from '../interrupted-scheduled-runs.js';
import { readableRunOutcomes } from '../readable-run-outcomes.js';
import {
  readStoredPersonWait,
  readStoredScheduledTurnTerminal,
  SCHEDULED_TURN_TERMINAL_METHODS,
  ScheduledConversationRuns,
} from '../scheduled-conversation-runs.js';
import type { SchedulerLedger } from '../scheduler-ledger.js';

/**
 * An automation's run across real Station restarts: the scheduler, the chat's
 * queue, the orchestration service and both SQLite files are closed and opened
 * again as Station does it. Only the engine is scripted: it starts each turn
 * and leaves it running until the test ends it.
 */
const makeTempDir = trackTempDirs();
const OWNER = LOCAL_OPERATOR_PRINCIPAL_ID;
const CHAT = 'digest-chat';
const JOB = 'digest';

/** A resumable engine keeps its Sessions across a restart. */
const engineSessions = new Set<string>();

class LeavesTurnsRunning extends GateTestAdapter {
  readonly sends: ProviderSendTurnInput[] = [];
  override async hasSession(threadId?: string): Promise<boolean> {
    return threadId !== undefined && engineSessions.has(threadId);
  }
  override async startSession(input: ProviderSessionStartInput) {
    const session = await super.startSession(input);
    engineSessions.add(input.threadId);
    this.publish(input.threadId, {
      method: 'session.started',
      sessionId: input.threadId,
      initialState: 'created',
      metadata: { ...input.metadata },
    });
    return session;
  }
  override async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    this.sends.push(input);
    const turnId = `turn-${randomUUID()}`;
    this.publish(input.threadId, {
      method: 'turn.started',
      turnId,
      ...(input.invocationId ? { invocationId: input.invocationId } : {}),
    });
    return { threadId: input.threadId, turnId };
  }
  publish(threadId: string, event: Record<string, unknown>): void {
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId,
      createdAt: new Date().toISOString(),
      ...event,
    } as CanonicalRuntimeEvent);
  }
}

const person: ClientOrigin = {
  version: 1,
  actor: { kind: 'operator' },
  reported: { version: 1, surface: 'web', build: 'test' },
};

type Station = Awaited<ReturnType<typeof startStation>>;
const running: Array<{ stop(): Promise<void> }> = [];
afterEach(async () => {
  for (const station of [...running]) await station.stop();
  engineSessions.clear();
  vi.unstubAllEnvs();
});

async function startStation(home: string) {
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  const bus = new EventBus();
  const engine = new LeavesTurnsRunning();
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(engine),
    eventBus: bus,
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  const eventsOf = (
    listener: (event: { threadId: string; method: string }) => void,
  ) =>
    bus.subscribe((frame) => {
      const event = (frame.data as { event?: CanonicalRuntimeEvent })?.event;
      if (frame.event === SERVER_EVENTS.ORCHESTRATION_EVENT && event)
        listener({ threadId: event.threadId, method: event.method });
    });
  const inbox = new ThreadInboxDelivery({
    store: store.threadInboxStore(),
    foldEvents: (threadId) =>
      store
        .listEventsByMethods(threadId, ACTIVE_TURN_FOLD_METHODS)
        .map((row) => ({ sequence: row.sequence, event: row.payload })),
    headSequence: (threadId) => store.readSessionInventoryHighWater(threadId),
    coordinatorBusy: (threadId) => service.hasActiveTurn(threadId),
    hasPossibleEffect: (threadId) =>
      store.sessionTurnBoundaryAuthority().hasPossibleEffect(threadId),
    readInputlessTurnDisposition: (threadId) =>
      store.readInputlessTurnDisposition(threadId),
    readInvocationTerminal: (threadId, invocationId, turnId) =>
      store.readInvocationTerminal(threadId, invocationId, turnId),
    conversationOf: (threadId) =>
      store.conversationForSession(threadId)?.conversationId ?? threadId,
    currentSessionId: (conversationId) =>
      service.currentConversationSessionId(conversationId),
    mayContinue: (_conversationId, userId) => userId === OWNER,
    inspectDelivery: (conversationId, clientTurnId) =>
      service.inspectTurnDelivery(
        conversationId,
        clientTurnId,
        INTERNAL_SESSION_READ_SCOPE,
      ),
    start: inboxPlacementStartPort({
      readProjectTaskRoomExecutionBinding: (sessionId) =>
        store.readProjectTaskRoomExecutionBinding(sessionId),
      continueAsRecordedActor: async (input, threadId) => {
        const { result } = await service.dispatchWithReceipt(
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
        const turnId = (result as { turnId?: string } | undefined)?.turnId;
        return turnId
          ? {
              outcome: 'started',
              conversationId: input.conversationId,
              sessionId: threadId,
              turnId,
            }
          : { outcome: 'indeterminate' };
      },
    }),
    subscribe: eventsOf,
    logger: { warn: vi.fn() },
    retryDelaysMs: [5, 10, 20],
  });
  inbox.start();

  const notices = vi.fn(async (..._args: unknown[]) => ({}));
  // Its ledger is its own, as in Station: only then it hears of dead owners.
  vi.stubEnv('STATION_HOME', home);
  const scheduler = new BuiltinScheduler({
    turnAdapter: { invoke: () => new Promise(() => undefined) },
    notificationService: {
      dispatch: (_name: string, task: () => Promise<unknown>) => {
        void task();
        return true;
      },
      schedule: notices,
    } as never,
    conversationRuns: new ScheduledConversationRuns({
      submit: (input) => inbox.submit(input),
      entry: (conversationId, key) => inbox.entry(conversationId, key),
      withdraw: (conversationId, key, userId) =>
        inbox.cancelQueued(conversationId, [key], userId).length > 0,
      personWait: (sessionId) => readStoredPersonWait(store, sessionId),
      waitsForPerson: (conversationId) =>
        readStoredPersonWait(store, conversationId).waitingSince !== undefined,
      turnTerminal: (sessionId, turnId) =>
        readStoredScheduledTurnTerminal(store, sessionId, turnId),
      startDedicated: async () => {
        throw new Error('not a dedicated target');
      },
      isIndeterminateStart: () => false,
      pollMs: 5,
    }),
    interruptedRuns: {
      recovered: service.whenInterruptedTurnsRecovered(),
      read: (run) =>
        readInterruptedScheduledRun(
          { store, entry: (id, key) => inbox.entry(id, key) },
          run,
        ),
      onTurnChanged: (listener) =>
        eventsOf(({ method }) => {
          if (
            method === 'turn.started' ||
            SCHEDULED_TURN_TERMINAL_METHODS.includes(method)
          )
            listener();
        }),
    },
  });
  const { ledger } = scheduler as unknown as { ledger: SchedulerLedger };
  const told: Array<Record<string, unknown>> = [];
  scheduler.subscribe((data) => told.push(JSON.parse(data)));
  service.initialize();
  scheduler.start();
  await service.whenInterruptedTurnsRecovered();

  const turns = (threadId = CHAT) =>
    store
      .listEventsByMethods(threadId, ['turn.started'])
      .map((row) => row.payload as { turnId: string; invocationId?: string });
  const station = {
    store,
    service,
    engine,
    inbox,
    scheduler,
    notices,
    told,
    turns,
    newestRun: async () => (await scheduler.getJobLogs(JOB)).at(-1),
    job: async () => (await scheduler.listJobs()).find((j) => j.name === JOB)!,
    asks: async (requestId: string, blocking?: boolean) => {
      engine.publish(CHAT, {
        method: 'request.opened',
        turnId: turns().at(-1)!.turnId,
        requestId,
        requestType: 'input',
        title: 'Which folders may go?',
        ...(blocking === undefined ? {} : { blocking }),
      });
      await vi.waitFor(() =>
        expect(store.listUnresolvedRequestEvents(CHAT)).toHaveLength(1),
      );
    },
    ends: async (event: Record<string, unknown> = {}) => {
      const turn = turns().at(-1)!;
      engine.publish(CHAT, {
        method: 'turn.completed',
        turnId: turn.turnId,
        ...(turn.invocationId ? { invocationId: turn.invocationId } : {}),
        ...event,
      });
      await vi.waitFor(() => expect(service.hasActiveTurn(CHAT)).toBe(false));
    },
    /** The person's Continue: the key the page derives from the interruption. */
    continues: async () => {
      const cut = store
        .listEventsByMethods(CHAT, ['session.state-changed'])
        .flatMap(({ payload }) =>
          payload.method === 'session.state-changed' &&
          payload.interruptedTurnBoundary
            ? [payload.interruptedTurnBoundary.boundaryId]
            : [],
        )
        .at(-1)!;
      const before = turns().length;
      await service.dispatchWithReceipt(
        {
          type: 'sendTurn',
          input: {
            threadId: CHAT,
            input: 'Continue',
            clientTurnId: turnInterruptedContinueClientTurnId(cut),
          },
        },
        { userId: OWNER, clientOrigin: person },
      );
      await vi.waitFor(() => expect(turns()).toHaveLength(before + 1));
    },
    /** Orderly, as a Station update stops; `crash` writes nothing of runs. */
    stop: async (how: 'orderly' | 'crash' = 'orderly'): Promise<void> => {
      running.splice(running.indexOf(station), 1);
      if (how === 'crash') {
        ledger.close();
        ledger.close = () => undefined;
      }
      await scheduler.stop();
      inbox.stop();
      await inbox.idle();
      await service.shutdown();
      engine.events.close();
      store.close();
    },
  };
  running.push(station);
  return station;
}

/** A Station with an automation whose run is in its chat's turn now. */
async function withRunUnderWay(home: string, schedule?: 'once') {
  const station = await startStation(home);
  await station.service.dispatch(
    {
      type: 'startSession',
      input: {
        threadId: CHAT,
        provider: 'claude',
        metadata: { userId: OWNER },
      },
    },
    { userId: OWNER },
  );
  await station.scheduler.addJob({
    name: JOB,
    displayName: 'Evening clean-up',
    schedule: schedule
      ? { kind: 'at', timeMs: Date.now() + 86_400_000 }
      : { kind: 'every', everyMs: 60 * 60_000 },
    prompt: 'Clean up.',
    target: { kind: 'conversation', conversationId: CHAT },
    createdBy: { userId: OWNER },
  });
  void station.scheduler.runJob(JOB).catch(() => undefined);
  await vi.waitFor(() => expect(station.turns()).toHaveLength(1));
  return station;
}

const newHome = () => makeTempDir('scheduled-run-restart-');
const outcomes = async (station: Station) =>
  (await station.job()).recentOutcomes?.outcomes;

describe('an automation run that a Station restart cut off', () => {
  test.each([
    ['orderly', 'waiting'],
    ['orderly', 'working'],
    ['crash', 'waiting'],
    ['crash', 'working'],
  ] as const)(
    'after a stop (%s) while it was %s it says so, and nothing calls it failed',
    async (how, by) => {
      const home = newHome();
      const first = await withRunUnderWay(home);
      if (by === 'waiting') await first.asks('question-1');
      await first.stop(how);

      const second = await startStation(home);
      await vi.waitFor(async () =>
        expect(await second.newestRun()).toMatchObject({
          state: 'indeterminate',
          interrupted: by,
          success: false,
          error: RESTART_INTERRUPTION_SENTENCES[by],
        }),
      );
      expect(await outcomes(second)).toEqual(['interrupted']);
      const run = projectSchedulerLogToRun(
        'built-in',
        (await second.newestRun())!,
      );
      expect(run.failureMessage).toBe(RESTART_INTERRUPTION_SENTENCES[by]);
      expect(readableRunOutcomes([run], () => true)?.outcomes).toEqual([
        'interrupted',
      ]);
      expect(JSON.stringify(run)).not.toMatch(
        /invocation|provider inv|claimed/,
      );
      // Its chat is where it needs the person, so no second message says it.
      for (const station of [first, second]) {
        expect(station.notices).not.toHaveBeenCalled();
        expect(station.told.map(({ event }) => event)).not.toContain(
          'job.failed',
        );
      }
    },
  );

  test('a question that never stopped the work is not what it waited for', async () => {
    const home = newHome();
    const first = await withRunUnderWay(home);
    await first.asks('by-the-way', false);
    await first.stop();
    const second = await startStation(home);
    await vi.waitFor(async () =>
      expect(await second.newestRun()).toMatchObject({
        interrupted: 'working',
        output: expect.any(String),
      }),
    );
  });

  test('Station never starts it again by itself', async () => {
    const home = newHome();
    await (await withRunUnderWay(home)).stop();
    for (let restart = 0; restart < 2; restart += 1) {
      const next = await startStation(home);
      await vi.waitFor(async () =>
        expect(await next.newestRun()).toMatchObject({
          interrupted: 'working',
        }),
      );
      await next.inbox.idle();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(next.engine.sends).toEqual([]);
      expect(next.turns()).toHaveLength(1);
      expect(await next.scheduler.getJobLogs(JOB)).toHaveLength(1);
      await next.stop();
    }
  });

  test.each([
    ['worked', {}, { success: true, state: 'completed' }],
    [
      'failed',
      { method: 'turn.aborted', reason: 'the folder is gone' },
      { success: false, state: 'failed' },
    ],
  ] as const)(
    'once continued in its chat, the run has the result of that: %s',
    async (outcome, ending, recorded) => {
      const home = newHome();
      const first = await withRunUnderWay(home);
      await first.asks('question-1');
      await first.stop();
      const second = await startStation(home);
      await vi.waitFor(async () =>
        expect((await second.newestRun())?.interrupted).toBe('waiting'),
      );
      await second.continues();
      // While that goes on the run is under way again, as its chat is.
      await vi.waitFor(async () => {
        const run = (await second.newestRun())!;
        expect(run.state).toBe('running');
        const shown = projectSchedulerLogToRun('built-in', run);
        expect(shown.status).toBe('running');
        expect(shown.failureMessage).toBeUndefined();
        expect(shown.metadata).not.toHaveProperty('interrupted');
        expect(await outcomes(second)).toEqual([]);
      });
      await second.ends(ending);
      await vi.waitFor(async () =>
        expect(await outcomes(second)).toEqual([outcome]),
      );
      const run = (await second.newestRun())!;
      expect(run).toMatchObject(recorded);
      expect(run).not.toHaveProperty('interrupted');
      if (outcome === 'worked') expect(run).not.toHaveProperty('error');
      expect(Date.parse(run.completedAt!)).toBeGreaterThan(
        Date.parse(run.startedAt),
      );
      expect(await second.scheduler.getJobLogs(JOB)).toHaveLength(1);
      // The chat shows how it ended; the bell says nothing more about it.
      expect(second.notices).not.toHaveBeenCalled();

      // A later start reads the same result, and looks no further.
      await second.stop();
      const third = await startStation(home);
      expect(await outcomes(third)).toEqual([outcome]);
    },
  );

  test('a Continue cut off by another restart stays one run, with the newest interruption', async () => {
    const home = newHome();
    const first = await withRunUnderWay(home);
    await first.asks('question-1');
    await first.stop();

    const second = await startStation(home);
    await vi.waitFor(async () =>
      expect(await second.newestRun()).toMatchObject({
        interrupted: 'waiting',
      }),
    );
    await second.continues();
    await vi.waitFor(async () =>
      expect((await second.newestRun())?.state).toBe('running'),
    );
    await second.stop();

    const third = await startStation(home);
    await vi.waitFor(async () =>
      expect(await third.newestRun()).toMatchObject({
        interrupted: 'working',
        error: RESTART_INTERRUPTION_SENTENCES.working,
      }),
    );
    expect(await outcomes(third)).toEqual(['interrupted']);
    expect(third.engine.sends).toEqual([]);
    await third.continues();
    await third.ends();
    await vi.waitFor(async () =>
      expect(await outcomes(third)).toEqual(['worked']),
    );
    expect(await third.scheduler.getJobLogs(JOB)).toHaveLength(1);
  });

  test('a run still in the chat’s queue is sent from there, and has its result', async () => {
    const home = newHome();
    const first = await withRunUnderWay(home);
    await first.scheduler.addJob({
      name: 'second',
      schedule: { kind: 'every', everyMs: 60 * 60_000 },
      prompt: 'And this.',
      target: { kind: 'conversation', conversationId: CHAT },
      createdBy: { userId: OWNER },
    });
    void first.scheduler.runJob('second').catch(() => undefined);
    await vi.waitFor(() => expect(first.inbox.list(CHAT)).toHaveLength(2));
    await first.stop();

    const second = await startStation(home);
    await vi.waitFor(() => expect(second.engine.sends).toHaveLength(1));
    await vi.waitFor(() => expect(second.turns()).toHaveLength(2));
    await vi.waitFor(async () =>
      expect(await second.scheduler.getJobLogs('second')).toMatchObject([
        { state: 'running' },
      ]),
    );
    await second.ends();
    await vi.waitFor(async () =>
      expect(await second.scheduler.getJobLogs('second')).toMatchObject([
        { state: 'completed', success: true },
      ]),
    );
    // The one that was cut off is not touched by the other's result.
    expect(await outcomes(second)).toEqual(['interrupted']);
  });

  test('a chat stands cut off by the automation only until something newer happens there', async () => {
    const home = newHome();
    const first = await withRunUnderWay(home);
    const jobId = (await first.job()).unattendedPrincipal!.jobId;
    expect(first.scheduler.chatsCutOffBy(jobId)).toEqual([]);
    await first.stop();

    const second = await startStation(home);
    await vi.waitFor(() =>
      expect(second.scheduler.chatsCutOffBy(jobId)).toEqual([CHAT]),
    );
    expect(second.scheduler.chatsCutOffBy('another-job')).toEqual([]);
    // Cut off again while Continue works, it is still the automation's.
    await second.continues();
    expect(second.scheduler.chatsCutOffBy(jobId)).toEqual([]);
    await second.stop();
    const third = await startStation(home);
    await vi.waitFor(() =>
      expect(third.scheduler.chatsCutOffBy(jobId)).toEqual([CHAT]),
    );

    // The person's own message there, cut off by the next restart, is theirs.
    await third.service.dispatchWithReceipt(
      {
        type: 'sendTurn',
        input: {
          threadId: CHAT,
          input: 'Something of my own',
          clientTurnId: 'my-own-message',
        },
      },
      { userId: OWNER, clientOrigin: person },
    );
    await vi.waitFor(() => expect(third.turns()).toHaveLength(3));
    expect(third.scheduler.chatsCutOffBy(jobId)).toEqual([]);
    await third.stop();
    const fourth = await startStation(home);
    await vi.waitFor(async () =>
      expect((await fourth.newestRun())?.interrupted).toBe('working'),
    );
    expect(fourth.scheduler.chatsCutOffBy(jobId)).toEqual([]);
  });

  test('interruptions never pause the automation; failed Continues do', async () => {
    const limit = AUTOMATION_RUN_POLICY.fatigueFailureThreshold;
    const home = newHome();
    let station = await withRunUnderWay(home);
    for (let run = 1; ; run += 1) {
      await station.stop();
      station = await startStation(home);
      await vi.waitFor(async () =>
        expect((await station.newestRun())?.interrupted).toBe('working'),
      );
      expect(await station.job()).toMatchObject({
        enabled: true,
        consecutiveFailures: 0,
      });
      if (run === limit + 1) break;
      void station.scheduler.runJob(JOB).catch(() => undefined);
      await vi.waitFor(() => expect(station.turns()).toHaveLength(run + 1));
    }
    await station.continues();
    await station.ends({ method: 'turn.aborted', reason: 'no' });
    await vi.waitFor(async () =>
      expect(await station.job()).toMatchObject({
        enabled: true,
        consecutiveFailures: 1,
      }),
    );
  });

  test('a run without a chat is told once, as interrupted and not as failed', async () => {
    const home = newHome();
    const first = await startStation(home);
    await first.scheduler.addJob({
      name: JOB,
      displayName: 'Evening clean-up',
      prompt: 'Clean up.',
    });
    void first.scheduler.runJob(JOB).catch(() => undefined);
    await vi.waitFor(async () =>
      expect((await first.newestRun())?.state).toBe('running'),
    );
    await first.stop('crash');

    const second = await startStation(home);
    await vi.waitFor(() => expect(second.notices).toHaveBeenCalledOnce());
    expect(second.notices).toHaveBeenCalledWith(
      'scheduler',
      expect.objectContaining({
        category: 'job-interrupted',
        title: 'Evening clean-up',
        body: RESTART_INTERRUPTION_SENTENCES.working,
      }),
      { endsEarlierWithSame: 'jobName' },
    );
    await second.stop();
    const third = await startStation(home);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(third.notices).not.toHaveBeenCalled();
    expect(await third.newestRun()).toMatchObject({ interrupted: 'working' });
  });
});
