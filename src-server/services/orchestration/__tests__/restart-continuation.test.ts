import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import type {
  CanonicalRuntimeEvent,
  TurnDispatchOrigin,
} from '@kontourai/station-contracts/runtime-events';
import {
  orchestrationLifecycleLabel,
  sessionAttentionKind,
} from '@kontourai/station-contracts/session-attention';
import type { TaskStatus } from '@kontourai/station-contracts/task-graph';
import {
  INTERNAL_SESSION_READ_SCOPE,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { turnInterruptedContinueClientTurnId } from '@kontourai/station-shared/conversation-message';
import { TURN_INTERRUPTED_CONTINUE_PROMPT } from '@kontourai/station-shared/runtime-event-projection';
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
import {
  delegationResultStartPort,
  inboxPlacementStartPort,
  readSessionDispatchFacts,
} from '../../../runtime/routes/conversation-start-ports.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { memoryContinuationForInbox } from '../memory-exhaustion-continuation.js';
import { OrchestrationService } from '../orchestration-service.js';
import {
  RestartContinuation,
  type RestartContinuationOutcome,
} from '../restart-continuation.js';
import { ACTIVE_TURN_FOLD_METHODS } from '../session-lifecycle-service.js';
import { ThreadInboxDelivery } from '../thread-inbox.js';

/**
 * #4512 step 2, across real restarts: a real OrchestrationService over one
 * SQLite file is shut down (Station's own restart, which keeps an in-flight
 * turn's boundary for the next boot) and booted again. The next boot's
 * interrupted-turn recovery reports the turns it settled, and the
 * continuation hands them to a real conversation inbox whose start port is
 * production's. Each turn was dispatched with the origin its real caller
 * passes; the engine reports its start from inside `sendTurn` and never
 * finishes, so every turn is in flight at the restart.
 */
const makeTempDir = trackTempDirs();
const OWNER = 'owner-1';

/**
 * Sessions the engine keeps across Station restarts (a resumable engine):
 * the continuation's own reattachment is the foreground path's, not this
 * suite's subject.
 */
const engineSessions = new Set<string>();

class HangingAdapter extends GateTestAdapter {
  readonly sends: ProviderSendTurnInput[] = [];
  override async hasSession(threadId?: string): Promise<boolean> {
    return threadId !== undefined && engineSessions.has(threadId);
  }
  /** Real adapters publish the start metadata, where the owner is read. */
  override async startSession(input: ProviderSessionStartInput) {
    const session = await super.startSession(input);
    engineSessions.add(input.threadId);
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      createdAt: new Date().toISOString(),
      method: 'session.started',
      initialState: 'created',
      metadata: { ...input.metadata },
    } as CanonicalRuntimeEvent);
    return session;
  }
  override async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    this.sends.push(input);
    const turnId = `turn-${randomUUID()}`;
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      createdAt: new Date().toISOString(),
      method: 'turn.started',
      turnId,
      ...(input.invocationId ? { invocationId: input.invocationId } : {}),
    } as CanonicalRuntimeEvent);
    return { threadId: input.threadId, turnId };
  }
}

const person: ClientOrigin = {
  version: 1,
  actor: { kind: 'operator' },
  reported: { version: 1, surface: 'web', build: 'test' },
};

interface Boot {
  store: EventStore;
  service: OrchestrationService;
  adapter: HangingAdapter;
  inbox: ThreadInboxDelivery;
  continuation: RestartContinuation;
  restart(): Promise<void>;
}

const tasks = new Map<
  string,
  {
    status: TaskStatus;
    createdAt: string;
    resumes?: { previousSessionId: string }[];
  }
>();
const live: Boot[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const boot of live.splice(0)) {
    boot.inbox.stop();
    await boot.service.shutdown();
    boot.adapter.events.close();
    try {
      boot.store.close();
    } catch {}
  }
  tasks.clear();
  engineSessions.clear();
});

function bootAt(
  path: string,
  enabled = true,
  checkCapacity?: () => void,
): Boot {
  const store = new EventStore(path);
  const bus = new EventBus();
  const adapter = new HangingAdapter();
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: bus,
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  const inbox = new ThreadInboxDelivery({
    store: store.threadInboxStore(),
    placementRefusal: (input) => continuation.placementRefusal(input),
    foldEvents: (threadId) =>
      store
        .listEventsByMethods(threadId, ACTIVE_TURN_FOLD_METHODS)
        .map((stored) => ({
          sequence: stored.sequence,
          event: stored.payload,
        })),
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
    mayContinue: (conversationId, userId) =>
      service.sessionRecordedOwnerId(
        service.currentConversationSessionId(conversationId),
      ) === userId,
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
        checkCapacity?.();
        const dispatched = await service.dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: {
              threadId,
              input: input.message,
              clientTurnId: input.clientTurnId,
            },
          },
          // Read authority is the foreground path's (tested with it); this
          // pins what the continuation sends and how it is classified.
          { clientOrigin: input.clientOrigin },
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
    logger: { warn: vi.fn() },
    retryDelaysMs: [5, 10, 20],
  });
  inbox.start();
  const continuation = new RestartContinuation({
    enabled: () => enabled,
    eventStore: store,
    currentConversationSessionId: (conversationId) =>
      service.currentConversationSessionId(conversationId),
    sessionRecordedOwnerId: (threadId) =>
      service.sessionRecordedOwnerId(threadId),
    readTask: (taskId) => tasks.get(taskId) ?? null,
    submit: (input) => inbox.submit(input),
    logger: { warn: vi.fn() },
  });
  const boot: Boot = {
    store,
    service,
    adapter,
    inbox,
    continuation,
    // Station's own restart: the in-flight turns' boundaries stay.
    restart: async () => {
      live.splice(live.indexOf(boot), 1);
      inbox.stop();
      await inbox.idle();
      await service.shutdown();
      adapter.events.close();
      store.close();
    },
  };
  live.push(boot);
  return boot;
}

/** Boot over the file and run what runtime routes run after recovery. */
async function nextBoot(
  path: string,
  enabled = true,
): Promise<{ boot: Boot; outcomes: RestartContinuationOutcome[] }> {
  const boot = bootAt(path, enabled);
  boot.service.initialize();
  const turns = await boot.service.whenInterruptedTurnsRecovered();
  const outcomes = boot.continuation.continueRecovered(turns);
  await boot.inbox.idle();
  return { boot, outcomes };
}

async function startWork(
  boot: Boot,
  threadId: string,
  origin: TurnDispatchOrigin | 'person',
  task?: { taskId: string; status: TaskStatus; createdAt: string },
): Promise<void> {
  await boot.service.dispatch(
    {
      type: 'startSession',
      input: {
        threadId,
        provider: 'claude',
        metadata: { userId: OWNER },
      },
    },
    { userId: OWNER },
  );
  if (task) {
    expect(
      await boot.store.bindProjectTaskRoomExecution({
        projectId: 'project-1',
        taskId: task.taskId,
        sessionId: threadId,
      }),
    ).toEqual({ kind: 'bound' });
    tasks.set(task.taskId, {
      status: task.status,
      createdAt: task.createdAt,
    });
  }
  await boot.service.dispatchWithReceipt(
    {
      type: 'sendTurn',
      input: { threadId, input: 'do the work', clientTurnId: randomUUID() },
    },
    origin === 'person'
      ? { userId: OWNER, clientOrigin: person }
      : { userId: OWNER },
    origin === 'person' || origin === 'unknown'
      ? undefined
      : { dispatchOrigin: origin },
  );
  await vi.waitFor(() =>
    expect(
      boot.store
        .listEventsByMethods(threadId, ['turn.started'])
        .some(
          (event) =>
            (event.payload as { dispatchOrigin?: string }).dispatchOrigin ===
              (origin === 'person' ? 'interactive' : origin) ||
            origin === 'unknown',
        ),
    ).toBe(true),
  );
}

/** End the newest turn the engine left running on `threadId`. */
async function finishTurn(boot: Boot, threadId: string): Promise<void> {
  const started = boot.store
    .listEventsByMethods(threadId, ['turn.started'])
    .map((event) => event.payload as { turnId: string; invocationId?: string })
    .at(-1)!;
  boot.adapter.events.push({
    eventId: randomUUID(),
    provider: boot.adapter.provider,
    threadId,
    createdAt: new Date().toISOString(),
    method: 'turn.completed',
    turnId: started.turnId,
    ...(started.invocationId ? { invocationId: started.invocationId } : {}),
  } as CanonicalRuntimeEvent);
  await vi.waitFor(() =>
    expect(boot.service.hasActiveTurn(threadId)).toBe(false),
  );
}

const lifecycleOf = async (boot: Boot, threadId: string) =>
  (await boot.service.readSession(threadId, INTERNAL_SESSION_READ_SCOPE))
    ?.session.lifecycleState;

const continuationsTo = (boot: Boot, threadId: string) =>
  boot.adapter.sends.filter(
    (send) =>
      send.threadId === threadId &&
      send.input === TURN_INTERRUPTED_CONTINUE_PROMPT,
  );

describe('continue unattended work after a restart (#4512)', () => {
  test.each([
    'available',
    'canceled',
    'disabled',
    'newer turn',
    'lead detached on resume',
  ] as const)(
    'rechecks a delegated turn after a capacity wait and another boot (%s)',
    async (change) => {
      const path = join(makeTempDir('station-restart-continue-'), 'o.sqlite');
      const first = bootAt(path);
      first.service.initialize();
      await first.service.whenInterruptedTurnsRecovered();
      const session = 'delegated-session';
      await startWork(first, session, 'delegation', {
        taskId: 'task-a',
        status: 'in_progress',
        createdAt: '2026-11-01T00:00:00.000Z',
      });
      await first.restart();

      const full = vi.fn(() => {
        throw Object.assign(new Error('Engine start capacity is full.'), {
          code: 'resource_engine_start_capacity',
        });
      });
      const waiting = bootAt(path, true, full);
      waiting.service.initialize();
      const recovered = await waiting.service.whenInterruptedTurnsRecovered();
      expect(recovered).toHaveLength(1);
      const key = turnInterruptedContinueClientTurnId(recovered[0]!.boundaryId);
      expect(waiting.continuation.continueRecovered(recovered)).toEqual([
        {
          kind: 'queued',
          conversationId: session,
          threadId: session,
          clientTurnId: key,
        },
      ]);
      await waiting.inbox.idle();
      expect(full).toHaveBeenCalled();
      expect(waiting.inbox.entry(session, key)?.state).toBe('queued');
      expect(waiting.adapter.sends).toHaveLength(0);
      if (change === 'canceled') tasks.get('task-a')!.status = 'canceled';
      if (change === 'lead detached on resume') {
        const task = tasks.get('task-a')!;
        task.status = 'ready';
        task.resumes = [{ previousSessionId: session }];
      }
      if (change === 'newer turn') {
        await waiting.service.dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: {
              threadId: session,
              input: 'I took over',
              clientTurnId: randomUUID(),
            },
          },
          { userId: OWNER, clientOrigin: person },
        );
        await vi.waitFor(() =>
          expect(
            waiting.store.latestOwnTurnStarted(session)?.payload,
          ).toMatchObject({
            dispatchOrigin: 'interactive',
          }),
        );
        await finishTurn(waiting, session);
      }
      await waiting.restart();

      const { boot, outcomes } = await nextBoot(path, change !== 'disabled');
      expect(outcomes).toEqual([]);
      await boot.inbox.reconcile();
      const allowed = change === 'available';
      expect(boot.adapter.sends).toHaveLength(allowed ? 1 : 0);
      if (allowed) {
        expect(continuationsTo(boot, session)).toHaveLength(1);
        expect(boot.inbox.entry(session, key)).toMatchObject({
          state: 'sent',
          sessionId: session,
        });
      } else {
        expect(boot.inbox.entry(session, key)).toMatchObject({
          state: 'refused',
          reasonCode: 'restart_continuation_stale',
        });
      }
    },
  );

  test('a dispatched Task Session and a delegated one get exactly one continuation; interactive, unknown and Automation Sessions none; a second restart adds none', async () => {
    const path = join(makeTempDir('station-restart-continue-'), 'o.sqlite');
    const first = bootAt(path);
    first.service.initialize();
    await first.service.whenInterruptedTurnsRecovered();
    await startWork(first, 'task-session', 'task-dispatch', {
      taskId: 'task-a',
      status: 'in_progress',
      createdAt: '2026-11-01T00:00:00.000Z',
    });
    await startWork(first, 'delegated-session', 'delegation');
    await startWork(first, 'person-session', 'person');
    await startWork(first, 'unknown-session', 'unknown');
    await startWork(first, 'automation-session', 'automation');
    await first.restart();

    const { boot: second, outcomes } = await nextBoot(path);
    await vi.waitFor(() =>
      expect(continuationsTo(second, 'task-session')).toHaveLength(1),
    );
    await vi.waitFor(() =>
      expect(continuationsTo(second, 'delegated-session')).toHaveLength(1),
    );
    expect(continuationsTo(second, 'person-session')).toHaveLength(0);
    expect(continuationsTo(second, 'unknown-session')).toHaveLength(0);
    expect(continuationsTo(second, 'automation-session')).toHaveLength(0);
    expect(second.adapter.sends).toHaveLength(2);
    expect(
      outcomes
        .filter((outcome) => outcome.kind === 'skipped')
        .map((outcome) => outcome.threadId)
        .sort(),
    ).toEqual(['automation-session', 'person-session', 'unknown-session']);
    // The continuation is the person's Continue key for that interruption,
    // sent as Station's own turn, marked as a continuation.
    const banner = second.store
      .listEventsByMethods('task-session', ['session.state-changed'])
      .map(
        (event) =>
          (
            event.payload as {
              interruptedTurnBoundary?: { boundaryId: string };
            }
          ).interruptedTurnBoundary,
      )
      .find(Boolean)!;
    const continued = second.store
      .listEventsByMethods('task-session', ['turn.started'])
      .map((event) => event.payload as unknown as Record<string, unknown>)
      .at(-1)!;
    expect(continued).toMatchObject({
      clientTurnId: turnInterruptedContinueClientTurnId(banner.boundaryId),
      clientOrigin: { actor: { kind: 'internal' } },
      dispatchOrigin: 'task-dispatch',
    });

    // Restarted again while both continuations are still running.
    await second.restart();
    const { boot: third, outcomes: again } = await nextBoot(path);
    await third.inbox.idle();
    expect(third.adapter.sends).toHaveLength(0);
    expect(again.filter((outcome) => outcome.kind === 'queued')).toEqual([]);
  });

  test("#4512 review: a delegated result delivered into a person's own chat is not continued after a restart", async () => {
    const path = join(makeTempDir('station-restart-continue-'), 'o.sqlite');
    const first = bootAt(path);
    first.service.initialize();
    await first.service.whenInterruptedTurnsRecovered();
    await startWork(first, 'person-chat', 'person');
    await finishTurn(first, 'person-chat');
    // The child's result, through production's delivery start port.
    await delegationResultStartPort({
      origin: {
        version: 1,
        actor: { kind: 'internal' },
        reported: { version: 1, surface: 'unknown', build: null },
      },
      readProjectTaskRoomExecutionBinding: (sessionId) =>
        first.store.readProjectTaskRoomExecutionBinding(sessionId),
      sessionFacts: (sessionId) =>
        readSessionDispatchFacts(first.store, sessionId),
      continueAsRecordedActor: async (input, threadId) => {
        const dispatched = await first.service.dispatchWithReceipt(
          {
            type: 'sendTurn',
            input: {
              threadId,
              input: input.message,
              clientTurnId: input.clientTurnId,
            },
          },
          { clientOrigin: input.clientOrigin },
          input.dispatchOrigin
            ? { dispatchOrigin: input.dispatchOrigin }
            : undefined,
        );
        return {
          outcome: 'started',
          conversationId: input.conversationId,
          sessionId: threadId,
          turnId: (dispatched.result as { turnId: string }).turnId,
        };
      },
    })({
      parentConversationId: 'person-chat',
      threadId: 'person-chat',
      actor: { userId: OWNER, attribution: 'verified-bound' },
      sender: { kind: 'delegation-result', sessionId: 'child-1' },
      text: 'The child finished: here is the result.',
      clientTurnId: 'delegation-result:child-1',
    });
    await vi.waitFor(() =>
      expect(
        first.store
          .listEventsByMethods('person-chat', ['turn.started'])
          .map(
            (event) =>
              (event.payload as { dispatchOrigin?: string }).dispatchOrigin,
          ),
      ).toEqual(['interactive', 'interactive']),
    );
    await first.restart();

    const { boot: second, outcomes } = await nextBoot(path);
    await second.inbox.idle();
    expect(continuationsTo(second, 'person-chat')).toHaveLength(0);
    expect(outcomes).toEqual([
      { kind: 'skipped', threadId: 'person-chat', reason: 'origin' },
    ]);
  });

  test("#4512 review: Station's automatic memory continuation of a person's turn on a Task's Session is not continued after a restart", async () => {
    const path = join(makeTempDir('station-restart-continue-'), 'o.sqlite');
    const first = bootAt(path);
    first.service.initialize();
    await first.service.whenInterruptedTurnsRecovered();
    await startWork(first, 'task-person', 'person', {
      taskId: 'task-a',
      status: 'in_progress',
      createdAt: '2026-11-01T00:00:00.000Z',
    });
    // The engine is killed for memory mid-turn.
    const killed = first.store
      .listEventsByMethods('task-person', ['turn.started'])
      .map(
        (event) => event.payload as { turnId: string; invocationId?: string },
      )
      .at(-1)!;
    first.adapter.events.push({
      eventId: randomUUID(),
      provider: first.adapter.provider,
      threadId: 'task-person',
      createdAt: new Date().toISOString(),
      method: 'runtime.error',
      turnId: killed.turnId,
      ...(killed.invocationId ? { invocationId: killed.invocationId } : {}),
      severity: 'error',
      code: 'engine-memory-exhausted',
      message: 'Claude ran out of memory and was stopped.',
      retriable: false,
    } as CanonicalRuntimeEvent);
    await vi.waitFor(() =>
      expect(first.service.hasActiveTurn('task-person')).toBe(false),
    );
    // Station continues it on its own, through the same inbox.
    const memory = memoryContinuationForInbox({
      eventStore: first.store,
      service: first.service,
      inbox: first.inbox,
      logger: { warn: vi.fn() },
    });
    expect(memory.continueAutomatically('task-person')).toMatchObject({
      kind: 'queued',
    });
    await vi.waitFor(() =>
      expect(
        first.store
          .listEventsByMethods('task-person', ['turn.started'])
          .map(
            (event) =>
              (event.payload as { dispatchOrigin?: string }).dispatchOrigin,
          ),
      ).toEqual(['interactive', 'interactive']),
    );
    await first.restart();

    const { boot: second, outcomes } = await nextBoot(path);
    await second.inbox.idle();
    expect(continuationsTo(second, 'task-person')).toHaveLength(0);
    expect(outcomes).toEqual([
      { kind: 'skipped', threadId: 'task-person', reason: 'origin' },
    ]);
  });

  test.each([
    'while it runs',
    'while it waits for an approval',
    'while it waits for an answer',
    'just before the restart',
    'just before a crash',
    'while it waits for an approval, just before a crash',
  ] as const)(
    'an agent stopped %s stays stopped after a restart, and only that one',
    async (when) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({ environmentId: 'environment-current' }),
        ),
      );
      const path = join(makeTempDir('station-restart-stopped-'), 'o.sqlite');
      const first = bootAt(path);
      first.service.initialize();
      await first.service.whenInterruptedTurnsRecovered();
      await startWork(first, 'task:stopped', 'delegation');
      await startWork(first, 'task:other', 'delegation');
      // What `delegate_task` binds a delegated agent's Session to.
      first.adapter.events.push({
        eventId: randomUUID(),
        provider: first.adapter.provider,
        threadId: 'task:stopped',
        sessionId: 'task:stopped',
        createdAt: new Date().toISOString(),
        method: 'session.configured',
        metadata: {
          taskId: 'task:stopped',
          environmentId: 'environment-current',
          targetKind: 'agent',
          targetId: 'reviewer',
          userId: OWNER,
        },
      } as CanonicalRuntimeEvent);
      await vi.waitFor(() =>
        expect(
          first.store.listEventsByMethods('task:stopped', [
            'session.configured',
          ]),
        ).not.toHaveLength(0),
      );
      const request = {
        eventId: randomUUID(),
        provider: first.adapter.provider,
        threadId: 'task:stopped',
        createdAt: new Date().toISOString(),
        requestId: 'request-1',
      };
      if (when.startsWith('while it waits')) {
        const input = when === 'while it waits for an answer';
        first.adapter.events.push({
          ...request,
          method: 'request.opened',
          requestType: input ? 'input' : 'approval',
          title: input ? 'Which port?' : 'Run a command',
        } as CanonicalRuntimeEvent);
        await vi.waitFor(async () =>
          expect(await lifecycleOf(first, 'task:stopped')).toBe(
            input ? 'needs_input' : 'review_pending',
          ),
        );
      }
      // A real engine ends the turn's open request and the turn, then answers.
      const answers = !when.includes('just before');
      first.adapter.interruptTurn = async (threadId, turnId) => {
        if (!answers) return new Promise(() => {});
        if (when.startsWith('while it waits'))
          first.adapter.events.push({
            ...request,
            eventId: randomUUID(),
            method: 'request.resolved',
            status: 'cancelled',
          } as CanonicalRuntimeEvent);
        first.adapter.events.push({
          eventId: randomUUID(),
          provider: first.adapter.provider,
          threadId,
          createdAt: new Date().toISOString(),
          method: 'turn.aborted',
          turnId: turnId!,
          // As real engines report it: the end of this very start.
          invocationId:
            first.store.latestOwnTurnStarted(threadId)?.payload.invocationId,
          reason: 'interrupted',
        } as CanonicalRuntimeEvent);
        return { outcome: 'cancelled', turnId: turnId! };
      };
      const { interruptDelegatedTask } = await import(
        '../../../tools/station-control-delegation.js'
      );
      const stopping = interruptDelegatedTask(
        { taskId: 'task:stopped', userId: OWNER },
        first.service,
      );
      if (answers) {
        await expect(stopping).resolves.toMatchObject({
          interruptOutcome: 'cooperative',
        });
        await vi.waitFor(async () =>
          expect(await lifecycleOf(first, 'task:stopped')).toBe('canceled'),
        );
      } else {
        void stopping.catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      let next = path;
      if (when.endsWith('a crash')) {
        // What is on the disk now, and no goodbye from the first Station.
        next = join(makeTempDir('station-restart-crashed-'), 'o.sqlite');
        for (const part of ['', '-wal'])
          if (existsSync(path + part)) copyFileSync(path + part, next + part);
        // Its process is gone; the one that runs this test is not.
        const NO_PROCESS = 999_999_999;
        const copy = new DatabaseSync(next);
        copy
          .prepare('UPDATE orchestration_turn_boundaries SET owner_pid = ?')
          .run(NO_PROCESS);
        copy.close();
      } else await first.restart();

      const { boot } = await nextBoot(next);
      await vi.waitFor(() =>
        expect(continuationsTo(boot, 'task:other')).toHaveLength(1),
      );
      await boot.inbox.idle();
      expect(boot.adapter.sends.map((sent) => sent.threadId)).toEqual([
        'task:other',
      ]);
      expect(await lifecycleOf(boot, 'task:stopped')).toBe('canceled');
      expect(await lifecycleOf(boot, 'task:other')).toBe('running');
      const events = boot.store.listEvents('task:stopped');
      expect(
        events.filter(({ payload }) => payload.method === 'turn.aborted'),
      ).toHaveLength(1);
      expect(
        events.filter(({ payload }) => payload.method === 'turn.started'),
      ).toHaveLength(1);
      // The other one was only cut off, and goes on.
      expect(
        boot.store
          .listEvents('task:other')
          .some(({ payload }) => payload.method === 'session.stop-settled'),
      ).toBe(false);
    },
  );

  test.each([true, false])(
    "an answer of Station's own engine that breaks off is interrupted only with a stopping Station (stopping=%s)",
    async (stopping) => {
      const path = join(makeTempDir('station-stop-own-engine-'), 'o.sqlite');
      const first = bootAt(path);
      first.service.initialize();
      await first.service.whenInterruptedTurnsRecovered();
      await startWork(first, 'chat', 'person');
      const { turnId, invocationId } = await vi.waitFor(() => {
        const started = first.store.latestOwnTurnStarted('chat');
        expect(started).toBeDefined();
        return started!.payload;
      });
      const idle = randomUUID();
      if (stopping) first.service.stationIsStopping();
      const base = {
        provider: first.adapter.provider,
        threadId: 'chat',
        createdAt: new Date().toISOString(),
      };
      first.adapter.events.push({
        ...base,
        eventId: randomUUID(),
        method: 'turn.aborted',
        turnId,
        ...(invocationId ? { invocationId } : {}),
        reason: 'stream_ended_without_finish',
      } as CanonicalRuntimeEvent);
      first.adapter.events.push({
        ...base,
        eventId: idle,
        method: 'session.state-changed',
        sessionId: 'chat',
        from: 'running',
        to: 'idle',
      } as CanonicalRuntimeEvent);
      // Both are taken in order, so with the second one the first is through.
      await vi.waitFor(() =>
        expect(
          first.store
            .listEventsByMethods('chat', ['session.state-changed'])
            .map(({ payload }) => payload.eventId),
        ).toContain(idle),
      );
      expect(
        first.store.listEventsByMethods('chat', ['turn.aborted']),
      ).toHaveLength(stopping ? 0 : 1);
      await first.restart();

      const { boot } = await nextBoot(path);
      const session = (
        await boot.service.readSession('chat', INTERNAL_SESSION_READ_SCOPE)
      )?.session;
      expect(session?.interruptedBy !== undefined).toBe(stopping);
      if (stopping) expect(sessionAttentionKind(session!)).toBe('interrupted');
    },
  );

  test.each([true, false])(
    'an engine that dies is interrupted with a stopping Station, and failed otherwise (stopping=%s)',
    async (stopping) => {
      const path = join(makeTempDir('station-stop-signal-'), 'o.sqlite');
      const first = bootAt(path);
      first.service.initialize();
      await first.service.whenInterruptedTurnsRecovered();
      await startWork(first, 'chat', 'person');
      // `station stop` signals the whole process group at once.
      if (stopping) first.service.stationIsStopping();
      const base = {
        provider: first.adapter.provider,
        threadId: 'chat',
        createdAt: new Date().toISOString(),
      };
      first.adapter.events.push({
        ...base,
        eventId: randomUUID(),
        method: 'runtime.error',
        severity: 'error',
        message: 'Claude Code process terminated by signal SIGTERM',
      } as CanonicalRuntimeEvent);
      first.adapter.events.push({
        ...base,
        eventId: randomUUID(),
        method: 'session.exited',
        sessionId: 'chat',
        reason: 'process-exit',
      } as CanonicalRuntimeEvent);
      const recorded = (boot: Boot, method: CanonicalRuntimeEvent['method']) =>
        boot.store.listEventsByMethods('chat', [method]);
      await vi.waitFor(() =>
        expect(recorded(first, 'session.exited')).toHaveLength(1),
      );
      await first.restart();

      const { boot } = await nextBoot(path);
      const session = (
        await boot.service.readSession('chat', INTERNAL_SESSION_READ_SCOPE)
      )?.session;
      expect(recorded(boot, 'runtime.error')).toHaveLength(stopping ? 0 : 1);
      expect(orchestrationLifecycleLabel(session!)).toBe(
        stopping ? 'Needs attention' : 'Failed',
      );
      if (stopping) expect(sessionAttentionKind(session!)).toBe('interrupted');
    },
  );

  test('done, canceled and blocked Tasks are skipped, and the oldest open Task is continued first', async () => {
    const path = join(makeTempDir('station-restart-continue-'), 'o.sqlite');
    const first = bootAt(path);
    first.service.initialize();
    await first.service.whenInterruptedTurnsRecovered();
    await startWork(first, 'newer-task', 'task-dispatch', {
      taskId: 'task-newer',
      status: 'in_progress',
      createdAt: '2026-11-03T00:00:00.000Z',
    });
    await startWork(first, 'older-task', 'task-dispatch', {
      taskId: 'task-older',
      status: 'review',
      createdAt: '2026-11-01T00:00:00.000Z',
    });
    for (const status of ['done', 'canceled', 'blocked'] as const)
      await startWork(first, `${status}-task`, 'task-dispatch', {
        taskId: `task-${status}`,
        status,
        createdAt: '2026-10-01T00:00:00.000Z',
      });
    await first.restart();

    const { boot: second, outcomes } = await nextBoot(path);
    await vi.waitFor(() => expect(second.adapter.sends).toHaveLength(2));
    expect(
      outcomes
        .filter((outcome) => outcome.kind === 'queued')
        .map((outcome) => outcome.threadId),
    ).toEqual(['older-task', 'newer-task']);
    expect(
      outcomes
        .filter((outcome) => outcome.kind === 'skipped')
        .map((outcome) => [outcome.threadId, outcome.reason]),
    ).toEqual(
      expect.arrayContaining([
        ['done-task', 'task-closed'],
        ['canceled-task', 'task-closed'],
        ['blocked-task', 'task-closed'],
      ]),
    );
  });

  test("with the preview off nothing is continued, and the person's Continue for the same interruption is the same entry", async () => {
    const path = join(makeTempDir('station-restart-continue-'), 'o.sqlite');
    const first = bootAt(path);
    first.service.initialize();
    await first.service.whenInterruptedTurnsRecovered();
    await startWork(first, 'task-session', 'task-dispatch', {
      taskId: 'task-a',
      status: 'in_progress',
      createdAt: '2026-11-01T00:00:00.000Z',
    });
    await first.restart();

    const { boot: off, outcomes } = await nextBoot(path, false);
    await off.inbox.idle();
    expect(outcomes).toEqual([]);
    expect(off.adapter.sends).toHaveLength(0);

    // The person's Continue (chat dock: same prompt, key on the boundary)
    // after which an automatic pass for the same turn sends nothing more.
    const banner = off.store
      .listEventsByMethods('task-session', ['session.state-changed'])
      .map(
        (event) =>
          (
            event.payload as {
              interruptedTurnBoundary?: { boundaryId: string };
            }
          ).interruptedTurnBoundary,
      )
      .find(Boolean)!;
    const turns = (await off.service.whenInterruptedTurnsRecovered()).filter(
      (turn) => turn.threadId === 'task-session',
    );
    expect(turns.map((turn) => turn.boundaryId)).toEqual([banner.boundaryId]);
    await off.service.dispatchWithReceipt(
      {
        type: 'sendTurn',
        input: {
          threadId: 'task-session',
          input: TURN_INTERRUPTED_CONTINUE_PROMPT,
          clientTurnId: turnInterruptedContinueClientTurnId(banner.boundaryId),
        },
      },
      { clientOrigin: person },
    );
    expect(continuationsTo(off, 'task-session')).toHaveLength(1);
    const late = new RestartContinuation({
      enabled: () => true,
      eventStore: off.store,
      currentConversationSessionId: (id) =>
        off.service.currentConversationSessionId(id),
      sessionRecordedOwnerId: (id) => off.service.sessionRecordedOwnerId(id),
      readTask: (taskId) => tasks.get(taskId) ?? null,
      submit: (input) => off.inbox.submit(input),
      logger: { warn: vi.fn() },
    }).continueRecovered(turns);
    await off.inbox.idle();
    expect(late).toEqual([
      { kind: 'skipped', threadId: 'task-session', reason: 'moved-on' },
    ]);
    expect(continuationsTo(off, 'task-session')).toHaveLength(1);
  });
});

describe('unconfirmed terminal after a delegated send (#4230)', () => {
  const threadId = 'delegated-lost-observation';
  const authority = sessionReadAuthorityFromRequest(
    OWNER,
    undefined,
    undefined,
  );
  const stranger = sessionReadAuthorityFromRequest(
    'other',
    undefined,
    undefined,
  );
  async function startDelegation() {
    const path = join(makeTempDir('station-observation-'), 'o.sqlite');
    const first = bootAt(path);
    first.service.initialize();
    await first.service.whenInterruptedTurnsRecovered();
    await startWork(first, threadId, 'delegation');
    const { turnId, invocationId } =
      first.store.latestOwnTurnStarted(threadId)!.payload;
    expect(invocationId).toEqual(expect.any(String));
    expect(
      (await first.service.readSession(threadId, authority))?.session,
    ).toMatchObject({
      hasActiveTurn: true,
      conversationActivity: { openTurn: { turnId } },
    });
    const identity = {
      provider: first.adapter.provider,
      threadId,
      turnId: turnId!,
      invocationId,
    };
    first.adapter.events.push({
      ...identity,
      createdAt: new Date().toISOString(),
      eventId: randomUUID(),
      method: 'content.text-delta',
      itemId: 'partial',
      delta: 'partial answer',
    } as CanonicalRuntimeEvent);
    return { first, path, identity };
  }

  async function rejectTerminal(
    boot: Boot,
    identity: Awaited<ReturnType<typeof startDelegation>>['identity'],
    options: {
      rejectMarker?: boolean;
      terminal?: 'turn.aborted' | 'runtime.error';
    } = {},
  ) {
    const eventId = randomUUID();
    const append = boot.store.appendEvent.bind(boot.store);
    const spy = vi
      .spyOn(boot.store, 'appendEvent')
      .mockImplementation((event, ...rest) => {
        if (
          event.eventId === eventId ||
          (options.rejectMarker &&
            event.method === 'session.state-changed' &&
            event.turnObservationLost)
        )
          throw Object.assign(new Error('injected constraint failure'), {
            errcode: 2067,
            code: 'ERR_SQLITE_ERROR',
          });
        return append(event, ...rest);
      });
    try {
      boot.adapter.events.push({
        ...identity,
        eventId,
        createdAt: new Date().toISOString(),
        ...(options.terminal === 'runtime.error'
          ? {
              method: 'runtime.error',
              severity: 'error',
              message: 'fixture engine error',
              retriable: false,
            }
          : options.terminal === 'turn.aborted'
            ? { method: 'turn.aborted', reason: 'fixture stop' }
            : { method: 'turn.completed', finishReason: 'stop' }),
      } as CanonicalRuntimeEvent);
      await vi.waitFor(() =>
        expect(
          boot.store
            .listEvents(threadId)
            .some(
              ({ payload }) =>
                payload.method === 'runtime.warning' &&
                payload.code === 'adapter-event-stream-interrupted',
            ),
        ).toBe(true),
      );
      expect(
        spy.mock.calls.filter(([event]) => event.eventId === eventId),
      ).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  }

  test('the owner sees one exact loss and partial output live and after restart, without a continuation', async () => {
    const { first, path, identity } = await startDelegation();
    await rejectTerminal(first, identity);
    const read = async ({ service, store }: Boot) => {
      const detail = await service.readSession(threadId, authority);
      const options = { afterSequence: 0, limit: 100, authority };
      const page = await service.readSessionEventPage(threadId, options);
      const events = page!.events.map(({ event }) => event);
      const markers = events.filter(
        (event) =>
          event.method === 'session.state-changed' && event.turnObservationLost,
      );
      expect(markers).toHaveLength(1);
      expect(
        events.some(
          (event) =>
            event.method === 'session.state-changed' &&
            event.interruptedTurnBoundary,
        ),
      ).toBe(false);
      const lost = {
        providerTurnId: identity.turnId,
        invocationId: identity.invocationId,
        boundaryId: expect.stringMatching(/^turn-boundary:/),
      };
      expect(markers[0]).toMatchObject({
        ...identity,
        turnObservationLost: lost,
        sessionState: 'blocked',
        transitionSource: 'system_recovery',
      });
      expect(events).toContainEqual(
        expect.objectContaining({
          method: 'content.text-delta',
          delta: 'partial answer',
        }),
      );
      expect(
        events.some((event) =>
          ['turn.completed', 'turn.aborted', 'runtime.error'].includes(
            event.method,
          ),
        ),
      ).toBe(false);
      for (const summary of [detail!.session, page!.session]) {
        expect(summary).toMatchObject({
          lifecycleState: 'blocked',
          blockedReason: expect.stringContaining('Check the result'),
          hasActiveTurn: false,
          turnObservationLost: lost,
        });
        expect(summary.conversationActivity).toBeDefined();
        expect(summary.conversationActivity?.openTurn).toBeUndefined();
        expect(summary.activeTurnId).toBeUndefined();
        expect(summary.activeInvocationId).toBeUndefined();
      }
      const run = await service.readAgentRun(threadId, authority);
      expect(run).toMatchObject({
        status: 'outcome_unknown',
        retryEligible: false,
      });
      expect(run?.completedAt).toBeUndefined();
      expect(await service.readSession(threadId, stranger)).toBeNull();
      expect(
        await service.readSessionEventPage(threadId, {
          ...options,
          authority: stranger,
        }),
      ).toBeNull();
      expect(
        store.sessionTurnBoundaryAuthority().hasPossibleEffect(threadId),
      ).toEqual({ kind: 'available', active: true });
      return markers[0]!.eventId;
    };
    const receipt = await read(first);
    expect(first.adapter.sends).toHaveLength(1);
    await first.restart();
    const { boot, outcomes } = await nextBoot(path);
    expect(outcomes).toEqual([]);
    expect(await read(boot)).toBe(receipt);
    expect(boot.adapter.sends).toHaveLength(0);
  });

  test.each(['turn.aborted', 'runtime.error'] as const)(
    'a lost %s neither settles the turn nor allows retry',
    async (terminal) => {
      const { first, identity } = await startDelegation();
      await rejectTerminal(first, identity, { terminal });
      const detail = await first.service.readSession(threadId, authority);
      expect(detail?.session).toMatchObject({
        lifecycleState: 'blocked',
        hasActiveTurn: false,
        turnObservationLost: {
          providerTurnId: identity.turnId,
          invocationId: identity.invocationId,
        },
      });
      expect(detail?.events.some((event) => event.method === terminal)).toBe(
        false,
      );
      expect(
        await first.service.readAgentRun(threadId, authority),
      ).toMatchObject({ status: 'outcome_unknown', retryEligible: false });
    },
  );

  test('a later committed terminal supersedes the receipt without erasing history', async () => {
    const { first, identity } = await startDelegation();
    await rejectTerminal(first, identity);
    expect(
      (await first.service.readSession(threadId, authority))?.session
        .turnObservationLost,
    ).toBeDefined();
    await finishTurn(first, threadId);
    const detail = await first.service.readSession(threadId, authority);
    expect(detail?.session).toMatchObject({
      lifecycleState: 'idle',
      hasActiveTurn: false,
    });
    expect(detail?.session.turnObservationLost).toBeUndefined();
    expect(
      (await first.service.readAgentRun(threadId, authority))?.status,
    ).toBe('completed');
    expect(
      first.store
        .listEvents(threadId)
        .filter(
          ({ payload }) =>
            payload.method === 'session.state-changed' &&
            payload.turnObservationLost,
        ),
    ).toHaveLength(1);
    expect(first.adapter.sends).toHaveLength(1);
  });

  test('a matching provider turn id alone cannot attribute another invocation to this send', async () => {
    const { first, identity } = await startDelegation();
    await rejectTerminal(first, { ...identity, invocationId: randomUUID() });
    expect(
      (await first.service.readSession(threadId, authority))?.session,
    ).toMatchObject({ lifecycleState: 'running', hasActiveTurn: true });
    expect(
      first.store
        .listEvents(threadId)
        .some(
          ({ payload }) =>
            payload.method === 'session.state-changed' &&
            payload.turnObservationLost,
        ),
    ).toBe(false);
  });

  test('a failed receipt write cannot change the visible state or grant a retry', async () => {
    const { first, identity } = await startDelegation();
    await rejectTerminal(first, identity, { rejectMarker: true });
    const detail = await first.service.readSession(threadId, authority);
    expect(detail?.session).toMatchObject({
      lifecycleState: 'running',
      hasActiveTurn: true,
    });
    expect(detail?.session.turnObservationLost).toBeUndefined();
    expect(
      first.store.sessionTurnBoundaryAuthority().hasPossibleEffect(threadId),
    ).toEqual({ kind: 'available', active: true });
    expect(first.adapter.sends).toHaveLength(1);
  });
});
